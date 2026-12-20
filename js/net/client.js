/**
 * ControllerClient: the phone side. Connects, says HELLO with its session token, answers pings,
 * keeps a clock offset, applies view diffs, and reconnects on its own.
 *
 * Events: 'state' (state), 'view' (view), 'lobby' (lobby), 'welcome' (me), 'rejected' ({reason, message}), 'error' (err)
 * States: idle | connecting | connected | reconnecting | failed | rejected
 */
import { Emitter } from '../core/emitter.js';
import { MSG, PROTOCOL_VERSION, applyPatch } from './protocol.js';
import { hostNow, isPlainObject, median } from '../core/util.js';
import { CONFIG } from '../config.js';

const GIVE_UP_MS = 4 * 60 * 1000;

export const tokenKey = (room) => `gn-session:${room}`;

export class ControllerClient extends Emitter {
  constructor({ transport, room, profile, storage = globalThis.localStorage, now = hostNow,
    dropAfterMs = CONFIG.DROP_AFTER_MS, watchVisibility = true } = {}) {
    super();
    this.transport = transport;
    this.room = room;
    this.profile = profile;
    this.storage = storage;
    this.localNow = now;
    this.dropAfterMs = dropAfterMs;
    this.state = 'idle';
    this.conn = null;
    this.me = null;
    this.view = null;
    this.rev = 0;
    this.lobby = null;
    this.offset = 0;
    this._samples = [];
    this._seq = 0;
    this._pending = new Map();
    this._attempts = 0;
    this._wanted = false;
    this._connecting = false;
    this._lostSince = 0;
    this.lastError = null;
    this.everConnected = false;
    this._watchdog = setInterval(() => this._checkAlive(), 1000);
    if (watchVisibility && typeof document !== 'undefined') {
      this._onVis = () => { if (document.visibilityState === 'visible') this.wake(); };
      document.addEventListener('visibilitychange', this._onVis);
      window.addEventListener('online', this._onVis);
    }
  }

  get token() { try { return this.storage?.getItem(tokenKey(this.room)) || null; } catch { return null; } }
  set token(v) {
    try { if (v) this.storage?.setItem(tokenKey(this.room), v); else this.storage?.removeItem(tokenKey(this.room)); } catch { /* ignore */ }
  }

  hostNow() { return this.localNow() + this.offset; }

  start() { this._wanted = true; this._connect(); }

  /** Called when the page becomes visible again: reconnect at once if we look dead. */
  wake() {
    if (!this._wanted) return;
    const silent = this.localNow() - (this._lastMsgAt || 0);
    if (this.state === 'reconnecting' || this.state === 'failed') { this.retryNow(); }
    else if (this.state === 'connected' && silent > 3000) { this._lost(); this.retryNow(); }
  }

  retryNow() {
    if (!this._wanted) this._wanted = true;
    clearTimeout(this._retryTimer);
    this._attempts = 0;
    this._connect();
  }

  leave() {
    if (this.conn) this.conn.send({ t: MSG.BYE });
    this.token = null;
    this.stop();
  }

  stop() {
    this._wanted = false;
    clearTimeout(this._retryTimer);
    clearInterval(this._watchdog);
    if (this._onVis) {
      document.removeEventListener('visibilitychange', this._onVis);
      window.removeEventListener('online', this._onVis);
    }
    const c = this.conn;
    this.conn = null;
    c?.close();
    this.transport.close?.();
  }

  _setState(s) { if (this.state !== s) { this.state = s; this.emit('state', s); } }

  async _connect() {
    if (this._connecting || !this._wanted) return;
    this._connecting = true;
    this._setState(this.everConnected ? 'reconnecting' : 'connecting');
    try {
      const conn = await this.transport.connect(this.room);
      if (!this._wanted) { conn.close(); return; }
      this.conn = conn;
      conn.onMessage((m) => this._onMsg(conn, m));
      conn.onClose(() => { if (this.conn === conn) { this._lost(); this._scheduleRetry(); } });
      this._lastMsgAt = this.localNow();
      conn.send({ t: MSG.HELLO, v: PROTOCOL_VERSION, token: this.token, ...this.profile });
      this._helloTimer = setTimeout(() => {
        if (this.conn === conn && this.state !== 'connected') { conn.close(); this._lost(); this._scheduleRetry(); }
      }, 6000);
    } catch (err) {
      this.lastError = err;
      this.emit('error', err);
      if (!this.everConnected && (err.code === 'ROOM_NOT_FOUND' || err.code === 'UNSUPPORTED')) {
        this._wanted = false;
        this._setState('failed');
      } else if (!this.everConnected && this._attempts >= 2) {
        this._setState('failed'); // first join: surface the problem instead of spinning forever
        this._wanted = false;
      } else {
        this._scheduleRetry();
      }
    } finally {
      this._connecting = false;
    }
  }

  _lost() {
    const c = this.conn;
    this.conn = null;
    c?.close();
    if (!this._lostSince) this._lostSince = this.localNow();
    for (const [, res] of this._pending) res({ ok: false, error: 'Connection lost' });
    this._pending.clear();
    if (this._wanted) this._setState('reconnecting');
  }

  _scheduleRetry() {
    if (!this._wanted) return;
    if (this._lostSince && this.localNow() - this._lostSince > GIVE_UP_MS) {
      this._wanted = false;
      this.lastError = Object.assign(new Error('The host has left'), { code: 'HOST_GONE' });
      this._setState('failed');
      return;
    }
    clearTimeout(this._retryTimer);
    const delay = Math.min(8000, 500 * 2 ** this._attempts++);
    this._retryTimer = setTimeout(() => this._connect(), delay);
  }

  _checkAlive() {
    if (this.state === 'connected' && this.localNow() - (this._lastMsgAt || 0) > this.dropAfterMs) {
      this._lost();
      this._scheduleRetry();
    }
  }

  _onMsg(conn, m) {
    if (conn !== this.conn || !isPlainObject(m)) return;
    this._lastMsgAt = this.localNow();
    switch (m.t) {
      case MSG.WELCOME:
        clearTimeout(this._helloTimer);
        this.me = m.you;
        this.token = m.token;
        this._attempts = 0;
        this._lostSince = 0;
        this.everConnected = true;
        if (!this._samples.length) this.offset = m.hostTime - this.localNow();
        this._setState('connected');
        this.emit('welcome', m);
        break;
      case MSG.REJECT:
      case MSG.KICK: {
        const reason = m.t === MSG.KICK ? 'kicked' : m.reason;
        if (reason === 'kicked' || reason === 'bad-name') this.token = null;
        this._wanted = false;
        this.conn = null;
        conn.close();
        this._setState('rejected');
        this.emit('rejected', { reason, message: m.message || 'The host removed you from the room.' });
        break;
      }
      case MSG.PING:
        conn.send({ t: MSG.PONG, id: m.id, ht: m.ht });
        if (typeof m.ht === 'number' && m.rtt > 0) {
          this._samples.push(m.ht + m.rtt / 2 - this.localNow());
          if (this._samples.length > 9) this._samples.shift();
          this.offset = median(this._samples);
        }
        break;
      case MSG.LOBBY_UPDATE:
        this.lobby = m;
        this.me = m.players?.find((p) => p.id === this.me?.id) || this.me;
        this.emit('lobby', m);
        break;
      case MSG.HOST_STATE_SYNC:
        if (m.full !== undefined) { this.view = m.full; this.rev = m.rev; }
        else if (m.base === this.rev && Array.isArray(m.ops)) { this.view = applyPatch(this.view, m.ops); this.rev = m.rev; }
        else { conn.send({ t: MSG.RESYNC }); return; }
        this.emit('view', this.view);
        break;
      case MSG.ACK: {
        const res = this._pending.get(m.s);
        if (res) { this._pending.delete(m.s); res({ ok: m.ok, error: m.e }); }
        break;
      }
      default: break;
    }
  }

  /** Sends an action. quiet=true: no sequence number, no ack (high-rate inputs). */
  send(action, { quiet = false } = {}) {
    if (!this.conn || this.state !== 'connected') return Promise.resolve({ ok: false, error: 'Not connected' });
    if (quiet) { this.conn.send({ t: MSG.PLAYER_ACTION, a: action }); return Promise.resolve({ ok: true }); }
    const s = ++this._seq;
    this.conn.send({ t: MSG.PLAYER_ACTION, s, a: action });
    return new Promise((res) => {
      this._pending.set(s, res);
      setTimeout(() => { if (this._pending.delete(s)) res({ ok: false, error: 'No answer from the host' }); }, 6000);
    });
  }
}
