/**
 * Fast Fingers: reflex rounds that put WebRTC latency to work.
 *  - draw: wait for DRAW! on the big screen, then tap. Early taps are false starts.
 *  - mash: tap as many times as possible in 5 seconds; live rocket race on the big screen.
 * Fair timing: a tap carries the phone's estimate of host time; the host clamps that claim to the
 * player's measured latency so nobody can "pre-date" a tap by more than their own round trip.
 */
import { h } from '../../core/vdom.js';
import { clamp, pick, randInt } from '../../core/util.js';
import { GameModule } from '../../engine/game-module.js';
import { avatar, leaderboard, phaseTitle, timer } from '../../ui/components.js';

const ROUNDS = [
  { kind: 'draw', fakes: false, mult: 1 },
  { kind: 'mash', mult: 1 },
  { kind: 'draw', fakes: true, mult: 1 },
  { kind: 'mash', mult: 1 },
  { kind: 'draw', fakes: true, mult: 2 },
];
const PLACE_POINTS = [1000, 700, 500, 350];
const TAKE_PART = 250;
const FALSE_START = -100;
const MASH_MS = 5000;
const MAX_TAPS_PER_SEC = 18;
const FAKE_WORDS = ['DRAWER!', 'DRUM!', 'DRAMA!', 'DREAM!', 'DRAIN!', 'DRAPE!'];
const CLAIM_SLACK_MS = 120;
/** Ties share a place: place = how many players did strictly better. */
const placePoints = (better) => PLACE_POINTS[better] ?? TAKE_PART;

export default class FastFingers extends GameModule {
  static meta = { id: 'fastfingers', title: 'Fast Fingers', tagline: 'Reflex taps and button-mash races', icon: '⚡', minPlayers: 1, maxPlayers: 10 };

  constructor(ctx) {
    super(ctx);
    this.r = -1;
    this.lastResults = null;
  }

  onStart() { this.nextRound(); }

  get round() { return ROUNDS[this.r]; }
  get tapId() { return `qd-${this.r}`; }

  nextRound() {
    this.r++;
    if (this.r >= ROUNDS.length) { this.ctx.end(); return; }
    this.taps = new Map();      // pid -> { ms } | { falseStart: true }
    this.counts = new Map();    // pid -> mash count
    this.fakeWord = null;
    this.goAt = null;
    this.results = null;
    const last = this.r === ROUNDS.length - 1;
    if (this.round.kind === 'draw') this.say(`${last ? 'Final round!' : `Round ${this.r + 1}.`} Quick Draw. Tap the moment you see draw${this.round.fakes ? ", and watch out for fakes" : ''}.`);
    else this.say(`${last ? 'Final round!' : `Round ${this.r + 1}.`} Button Mash! Get those thumbs ready.`);
    this.setPhase('intro', 3500, () => (this.round.kind === 'draw' ? this.startSteady() : this.startCountdown()));
  }

  /* ------------------------------------------------------------ draw */

  startSteady() {
    const wait = randInt(2500, 6000);
    this.setPhase('steady', 0);
    if (this.round.fakes) {
      const fakes = randInt(1, 2);
      for (let i = 0; i < fakes; i++) {
        const at = randInt(900, wait - 700);
        this.ctx.setTimeout(() => { this.fakeWord = pick(FAKE_WORDS); this.ctx.sfx('tick'); this.ctx.update(true); }, at);
        this.ctx.setTimeout(() => { this.fakeWord = null; }, at + 550);
      }
    }
    this.ctx.setTimeout(() => this.go(), wait);
  }

  go() {
    this.fakeWord = null;
    this.phase = 'go';
    this.goAt = this.ctx.now();
    this.ctx.sfx('go');
    this.ctx.update(true); // flush now: DRAW! must hit the screen this frame
    this.ctx.setTimeout(() => this.finishDraw(), 2500);
  }

  allTapped() { return this.ctx.activePlayers().every((p) => this.taps.has(p.id)); }

  tap(pid, a) {
    if (this.taps.has(pid)) return { ok: false, error: 'Already tapped' };
    if (this.phase === 'steady' || this.phase === 'intro') {
      this.taps.set(pid, { falseStart: true });
      this.ctx.sfx('false');
      if (this.allTapped()) this.ctx.setTimeout(() => this.phase === 'steady' && this.go(), 400);
      return { ok: true };
    }
    if (this.phase !== 'go') return { ok: false, error: 'Too late!' };
    const arrival = this.ctx.now();
    const rtt = this.ctx.rtt(pid) || 100;
    const claimed = Number.isFinite(a.t) ? a.t : arrival - rtt / 2;
    const t = clamp(claimed, arrival - rtt / 2 - CLAIM_SLACK_MS, arrival);
    const ms = Math.round(t - this.goAt);
    if (ms < 0) { this.taps.set(pid, { falseStart: true }); this.ctx.sfx('false'); }
    else this.taps.set(pid, { ms });
    if (this.allTapped()) this.ctx.setTimeout(() => this.phase === 'go' && this.finishDraw(), 300);
    return { ok: true };
  }

  finishDraw() {
    const ranked = [...this.taps].filter(([, v]) => !v.falseStart).sort((a, b) => a[1].ms - b[1].ms);
    const rows = [];
    ranked.forEach(([pid, v]) => rows.push({ pid, ms: v.ms, pts: placePoints(ranked.filter(([, o]) => o.ms < v.ms).length) * this.round.mult }));
    for (const [pid, v] of this.taps) if (v.falseStart) rows.push({ pid, falseStart: true, pts: FALSE_START });
    for (const p of this.ctx.activePlayers()) if (!this.taps.has(p.id)) rows.push({ pid: p.id, missed: true, pts: 0 });
    this.finish(rows);
  }

  /* ------------------------------------------------------------ mash */

  startCountdown() { this.setPhase('countdown', 3000, () => this.startMash()); this.ctx.sfx('tick'); }

  startMash() {
    this.mashStart = this.ctx.now();
    this.setPhase('mash', MASH_MS, () => this.finishMash());
    this.ctx.sfx('go');
    this.ctx.update(true);
  }

  mash(pid, a) {
    const now = this.ctx.now();
    const lateOk = this.phase === 'mashdone' && now - this.mashEnd < 400;
    if (this.phase !== 'mash' && !lateOk) return { ok: false };
    const n = Math.floor(Number(a.n));
    if (!Number.isFinite(n) || n < 0) return { ok: false };
    const elapsed = Math.min(now, this.mashStart + this.ctx.scale(MASH_MS) + 400) - this.mashStart;
    const cap = Math.floor((elapsed / 1000) * MAX_TAPS_PER_SEC) + 3;
    this.counts.set(pid, Math.max(this.counts.get(pid) || 0, Math.min(n, cap)));
    return { ok: true };
  }

  finishMash() {
    this.mashEnd = this.ctx.now();
    this.phase = 'mashdone';
    this.ctx.setTimeout(() => {
      const ranked = [...this.counts].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
      const rows = ranked.map(([pid, n]) => ({ pid, taps: n, pts: placePoints(ranked.filter(([, m]) => m > n).length) * this.round.mult }));
      for (const p of this.ctx.activePlayers()) if (!this.counts.get(p.id)) rows.push({ pid: p.id, missed: true, pts: 0 });
      this.finish(rows);
    }, 450);
  }

  /* --------------------------------------------------------- shared */

  finish(rows) {
    for (const r of rows) this.ctx.addPoints(r.pid, r.pts);
    this.results = rows;
    this.ctx.sfx('reveal');
    const winners = rows.filter((r) => !r.missed && !r.falseStart && r.pts > 0 && r.pts === Math.max(...rows.map((x) => x.pts)));
    const jumped = rows.filter((r) => r.falseStart);
    if (!winners.length) this.say(jumped.length ? 'Everybody jumped the gun!' : 'Nobody? Really?');
    else if (this.round.kind === 'draw') this.say(`Fastest hand in the room: ${this.names(winners.map((r) => r.pid))}, in ${winners[0].ms} milliseconds!${jumped.length ? ` And ${this.names(jumped.map((r) => r.pid))} jumped the gun.` : ''}`);
    else this.say(`${this.names(winners.map((r) => r.pid))} mashed ${winners[0].taps} times! Unstoppable.`);
    this.setPhase('result', 4500, () => this.nextRound());
  }

  onPlayerInput(pid, a) {
    if (a.id !== this.tapId) return { ok: false, error: 'Too late!' };
    if (this.round.kind === 'draw' && a.type === 'tap') return this.tap(pid, a);
    if (this.round.kind === 'mash' && a.type === 'mash') return this.mash(pid, a);
    return { ok: false };
  }

  onPlayerDrop() {
    if (this.phase === 'go' && this.ctx.activePlayers().length && this.allTapped()) this.finishDraw();
  }

  /* ---------------------------------------------------------- views */

  getControllerView(pid) {
    const label = `Round ${this.r + 1} of ${ROUNDS.length}${this.round.mult > 1 ? ' · double points' : ''}`;
    const base = { type: 'tap', id: this.tapId, mode: this.round.kind, title: label };
    switch (this.phase) {
      case 'intro':
        return { type: 'wait', emoji: this.round.kind === 'draw' ? '🤠' : '🚀', title: label,
          message: this.round.kind === 'draw' ? 'Watch the TV. Tap the moment it says DRAW!' : 'Get ready to mash the button!',
          sub: this.round.fakes ? 'Careful: fake-outs this round' : '', haptic: { id: `qd-i-${this.r}`, pattern: [30] } };
      case 'steady':
        return { ...base, state: this.taps.has(pid) ? 'false-start' : 'steady' };
      case 'go': {
        const t = this.taps.get(pid);
        return { ...base, state: t ? (t.falseStart ? 'false-start' : 'done') : 'go', result: t && !t.falseStart ? `${t.ms} ms` : '', haptic: { id: `qd-go-${this.r}`, pattern: [60] } };
      }
      case 'countdown':
        return { ...base, state: 'countdown', startsAt: this.deadline };
      case 'mash':
        return { ...base, state: 'mash', endsAt: this.deadline, haptic: { id: `qd-m-${this.r}`, pattern: [60] } };
      case 'mashdone':
        return { ...base, state: 'done' };
      case 'result': {
        const row = this.results.find((x) => x.pid === pid);
        const scored = this.results.filter((x) => !x.falseStart && !x.missed);
        const place = row && !row.falseStart && !row.missed ? scored.filter((x) => x.pts > row.pts).length : -1;
        let message = 'You sat this one out';
        if (row?.falseStart) message = 'False start!';
        else if (row?.ms != null) message = `${row.ms} ms reaction`;
        else if (row?.taps != null) message = `${row.taps} taps`;
        return { type: 'wait', emoji: place === 0 ? '🏆' : row?.falseStart ? '💥' : '⚡', title: place >= 0 ? `#${place + 1} · ${row.pts >= 0 ? '+' : ''}${row.pts}` : row?.falseStart ? `${row.pts}` : 'No points', message };
      }
      default:
        return { type: 'wait', title: 'Look at the big screen' };
    }
  }

  getHostView() {
    const players = this.ctx.activePlayers();
    const header = h('div.game-header', h('span.game-chip', `⚡ Fast Fingers · Round ${this.r + 1}/${ROUNDS.length}`),
      this.round.mult > 1 ? h('span.game-chip.hot', 'Double points') : null,
      this.phase === 'mash' ? timer(this.deadline) : null);
    let body;
    switch (this.phase) {
      case 'intro':
        body = this.round.kind === 'draw'
          ? phaseTitle('Quick Draw', this.round.fakes ? 'Tap only on DRAW! Fake words will try to fool you.' : 'Tap your phone the moment you see DRAW!')
          : phaseTitle('Button Mash', 'Tap as fast as you can for 5 seconds!');
        break;
      case 'steady':
      case 'go':
        body = h(`div.qd-standoff${this.phase === 'go' ? '.go' : ''}${this.fakeWord ? '.fake' : ''}`,
          h('div.qd-word', this.phase === 'go' ? 'DRAW!' : this.fakeWord || 'Steady…'),
          h('div.qd-lineup', players.map((p) => {
            const t = this.taps.get(p.id);
            return avatar(p, { size: 'md', badge: t ? (t.falseStart ? '💥' : '✓') : null, extraClass: t ? (t.falseStart ? 'busted' : 'done') : '' });
          })));
        break;
      case 'countdown':
        body = h('div.qd-countdown', timer(this.deadline, { big: true }));
        break;
      case 'mash':
      case 'mashdone': {
        const max = Math.max(20, ...this.counts.values());
        body = h('div.qd-race', players.map((p) => {
          const n = this.counts.get(p.id) || 0;
          return h('div.race-lane', { key: p.id, style: { '--c': p.color } },
            h('div.race-who', p.avatar),
            h('div.race-track', h('div.race-bar', { style: { width: `${(n / max) * 100}%` } }, h('span.race-rocket', '🚀'))),
            h('div.race-count', String(n)));
        }));
        break;
      }
      case 'result': {
        const rows = this.results.map((r) => ({ ...r, p: this.ctx.player(r.pid) })).filter((r) => r.p);
        body = h('div.qd-results',
          h('h2.section-title', this.round.kind === 'draw' ? 'Reaction times' : 'Tap totals'),
          h('ol.qd-result-list', rows.map((r, i) => h(`li${r.falseStart ? '.busted' : ''}`, { key: r.pid, style: { '--c': r.p.color, '--i': String(i) } },
            h('span.lb-face', r.p.avatar), h('span.lb-name', r.p.name),
            h('span.qd-metric', r.falseStart ? 'False start' : r.missed ? '—' : r.ms != null ? `${r.ms} ms` : `${r.taps} taps`),
            h('span.lb-delta', `${r.pts > 0 ? '+' : ''}${r.pts}`)))),
          h('div.mini-board', leaderboard(this.ctx.gameScores(), { max: 5 })));
        break;
      }
      default:
        body = null;
    }
    return h('div.game.fastfingers', { key: 'fastfingers' }, header, h('div.game-body', { key: `${this.r}-${this.phase === 'go' ? 'steady' : this.phase === 'mashdone' ? 'mash' : this.phase}` }, body));
  }
}
