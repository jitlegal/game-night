/**
 * HostServer: the authoritative side of the network. Owns sessions and tokens, the heartbeat,
 * rate limiting and per-player view diffs. Knows nothing about games.
 *
 * Events: 'player-join' | 'player-rejoin' | 'player-drop' | 'player-leave' (player), 'roster', 'resync' (id)
 * Hook:   server.onAction = (playerId, action) => ({ ok, error })
 */
import { Emitter } from '../core/emitter.js';
import { MSG, PROTOCOL_VERSION, diff, wireClone } from './protocol.js';
import { AVATARS, COLORS, cleanText, hostNow, isPlainObject, uid } from '../core/util.js';
import { CONFIG } from '../config.js';

const RATE_PER_SEC = 30;
const RATE_BURST = 60;

export class HostServer extends Emitter {
  constructor({ room, maxPlayers = CONFIG.MAX_PLAYERS, heartbeatMs = CONFIG.HEARTBEAT_MS,
    dropAfterMs = CONFIG.DROP_AFTER_MS, now = hostNow } = {}) {
    super();
    this.room = room;
    this.maxPlayers = maxPlayers;
    this.dropAfterMs = dropAfterMs;
    this.now = now;
    this.players = new Map();   // id -> player record (internal; includes token and conn)
    this.byToken = new Map();   // token -> player
    this.views = new Map();     // id -> { rev, view } last sent
    this.seq = 0;
    this.pingId = 0;
    this.onAction = null;
    this._lastLobby = '';
    this._hb = setInterval(() => this._heartbeat(), heartbeatMs);
  }

  attach(transport) { transport.onConnection((conn) => this._accept(conn)); }

  destroy() {
    clearInterval(this._hb);
    for (const p of this.players.values()) p.conn?.close();
  }

  /* ---------------------------------------------------------- roster */

  list() { return [...this.players.values()].sort((a, b) => a.joinedAt - b.joinedAt); }
  connected() { return this.list().filter((p) => p.connected); }
  publicPlayer(p) {
    return { id: p.id, name: p.name, avatar: p.avatar, color: p.color, connected: p.connected, score: p.score };
  }
  publicPlayers() { return this.list().map((p) => this.publicPlayer(p)); }

  /** Restores players saved by a Host before a page reload; they reclaim seats with their tokens. */
  restore(saved = []) {
    for (const s of saved) {
      if (!s || !s.token || !s.id) continue;
      const p = { id: s.id, token: s.token, name: s.name, avatar: s.avatar, color: s.color, score: s.score || 0,
        connected: false, lastSeen: 0, joinedAt: s.joinedAt || this.now(), rtt: 0, conn: null };
      this.players.set(p.id, p);
      this.byToken.set(p.token, p);
      const n = Number(String(s.id).slice(1));
      if (n > this.seq) this.seq = n;
    }
  }
  snapshot() {
    return this.list().map(({ id, token, name, avatar, color, score, joinedAt }) => ({ id, token, name, avatar, color, score, joinedAt }));
  }

  kick(id) {
    const p = this.players.get(id);
    if (!p) return;
    p.conn?.send({ t: MSG.KICK });
    this._remove(p);
    this.emit('player-leave', p);
    this.emit('roster');
  }

  /* ------------------------------------------------------ connections */

  _accept(conn) {
    let pid = null;
    const helloTimer = setTimeout(() => { if (!pid) conn.close(); }, 8000);
    const bucket = { tokens: RATE_BURST, at: this.now() };

    conn.onMessage((raw) => {
      let msg = raw;
      if (typeof raw === 'string') { try { msg = JSON.parse(raw); } catch { return; } }
      if (!isPlainObject(msg) || typeof msg.t !== 'string') return;

      if (!pid) {
        if (msg.t !== MSG.HELLO) return;
        clearTimeout(helloTimer);
        pid = this._hello(conn, msg);
        if (!pid) setTimeout(() => conn.close(), 300);
        return;
      }
      const p = this.players.get(pid);
      if (!p || p.conn !== conn) return; // superseded by a newer connection
      const now = this.now();
      p.lastSeen = now;

      if (msg.t === MSG.PONG) {
        if (typeof msg.ht === 'number' && msg.ht <= now && now - msg.ht < 30000) {
          const sample = now - msg.ht;
          p.rtt = p.rtt ? p.rtt * 0.7 + sample * 0.3 : sample;
        }
        return;
      }
      bucket.tokens = Math.min(RATE_BURST, bucket.tokens + ((now - bucket.at) / 1000) * RATE_PER_SEC);
      bucket.at = now;
      if (bucket.tokens < 1) return;
      bucket.tokens -= 1;

      switch (msg.t) {
        case MSG.PLAYER_ACTION: this._action(p, msg); break;
        case MSG.RESYNC: this.views.delete(p.id); this.emit('resync', p.id); break;
        case MSG.BYE: this._remove(p); this.emit('player-leave', p); this.emit('roster'); break;
        default: break;
      }
    });

    conn.onClose(() => {
      clearTimeout(helloTimer);
      const p = pid && this.players.get(pid);
      if (p && p.conn === conn) this._drop(p);
    });
  }

  _reject(conn, reason, message) { conn.send({ t: MSG.REJECT, reason, message }); return null; }

  _hello(conn, msg) {
    if (msg.v !== PROTOCOL_VERSION) return this._reject(conn, 'version', 'This game was updated. Refresh the page.');
    const name = cleanText(msg.name, 12);
    if (!name) return this._reject(conn, 'bad-name', 'Pick a nickname first.');
    const avatar = AVATARS.includes(msg.avatar) ? msg.avatar : AVATARS[0];
    const color = COLORS.includes(msg.color) ? msg.color : COLORS[0];
    const now = this.now();

    let p = typeof msg.token === 'string' ? this.byToken.get(msg.token) : null;
    const rejoin = !!p;
    if (p) {
      if (p.conn && p.conn !== conn) { const old = p.conn; p.conn = null; old.close(); }
    } else {
      if (this.connected().length >= this.maxPlayers) return this._reject(conn, 'full', `This room is full (${this.maxPlayers} players).`);
      p = { id: `p${++this.seq}`, token: uid(16), name: this._uniqueName(name), avatar, color, score: 0,
        connected: false, lastSeen: now, joinedAt: now, rtt: 0, conn: null };
      this.players.set(p.id, p);
      this.byToken.set(p.token, p);
    }
    p.conn = conn;
    p.connected = true;
    p.lastSeen = now;
    this.views.delete(p.id);
    this._lastLobby = '';
    conn.send({ t: MSG.WELCOME, you: this.publicPlayer(p), token: p.token, room: this.room, hostTime: now, rejoin });
    this.emit(rejoin ? 'player-rejoin' : 'player-join', p);
    this.emit('roster');
    return p.id;
  }

  _uniqueName(name) {
    const taken = new Set(this.list().map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; ; i++) {
      const candidate = `${name.slice(0, 10)} ${i}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }

  _action(p, msg) {
    const action = msg.a;
    let res;
    if (!isPlainObject(action) || typeof action.type !== 'string') res = { ok: false, error: 'Bad input' };
    else {
      try { res = (this.onAction && this.onAction(p.id, action)) || { ok: true }; }
      catch (err) { console.error('[host] action failed', err); res = { ok: false, error: 'Host error' }; }
    }
    if (typeof msg.s === 'number') p.conn?.send({ t: MSG.ACK, s: msg.s, ok: res.ok !== false, e: res.error });
  }

  _drop(p) {
    if (!p.connected) return;
    p.connected = false;
    const c = p.conn;
    p.conn = null;
    c?.close();
    this.views.delete(p.id);
    this.emit('player-drop', p);
    this.emit('roster');
  }

  _remove(p) {
    this._drop(p);
    this.players.delete(p.id);
    this.byToken.delete(p.token);
    this.views.delete(p.id);
  }

  _heartbeat() {
    const now = this.now();
    for (const p of this.players.values()) {
      if (!p.connected) continue;
      if (now - p.lastSeen > this.dropAfterMs) this._drop(p);
      else p.conn.send({ t: MSG.PING, id: ++this.pingId, ht: now, rtt: Math.round(p.rtt) });
    }
  }

  /* ------------------------------------------------------------ sync */

  sendView(id, view) {
    const p = this.players.get(id);
    if (!p || !p.connected) return;
    const next = wireClone(view);
    const prev = this.views.get(id);
    if (!prev) {
      this.views.set(id, { rev: 1, view: next });
      p.conn.send({ t: MSG.HOST_STATE_SYNC, rev: 1, full: next });
      return;
    }
    const ops = diff(prev.view, next);
    if (!ops.length) return;
    const rev = prev.rev + 1;
    this.views.set(id, { rev, view: next });
    p.conn.send({ t: MSG.HOST_STATE_SYNC, rev, base: prev.rev, ops });
  }

  /** Broadcasts the lobby only when it actually changed. */
  sendLobby(payload) {
    const msg = { t: MSG.LOBBY_UPDATE, ...payload, players: this.publicPlayers(), room: this.room };
    const key = JSON.stringify(msg);
    if (key === this._lastLobby) return;
    this._lastLobby = key;
    for (const p of this.connected()) p.conn.send(msg);
  }
}
