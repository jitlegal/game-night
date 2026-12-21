/**
 * GameEngine: the shell around games. Owns lobby -> game -> results, the VIP, session scores,
 * and the render/sync loop. Games talk to it only through the ctx object.
 */
import { MSG } from '../net/protocol.js';
import { hostNow } from '../core/util.js';

const FLUSH_MS = 33;

const JOIN_LINES = [
  (n) => `${n} is in the house!`,
  (n) => `Welcome, ${n}!`,
  (n) => `Look who just showed up. It's ${n}!`,
  (n) => `${n} has entered the game.`,
  (n) => `Make some noise for ${n}!`,
];
const pick = (a) => a[Math.floor(Math.random() * a.length)];
/** "A", "A and B", "A, B and C" */
export function listNames(names) {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** Auto-host timing (ms, scaled by timeScale): wait in the lobby, countdown before a game, linger on results. */
export const AUTO = { lobbyIdle: 15000, countdown: 12000, results: 15000 };

export class GameEngine {
  constructor({ server, games, sfx = () => {}, announce = () => {}, prefetch = () => {}, onRender = () => {}, onChange = () => {}, timeScale = 1, now = hostNow }) {
    this.server = server;
    this.games = games;
    this.sfxFn = sfx;
    this.announceFn = announce;
    this.prefetchFn = prefetch;
    this.answerScale = 1; // multiplies answer/draw/vote timers only (Host lobby setting)
    this.onRender = onRender;
    this.onChange = onChange;
    this.timeScale = timeScale;
    this.now = now;
    this.phase = 'lobby';
    this.mod = null;
    this.meta = null;
    this.gameScores = new Map();
    this.results = null;
    this._timers = new Set();
    this._flushTimer = null;
    // Auto-host: the announcer picks and starts the next game; the VIP (or the TV) can override.
    this.autopilot = false;
    this.auto = null;          // { gameId, variantId, at } while a countdown runs
    this.autoPaused = false;   // someone cancelled the countdown: wait until a game is played
    this._autoTimer = null;
    this.playCounts = new Map();
    this._lastFlush = 0;

    server.onAction = (pid, action) => this.handleAction(pid, action);
    server.on('player-join', (p) => { this.sfxFn('join'); if (this.phase === 'lobby') { this.announce(pick(JOIN_LINES)(p.name)); if (!this.auto) this.armAuto(); } this._safe(() => this.mod?.onPlayerJoin?.(p.id)); this.onChange(); this.invalidate(); });
    server.on('player-rejoin', (p) => { this.sfxFn('join'); this._safe(() => this.mod?.onPlayerRejoin?.(p.id)); this.invalidate(); });
    server.on('player-drop', (p) => { this.sfxFn('drop'); this._safe(() => this.mod?.onPlayerDrop?.(p.id)); this.invalidate(); });
    server.on('player-leave', (p) => { this._safe(() => this.mod?.onPlayerDrop?.(p.id)); this.onChange(); this.invalidate(); });
    server.on('resync', () => this.invalidate());
  }

  _safe(fn) { try { return fn(); } catch (err) { console.error('[engine] game module error', err); return undefined; } }

  sfx(name) { this.sfxFn(name); }

  announce(text) { try { this.announceFn(text); } catch { /* never let speech break the game */ } }
  /** Lets the announcer prepare lines it will need soon (e.g. upcoming questions), so they play on time. */
  prefetch(texts) { try { this.prefetchFn(texts); } catch { /* ignore */ } }

  vipId() { return this.server.connected()[0]?.id || null; }

  /* ---------------------------------------------------------- auto-host */

  setAutopilot(on) {
    this.autopilot = !!on;
    this.autoPaused = false;
    if (on) this.armAuto(); else this.cancelAuto();
    this.invalidate();
  }

  _clearAutoTimer() { if (this._autoTimer) clearTimeout(this._autoTimer); this._autoTimer = null; }

  /** In the lobby: after a quiet spell, pick the next game and start a countdown. */
  armAuto(delay = AUTO.lobbyIdle) {
    if (!this.autopilot || this.autoPaused || this.phase !== 'lobby' || this.auto) return;
    this._clearAutoTimer();
    this._autoTimer = setTimeout(() => this._autoPick(), delay * this.timeScale);
  }

  /** The least-played game that fits the room (never the one just played), in a random mode. */
  nextGamePick() {
    const ok = this.gameAvailability().filter((g) => g.ok);
    if (!ok.length) return null;
    const last = this.lastGameId;
    const pool = ok.length > 1 ? ok.filter((g) => g.id !== last) : ok;
    const least = Math.min(...pool.map((g) => this.playCounts.get(g.id) || 0));
    const g = pick(pool.filter((x) => (this.playCounts.get(x.id) || 0) === least));
    const n = this.server.connected().length;
    const modes = (g.variants || []).filter((v) => n >= (v.minPlayers || 0));
    const v = modes.length ? (Math.random() < 0.5 ? modes[0] : pick(modes)) : null;
    return { gameId: g.id, variantId: v?.id, title: g.title, mode: v && v !== g.variants[0] ? v.label : '' };
  }

  _autoPick() {
    this._autoTimer = null;
    if (!this.autopilot || this.autoPaused || this.phase !== 'lobby') return;
    const next = this.nextGamePick();
    if (!next) { this.armAuto(); return; } // not enough players yet: look again later
    this.auto = { ...next, at: this.now() + AUTO.countdown * this.timeScale };
    this.announce(`Next up: ${next.title}${next.mode ? `, ${next.mode} mode` : ''}! Starting in ${Math.round(AUTO.countdown / 1000)} seconds. VIP, you can pick something else on your phone.`);
    this._autoTimer = setTimeout(() => this.autoStartNow(), AUTO.countdown * this.timeScale);
    this.invalidate();
  }

  /** Start the counted-down game right away (TV button, VIP "Start now", or the timer). */
  autoStartNow() {
    const a = this.auto;
    this._clearAutoTimer();
    this.auto = null;
    if (!a || this.phase !== 'lobby') return { ok: false, error: 'Nothing is queued' };
    const r = this.startGame(a.gameId, a.variantId);
    if (!r.ok) this.armAuto(2000); // the room changed; pick again shortly
    return r;
  }

  /** Stop the countdown. The auto-host waits until the next game is played (or it's switched back on). */
  cancelAuto({ pause = true } = {}) {
    this._clearAutoTimer();
    const had = !!this.auto;
    this.auto = null;
    if (pause && this.autopilot) this.autoPaused = true;
    if (had) this.invalidate();
  }

  /** Shuffle to a different game during the countdown. */
  autoReroll() {
    if (!this.auto) return;
    const prev = this.auto.gameId;
    this._clearAutoTimer();
    this.auto = null;
    const saved = this.lastGameId;
    this.lastGameId = prev; // so the pick avoids the one just offered
    this._autoPick();
    this.lastGameId = saved;
  }

  /* ---------------------------------------------------------- loop */

  invalidate() {
    if (this._flushTimer) return;
    const wait = Math.max(0, FLUSH_MS - (this.now() - this._lastFlush));
    this._flushTimer = setTimeout(() => this.flush(), wait);
  }

  flush() {
    clearTimeout(this._flushTimer);
    this._flushTimer = null;
    this._lastFlush = this.now();
    const vip = this.vipId();
    this.server.sendLobby({ vip, phase: this.phase, game: this.meta?.id || null });
    for (const p of this.server.connected()) this.server.sendView(p.id, this.controllerView(p.id, vip));
    this._safe(() => this.onRender());
  }

  controllerView(pid, vip = this.vipId()) {
    let body;
    if (this.phase === 'game' && this.mod) body = this._safe(() => this.mod.getControllerView(pid));
    else if (this.phase === 'results') body = this.resultsView(pid, vip);
    else body = this.lobbyView(pid, vip);
    if (!body) body = { type: 'wait', title: 'Look at the big screen' };
    const p = this.server.players.get(pid);
    return { ...body, me: { score: p?.score || 0, gameScore: this.phase === 'game' ? this.gameScores.get(pid) || 0 : 0 }, vip: pid === vip, game: this.meta?.id || null };
  }

  hostView() { return this.phase === 'game' && this.mod ? this._safe(() => this.mod.getHostView()) : null; }

  /* --------------------------------------------------------- shell */

  gameAvailability() {
    const n = this.server.connected().length;
    return this.games.map((G) => ({
      ...G.meta,
      ok: n >= G.meta.minPlayers && n <= G.meta.maxPlayers,
      note: n < G.meta.minPlayers ? `Needs ${G.meta.minPlayers}+ players` : n > G.meta.maxPlayers ? `Max ${G.meta.maxPlayers} players` : '',
    }));
  }

  lobbyView(pid, vip) {
    if (pid !== vip) {
      const vipName = this.server.players.get(vip)?.name || 'the VIP';
      if (this.auto) return { type: 'wait', key: 'lobby-auto', emoji: '🎙️', title: `Next up: ${this.auto.title}`, message: this.auto.mode ? `${this.auto.mode} mode` : 'Get ready!', deadline: this.auto.at };
      return { type: 'wait', key: 'lobby', emoji: '🎉', title: "You're in!", message: this.autopilot && !this.autoPaused ? 'The announcer will pick a game soon…' : `Waiting for ${vipName} to pick a game…` };
    }
    if (this.auto && !this.vipPick) {
      return {
        type: 'choices', id: `shell:pick:${this.gamesPlayed || 0}:auto`, title: "You're the VIP 👑", prompt: `Next up: ${this.auto.title}${this.auto.mode ? ` (${this.auto.mode})` : ''}`, deadline: this.auto.at,
        options: [{ id: 'auto:start', label: '▶ Start now' }, { id: 'auto:reroll', label: '🎲 Pick a different game for me' }, { id: 'auto:choose', label: '📋 Let me choose' }],
      };
    }
    const G = this.vipPick && this.games.find((g) => g.meta.id === this.vipPick);
    if (G) {
      const n = this.server.connected().length;
      return {
        type: 'choices', id: `shell:pick:${this.gamesPlayed || 0}:${G.meta.id}`, title: `${G.meta.icon} ${G.meta.title}`, prompt: 'Pick a mode',
        options: [...G.meta.variants.map((v) => ({ id: `${G.meta.id}:${v.id}`, label: v.label, sub: v.desc, disabled: n < (v.minPlayers || 0), note: n < (v.minPlayers || 0) ? `Needs ${v.minPlayers}+ players` : '' })),
          { id: 'back', label: '← Back to games' }],
      };
    }
    return {
      type: 'choices', id: `shell:pick:${this.gamesPlayed || 0}`, title: "You're the VIP 👑", prompt: 'Pick a game to start',
      options: this.gameAvailability().map((g) => ({ id: g.id, label: `${g.icon} ${g.title}`, sub: g.tagline, disabled: !g.ok, note: g.note })),
    };
  }

  resultsView(pid, vip) {
    const r = this.results;
    const standings = r?.standings || [];
    const idx = standings.findIndex((s) => s.id === pid);
    const view = {
      type: 'results', title: `${r?.title || 'Game'} is over!`,
      rank: idx >= 0 ? idx + 1 : null, total: standings.length,
      score: idx >= 0 ? standings[idx].score : 0,
      top: standings.slice(0, 3).map((s) => ({ name: s.name, avatar: s.avatar, score: s.score })),
    };
    if (pid === vip) view.actions = { id: 'shell:after', options: [{ id: 'again', label: '🔁 Play again' }, { id: 'lobby', label: this.autopilot ? '⏭ Next game' : '🏠 Back to lobby' }] };
    else view.message = this.autopilot ? 'The next game is coming up…' : 'Waiting for the VIP…';
    return view;
  }

  handleAction(pid, a) {
    if (typeof a.id === 'string' && a.id.startsWith('shell:')) {
      if (pid !== this.vipId()) return { ok: false, error: 'Only the VIP can do that' };
      if (String(a.id).startsWith('shell:pick') && this.phase === 'lobby') {
        const choice = String(a.choice);
        if (choice === 'auto:start') return this.autoStartNow();
        if (choice === 'auto:reroll') { this.autoReroll(); return { ok: true }; }
        if (choice === 'auto:choose') { this.cancelAuto(); return { ok: true }; }
        if (this.auto) this.cancelAuto(); // the VIP is choosing: the auto-host steps back
        if (choice === 'back') { this.vipPick = null; this.invalidate(); return { ok: true }; }
        const [gid, vid] = choice.split(':');
        const G = this.games.find((g) => g.meta.id === gid);
        if (G?.meta.variants?.length > 1 && !vid) {
          const avail = this.gameAvailability().find((g) => g.id === gid);
          if (!avail.ok) return { ok: false, error: avail.note };
          this.vipPick = gid; this.invalidate(); return { ok: true };
        }
        return this.startGame(gid, vid);
      }
      if (a.id === 'shell:after' && this.phase === 'results') {
        if (a.choice === 'again') return this.startGame(this.results.gameId, this.results.variant);
        this.toLobby();
        return { ok: true };
      }
      return { ok: false, error: 'Not now' };
    }
    if (this.phase !== 'game' || !this.mod) return { ok: false, error: 'Not now' };
    const res = this._safe(() => this.mod.onPlayerInput(pid, a)) || { ok: false, error: 'Host error' };
    if (res.ok) this._safe(() => this.mod.narrateProgress?.());
    this.invalidate();
    return res;
  }

  /** What the announcer says when a game starts. */
  introLine(G, variant = null) {
    const variants = G.meta.variants || [];
    const isDefault = !variant || variant === variants[0];
    const blurb = isDefault ? G.meta.tagline : `${variant.label} mode. ${variant.desc || ''}`;
    return `Let's play ${G.meta.title}! ${blurb ? `${blurb.replace(/[.!?]*$/, '')}.` : ''}`.trim();
  }

  /** Intro lines (every mode) for one game, or all games: prepared while the host picks a mode. */
  introLines(id) { return this.games.filter((G) => !id || G.meta.id === id).flatMap((G) => [this.introLine(G), ...(G.meta.variants || []).slice(1).map((v) => this.introLine(G, v))]); }

  /** Starts a game. `variantId` picks one of meta.variants (the first is the default). */
  startGame(id, variantId) {
    const G = this.games.find((g) => g.meta.id === id);
    if (!G) return { ok: false, error: 'Unknown game' };
    const avail = this.gameAvailability().find((g) => g.id === id);
    if (!avail.ok) return { ok: false, error: avail.note };
    const variants = G.meta.variants || [];
    const variant = variants.find((v) => v.id === variantId) || variants[0] || null;
    if (variant?.minPlayers && this.server.connected().length < variant.minPlayers) return { ok: false, error: `${variant.label} needs ${variant.minPlayers}+ players` };
    this.vipPick = null;
    this._clearAutoTimer();
    this.auto = null;
    this.autoPaused = false;
    this.lastGameId = id;
    this.playCounts.set(id, (this.playCounts.get(id) || 0) + 1);
    this.variant = variant;
    this._disposeModule();
    this.gameScores = new Map();
    this.results = null;
    this.meta = G.meta;
    this.gamesPlayed = (this.gamesPlayed || 0) + 1;
    this.phase = 'game';
    this.mod = new G(this.makeCtx());
    this.sfx('start');
    this.announce(this.introLine(G, variant));
    // Live narration names players ("Come on, Ana!"); queued before the game's own lines, so those come first.
    this.prefetch(this.server.connected().flatMap((p) => [`Come on, ${p.name}!`, `Just waiting on ${p.name}!`, `${p.name} takes the lead!`]));
    this._safe(() => this.mod.onStart());
    this.invalidate();
    return { ok: true };
  }

  endGame() {
    if (this.phase !== 'game') return;
    const standings = this.standings();
    for (const s of standings) {
      const p = this.server.players.get(s.id);
      if (p) p.score += s.score;
    }
    this.results = { gameId: this.meta.id, variant: this.variant?.id, title: this.meta.title, standings };
    this._disposeModule();
    this.phase = 'results';
    this.sfx('win');
    const top = standings.filter((x) => x.score === standings[0]?.score && x.score > 0);
    if (top.length === 1) this.announce(`And the winner of ${this.meta.title} is... ${top[0].name}! Take a bow.`);
    else if (top.length > 1) this.announce(`It's a tie! ${listNames(top.map((x) => x.name))} share the crown.`);
    if (this.autopilot) { // linger on the podium, then head back to the lobby, where the next pick starts
      this._clearAutoTimer();
      this._autoTimer = setTimeout(() => { this._autoTimer = null; if (this.phase === 'results' && this.autopilot) { this.toLobby(); this.armAuto(3000); } }, AUTO.results * this.timeScale);
    }
    this.onChange();
    this.invalidate();
  }

  /** Quit without awarding points. */
  toLobby() {
    this._clearAutoTimer();
    this.auto = null;
    this._disposeModule();
    this.phase = 'lobby';
    this.meta = null;
    this.results = null;
    this.vipPick = null;
    this.gameScores = new Map();
    this.armAuto();
    this.invalidate();
  }

  standings() {
    return this.server.list()
      .filter((p) => p.connected || this.gameScores.has(p.id))
      .map((p) => ({ id: p.id, name: p.name, avatar: p.avatar, color: p.color, score: this.gameScores.get(p.id) || 0 }))
      .sort((a, b) => b.score - a.score);
  }

  _clearTimers() { for (const t of this._timers) clearTimeout(t); this._timers.clear(); }

  _disposeModule() {
    this._clearTimers();
    if (this.mod) this._safe(() => this.mod.dispose?.());
    this.mod = null;
  }

  /* ---------------------------------------------------------- ctx */

  makeCtx() {
    const engine = this;
    const server = this.server;
    let alive = true;
    const pub = (p) => (p ? { id: p.id, name: p.name, avatar: p.avatar, color: p.color, connected: p.connected } : null);
    const ctx = {
      variant: this.variant?.id || 'classic',
      variantLabel: this.variant && this.variant !== this.games.find((g) => g.meta === this.meta)?.meta.variants?.[0] ? this.variant.label : '',
      players: () => server.list().map(pub),
      activePlayers: () => server.connected().map(pub),
      player: (id) => pub(server.players.get(id)),
      isConnected: (id) => !!server.players.get(id)?.connected,
      rtt: (id) => server.players.get(id)?.rtt || 0,
      addPoints: (id, n) => { if (server.players.has(id)) engine.gameScores.set(id, (engine.gameScores.get(id) || 0) + n); },
      gameScore: (id) => engine.gameScores.get(id) || 0,
      gameScores: () => engine.standings(),
      now: () => engine.now(),
      scale: (ms) => ms * engine.timeScale,
      setTimeout: (fn, ms) => {
        const t = setTimeout(() => {
          engine._timers.delete(t);
          if (!alive || engine.mod?.ctx !== ctx) return;
          engine._safe(fn);
          engine.invalidate();
        }, ms * engine.timeScale);
        engine._timers.add(t);
        return t;
      },
      clearTimeout: (t) => { clearTimeout(t); engine._timers.delete(t); },
      clearTimers: () => engine._clearTimers(),
      update: (urgent) => (urgent ? engine.flush() : engine.invalidate()),
      sfx: (name) => engine.sfx(name),
      answerTime: (ms) => Math.round(ms * engine.answerScale),
      announce: (text) => { if (alive) engine.announce(text); },
      prefetch: (texts) => { if (alive) engine.prefetch(texts); },
      end: () => { alive = false; engine.endGame(); },
    };
    return ctx;
  }
}

export { MSG };
