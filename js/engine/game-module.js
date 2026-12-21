/**
 * GameModule interface. Every game is one folder under js/games/ exporting a default class
 * shaped like this, registered in js/games/index.js. Extending this base class is optional.
 *
 *   static meta = { id, title, tagline, icon, minPlayers, maxPlayers }
 *   constructor(ctx)                  ctx = engine API (see engine.js makeCtx)
 *   onStart()                         start the first phase; roster = ctx.activePlayers()
 *   onPlayerInput(playerId, action)   return { ok: true } or { ok: false, error: 'shown on the phone' }
 *   getHostView()                     vnode (h()) for the 16:9 stage
 *   getControllerView(playerId)       JSON view descriptor rendered by a phone widget
 *   onPlayerJoin(id) / onPlayerDrop(id) / onPlayerRejoin(id)   optional
 *   dispose()                         optional; ctx timers are cleared by the engine
 *
 * View descriptor widget types: wait | text | choices | draw | tap | results (see controller/widgets.js).
 * Common descriptor fields: title, deadline (host time ms), haptic {id, pattern}.
 */
export class GameModule {
  static meta = { id: 'base', title: 'Base', tagline: '', icon: '🎲', minPlayers: 1, maxPlayers: 10 };
  constructor(ctx) { this.ctx = ctx; }
  onStart() {}
  onPlayerInput() { return { ok: false, error: 'Not now' }; }
  getHostView() { return null; }
  getControllerView() { return { type: 'wait', title: 'Look at the screen' }; }
  onPlayerJoin() {}
  onPlayerDrop() {}
  onPlayerRejoin() {}
  dispose() {}

  /** Length of a phase where players type, draw, pick or vote, after the Host's answer-time setting. */
  answerMs(ms) { return this.ctx.answerTime ? this.ctx.answerTime(ms) : ms; }

  /** Announcer line (spoken on the TV). Safe to call anywhere; queued and skipped if stale. */
  say(text) { this.ctx.announce?.(text); }

  /** Announcer lines this game will say later (questions, fixed phrases). Generated ahead so they play on time. */
  prefetch(texts) { this.ctx.prefetch?.(texts); }

  /** Display names for player ids, joined for speech: "Ana, Ben and Cy". */
  names(ids) {
    const n = ids.map((id) => this.ctx.player(id)?.name).filter(Boolean);
    return n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`;
  }

  /** Helper used by all three games: switch phase, set the deadline, arm the timer. */
  setPhase(name, ms, next) {
    this.ctx.clearTimers();
    this.phase = name;
    this.phaseId = (this.phaseId || 0) + 1;
    this.deadline = ms ? this.ctx.now() + this.ctx.scale(ms) : null;
    if (ms && next) this.ctx.setTimeout(next, ms);
    this.ctx.update();
  }
}
