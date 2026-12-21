/**
 * GameModule interface. Every game is one folder under js/games/ exporting a default class
 * shaped like this, registered in js/games/index.js. Extending this base class is optional.
 *
 *   static meta = { id, category, title, tagline, icon, minPlayers, maxPlayers }   (category: see games/categories.js)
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
const pick = (a) => a[Math.floor(Math.random() * a.length)];

/** Phases at least this long get live narration (time warnings, "waiting on", "everyone's in"). */
export const NARRATE_MIN_MS = 20000;
export const ALL_IN_LINES = ["Everyone's in!", "That's everybody!", 'All in. Nice!', 'Everybody locked in!'];
export const NARRATION_LINES = ['Ten seconds left!', 'Ten seconds!', 'Thirty seconds to go.', ...ALL_IN_LINES];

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

  /**
   * Ids of the players the current phase is still waiting on, or null when nobody has to act
   * (intro, reveal, scores). Games override this; it drives the announcer's live narration.
   */
  pending() { return null; }

  /** Live narration after each accepted input: "Just waiting on Ben!", then "Everyone's in!". */
  narrateProgress() {
    if (!this._narrate || this._narrate.id !== this.phaseId) return;
    const n = this._narrate;
    const left = this.pending();
    if (!left) return;
    const now = this.ctx.now();
    const msLeft = this.deadline ? this.deadline - now : Infinity;
    // Cooldowns keep it to the odd line: a busy room hears one call-out every few seconds at most.
    const quiet = (ms) => now - (this._lastCall || -Infinity) > this.ctx.scale(ms);
    if (!left.length) {
      if (!n.allIn && n.roster >= 3 && msLeft > this.ctx.scale(4000) && quiet(4000) && now - (this._lastAllIn || -Infinity) > this.ctx.scale(20000)) {
        n.allIn = true; this._lastCall = this._lastAllIn = now; this.say(pick(ALL_IN_LINES));
      }
      return;
    }
    const elapsed = now - n.start;
    if (left.length === 1 && !n.waiting && n.roster >= 3 && elapsed > this.ctx.scale(6000) && msLeft > this.ctx.scale(12000) && quiet(15000)) {
      n.waiting = true;
      const name = this.ctx.player(left[0])?.name;
      if (name) { this._lastCall = now; this.say(pick([`Just waiting on ${name}!`, `Everyone's in except ${name}.`, `No pressure, ${name}!`])); }
    }
  }

  /** Spoken standings after a round: who took the lead, or who is still out in front. */
  recap() {
    if (this.isFinal ? this.isFinal() : this.mult > 1) return; // the winner line follows the final round
    const teams = this.ctx.teams?.();
    if (teams) { this.teamRecap(teams); return; }
    const s = (this.ctx.gameScores?.() || []).filter((x) => x.score > 0);
    if (!s.length) return;
    const top = s.filter((x) => x.score === s[0].score);
    const key = top.map((x) => x.id).sort().join('|');
    const changed = key !== this._leaderKey;
    this._leaderKey = key;
    const names = this.names(top.map((x) => x.id));
    if (top.length > 1) {
      const way = ['', '', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][top.length] || 'big';
      if (changed) this.say(top.length === 2 ? `${names} are tied for the lead!` : `It's a ${way}-way tie at the top!`);
      return;
    }
    if (changed) this.say(pick([`${names} takes the lead!`, `${names} jumps into first place!`, `New leader: ${names}!`]));
    else if (s[1] && s[0].score - s[1].score <= 300) this.say(`${names} is still on top, but ${this.names([s[1].id])} is right behind!`);
    else if (Math.random() < 0.5) this.say(pick([`${names} is still out in front.`, `${names} holds on to first place.`]));
  }

  /** Team play: which team is ahead, and by how much. */
  teamRecap([a, b]) {
    if (!a.score && !b.score) return;
    const key = a.score === b.score ? 'tie' : String(a.id);
    const changed = key !== this._teamKey;
    this._teamKey = key;
    const n = (x) => x.toLocaleString('en-US');
    if (a.score === b.score) { if (changed) this.say(`The teams are tied at ${n(a.score)}!`); return; }
    const gap = a.score - b.score;
    if (changed) this.say(pick([`The ${a.name} take the lead, ${n(a.score)} to ${n(b.score)}!`, `${a.name} pull ahead by ${n(gap)}!`]));
    else if (gap <= 500) this.say(`${a.name} still lead, but only by ${n(gap)}. Come on, ${b.short}!`);
    else if (Math.random() < 0.6) this.say(pick([`${a.name} lead by ${n(gap)}.`, `${a.name} are out in front, ${n(a.score)} to ${n(b.score)}.`]));
  }

  /** Helper used by every game: switch phase, set the deadline, arm the timer. */
  setPhase(name, ms, next) {
    this.ctx.clearTimers();
    this.phase = name;
    this.phaseId = (this.phaseId || 0) + 1;
    this.deadline = ms ? this.ctx.now() + this.ctx.scale(ms) : null;
    if (ms && next) this.ctx.setTimeout(next, ms);
    this._narrate = null;
    if (ms >= NARRATE_MIN_MS && next) {
      // Checked when the phase starts: games fill in their per-round state before calling setPhase.
      const id = this.phaseId;
      this._narrate = { id, start: this.ctx.now(), roster: this.ctx.activePlayers().length, allIn: false, waiting: false };
      const warn = (at, line) => this.ctx.setTimeout(() => {
        if (this.phaseId !== id) return;
        const left = this.pending();
        if (!left?.length) return;
        const solo = left.length === 1 && this._narrate.roster >= 3 ? this.ctx.player(left[0])?.name : null;
        this._lastCall = this.ctx.now();
        this.say(solo ? `${line} Come on, ${solo}!` : line);
      }, at);
      if (ms >= 60000) warn(ms - 30000, 'Thirty seconds to go.');
      warn(ms - 10000, pick(['Ten seconds left!', 'Ten seconds!']));
    }
    if (name === 'scores') this.recap();
    this.ctx.update();
  }
}
