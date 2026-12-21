/** Host big screen: room setup, lobby with QR code, game stage, results, settings. */
import { TEAMS } from '../engine/teams.js';
import { h, render } from '../core/vdom.js';
import { makeRoomCode, sleep } from '../core/util.js';
import { sfx } from '../core/audio.js';
import { announcer, DEFAULT_VOICE, KOKORO_VOICES, PIPER_VOICES } from '../core/announcer.js';
import { toggleFullscreen } from '../core/device.js';
import { qrCanvas } from '../core/qr.js';
import { joinUrl, loadTurnServers, runtimeConfig, saveTurnServers } from '../config.js';
import { HostServer } from '../net/host-server.js';
import { LocalHostTransport, MemoryHub, PeerHostTransport } from '../net/transport.js';
import { GameEngine } from '../engine/engine.js';
import { GAMES } from '../games/index.js';
import { shelve } from '../games/categories.js';
import { spawnBots } from '../dev/bots.js';
import { avatar, leaderboard, startDeadlineTicker, timer } from '../ui/components.js';

const SESSION_KEY = 'gn-host';
const ANSWER_TIME_KEY = 'gn-answer-time';
const ANSWER_TIMES = [
  [0.75, 'Short'],
  [1, 'Normal'],
  [1.5, 'Long'],
  [2, 'Extra long'],
  [3, 'No rush'],
];
const AUTOPILOT_KEY = 'gn-autopilot';
const CAPTIONS_KEY = 'gn-captions';
const TEAMS_KEY = 'gn-teams';
function loadTeams() { try { return localStorage.getItem(TEAMS_KEY) === 'on'; } catch { return false; } }
function setTeams(on) {
  try { localStorage.setItem(TEAMS_KEY, on ? 'on' : 'off'); } catch { /* ignore */ }
  engine.setTeams(on);
  draw();
}
/**
 * The game roulette: a reel of game cards that spins and lands on the next game (engine.spin()).
 * The reel is built once per spin so redraws don't restart the animation.
 */
/** "🥇2 🥉1": the medals someone has won tonight. */
const medalText = (m = [0, 0, 0]) => ['🥇', '🥈', '🥉'].map((e, i) => (m[i] ? `${e}${m[i]}` : '')).filter(Boolean).join(' ');
const REEL_W = 200;
function roulette() {
  const a = engine.auto;
  if (!a || !engine.spinning) return null;
  if (ui.reel?.spinId !== a.spinId) {
    const games = engine.gameAvailability().filter((g) => g.ok);
    const mix = () => [...games].sort(() => Math.random() - 0.5);
    const items = [...mix(), ...mix(), ...mix(), ...mix(), ...mix()].slice(0, 34);
    items.push(games.find((g) => g.id === a.gameId) || games[0], ...mix().slice(0, 3));
    ui.reel = { spinId: a.spinId, items, target: 34 };
  }
  const { items, target } = ui.reel;
  const ms = Math.max(800, a.spinUntil - engine.now() - 250);
  return h('div.roulette', { key: `spin-${a.spinId}` },
    h('h2.roulette-title', "🎰 What's next?"),
    h('div.roulette-window',
      h('div.roulette-marker'),
      h('div.roulette-reel', { hook: { mount: (el) => {
        el.style.transform = 'translateX(0px)';
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const end = -(target * REEL_W) + (el.parentElement?.clientWidth || 760) / 2 - REEL_W / 2;
          el.style.transition = `transform ${ms}ms cubic-bezier(0.12, 0.75, 0.18, 1)`;
          el.style.transform = `translateX(${end}px)`;
        }));
        // clicks that slow down with the reel
        let t = 0;
        for (let gap = 60; t < ms - 150; gap *= 1.16) { t += gap; setTimeout(() => sfx.play('tick'), t); }
      } } }, items.map((g, i) => h(`div.reel-card.game-${g.id}`, { key: String(i) }, h('div.reel-icon', g.icon), h('div.reel-title', g.title))))));
}

/** Lobby control: play every game in two teams. */
function teamsToggle() {
  const ok = engine.teamsPossible();
  const on = engine.teamsOn;
  return h('div.lobby-teams',
    h(`button.chip.rule-chip${on && ok ? '.on' : ''}`, { disabled: !ok, title: ok ? 'Split the room into two teams for every game. Points add up for your team.' : 'Teams need 4 or more players', onclick: () => setTeams(!on) },
      h('span.rule-name', '👥 Teams'), h('strong.rule-val', ok ? (on ? 'On' : 'Off') : '4+ players')),
    on && ok ? h('button.chip.rule-chip', { title: 'Mix up the teams', onclick: () => engine.shuffleTeams() }, '🔀 Shuffle') : null,
    on && ok && (engine.teamWins[0] || engine.teamWins[1]) ? h('span.hint', `Wins tonight: ${TEAMS[0].emoji} ${engine.teamWins[0]} · ${TEAMS[1].emoji} ${engine.teamWins[1]}`) : null);
}
/** On-screen captions of what the announcer says: on unless this TV turned them off. */
let captionsOn = (() => { try { return localStorage.getItem(CAPTIONS_KEY) !== 'off'; } catch { return true; } })();
let captionTimer = null;
function showCaption(text) {
  let el = document.getElementById('captions');
  if (!el) { el = document.createElement('div'); el.id = 'captions'; el.setAttribute('aria-live', 'polite'); document.body.append(el); }
  if (!captionsOn || !text) { el.classList.remove('show'); return; }
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(captionTimer);
  // Long enough to read: about a third of a second per word, at least three seconds.
  captionTimer = setTimeout(() => el.classList.remove('show'), Math.max(3000, text.split(/\s+/).length * 340 + 1200));
}
function setCaptions(on) {
  captionsOn = on;
  try { localStorage.setItem(CAPTIONS_KEY, on ? 'on' : 'off'); } catch { /* ignore */ }
  if (!on) showCaption('');
  draw();
}
/** Auto-host is on unless this TV turned it off. */
function loadAutopilot() { try { return localStorage.getItem(AUTOPILOT_KEY) !== 'off'; } catch { return true; } }
function setAutopilot(on) {
  try { localStorage.setItem(AUTOPILOT_KEY, on ? 'on' : 'off'); } catch { /* ignore */ }
  engine.setAutopilot(on);
  draw();
}

/** Lobby banner: what the announcer is about to start, with ways to take over. */
function autoBanner() {
  const a = engine.auto;
  if (a) {
    return h('div.auto-banner', { key: 'auto-on' },
      h('span.auto-mic', '🎙️'),
      h('div.auto-text', h('strong', `Next up: ${a.title}`), a.mode ? h('span', ` · ${a.mode} mode`) : null),
      timer(a.at),
      h('div.auto-actions',
        h('button.btn.primary', { onclick: () => { engine.autoStartNow(); draw(); } }, '▶ Start now'),
        h('button.btn', { onclick: () => { engine.autoReroll(); draw(); } }, '🎲 Something else'),
        h('button.btn', { onclick: () => { engine.cancelAuto(); draw(); } }, "✋ I'll pick")));
  }
  if (engine.autopilot && engine.autoPaused) {
    return h('div.auto-banner.paused', { key: 'auto-paused' }, h('span.auto-mic', '✋'),
      h('div.auto-text', h('strong', 'Auto-host paused'), h('span', ' · pick a game below')),
      h('div.auto-actions', h('button.btn', { onclick: () => { engine.setAutopilot(true); draw(); } }, '🎙️ Let the announcer pick')));
  }
  return null;
}

function autopilotToggle() {
  const on = engine.autopilot;
  return h(`button.chip.rule-chip${on ? '.on' : ''}`, { title: on ? 'The announcer picks and starts games by itself; the VIP or this screen can take over at any time.' : 'Games start only when the VIP or this screen picks one.', onclick: () => setAutopilot(!on) },
    h('span.rule-name', '🎙️ Auto-host'), h('strong.rule-val', on ? 'On' : 'Off'));
}

function loadAnswerScale() {
  const v = Number(localStorage.getItem(ANSWER_TIME_KEY));
  return ANSWER_TIMES.some(([x]) => x === v) ? v : 1;
}
const cfg = runtimeConfig();
const app = document.getElementById('app');

const ui = { screen: 'start', status: '', error: null, signaling: 'ok', settings: false, kickId: null };
let server = null;
let engine = null;
let room = null;
let url = '';

/* ------------------------------------------------------------ session */

function loadSession() {
  try {
    const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
    if (s && Date.now() - s.savedAt < 2 * 3600 * 1000 && s.transport === cfg.transport) return s;
  } catch { /* ignore */ }
  return null;
}
function saveSession() {
  if (!server) return;
  try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ room, transport: cfg.transport, savedAt: Date.now(), players: server.snapshot() })); } catch { /* ignore */ }
  try { if (engine) localStorage.setItem(TEAMS_KEY, engine.teamsOn ? 'on' : 'off'); } catch { /* ignore */ } // the VIP can switch teams too
}

/* -------------------------------------------------------------- start */

async function openRoom() {
  sfx.unlock();
  ui.screen = 'opening';
  ui.status = 'Creating your room…';
  draw();

  const saved = loadSession();
  let code = saved?.room || makeRoomCode();
  let transport;
  for (let attempt = 0; ; attempt++) {
    transport = cfg.transport === 'local' ? new LocalHostTransport() : new PeerHostTransport(cfg);
    try {
      await transport.open(code);
      break;
    } catch (err) {
      if (err.code === 'ROOM_TAKEN' && saved?.room === code && attempt < 6) {
        ui.status = `Reclaiming room ${code}… (${attempt + 1}/6)`;
        draw();
        await sleep(2500);
        continue;
      }
      if (err.code === 'ROOM_TAKEN' && attempt < 12) { code = makeRoomCode(); continue; }
      ui.screen = 'error';
      ui.error = err;
      draw();
      return;
    }
  }

  room = code;
  url = joinUrl(room, cfg);
  server = new HostServer({ room, maxPlayers: cfg.MAX_PLAYERS });
  if (saved?.room === room) server.restore(saved.players);
  server.attach(transport);
  transport.onStatus = (s) => { ui.signaling = s; draw(); };

  engine = new GameEngine({ server, games: GAMES, sfx: (n) => sfx.play(n), announce: (t) => { announcer.say(t); showCaption(t); }, prefetch: (t) => announcer.prefetch(t), onRender: draw, onChange: saveSession });
  engine.answerScale = loadAnswerScale();
  engine.setAutopilot(loadAutopilot());
  engine.teamsOn = loadTeams();
  if (announcer.settings.mode === 'kokoro') announcer.warmup();
  server.on('roster', saveSession);

  if (cfg.bots) {
    const hub = new MemoryHub({ latency: 20 });
    server.attach(hub.hostTransport());
    setTimeout(() => spawnBots(hub, room, cfg.bots), 300);
  }

  ui.screen = 'room';
  saveSession();
  if (saved?.room !== room) announcer.say('Welcome to Game Night! Grab your phone, scan the code, and join the party.');
  startDeadlineTicker();
  draw();
}

/* -------------------------------------------------------------- views */

function topBar() {
  const inGame = engine?.phase === 'game';
  return h('header.topbar',
    h('div.brand', h('span.brand-mark', '🎉'), h('span', 'Game Night')),
    room ? h('div.room-chip', h('span.room-label', 'Join at'), h('span.room-url', url.replace(/^https?:\/\//, '').replace(/\?.*$/, '')), h('span.room-label', 'code'), h('strong.room-code', room)) : null,
    h('div.topbar-actions',
      ui.signaling !== 'ok' ? h('span.warn-chip', { title: 'Players already in are fine. New players cannot join until this clears.' }, '⚠ Lobby offline, reconnecting…') : null,
      inGame ? h('button.btn.ghost', { onclick: () => { if (confirm('End this game and return to the lobby? No points are awarded.')) engine.toLobby(); } }, '⏏ End game') : null,
      h('button.btn.icon', { title: 'Settings (announcer, connection)', onclick: () => { ui.settings = true; draw(); } }, '⚙'),
      h('button.btn.icon', { title: sfx.muted ? 'Unmute' : 'Mute', onclick: () => { sfx.setMuted(!sfx.muted); announcer.setMuted(sfx.muted); draw(); } }, sfx.muted ? '🔇' : '🔊'),
      h('button.btn.icon', { title: 'Full screen', onclick: () => toggleFullscreen() }, '⛶')));
}

function lobbyStage() {
  const players = server.list();
  const connected = server.connected();
  const vip = engine.vipId();
  // pad the grid with empty seats to the end of the current row of 4 (at least one row)
  const slots = Math.max(0, Math.min(cfg.MAX_PLAYERS, Math.max(4, Math.ceil((players.length + 1) / 4) * 4)) - players.length);
  const games = engine.gameAvailability();
  const playable = games.filter((g) => g.ok).length;
  return h('div.lobby', { key: 'lobby' },
    h('aside.lobby-side',
      h('section.join-card',
        h('h2', '📱 Scan to join'),
        qrCanvas(url, { px: 520 }),
        h('div.join-code', room.split('').map((c, i) => h('span', { key: String(i) }, c))),
        h('p.join-hint', 'or open ', h('strong', url.replace(/^https?:\/\//, '').replace(/\?.*$/, '')), ' and type the code')),
      h('section.lobby-players',
        h('div.lobby-head', h('h2', 'Players'), h('span.count-pill', `${connected.length} / ${cfg.MAX_PLAYERS}`)),
        h('div.player-grid',
          players.map((p) => {
            const t = engine.teamsOn && engine.teamsPossible() ? engine.teamOfPlayer(p.id) : null;
            return h('button.player-slot', { key: p.id, title: `${p.name}${p.score ? `: ${p.score} points tonight` : ''}. Click to remove this player.`, onclick: () => { ui.kickId = p.id; draw(); } },
              avatar(p, { size: 'sm', badge: p.id === vip ? '👑' : null }),
              t ? h('span.team-tag', { title: t.name }, t.emoji) : null);
          }),
          Array.from({ length: slots }, (_, i) => h('div.player-slot.empty', { key: `e${i}` }, h('div.empty-face', '?')))),
        vip ? h('p.hint.lobby-vip-hint', engine.autopilot ? '🎙️ The announcer picks games. 👑 The VIP can override from their phone.' : '👑 The VIP can also pick a game from their phone.') : null)),
    h('section.lobby-main',
      engine.spinning ? roulette() : (autoBanner() || h('div.pick-head', { key: 'pick-head' },
        h('h2.pick-title', 'Pick a game'),
        h('span.pick-sub', !connected.length ? 'Waiting for players to join…' : playable === games.length ? 'Everything is unlocked. Tap a game to start.' : `${playable} of ${games.length} games ready for ${connected.length} ${connected.length === 1 ? 'player' : 'players'}`),
        h('button.btn.spin-btn', { disabled: engine.spinning || !playable, title: 'Let the wheel pick the next game', onclick: () => { engine.spin(); draw(); } }, '🎰 Surprise me'))),
      engine.spinning ? null : h('div.game-shelves', shelve(games).map((s) =>
        h('div.game-shelf', { key: `shelf-${s.id}` },
          h('div.shelf-label', h('span.shelf-icon', s.icon), h('span.shelf-name', s.label), s.blurb ? h('span.shelf-blurb', s.blurb) : null),
          h('div.game-cards', s.games.map(gameCard)))))));
}

/** Lobby footer (where the score strip sits during games): settings that apply to every game. */
function houseRules() {
  return h('footer.house-rules',
    h('span.house-rules-label', 'House rules'),
    autopilotToggle(), teamsToggle(), answerTimePicker());
}

/** One game on the lobby shelf: the player count always sits in the same corner, locked games say how many more are needed. */
function gameCard(g) {
  const tags = [
    g.teams === 'only' ? 'Teams' : engine.teamsOn && g.teams === 'no' ? 'Solo only' : null,
  ].filter(Boolean);
  const open = () => {
    if (g.variants?.length > 1) { engine.cancelAuto(); ui.variantFor = g.id; announcer.prefetch(engine.introLines(g.id)); draw(); } else engine.startGame(g.id);
  };
  return h(`button.game-card.game-${g.id}${g.ok ? '' : '.locked'}`, { key: g.id, disabled: !g.ok, title: g.ok ? `${g.title}: ${g.tagline}` : g.note, onclick: open },
    h('div.game-card-icon', g.icon),
    h('div.game-card-title', g.title),
    h('div.game-card-tag', g.tagline),
    h('div.game-card-tags',
      h(`span.game-card-players${g.ok ? '' : '.need'}`, { title: `${g.minPlayers} to ${g.maxPlayers} players` },
        g.ok ? `👥 ${g.minPlayers === g.maxPlayers ? g.minPlayers : `${g.minPlayers}–${g.maxPlayers}`} players` : `🔒 ${g.minPlayers}+ players`),
      g.ok ? tags.map((t) => h('span.game-card-chip', { key: t }, t))
        : h('span.game-card-unlock', g.need ? `${g.need} more to unlock` : g.note)));
}

/** Lobby control: how long players get to type, draw, pick and vote. Reflex rounds are not affected. Click to cycle. */
function answerTimePicker() {
  const cur = engine.answerScale;
  const secs = Math.round(60 * cur);
  const i = Math.max(0, ANSWER_TIMES.findIndex(([x]) => x === cur));
  const [, label] = ANSWER_TIMES[i];
  return h('button.chip.rule-chip', { title: `Time to type, draw, pick and vote (${cur}× normal). Fake Facts gives ${secs} s to write a lie at this setting. Fast Fingers is not affected. Click to change.`, onclick: () => {
    const [x] = ANSWER_TIMES[(i + 1) % ANSWER_TIMES.length];
    engine.answerScale = x;
    try { localStorage.setItem(ANSWER_TIME_KEY, String(x)); } catch { /* ignore */ }
    draw();
  } }, h('span.rule-name', '⏱ Answer time'), h('strong.rule-val', label));
}

function resultsStage() {
  const r = engine.results;
  const [first, second, third] = r.standings;
  const podium = (p, place) => p ? h(`div.podium-step.place-${place}`, { key: `pod-${place}` },
    avatar(p, { size: 'md', badge: ['🥇', '🥈', '🥉'][place - 1] }), h('div.podium-score', String(p.score)), h('div.podium-block', String(place))) : null;
  return h('div.results', { key: 'results' },
    h('h1.results-title', `${r.title}: final scores`),
    r.teams ? h('div.team-results', r.teams.map((t, i) => h(`div.team-result${i === 0 && t.score > r.teams[1].score ? '.win' : ''}`, { key: `t${t.id}`, style: { '--t': t.color } },
      h('div.team-result-name', `${i === 0 && t.score > r.teams[1].score ? '🏆 ' : ''}${t.emoji} ${t.name}`), h('div.team-result-score', t.score.toLocaleString('en-US'))))) : null,
    h('div.podium', podium(second, 2), podium(first, 1), podium(third, 3)),
    h('div.results-side',
      h('h2.section-title', 'Tonight so far'),
      h('ol.leaderboard', engine.partyStandings().slice(0, 5).map((p, i) => h('li.lb-row', { key: p.id, style: { '--c': p.color, '--i': String(i) } },
        h('span.lb-rank', String(i + 1)), avatar(p, { size: 'xs', label: false }), h('span.lb-name', p.name),
        h('span.lb-medals', medalText(p.medals)), h('span.lb-score', String(p.score))))),
      engine.autopilot ? h('p.hint.auto-next', '🎙️ The announcer will line up the next game in a moment.') : null,
      h('div.results-actions',
        h('button.btn.primary', { onclick: () => engine.startGame(r.gameId, r.variant) }, '🔁 Play again'),
        h('button.btn', { onclick: () => engine.toLobby() }, engine.autopilot ? '⏭ Next game' : '🏠 Back to lobby'))));
}

function playerStrip() {
  const vip = engine.vipId();
  const players = server.list();
  if (!players.length) return h('footer.player-strip', h('span.hint', 'Waiting for players…'));
  const chip = (p) => h('div.strip-player', { key: p.id, style: { '--c': p.color } },
    avatar(p, { size: 'xs', label: false, badge: p.id === vip ? '👑' : null }),
    h('span.strip-name', p.name),
    engine.medals.get(p.id) ? h('span.strip-medals', medalText(engine.medals.get(p.id))) : null,
    h('span.strip-score', String(p.score + (engine.phase === 'game' ? engine.gameScores.get(p.id) || 0 : 0))));
  const cls = `footer.player-strip${players.length > 8 ? '.many.crowd' : players.length > 6 ? '.many' : ''}`;
  if (engine.phase === 'game' && engine.teamMode) {
    // Team play: players grouped by team, with the team total (this game) up front.
    const totals = new Map(engine.teamStandings().map((t) => [t.id, t.score]));
    return h(`${cls}.teams`, TEAMS.map((t) => h('div.strip-team', { key: `t${t.id}`, style: { '--t': t.color } },
      h('span.strip-team-total', { title: t.name }, `${t.emoji} ${(totals.get(t.id) || 0).toLocaleString('en-US')}`),
      players.filter((p) => engine.teamOf.get(p.id) === t.id).map(chip))));
  }
  return h(cls, players.map(chip));
}

/** Accepts either one TURN URL (comma-separate several) + username + credential, or pasted JSON
 *  straight from Cloudflare's generate-ice-servers response ({"iceServers":[...]}). */
function parseTurnForm(form) {
  const raw = form.urls.trim();
  if (!raw) return [];
  if (raw.startsWith('{') || raw.startsWith('[')) {
    try {
      const j = JSON.parse(raw);
      const list = Array.isArray(j) ? j : j.iceServers || [];
      return list.filter((x) => x && x.urls && x.username);
    } catch { alert('That JSON could not be read.'); return loadTurnServers(); }
  }
  return [{ urls: raw.split(',').map((u) => u.trim()).filter(Boolean), username: form.username.trim(), credential: form.credential }];
}

const MODES = [
  ['kokoro', 'Natural voice (free)'],
  ['elevenlabs', 'ElevenLabs'],
  ['browser', 'Built-in voice'],
  ['off', 'Off'],
];

function closeSettings() { ui.settings = false; ui.turnForm = null; ui.annForm = null; ui.annStatus = ''; draw(); }

function announcerSection() {
  if (!ui.annForm) ui.annForm = { ...announcer.settings };
  const f = ui.annForm;
  const input = (label, k, type, ph, hint) => h('label.field', h('span', label),
    h('input', { type, placeholder: ph, value: f[k], autocomplete: 'off', spellcheck: false, oninput: (e) => { f[k] = e.target.value.trim(); } }),
    hint ? h('small.hint', hint) : null);
  return h('section.settings-section',
    h('h3', '🎙️ Announcer'),
    h('div.segmented', MODES.map(([id, label]) =>
      h(`button.btn${f.mode === id ? '.primary' : ''}`, { key: id, onclick: () => { f.mode = id; draw(); } }, label))),
    f.mode === 'elevenlabs' ? h('div.settings-fields',
      input('ElevenLabs API key', 'apiKey', 'password', 'sk_…', 'From elevenlabs.io → Developers → API keys. A key limited to Text to Speech is enough.'),
      input('Voice ID (optional)', 'voiceId', 'text', DEFAULT_VOICE, 'Copy any voice ID from your ElevenLabs Voices page. Blank uses "George".'),
      h('p.hint', 'The key is saved only in this browser and is sent only to ElevenLabs, never to phones. Lines are cached, so repeats cost no credits. If ElevenLabs fails, the built-in voice takes over.'))
      : null,
    f.mode === 'kokoro' ? h('div.settings-fields',
      h('label.field', h('span', 'Engine'),
        h('select', { onchange: (e) => { const [eng, dev] = e.target.value.split('-'); f.naturalEngine = eng; f.kokoroDevice = dev || 'cpu'; draw(); } },
          h('option', { value: 'piper', selected: f.naturalEngine !== 'kokoro' }, 'Piper: fast, keeps up on any laptop (about 60 MB)'),
          h('option', { value: 'kokoro-cpu', selected: f.naturalEngine === 'kokoro' && f.kokoroDevice !== 'gpu' }, 'Kokoro: richer, but needs a fast computer (about 90 MB)'),
          h('option', { value: 'kokoro-gpu', selected: f.naturalEngine === 'kokoro' && f.kokoroDevice === 'gpu' }, 'Kokoro on a graphics card (about 330 MB)'))),
      f.naturalEngine === 'kokoro'
        ? h('label.field', h('span', 'Voice'),
          h('select', { onchange: (e) => { f.kokoroVoice = e.target.value; } },
            KOKORO_VOICES.map(([id, label]) => h('option', { key: id, value: id, selected: (f.kokoroVoice || 'af_heart') === id }, label))))
        : h('label.field', h('span', 'Voice'),
          h('select', { onchange: (e) => { f.piperVoice = e.target.value; } },
            PIPER_VOICES.map(([id, label]) => h('option', { key: id, value: id, selected: (f.piperVoice || 'en_US-lessac-medium') === id }, label)))),
      h('p.hint', kokoroStatus()),
      h('p.hint', 'Open-source neural voices that run right here in this browser: free, no account or key. The voice downloads once and this browser keeps it. Upcoming questions are prepared ahead of time, and a line that would play late is skipped so the announcer stays in sync.'))
      : null,
    f.mode === 'browser' ? h('div.settings-fields',
      h('label.field', h('span', 'Voice'),
        h('select', { onchange: (e) => { f.browserVoice = e.target.value; } },
          announcer.browserVoices().map((v, i) => h('option', { key: v.name, value: v.name, selected: (f.browserVoice || announcer.browserVoices()[0]?.name) === v.name }, `${v.name}${i === 0 ? ' (best match)' : ''}`)))),
      h('p.hint', "Built-in voices come from this device and browser, and many sound robotic. Voices named Natural or Online (Edge), Google (Chrome), or Premium/Enhanced (Mac, Settings → Accessibility → Spoken Content) sound best. The Natural voice option sounds far better."))
      : null,
    h('label.check', h('input', { type: 'checkbox', checked: captionsOn, onchange: (e) => setCaptions(e.target.checked) }),
      h('span', 'Show captions on the TV (what the announcer says, also handy with the sound off)')),
    f.mode === 'kokoro' && announcer.lastError && announcer.kokoroReady ? h('p.hint', `⚠ The natural voice hit an error, so the built-in voice filled in: ${announcer.lastError}`) : null,
        f.mode === 'elevenlabs' && announcer.charsUsed ? h('p.hint', `ElevenLabs characters used this session: ${announcer.charsUsed}`) : null,
    ui.annStatus ? h('p.status-line', ui.annStatus)
      : f.mode === 'elevenlabs' && announcer.lastError ? h('p.status-line', `⚠ Last ElevenLabs error, so the built-in voice filled in: ${friendlyElevenError(announcer.lastError)}`) : null,
    h('div.modal-actions.left',
      h('button.btn', { onclick: async () => {
        announcer.configure(cleanAnn(f));
        ui.annStatus = 'Testing…';
        draw();
        const r = await announcer.test();
        ui.annStatus = r.ok ? (r.note ? `⏳ ${r.note}` : { elevenlabs: '✅ ElevenLabs voice works.', kokoro: '✅ Natural voice works.' }[r.via] || '✅ Built-in voice works.') : `⚠ ${friendlyElevenError(r.error)}`;
        draw();
      } }, '▶ Test voice')));
}

function cleanAnn(f) { return { mode: f.mode, apiKey: (f.apiKey || '').trim(), voiceId: (f.voiceId || '').trim() || DEFAULT_VOICE, browserVoice: f.browserVoice || '', kokoroVoice: f.kokoroVoice || 'af_heart', kokoroDevice: f.kokoroDevice === 'gpu' ? 'gpu' : 'cpu', naturalEngine: f.naturalEngine === 'kokoro' ? 'kokoro' : 'piper', piperVoice: f.piperVoice || 'en_US-lessac-medium' }; }

function kokoroStatus() {
  const k = announcer.kokoro;
  if (k.state === 'ready') {
    const engineName = `${k.engine === 'piper' ? 'Piper' : 'Kokoro'} on the ${k.device === 'gpu' ? 'graphics card' : `processor, ${k.threads > 1 ? `${k.threads} threads` : '1 thread'}`}`;
    const speed = k.speed ? ` Speed: ${k.speed.toFixed(1)}× real time${k.speed < 1.5 ? ' (slow: some lines will be skipped to stay in sync' + (k.engine === 'kokoro' ? '. Try the Piper engine.)' : ')') : ' (keeps up fine)'}.` : '';
    const noGpu = k.engine === 'kokoro' && announcer.settings.kokoroDevice === 'gpu' && k.device !== 'gpu' ? ' No usable graphics card was found, so it is using the processor.' : '';
    return `✅ Natural voice loaded (${engineName}).${noGpu}${speed}`;
  }
  if (k.state === 'loading') return k.pct > 0 && k.pct < 100 ? `⏳ Downloading the voice: ${k.pct}%` : '⏳ Loading the voice…';
  if (k.state === 'error') return `⚠ The natural voice could not load (${k.error}). The built-in voice is filling in.`;
  return 'The voice loads in the background when you save.';
}

function friendlyElevenError(msg = '') {
  if (/ 401/.test(msg)) return `ElevenLabs rejected the key (${msg}). Check it, and that it has Text to Speech access.`;
  if (/ 402| 429|quota/i.test(msg)) return `ElevenLabs says you're out of credits or rate limited (${msg}).`;
  if (/ 404|voice/i.test(msg)) return `ElevenLabs couldn't find that voice ID (${msg}).`;
  if (/Failed to fetch|NetworkError/i.test(msg)) return "Couldn't reach ElevenLabs. Check this screen's internet connection.";
  return msg || 'ElevenLabs failed.';
}

function settingsModal() {
  if (!ui.turnForm) {
    const current = loadTurnServers()[0] || {};
    ui.turnForm = { urls: [].concat(current.urls || []).join(', '), username: current.username || '', credential: current.credential || '' };
  }
  const form = ui.turnForm;
  const field = (label, k, type = 'text', ph = '') => h('label.field', h('span', label),
    h('input', { type, placeholder: ph, value: form[k], oninput: (e) => { form[k] = e.target.value; } }));
  return h('div.modal-backdrop', { onclick: (e) => { if (e.target === e.currentTarget) closeSettings(); } },
    h('div.modal.settings',
      h('h2', 'Settings'),
      announcerSection(),
      h('details.settings-section', { open: !!form.urls },
        h('summary', h('h3', '🌐 Connection (only for networks that block phones)')),
        h('p', 'Phones connect straight to this screen. Some networks (hotels, offices, guest Wi-Fi) block that. A TURN relay fixes it: only this screen needs the details, phones need nothing. See the README for a free Cloudflare TURN setup.'),
        field('TURN URL(s), or paste the JSON from Cloudflare', 'urls', 'text', 'turns:turn.cloudflare.com:443?transport=tcp'),
        field('Username', 'username'),
        field('Credential', 'credential', 'password'),
        h('p.hint', 'Reload this page to apply connection changes; players keep their seats.'),
        h('button.btn', { onclick: () => { saveTurnServers([]); ui.turnForm = null; draw(); } }, 'Clear relay')),
      h('div.modal-actions',
        h('button.btn', { onclick: closeSettings }, 'Cancel'),
        h('button.btn.primary', { onclick: () => {
          announcer.configure(cleanAnn(ui.annForm));
          announcer.lastError = null;
          saveTurnServers(parseTurnForm(form));
          closeSettings();
        } }, 'Save'))));
}

function variantModal() {
  const g = engine?.gameAvailability().find((x) => x.id === ui.variantFor);
  if (!g || engine.phase !== 'lobby') { ui.variantFor = null; return null; }
  const n = server.connected().length;
  const close = () => { ui.variantFor = null; draw(); };
  return h('div.modal-backdrop', { onclick: (e) => { if (e.target === e.currentTarget) close(); } },
    h('div.modal.variants',
      h('h2', `${g.icon} ${g.title}`),
      h('p.hint', 'Pick a mode'),
      h('div.variant-list', g.variants.map((v, i) => {
        const short = n < (v.minPlayers || 0);
        return h('button.variant-btn', { key: v.id, disabled: short, onclick: () => { ui.variantFor = null; const r = engine.startGame(g.id, v.id); if (!r.ok) alert(r.error); draw(); } },
          h('span.variant-label', v.label, i === 0 && !/^classic/i.test(v.label) ? h('span.variant-classic', ' · classic') : null),
          h('span.variant-desc', short ? `Needs ${v.minPlayers}+ players` : v.desc));
      })),
      h('div.modal-actions', h('button.btn', { onclick: close }, 'Cancel'))));
}

function kickModal() {
  const p = server?.players.get(ui.kickId);
  if (!p) { ui.kickId = null; return null; }
  return h('div.modal-backdrop', { onclick: (e) => { if (e.target === e.currentTarget) { ui.kickId = null; draw(); } } },
    h('div.modal.small', h('h2', `Remove ${p.name}?`), h('p', 'They can rejoin as a new player, with a score of zero.'),
      h('div.modal-actions',
        h('button.btn', { onclick: () => { ui.kickId = null; draw(); } }, 'Cancel'),
        h('button.btn.danger', { onclick: () => { server.kick(p.id); ui.kickId = null; draw(); } }, 'Remove'))));
}

function startScreen() {
  return h('div.start-screen',
    h('div.start-logo', '🎉'),
    h('h1', 'Game Night'),
    h('p', 'Party games on the big screen. Phones are the controllers.'),
    ui.screen === 'opening'
      ? h('div.start-status', h('div.spinner'), h('span', ui.status))
      : loadSession()
        ? h('div.start-actions',
          h('button.btn.primary.huge', { onclick: openRoom, autofocus: true }, `Resume room ${loadSession().room}`),
          h('button.btn', { onclick: () => { try { sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ } openRoom(); } }, 'Start a new room instead'),
          h('p.hint', 'Players keep their seats and scores when you resume.'))
        : h('button.btn.primary.huge', { onclick: openRoom, autofocus: true }, 'Start a room'),
    cfg.transport === 'local' ? h('p.hint', 'Same-browser mode: open the join page in other tabs of this browser.') : null);
}

function errorScreen() {
  const e = ui.error || {};
  const why = {
    SIGNALING_FAILED: "Couldn't reach the matchmaking server, so phones can't find this room. Check the internet connection and try again. If it keeps failing, the free PeerJS broker may be down; see the README for running your own.",
    UNSUPPORTED: 'This browser does not support WebRTC. Try a recent Chrome, Edge, Firefox or Safari.',
  }[e.code] || e.message || 'Something went wrong.';
  return h('div.start-screen', h('div.start-logo', '😵'), h('h1', 'Could not open a room'), h('p', why),
    h('button.btn.primary.huge', { onclick: openRoom }, 'Try again'));
}

function draw() {
  let content;
  if (ui.screen !== 'room') content = h('div.host.pre', ui.screen === 'error' ? errorScreen() : startScreen(), ui.settings ? settingsModal() : null);
  else {
    let stage;
    if (engine.phase === 'lobby') stage = lobbyStage();
    else if (engine.phase === 'results') stage = resultsStage();
    else stage = engine.hostView() || h('div', 'Loading…');
    content = h('div.host',
      topBar(),
      h('main.stage', { key: `stage-${engine.phase}` }, stage),
      engine.phase === 'lobby' ? houseRules() : playerStrip(),
      ui.settings ? settingsModal() : null,
      ui.kickId ? kickModal() : null,
      ui.variantFor ? variantModal() : null);
  }
  document.body.classList.toggle('in-lobby', ui.screen === 'room' && engine?.phase === 'lobby');
  render(app, h('div.letterbox', content));
  requestAnimationFrame(fitStage);
}

/** Shrinks a stage layout that is taller than the space it has, instead of clipping it. */
function fitStage() {
  for (const box of document.querySelectorAll('.game-body, .stage')) {
    const child = box.classList.contains('stage') ? box.querySelector(':scope > .results, :scope > .lobby') : box.firstElementChild;
    if (!child) continue;
    child.style.zoom = '';
    const over = child.scrollHeight / Math.max(1, box.clientHeight);
    if (over > 1.01) child.style.zoom = String(Math.max(0.6, 1 / over));
  }
}
window.addEventListener('resize', () => requestAnimationFrame(fitStage));
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (ui.settings) closeSettings();
  else if (ui.kickId) { ui.kickId = null; draw(); }
  else if (ui.variantFor) { ui.variantFor = null; draw(); }
});

window.addEventListener('beforeunload', saveSession);
draw();

// Keep the Settings panel's voice download progress live.
announcer.onStatus(() => { if (ui.settings) draw(); });
