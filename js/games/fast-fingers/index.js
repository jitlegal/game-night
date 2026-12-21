/**
 * Fast Fingers: reflex rounds that put WebRTC latency to work.
 *  - draw: wait for DRAW! on the big screen, then tap. Early taps are false starts.
 *  - mash: tap as many times as possible in 5 seconds; live rocket race on the big screen.
 *  - math: a sum flashes on the TV; fastest correct answer on the phone wins. Wrong answers lose points.
 *  - clock: a stopwatch starts, then vanishes after 3 s. Tap when you think it reads 10.00.
 *  - odd: four tiles of emoji; one tile hides a single different emoji. Fastest correct pick wins.
 * Fair timing: a tap carries the phone's estimate of host time; the host clamps that claim to the
 * player's measured latency so nobody can "pre-date" a tap by more than their own round trip.
 */
import { h } from '../../core/vdom.js';
import { clamp, pick, randInt, shuffle } from '../../core/util.js';
import { GameModule } from '../../engine/game-module.js';
import { avatar, leaderboard, phaseTitle, timer } from '../../ui/components.js';

/** Round lists per mode. The last round of each is worth double. */
const MODES = {
  classic: [
    { kind: 'draw', fakes: true, mult: 1 },
    { kind: 'mash', mult: 1 },
    { kind: 'math', mult: 1 },
    { kind: 'clock', mult: 1 },
    { kind: 'odd', mult: 2 },
  ],
  brains: [
    { kind: 'math', mult: 1 }, { kind: 'odd', mult: 1 }, { kind: 'math', mult: 1 },
    { kind: 'odd', mult: 1 }, { kind: 'math', mult: 1 }, { kind: 'odd', mult: 2 },
  ],
  reflex: [
    { kind: 'draw', fakes: false, mult: 1 }, { kind: 'clock', mult: 1 }, { kind: 'draw', fakes: true, mult: 1 },
    { kind: 'mash', mult: 1 }, { kind: 'clock', mult: 1 }, { kind: 'draw', fakes: true, mult: 2 },
  ],
};
/** Intro screen copy for each kind of round. */
const KINDS = {
  draw: { name: 'Quick Draw', how: 'Tap your phone the moment you see DRAW! Fake words will try to fool you.', phone: 'Watch the TV. Tap the moment it says DRAW!', emoji: '🤠', metric: 'Reaction times' },
  mash: { name: 'Button Mash', how: 'Tap as fast as you can for 5 seconds!', phone: 'Get ready to mash the button!', emoji: '🚀', metric: 'Tap totals' },
  math: { name: 'Quick Math', how: 'Solve the sum on the TV, then tap the answer on your phone. Fastest right answer wins. Wrong answers cost points!', phone: 'Answer the sum on the TV. Fast, but right!', emoji: '🧮', metric: 'Fastest right answers' },
  clock: { name: 'Stop the Clock', how: 'A stopwatch starts, then disappears after 3 seconds. Tap when you think it hits exactly 10.00!', phone: 'Count in your head. Tap at 10.00 seconds!', emoji: '⏱️', metric: 'Closest to 10.00' },
  odd: { name: 'Odd One Out', how: 'One tile has a single emoji that is different. Tap its color on your phone. Fastest right answer wins!', phone: 'Find the tile with the odd emoji!', emoji: '🔍', metric: 'Fastest right answers' },
};
const PICK_MS = 9000;
const CLOCK_TARGET_MS = 10000;
const CLOCK_VISIBLE_MS = 3000;
const CLOCK_MAX_MS = 16000;
const TILES = [
  { id: 'red', label: 'Red', color: '#ff4d6d', shape: '●' },
  { id: 'blue', label: 'Blue', color: '#4d8dff', shape: '▲' },
  { id: 'green', label: 'Green', color: '#2ec27e', shape: '■' },
  { id: 'yellow', label: 'Yellow', color: '#ffd60a', shape: '◆' },
];
/** Look-alike emoji pairs for Odd One Out: [common, odd]. */
const ODD_PAIRS = [['😀', '😃'], ['🐶', '🐕'], ['🍎', '🍅'], ['⭐', '🌟'], ['🐟', '🐠'], ['🌲', '🌳'], ['🚗', '🚙'], ['😺', '😸'], ['🌕', '🌝'], ['🍊', '🍑'], ['🐢', '🦎'], ['☁️', '🌥️'], ['🍪', '🍩'], ['🙂', '🙃'],
  ['😁', '😄'], ['😐', '😑'], ['🙈', '🙊'], ['🐭', '🐹'], ['🐻', '🐨'], ['🐸', '🐢'], ['🐝', '🪲'], ['🦋', '🐞'], ['🍋', '🍌'], ['🍇', '🫐'], ['🍓', '🍒'], ['🥕', '🌶️'],
  ['🧁', '🍰'], ['🍔', '🍞'], ['🌮', '🌯'], ['⚽', '🏐'], ['🏀', '🏈'], ['🎈', '🎀'], ['🔑', '🗝️'], ['✏️', '🖊️'], ['📕', '📗'], ['🔴', '🟠'], ['🟢', '🟩'], ['🔷', '🔹'],
  ['❤️', '🧡'], ['💙', '💜'], ['🌻', '🌼'], ['🌷', '🌹'], ['🍄', '🌰'], ['🐙', '🦑'], ['🦀', '🦞'], ['🐳', '🐋'], ['🐬', '🦈'], ['🦊', '🐺'], ['🐯', '🦁'], ['🐮', '🐷'],
  ['🚌', '🚎'], ['🚓', '🚔'], ['✈️', '🛩️'], ['⏰', '⏱️'], ['🕐', '🕑'], ['🌙', '🌛'], ['☀️', '🌞'], ['❄️', '🌨️'], ['🎃', '🍊'], ['👻', '💀'], ['🤖', '👾'], ['👍', '👎']];

/** A sum with three believable wrong answers. */
export function makeMath() {
  const op = pick(['+', '−', '×']);
  let a, b, ans;
  if (op === '+') { a = randInt(12, 59); b = randInt(6, 39); ans = a + b; }
  else if (op === '−') { a = randInt(30, 99); b = randInt(6, 29); ans = a - b; }
  else { a = randInt(3, 12); b = randInt(3, 12); ans = a * b; }
  const wrong = new Set();
  const near = [1, -1, 2, -2, 10, -10, op === '×' ? a : 9, op === '×' ? -b : -9];
  while (wrong.size < 3) {
    const w = ans + pick(near);
    if (w > 0 && w !== ans) wrong.add(w);
  }
  const values = shuffle([ans, ...wrong]);
  return { text: `${a} ${op} ${b}`, spoken: `${a} ${{ '+': 'plus', '−': 'minus', '×': 'times' }[op]} ${b}`, answer: `o${values.indexOf(ans)}`, options: values.map((v, i) => ({ id: `o${i}`, label: String(v) })) };
}

/** Four tiles of 16 emoji; one tile has one swapped emoji. */
export function makeOdd() {
  const [common, odd] = shuffle(pick(ODD_PAIRS));
  const oddTile = randInt(0, 3);
  const oddCell = randInt(0, 15);
  const tiles = TILES.map((t, i) => ({ ...t, cells: Array.from({ length: 16 }, (_, c) => (i === oddTile && c === oddCell ? odd : common)) }));
  return { tiles, answer: TILES[oddTile].id, options: TILES.map((t) => ({ id: t.id, label: `${t.shape} ${t.label}`, color: t.color })) };
}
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
  static meta = { id: 'fastfingers', category: 'quick', title: 'Fast Fingers', tagline: 'Five rounds of reflexes, sums and timing', icon: '⚡', minPlayers: 1, maxPlayers: 10,
    variants: [
      { id: 'classic', label: 'Classic mix', desc: 'Quick Draw, Button Mash, Quick Math, Stop the Clock and Odd One Out.' },
      { id: 'brains', label: 'Brain sprint', desc: 'Six rounds of Quick Math and Odd One Out. Sharp eyes, quick sums.' },
      { id: 'reflex', label: 'Pure reflex', desc: 'Six rounds of Quick Draw, Stop the Clock and Button Mash.' },
    ] };

  constructor(ctx) {
    super(ctx);
    this.rounds = MODES[ctx.variant] || MODES.classic;
    this.r = -1;
    this.lastResults = null;
  }

  onStart() {
    this.prefetch(['Quick Draw. Tap the moment you see draw, and watch out for fakes.', 'Quick Draw. Tap the moment you see draw.', 'Button Mash! Get those thumbs ready.',
      'Quick Math. Fast fingers, sharp brains.', 'Stop the Clock. Tap at exactly ten seconds. No peeking!', 'Odd One Out. Find the tile with the different emoji.']);
    this.nextRound();
  }

  get round() { return this.rounds[this.r]; }
  get tapId() { return `qd-${this.r}`; }

  nextRound() {
    this.r++;
    if (this.r >= this.rounds.length) { this.ctx.end(); return; }
    this.taps = new Map();      // pid -> { ms } | { falseStart: true }
    this.counts = new Map();    // pid -> mash count
    this.fakeWord = null;
    this.goAt = null;
    this.results = null;
    this.picks = new Map();     // pid -> { ms, right } for math / odd
    this.puzzle = null;
    const last = this.r === this.rounds.length - 1;
    const lead = last ? 'Final round, double points!' : `Round ${this.r + 1}.`;
    this.say({
      draw: `${lead} Quick Draw. Tap the moment you see draw${this.round.fakes ? ', and watch out for fakes' : ''}.`,
      mash: `${lead} Button Mash! Get those thumbs ready.`,
      math: `${lead} Quick Math. Fast fingers, sharp brains.`,
      clock: `${lead} Stop the Clock. Tap at exactly ten seconds. No peeking!`,
      odd: `${lead} Odd One Out. Find the tile with the different emoji.`,
    }[this.round.kind]);
    const k = this.round.kind;
    this.setPhase('intro', 4500, () => {
      if (k === 'draw') this.startSteady();
      else if (k === 'mash') this.startCountdown(() => this.startMash());
      else if (k === 'clock') this.startCountdown(() => this.startClock());
      else this.startCountdown(() => this.startPick());
    });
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

  startCountdown(next = () => this.startMash()) { this.setPhase('countdown', 3000, next); this.ctx.sfx('tick'); }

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

  /* ------------------------------------------------- math and odd */

  startPick() {
    this.puzzle = this.round.kind === 'math' ? makeMath() : makeOdd();
    this.goAt = this.ctx.now();
    this.setPhase('pick', PICK_MS, () => this.finishPick());
    this.ctx.sfx('go');
    this.ctx.update(true);
  }

  pickAnswer(pid, a) {
    if (this.phase !== 'pick') return { ok: false, error: 'Too late!' };
    if (this.picks.has(pid)) return { ok: false, error: 'Already answered' };
    if (!this.puzzle.options.some((o) => o.id === a.choice)) return { ok: false, error: 'Pick one of the options' };
    // choices carry no timestamp: use arrival minus half the round trip
    const ms = Math.max(0, Math.round(this.ctx.now() - (this.ctx.rtt(pid) || 100) / 2 - this.goAt));
    const right = a.choice === this.puzzle.answer;
    this.picks.set(pid, { ms, right });
    this.ctx.sfx(right ? 'submit' : 'false');
    if (this.ctx.activePlayers().every((p) => this.picks.has(p.id))) this.ctx.setTimeout(() => this.phase === 'pick' && this.finishPick(), 500);
    return { ok: true };
  }

  finishPick() {
    if (this.phase !== 'pick') return;
    this.phase = 'pickdone';
    const right = [...this.picks].filter(([, v]) => v.right).sort((a, b) => a[1].ms - b[1].ms);
    const rows = right.map(([pid, v]) => ({ pid, ms: v.ms, pts: placePoints(right.filter(([, o]) => o.ms < v.ms).length) * this.round.mult }));
    for (const [pid, v] of this.picks) if (!v.right) rows.push({ pid, wrong: true, pts: FALSE_START * this.round.mult });
    for (const p of this.ctx.activePlayers()) if (!this.picks.has(p.id)) rows.push({ pid: p.id, missed: true, pts: 0 });
    this.finish(rows);
  }

  /* ---------------------------------------------------------- clock */

  startClock() {
    this.goAt = this.ctx.now();
    this.setPhase('clock', CLOCK_MAX_MS, () => this.finishClock());
    this.ctx.sfx('go');
    this.ctx.update(true);
  }

  clockTap(pid, a) {
    if (this.phase !== 'clock') return { ok: false, error: 'Too late!' };
    if (this.taps.has(pid)) return { ok: false, error: 'Already tapped' };
    const arrival = this.ctx.now();
    const rtt = this.ctx.rtt(pid) || 100;
    const claimed = Number.isFinite(a.t) ? a.t : arrival - rtt / 2;
    const t = clamp(claimed, arrival - rtt / 2 - CLAIM_SLACK_MS, arrival);
    // elapsed in real (unscaled) stopwatch time
    const elapsed = Math.round((t - this.goAt) / (this.ctx.scale(1000) / 1000));
    this.taps.set(pid, { elapsed, off: elapsed - CLOCK_TARGET_MS });
    if (this.ctx.activePlayers().every((p) => this.taps.has(p.id))) this.ctx.setTimeout(() => this.phase === 'clock' && this.finishClock(), 400);
    return { ok: true };
  }

  finishClock() {
    if (this.phase !== 'clock') return;
    this.phase = 'clockdone';
    const ranked = [...this.taps].sort((a, b) => Math.abs(a[1].off) - Math.abs(b[1].off));
    const rows = ranked.map(([pid, v]) => ({ pid, elapsed: v.elapsed, off: v.off,
      pts: placePoints(ranked.filter(([, o]) => Math.abs(o.off) < Math.abs(v.off)).length) * this.round.mult }));
    for (const p of this.ctx.activePlayers()) if (!this.taps.has(p.id)) rows.push({ pid: p.id, missed: true, pts: 0 });
    this.finish(rows);
  }

  /* --------------------------------------------------------- shared */

  finish(rows) {
    for (const r of rows) this.ctx.addPoints(r.pid, r.pts);
    this.results = rows;
    this.ctx.sfx('reveal');
    const winners = rows.filter((r) => !r.missed && !r.falseStart && !r.wrong && r.pts > 0 && r.pts === Math.max(...rows.map((x) => x.pts)));
    const jumped = rows.filter((r) => r.falseStart);
    const who = this.names(winners.map((r) => r.pid));
    const k = this.round.kind;
    if (!winners.length) this.say(jumped.length ? 'Everybody jumped the gun!' : rows.some((r) => r.wrong) ? 'Nobody got it right!' : 'Nobody? Really?');
    else if (k === 'math') this.say(`${this.puzzle.spoken} is ${this.puzzle.options.find((o) => o.id === this.puzzle.answer).label}. ${who} got there first!`);
    else if (k === 'odd') this.say(`It was the ${this.puzzle.answer} tile! ${who} spotted it first.`);
    else if (k === 'clock') this.say(winners[0].off === 0 ? `${who} stopped it at exactly ten seconds. Incredible!` : `${who} stopped it at ${(winners[0].elapsed / 1000).toFixed(2)} seconds. Closest to ten!`);
    else if (k === 'draw') this.say(`Fastest hand in the room: ${this.names(winners.map((r) => r.pid))}, in ${winners[0].ms} milliseconds!${jumped.length ? ` And ${this.names(jumped.map((r) => r.pid))} jumped the gun.` : ''}`);
    else this.say(`${this.names(winners.map((r) => r.pid))} mashed ${winners[0].taps} times! Unstoppable.`);
    if (this.r % 2 === 1 && this.r < this.rounds.length - 1) this.recap();
    this.setPhase('result', 4500, () => this.nextRound());
  }

  onPlayerInput(pid, a) {
    if (a.id !== this.tapId) return { ok: false, error: 'Too late!' };
    if (this.round.kind === 'draw' && a.type === 'tap') return this.tap(pid, a);
    if (this.round.kind === 'mash' && a.type === 'mash') return this.mash(pid, a);
    if (this.round.kind === 'clock' && a.type === 'tap') return this.clockTap(pid, a);
    if ((this.round.kind === 'math' || this.round.kind === 'odd') && a.type === 'choose') return this.pickAnswer(pid, a);
    return { ok: false };
  }

  onPlayerDrop() {
    const active = this.ctx.activePlayers();
    if (!active.length) return;
    if (this.phase === 'go' && this.allTapped()) this.finishDraw();
    if (this.phase === 'pick' && active.every((p) => this.picks.has(p.id))) this.finishPick();
    if (this.phase === 'clock' && active.every((p) => this.taps.has(p.id))) this.finishClock();
  }

  /* ---------------------------------------------------------- views */

  getControllerView(pid) {
    const k = this.round.kind;
    const label = `Round ${this.r + 1}/${this.rounds.length} · ${KINDS[k].name}${this.round.mult > 1 ? ' · double points' : ''}`;
    const base = { type: 'tap', id: this.tapId, mode: k, title: label };
    const lookUp = (title, message) => ({ type: 'wait', emoji: '👀', title, message });
    switch (this.phase) {
      case 'intro':
        return { type: 'wait', emoji: KINDS[k].emoji, title: label, message: KINDS[k].phone,
          sub: k === 'draw' && this.round.fakes ? 'Careful: fake-outs this round' : '', haptic: { id: `qd-i-${this.r}`, pattern: [30] } };
      case 'steady':
        return { ...base, state: this.taps.has(pid) ? 'false-start' : 'steady' };
      case 'go': {
        const t = this.taps.get(pid);
        return { ...base, state: t ? (t.falseStart ? 'false-start' : 'done') : 'go', result: t && !t.falseStart ? `${t.ms} ms` : '', haptic: { id: `qd-go-${this.r}`, pattern: [60] } };
      }
      case 'countdown':
        if (k === 'mash') return { ...base, state: 'countdown', startsAt: this.deadline };
        return { type: 'wait', emoji: KINDS[k].emoji, title: 'Get ready…', message: KINDS[k].phone, deadline: this.deadline };
      case 'mash':
        return { ...base, state: 'mash', endsAt: this.deadline, haptic: { id: `qd-m-${this.r}`, pattern: [60] } };
      case 'mashdone':
        return { ...base, state: 'done' };
      case 'pick': {
        const mine = this.picks.get(pid);
        if (mine) return { type: 'wait', emoji: mine.right ? '✅' : '❌', title: mine.right ? 'Right!' : 'Wrong!', message: mine.right ? `${(mine.ms / 1000).toFixed(2)} s` : 'Better luck next round', sub: 'Waiting for the others…' };
        return { type: 'choices', id: this.tapId, title: label,
          prompt: k === 'math' ? `${this.puzzle.text} = ?` : 'Which tile has the odd emoji?',
          options: this.puzzle.options, grid: k === 'odd', deadline: this.deadline, haptic: { id: `qd-p-${this.r}`, pattern: [60] } };
      }
      case 'pickdone':
      case 'clockdone':
        return lookUp('Time!', 'Look at the big screen');
      case 'clock':
        if (this.taps.has(pid)) return { type: 'wait', emoji: '⏱️', title: 'Stopped!', message: 'Was that ten seconds?', sub: 'Waiting for the others…' };
        return { ...base, state: 'go', haptic: { id: `qd-c-${this.r}`, pattern: [60] } };
      case 'result': {
        const row = this.results.find((x) => x.pid === pid);
        const scored = this.results.filter((x) => !x.falseStart && !x.missed && !x.wrong);
        const place = row && scored.includes(row) ? scored.filter((x) => x.pts > row.pts).length : -1;
        let message = 'You sat this one out';
        if (row?.falseStart) message = 'False start!';
        else if (row?.wrong) message = 'Wrong answer';
        else if (row) message = this.metric(row);
        const bad = row?.falseStart || row?.wrong;
        return { type: 'wait', emoji: place === 0 ? '🏆' : bad ? '💥' : '⚡', title: place >= 0 ? `#${place + 1} · ${row.pts >= 0 ? '+' : ''}${row.pts}` : bad ? `${row.pts}` : 'No points', message };
      }
      default:
        return { type: 'wait', title: 'Look at the big screen' };
    }
  }

  /** What a result row measured, in words. */
  metric(r) {
    if (r.falseStart) return 'False start';
    if (r.wrong) return 'Wrong';
    if (r.missed) return '—';
    const k = this.round.kind;
    if (k === 'draw') return `${r.ms} ms`;
    if (k === 'mash') return `${r.taps} taps`;
    if (k === 'clock') return `${(r.elapsed / 1000).toFixed(2)} s (${r.off >= 0 ? '+' : '−'}${(Math.abs(r.off) / 1000).toFixed(2)})`;
    return `${(r.ms / 1000).toFixed(2)} s`;
  }

  lineup(done) {
    return h('div.qd-lineup', this.ctx.activePlayers().map((p) => avatar(p, { size: 'md', badge: done.has(p.id) ? '✓' : null, extraClass: done.has(p.id) ? 'done' : '' })));
  }

  getHostView() {
    const players = this.ctx.activePlayers();
    const k = this.round.kind;
    const header = h('div.game-header', h('span.game-chip', `⚡ Fast Fingers · Round ${this.r + 1}/${this.rounds.length} · ${KINDS[k].name}`),
      this.round.mult > 1 ? h('span.game-chip.hot', 'Double points') : null,
      this.phase === 'mash' || this.phase === 'pick' ? timer(this.deadline) : null);
    let body;
    switch (this.phase) {
      case 'intro':
        body = h('div.qd-intro', h('div.qd-intro-emoji', KINDS[k].emoji), phaseTitle(KINDS[k].name, k === 'draw' && !this.round.fakes ? 'Tap your phone the moment you see DRAW!' : KINDS[k].how));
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
      case 'pick':
      case 'pickdone':
        body = h('div.qd-pick',
          k === 'math'
            ? h('div.qd-sum', `${this.puzzle.text} = ?`)
            : h('div.qd-tiles', this.puzzle.tiles.map((t) => h('div.qd-tile', { key: t.id, style: { '--c': t.color } },
              h('div.qd-tile-grid', t.cells.map((c, i) => h('span', { key: String(i) }, c))),
              h('div.qd-tile-label', h('span.shape', t.shape), t.label)))),
          this.lineup(new Set(this.picks.keys())));
        break;
      case 'clock':
      case 'clockdone':
        body = h('div.qd-clock',
          h('div.qd-stopwatch', { hook: stopwatchHook(this.goAt, this.ctx.scale(1000) / 1000) }, '0.00'),
          h('p.qd-clock-hint', 'Tap your phone at exactly 10.00 seconds'),
          this.lineup(new Set(this.taps.keys())));
        break;
      case 'result': {
        const rows = this.results.map((r) => ({ ...r, p: this.ctx.player(r.pid) })).filter((r) => r.p);
        let answer = null;
        if (k === 'math') answer = `${this.puzzle.text} = ${this.puzzle.options.find((o) => o.id === this.puzzle.answer).label}`;
        if (k === 'odd') {
          const t = this.puzzle.tiles.find((x) => x.id === this.puzzle.answer);
          answer = `The ${t.label.toLowerCase()} tile had the odd one`;
        }
        body = h('div.qd-results',
          h('h2.section-title', KINDS[k].metric, answer ? h('span.qd-answer', ` · ${answer}`) : null),
          h('ol.qd-result-list', rows.map((r, i) => h(`li${r.falseStart || r.wrong ? '.busted' : ''}`, { key: r.pid, style: { '--c': r.p.color, '--i': String(i) } },
            h('span.lb-face', r.p.avatar), h('span.lb-name', r.p.name),
            h('span.qd-metric', this.metric(r)),
            h('span.lb-delta', `${r.pts > 0 ? '+' : ''}${r.pts}`)))),
          h('div.mini-board', leaderboard(this.ctx.gameScores(), { max: 5 })));
        break;
      }
      default:
        body = null;
    }
    const stage = { go: 'steady', mashdone: 'mash', pickdone: 'pick', clockdone: 'clock' }[this.phase] || this.phase;
    return h('div.game.fastfingers', { key: 'fastfingers' }, header, h('div.game-body', { key: `${this.r}-${stage}` }, body));
  }
}

/** Big-screen stopwatch: counts up live, then shows ?.?? once the visible window passes. */
function stopwatchHook(startAt, scale = 1) {
  let raf = 0;
  const tick = (el) => {
    const elapsed = (performance.timeOrigin + performance.now() - startAt) / scale;
    if (elapsed >= CLOCK_VISIBLE_MS) { el.textContent = '?.??'; el.classList.add('hidden-time'); return; }
    el.textContent = (Math.max(0, elapsed) / 1000).toFixed(2);
    raf = requestAnimationFrame(() => tick(el));
  };
  return { mount: (el) => tick(el), unmount: () => cancelAnimationFrame(raf) };
}
