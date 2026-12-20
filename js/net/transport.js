/**
 * Transports hide how bytes move. Each yields Conn objects with send/close/onMessage/onClose.
 *  - PeerHostTransport / PeerClientTransport: WebRTC data channels, PeerJS broker for the handshake only
 *  - LocalHostTransport / LocalClientTransport: BroadcastChannel, for same-browser development
 *  - MemoryHub: in-process, for bots and Node tests
 */
import { CONFIG, loadTurnServers } from '../config.js';
import { uid } from '../core/util.js';

export class TransportError extends Error {
  /** code: ROOM_TAKEN | ROOM_NOT_FOUND | SIGNALING_FAILED | P2P_FAILED | UNSUPPORTED */
  constructor(code, message) { super(message || code); this.code = code; }
}

class Conn {
  constructor(id) { this.id = id; this.open = true; this._onMsg = null; this._onClose = null; }
  onMessage(fn) { this._onMsg = fn; }
  onClose(fn) { this._onClose = fn; }
  _emitMsg(data) { if (this.open && this._onMsg) this._onMsg(data); }
  _emitClose() {
    if (!this.open) return;
    this.open = false;
    if (this._onClose) this._onClose();
  }
}

/* ------------------------------------------------------------------ PeerJS */

function requirePeer() {
  const Peer = typeof window !== 'undefined' && window.Peer;
  if (!Peer) throw new TransportError('UNSUPPORTED', 'PeerJS failed to load');
  if (typeof RTCPeerConnection === 'undefined') throw new TransportError('UNSUPPORTED', 'This browser does not support WebRTC');
  return Peer;
}

function peerOptions(cfg) {
  const iceServers = [...cfg.ICE_SERVERS, ...cfg.TURN_SERVERS, ...(cfg.extraIce || [])];
  const opts = { debug: 1, config: { iceServers } };
  if (cfg.PEER_SERVER) Object.assign(opts, cfg.PEER_SERVER);
  return opts;
}

class PeerConn extends Conn {
  constructor(dc) {
    super(`${dc.peer}:${dc.connectionId}`);
    this.dc = dc;
    dc.on('data', (d) => this._emitMsg(d));
    dc.on('close', () => this._emitClose());
    dc.on('error', () => this._emitClose());
    dc.on('iceStateChanged', (s) => { if (s === 'failed' || s === 'closed') this._emitClose(); });
  }
  send(obj) {
    if (!this.open) return false;
    try { this.dc.send(obj); return true; } catch { return false; }
  }
  close() {
    if (!this.open) return;
    this.open = false;
    try { this.dc.close(); } catch { /* already gone */ }
  }
}

export class PeerHostTransport {
  constructor(cfg = CONFIG, { useStoredTurn = true } = {}) {
    this.cfg = { ...cfg, extraIce: useStoredTurn ? loadTurnServers() : [] };
    this.peer = null;
    this._onConn = null;
    this.onStatus = null; // (status: 'ok' | 'signaling-lost', detail?)
    this._retry = 0;
  }
  onConnection(fn) { this._onConn = fn; }

  open(code) {
    const Peer = requirePeer();
    return new Promise((resolve, reject) => {
      const peer = new Peer(this.cfg.PEER_PREFIX + code, peerOptions(this.cfg));
      let opened = false;
      const timer = setTimeout(() => {
        if (opened) return;
        peer.destroy();
        reject(new TransportError('SIGNALING_FAILED', 'Timed out reaching the matchmaking broker'));
      }, this.cfg.CONNECT_TIMEOUT_MS);
      peer.on('open', () => {
        this._retry = 0;
        this.onStatus?.('ok');
        if (opened) return;
        opened = true;
        clearTimeout(timer);
        this.peer = peer;
        resolve();
      });
      peer.on('connection', (dc) => {
        dc.on('open', () => this._onConn?.(new PeerConn(dc)));
      });
      peer.on('disconnected', () => {
        if (!opened || peer.destroyed) return;
        this.onStatus?.('signaling-lost');
        const delay = Math.min(8000, 1000 * 2 ** this._retry++);
        setTimeout(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, delay);
      });
      peer.on('error', (err) => {
        if (!opened) {
          clearTimeout(timer);
          peer.destroy();
          reject(new TransportError(err.type === 'unavailable-id' ? 'ROOM_TAKEN' : 'SIGNALING_FAILED', err.message));
        } else if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error') {
          this.onStatus?.('signaling-lost', err.message);
        }
      });
    });
  }
  close() { this.peer?.destroy(); }
}

export class PeerClientTransport {
  constructor(cfg = CONFIG) { this.cfg = cfg; this.peer = null; }

  connect(code) {
    const Peer = requirePeer();
    this.close();
    return new Promise((resolve, reject) => {
      const peer = new Peer(peerOptions(this.cfg));
      this.peer = peer;
      let done = false;
      const fail = (codeName, msg) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        peer.destroy();
        reject(new TransportError(codeName, msg));
      };
      const timer = setTimeout(() => fail(peer.open ? 'P2P_FAILED' : 'SIGNALING_FAILED',
        peer.open ? 'Could not open a direct connection to the host' : 'Timed out reaching the matchmaking broker'),
      this.cfg.CONNECT_TIMEOUT_MS);
      peer.on('open', () => {
        const dc = peer.connect(this.cfg.PEER_PREFIX + code, { serialization: 'json', reliable: true });
        dc.on('open', () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(new PeerConn(dc));
          // Signaling is only for the handshake: drop the broker socket once the channel is up.
          setTimeout(() => { if (!peer.destroyed && !peer.disconnected) peer.disconnect(); }, 3000);
        });
        dc.on('error', (e) => fail('P2P_FAILED', e?.message));
        dc.on('iceStateChanged', (s) => { if (s === 'failed') fail('P2P_FAILED', 'Network blocked a direct connection'); });
      });
      peer.on('error', (err) => {
        if (err.type === 'peer-unavailable') fail('ROOM_NOT_FOUND', 'No room with that code');
        else fail(peer.open ? 'P2P_FAILED' : 'SIGNALING_FAILED', err.message);
      });
    });
  }
  close() {
    if (this.peer && !this.peer.destroyed) this.peer.destroy();
    this.peer = null;
  }
}

/* ------------------------------------------------------- BroadcastChannel */

class LocalConn extends Conn {
  constructor(cid, channel, side) { super(cid); this.ch = channel; this.side = side; }
  send(obj) {
    if (!this.open) return false;
    this.ch.postMessage({ type: 'msg', cid: this.id, dir: this.side === 'h' ? 'h2c' : 'c2h', data: obj });
    return true;
  }
  close() {
    if (!this.open) return;
    this.open = false;
    try { this.ch.postMessage({ type: 'close', cid: this.id, from: this.side }); } catch { /* closed */ }
    if (this.side === 'c') this.ch.close();
  }
}

const channelName = (code) => `gn-local-${code}`;

export class LocalHostTransport {
  constructor() { this._onConn = null; this.conns = new Map(); this.onStatus = null; }
  onConnection(fn) { this._onConn = fn; }

  async open(code) {
    const ch = new BroadcastChannel(channelName(code));
    const nonce = uid(6);
    const taken = await new Promise((res) => {
      const onMsg = (e) => { if (e.data?.type === 'here' && e.data.nonce === nonce) res(true); };
      ch.addEventListener('message', onMsg);
      ch.postMessage({ type: 'probe', nonce });
      setTimeout(() => { ch.removeEventListener('message', onMsg); res(false); }, 300);
    });
    if (taken) { ch.close(); throw new TransportError('ROOM_TAKEN'); }
    this.ch = ch;
    ch.onmessage = (e) => {
      const m = e.data;
      if (!m || typeof m !== 'object') return;
      if (m.type === 'probe') ch.postMessage({ type: 'here', nonce: m.nonce });
      else if (m.type === 'connect') {
        const conn = new LocalConn(m.cid, ch, 'h');
        this.conns.set(m.cid, conn);
        ch.postMessage({ type: 'accept', cid: m.cid });
        this._onConn?.(conn);
      } else if (m.type === 'msg' && m.dir === 'c2h') this.conns.get(m.cid)?._emitMsg(m.data);
      else if (m.type === 'close' && m.from === 'c') {
        this.conns.get(m.cid)?._emitClose();
        this.conns.delete(m.cid);
      }
    };
  }
  close() { for (const c of this.conns.values()) c.close(); this.ch?.close(); }
}

export class LocalClientTransport {
  connect(code) {
    return new Promise((resolve, reject) => {
      const ch = new BroadcastChannel(channelName(code));
      const cid = uid(8);
      let conn = null;
      const timer = setTimeout(() => { ch.close(); reject(new TransportError('ROOM_NOT_FOUND', 'No room with that code in this browser')); }, 2000);
      ch.onmessage = (e) => {
        const m = e.data;
        if (!m || m.cid !== cid) return;
        if (m.type === 'accept' && !conn) {
          clearTimeout(timer);
          conn = new LocalConn(cid, ch, 'c');
          resolve(conn);
        } else if (m.type === 'msg' && m.dir === 'h2c') conn?._emitMsg(m.data);
        else if (m.type === 'close' && m.from === 'h' && conn) { conn._emitClose(); ch.close(); }
      };
      ch.postMessage({ type: 'connect', cid });
    });
  }
  close() {}
}

/* ------------------------------------------------------------- In-memory */

class MemoryConn extends Conn {
  constructor(id, latency) { super(id); this.latency = latency; this.other = null; }
  send(obj) {
    if (!this.open || !this.other) return false;
    const data = JSON.parse(JSON.stringify(obj));
    const target = this.other;
    setTimeout(() => target._emitMsg(data), this.latency);
    return true;
  }
  close() {
    if (!this.open) return;
    this.open = false;
    const other = this.other;
    setTimeout(() => other?._emitClose(), this.latency);
  }
}

/** In-process "network" used by bots on the Host page and by Node simulation tests. */
export class MemoryHub {
  constructor({ latency = 15 } = {}) { this.latency = latency; this._onConn = null; this.down = false; }
  hostTransport() { return { onConnection: (fn) => { this._onConn = fn; } }; }
  clientTransport() {
    return {
      connect: async () => {
        if (this.down || !this._onConn) throw new TransportError('ROOM_NOT_FOUND', 'Host not listening');
        const id = uid(6);
        const a = new MemoryConn(`mem-${id}-c`, this.latency);
        const b = new MemoryConn(`mem-${id}-h`, this.latency);
        a.other = b; b.other = a;
        this._onConn(b);
        return a;
      },
      close() {},
    };
  }
}
