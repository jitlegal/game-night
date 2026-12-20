/**
 * Runtime configuration. Edit the defaults here, or override per session with URL params
 * (the Host forwards the relevant ones into the QR join link so phones follow automatically):
 *   ?transport=local              same-browser play over BroadcastChannel (no network)
 *   ?peerHost=..&peerPort=..&peerPath=..&peerSecure=0|1&peerKey=..   self-hosted PeerServer
 *   ?bots=3                       (Host only) add simulated players
 * TURN relays are set from the Host settings panel (stored in localStorage) or TURN_SERVERS below.
 */
export const CONFIG = {
  APP_NAME: 'Game Night',
  PEER_PREFIX: 'gamenight-v1-',   // namespace on the shared PeerJS broker; change for your own deployment
  PEER_SERVER: null,              // e.g. { host: 'peer.example.com', port: 443, path: '/', secure: true, key: 'peerjs' }
  ICE_SERVERS: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  TURN_SERVERS: [],               // e.g. [{ urls: 'turns:turn.example.com:443', username: 'u', credential: 'p' }]
  MAX_PLAYERS: 10,
  HEARTBEAT_MS: 2000,
  DROP_AFTER_MS: 7000,
  CONNECT_TIMEOUT_MS: 15000,
};

const FORWARD = ['transport', 'peerHost', 'peerPort', 'peerPath', 'peerSecure', 'peerKey'];
const TURN_KEY = 'gn-turn';

/** App root URL (folder containing index.html), derived from this module's own location. */
export const appRoot = () => new URL('../', import.meta.url);

export function loadTurnServers() {
  try {
    const raw = localStorage.getItem(TURN_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((s) => s && s.urls) : [];
  } catch { return []; }
}
export function saveTurnServers(list) {
  try {
    if (list && list.length) localStorage.setItem(TURN_KEY, JSON.stringify(list));
    else localStorage.removeItem(TURN_KEY);
  } catch { /* storage unavailable */ }
}

export function runtimeConfig(search = typeof location !== 'undefined' ? location.search : '') {
  const q = new URLSearchParams(search);
  const cfg = { ...CONFIG, forward: {} };
  for (const k of FORWARD) if (q.has(k)) cfg.forward[k] = q.get(k);
  cfg.transport = q.get('transport') === 'local' ? 'local' : 'peer';
  if (q.has('peerHost')) {
    cfg.PEER_SERVER = {
      host: q.get('peerHost'),
      port: Number(q.get('peerPort') || 443),
      path: q.get('peerPath') || '/',
      secure: q.get('peerSecure') ? q.get('peerSecure') === '1' : location.protocol === 'https:',
      key: q.get('peerKey') || 'peerjs',
    };
  }
  cfg.bots = Math.max(0, Math.min(9, Number(q.get('bots')) || 0));
  return cfg;
}

/** Builds the phone join URL for a room, carrying transport overrides along. */
export function joinUrl(room, cfg) {
  const url = new URL('join/', appRoot());
  url.searchParams.set('room', room);
  for (const [k, v] of Object.entries(cfg.forward || {})) url.searchParams.set(k, v);
  return url.toString();
}
