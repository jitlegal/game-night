/** Phone controller: join form, connection lifecycle, overlays, and the widget host. */
import { h, render } from '../core/vdom.js';
import { AVATARS, COLORS, cleanRoomCode, cleanText, pick } from '../core/util.js';
import { WakeLock, vibrate } from '../core/device.js';
import { runtimeConfig } from '../config.js';
import { ControllerClient, tokenKey } from '../net/client.js';
import { LocalClientTransport, PeerClientTransport } from '../net/transport.js';
import { startDeadlineTicker } from '../ui/components.js';
import { createWidgets } from './widgets.js';

const PROFILE_KEY = 'gn-profile';
const cfg = runtimeConfig();
const app = document.getElementById('app');
const wake = new WakeLock();

function loadProfile() {
  try {
    const p = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
    if (p && typeof p === 'object') return { name: cleanText(p.name, 12), avatar: AVATARS.includes(p.avatar) ? p.avatar : pick(AVATARS), color: COLORS.includes(p.color) ? p.color : pick(COLORS) };
  } catch { /* ignore */ }
  return { name: '', avatar: pick(AVATARS), color: pick(COLORS) };
}
const saveProfile = (p) => { try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch { /* ignore */ } };
// Same-browser test mode: tabs share localStorage, so keep each tab's session token per tab.
const tokenStore = () => (cfg.transport === 'local' ? sessionStorage : localStorage);
const hasToken = (room) => { try { return !!tokenStore().getItem(tokenKey(room)); } catch { return false; } };

const params = new URLSearchParams(location.search);
const ui = {
  screen: 'join',            // join | play | error
  room: cleanRoomCode(params.get('room')),
  profile: loadProfile(),
  error: null,
  toast: null,
};
let client = null;
let lastHaptic = null;
let toastTimer = null;
let lastScreenKey = '';

const widgets = createWidgets({
  send: (a) => client.send(a),
  sendQuiet: (a) => client.send(a, { quiet: true }),
  hostNow: () => client.hostNow(),
  rerender: () => draw(),
  toast: (msg) => showToast(msg),
});

function showToast(msg) {
  ui.toast = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { ui.toast = null; draw(); }, 3200);
  draw();
}

/* ------------------------------------------------------------ connect */

function join() {
  const name = cleanText(ui.profile.name, 12);
  ui.room = cleanRoomCode(ui.room);
  if (ui.room.length !== 4) { showToast('Enter the 4-letter room code from the TV'); return; }
  if (!name) { showToast('Pick a nickname'); return; }
  ui.profile.name = name;
  saveProfile(ui.profile);
  wake.acquire();
  history.replaceState(null, '', `?${new URLSearchParams({ ...Object.fromEntries(params), room: ui.room })}`);
  connect();
}

let lastRun;
function connect() {
  client?.stop();
  widgets.reset();
  const transport = cfg.transport === 'local' ? new LocalClientTransport() : new PeerClientTransport(cfg);
  client = new ControllerClient({ transport, room: ui.room, profile: ui.profile, storage: tokenStore() });
  client.on('state', (s) => {
    if (s === 'failed') { ui.screen = 'error'; ui.error = client.lastError || { code: 'UNKNOWN' }; }
    if (s === 'connected') { ui.screen = 'play'; ui.error = null; }
    draw();
  });
  client.on('rejected', (r) => { ui.screen = 'error'; ui.error = { code: `REJECT_${r.reason}`, message: r.message }; draw(); });
  client.on('view', (v) => {
    // A new game reuses input ids (round 1, 2, ...): clear typed text and picks left from the last one.
    if (v && v.run !== lastRun) { if (lastRun !== undefined) widgets.reset(); lastRun = v.run; }
    if (v?.haptic && v.haptic.id !== lastHaptic) { lastHaptic = v.haptic.id; vibrate(v.haptic.pattern); }
    // a toast belongs to the screen it was raised on
    const screenKey = `${v?.type}|${v?.id || v?.title || ''}`;
    if (screenKey !== lastScreenKey) { lastScreenKey = screenKey; if (ui.toast) { ui.toast = null; clearTimeout(toastTimer); } }
    draw();
  });
  client.on('lobby', () => draw());
  startDeadlineTicker(() => client.hostNow());
  ui.screen = 'play';
  client.start();
  draw();
}

function leave() {
  if (!confirm('Leave this room? Your score will be lost.')) return;
  client?.leave();
  client = null;
  wake.release();
  ui.screen = 'join';
  draw();
}

/* -------------------------------------------------------------- views */

function joinScreen() {
  const p = ui.profile;
  const autoRejoin = ui.room && p.name && hasToken(ui.room);
  return h('div.c-join',
    h('div.c-logo', '🎉'),
    h('h1', 'Game Night'),
    h('form.c-form', { onsubmit: (e) => { e.preventDefault(); join(); } },
      h('label.field', h('span', 'Room code'),
        h('input.code-input', { value: ui.room, maxlength: '4', autocapitalize: 'characters', autocomplete: 'off', inputmode: 'text', placeholder: 'ABCD',
          oninput: (e) => { ui.room = cleanRoomCode(e.target.value); e.target.value = ui.room; } })),
      h('label.field', h('span', 'Nickname'),
        h('input', { value: p.name, maxlength: '12', autocomplete: 'nickname', placeholder: 'Your name', enterkeyhint: 'go',
          oninput: (e) => { p.name = e.target.value; } })),
      h('div.field', h('span', 'Avatar'),
        h('div.avatar-picker', AVATARS.map((a) => h(`button.pick-avatar${p.avatar === a ? '.on' : ''}`, { key: a, type: 'button', style: { '--c': p.color },
          onclick: () => { p.avatar = a; draw(); } }, a)))),
      h('div.field', h('span', 'Color'),
        h('div.color-picker', COLORS.map((c) => h(`button.pick-color${p.color === c ? '.on' : ''}`, { key: c, type: 'button', style: { '--c': c }, 'aria-label': c,
          onclick: () => { p.color = c; draw(); } })))),
      h('button.btn.primary.huge', { type: 'submit' }, autoRejoin ? `Rejoin ${ui.room}` : 'Join game')),
    cfg.transport === 'local' ? h('p.hint', 'Same-browser test mode') : null);
}

function header() {
  const me = client?.me;
  const v = client?.view;
  const score = (v?.me?.score || 0) + (v?.me?.gameScore || 0);
  const dot = client?.state === 'connected' ? 'ok' : 'bad';
  return h('header.c-header', { style: { '--c': me?.color || ui.profile.color } },
    h('div.c-me', h('span.c-face', me?.avatar || ui.profile.avatar), h('span.c-name', me?.name || ui.profile.name), v?.vip ? h('span.c-vip', '👑') : null),
    v?.me?.team ? h('span.c-team', { style: { '--t': v.me.team.color }, title: v.me.team.name }, `${v.me.team.emoji} ${v.me.team.name.split(' ')[0]}`) : null,
    h('div.c-score', String(score)),
    h(`span.c-dot.${dot}`, { title: client?.state }),
    h('button.c-menu', { onclick: leave, 'aria-label': 'Leave room' }, '✕'));
}

function playScreen() {
  const state = client?.state;
  const v = client?.view;
  const connecting = state === 'connecting' || (state === 'idle');
  return h('div.c-play',
    header(),
    h('main.c-body', v ? widgets.render(v) : h('div.w-wait', h('div.spinner'), h('h2', connecting ? `Joining ${ui.room}…` : 'Connected'), h('p.w-message', connecting ? 'Connecting straight to the TV' : 'Waiting for the host'))),
    state === 'reconnecting' ? h('div.c-overlay', h('div.spinner'), h('h2', 'Reconnecting…'), h('p', 'Your seat and score are saved.'),
      h('button.btn', { onclick: () => client.retryNow() }, 'Retry now')) : null);
}

function errorScreen() {
  const e = ui.error || {};
  const msg = {
    ROOM_NOT_FOUND: [`No room ${ui.room}`, 'Check the code on the TV. Codes use only consonants, like BCDF.'],
    SIGNALING_FAILED: ["Can't reach the matchmaker", 'Check your internet connection and try again.'],
    P2P_FAILED: ["Found the room, but couldn't connect to the TV", 'Join the same Wi-Fi as the TV. Guest and hotel Wi-Fi often block devices from talking to each other. Or turn off Wi-Fi and use mobile data. The host can also add a relay in the TV settings.'],
    UNSUPPORTED: ['This browser cannot play', 'Try a recent Chrome or Safari.'],
    HOST_GONE: ['The host has left', 'The room closed. Ask for a new code.'],
    REJECT_full: ['This room is full', e.message],
    REJECT_kicked: ['You were removed from the room', 'You can join again as a new player.'],
    REJECT_version: ['This game was updated', 'Refresh the page to get the latest version.'],
  }[e.code] || ['Something went wrong', e.message || 'Try again.'];
  return h('div.c-join.c-error',
    h('div.c-logo', '😵'), h('h1', msg[0]), h('p', msg[1]),
    h('button.btn.primary.huge', { onclick: () => (e.code === 'REJECT_version' ? location.reload() : connect()) }, 'Try again'),
    h('button.btn', { onclick: () => { ui.screen = 'join'; client?.stop(); draw(); } }, 'Change room or name'));
}

function draw() {
  const screen = ui.screen === 'join' ? joinScreen() : ui.screen === 'error' ? errorScreen() : playScreen();
  render(app, h('div.controller', screen, ui.toast ? h('div.toast', { key: 'toast' }, ui.toast) : null));
}

setInterval(() => { if (client?.view) widgets.tick(client.view); }, 250);
document.addEventListener('pointerdown', () => wake.wanted && wake.acquire(), { passive: true });

// Seamless rejoin: a known room + saved profile + session token skips the form.
if (ui.room && ui.profile.name && hasToken(ui.room)) { wake.acquire(); connect(); }
else draw();
