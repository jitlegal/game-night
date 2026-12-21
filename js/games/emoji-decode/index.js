/**
 * Emoji Decode: the TV shows a row of emoji ("🦁👑"); type what it means ("The Lion King").
 * Right answers score 500 plus up to 500 for speed; wrong guesses just say "try again".
 * Halfway through, a hint appears: the category and the first letter of each word.
 * 8 rounds (the last worth double). Modes pick the puzzle pool.
 */
import { h } from '../../core/vdom.js';
import { cleanText } from '../../core/util.js';
import { GameModule } from '../../engine/game-module.js';
import { avatar, phaseTitle, progressRow, timer } from '../../ui/components.js';
import { freshPick } from '../shared/pool.js';
import { PUZZLES } from './puzzles.js';

const ROUNDS = 8;
const T = { intro: 3500, answer: 35000, reveal: 6000 };
const BASE = 500;
const SPEED = 500;
const MAX_TRIES = 6;

/** Loose form of an answer: lowercase, no accents, punctuation, spaces or leading article. */
export function normAnswer(s) {
  return String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(the|a|an) /, '').replace(/ /g, '');
}

/** Edit distance that counts a swap of two neighboring letters as one typo. */
function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** True if a guess matches the answer or an accepted alternative, allowing small typos. */
export function isRight(guess, puzzle) {
  const g = normAnswer(guess);
  if (!g) return false;
  return [puzzle.a, ...(puzzle.alt || [])].some((t) => {
    const y = normAnswer(t);
    const slack = y.length >= 12 ? 2 : y.length >= 5 ? 1 : 0;
    return g === y || lev(g, y) <= slack;
  });
}

/** "The Lion King" -> "T__ L___ K___" */
export function hintOf(answer) {
  return answer.split(/\s+/).map((w) => w.replace(/[A-Za-z0-9]/g, (c, i) => (i === 0 ? c.toUpperCase() : '_'))).join('  ');
}

const POOLS = {
  classic: PUZZLES,
  movies: PUZZLES.filter((p) => p.cat === 'Movie'),
  sayings: PUZZLES.filter((p) => p.cat === 'Saying'),
};

export default class EmojiDecode extends GameModule {
  static meta = { id: 'emoji', category: 'quick', title: 'Emoji Decode', tagline: 'Read the emoji. Name the thing. Fast.', icon: '🔣', minPlayers: 1, maxPlayers: 10,
    variants: [
      { id: 'classic', label: 'Mixed bag', desc: 'Movies, sayings, food and places.' },
      { id: 'movies', label: 'Movie night', desc: 'Every puzzle is a movie.' },
      { id: 'sayings', label: 'Say what?', desc: 'Every puzzle is a well-known saying.' },
    ] };

  constructor(ctx) {
    super(ctx);
    this.mode = POOLS[ctx.variant] ? ctx.variant : 'classic';
    this.qs = freshPick(`emoji-${this.mode}`, POOLS[this.mode], ROUNDS).picked;
    this.round = 0;
  }

  onStart() {
    this.prefetch(['What does this mean?', 'Nobody got that one.', ...this.qs.map((q) => `It's ${q.a}!`),
      ...this.ctx.activePlayers().map((p) => `First to crack it: ${p.name}.`)]);
    this.say('Emoji Decode! Work out what the emoji mean, and type it on your phone. Fast answers score more.');
    this.setPhase('intro', T.intro, () => this.nextRound());
  }

  get mult() { return this.round === ROUNDS ? 2 : 1; }
  get inputId() { return `ed-${this.round}`; }
  get q() { return this.qs[this.round - 1]; }

  nextRound() {
    this.round++;
    if (this.round > ROUNDS) { this.ctx.end(); return; }
    this.solved = new Map(); // pid -> ms
    this.tries = new Map();
    this.deltas = new Map();
    this.hint = false;
    this.startAt = this.ctx.now();
    this.answerLen = this.answerMs(T.answer);
    this.say(`${this.mult > 1 ? 'Last one, double points!' : `Puzzle ${this.round}.`} What does this mean?`);
    this.setPhase('answer', this.answerLen, () => this.reveal());
    this.ctx.setTimeout(() => {
      if (this.phase !== 'answer') return;
      this.hint = true;
      this.say(`Here's a hint. It's a ${this.q.cat.toLowerCase()}.`);
      this.ctx.update();
    }, this.answerLen / 2);
  }

  reveal() {
    if (this.phase !== 'answer') return;
    const span = this.ctx.scale(this.answerLen);
    for (const [pid, ms] of this.solved) {
      const pts = Math.round((BASE + SPEED * Math.max(0, 1 - ms / span)) / 10) * 10 * this.mult;
      this.deltas.set(pid, pts);
      this.ctx.addPoints(pid, pts);
    }
    this.ctx.sfx('reveal');
    const first = [...this.solved].sort((a, b) => a[1] - b[1])[0];
    this.say(`It's ${this.q.a}! ${first ? `First to crack it: ${this.names([first[0]])}.` : 'Nobody got that one.'}`);
    if (this.round % 3 === 0) this.recap();
    this.setPhase('reveal', T.reveal, () => this.nextRound());
  }

  onPlayerInput(pid, a) {
    if (this.phase !== 'answer' || a.type !== 'submit' || a.id !== this.inputId) return { ok: false, error: 'Too late!' };
    if (this.solved.has(pid)) return { ok: false, error: 'You already got it!' };
    const n = (this.tries.get(pid) || 0) + 1;
    if (n > MAX_TRIES) return { ok: false, error: 'Out of guesses this round' };
    this.tries.set(pid, n);
    const guess = cleanText(a.text, 60);
    if (!isRight(guess, this.q)) {
      this.ctx.update();
      return { ok: false, error: n >= MAX_TRIES ? 'Not quite, and that was your last guess.' : `Not quite! Try again (${MAX_TRIES - n} left)` };
    }
    const ms = Math.max(0, this.ctx.now() - (this.ctx.rtt(pid) || 100) / 2 - this.startAt);
    this.solved.set(pid, ms);
    this.ctx.sfx('submit');
    if (this.everyone()) this.ctx.setTimeout(() => this.reveal(), 600);
    return { ok: true };
  }

  pending() {
    if (this.phase !== 'answer') return null;
    return this.ctx.activePlayers().filter((p) => !this.solved.has(p.id) && (this.tries.get(p.id) || 0) < MAX_TRIES).map((p) => p.id);
  }
  everyone() {
    const a = this.ctx.activePlayers();
    return a.length > 0 && a.every((p) => this.solved.has(p.id) || (this.tries.get(p.id) || 0) >= MAX_TRIES);
  }
  onPlayerDrop() { if (this.phase === 'answer' && this.everyone()) this.reveal(); }

  getControllerView(pid) {
    const label = `Puzzle ${this.round} of ${ROUNDS}${this.mult > 1 ? ' · double points' : ''}`;
    if (this.phase === 'intro') return { type: 'wait', emoji: '🔣', title: 'Emoji Decode', message: 'Type what the emoji mean. Close spelling is fine!', haptic: { id: 'ed-intro', pattern: [30] } };
    if (this.phase === 'answer') {
      if (this.solved.has(pid)) return { type: 'wait', emoji: '✅', title: 'Got it!', message: this.q.a, sub: 'Waiting for the others…', deadline: this.deadline };
      if ((this.tries.get(pid) || 0) >= MAX_TRIES) return { type: 'wait', emoji: '🙈', title: 'Out of guesses', message: 'Watch the TV for the answer.', deadline: this.deadline };
      return { type: 'text', id: this.inputId, title: label, prompt: this.q.e, emoji: this.q.e, maxLength: 60, placeholder: 'What is it?', submitLabel: 'Guess',
        sub: this.hint ? `Hint: ${this.q.cat} · ${hintOf(this.q.a)}` : 'Wrong guesses are free. Keep trying!', deadline: this.deadline };
    }
    const gain = this.deltas.get(pid) || 0;
    return { type: 'wait', emoji: gain ? '🎉' : '🤷', title: gain ? `+${gain}` : 'Not this time', message: `It was ${this.q.a}` };
  }

  gains() {
    const rows = [...this.deltas].map(([pid, pts]) => ({ p: this.ctx.player(pid), pts })).filter((r) => r.p).sort((a, b) => b.pts - a.pts);
    if (!rows.length) return h('p.td-none', 'Nobody cracked it!');
    return h('div.td-gains', rows.map((r, i) => h('span.td-gain', { key: r.p.id, style: { '--c': r.p.color, '--i': String(i) } }, avatar(r.p, { size: 'xs' }), h('strong', `+${r.pts}`))));
  }

  getHostView() {
    const header = h('div.game-header', h('span.game-chip', `🔣 Emoji Decode${this.ctx.variantLabel ? ` · ${this.ctx.variantLabel}` : ''}${this.round ? ` · ${this.round}/${ROUNDS}` : ''}`),
      this.mult > 1 && this.round ? h('span.game-chip.hot', 'Double points') : null,
      this.phase === 'answer' ? timer(this.deadline) : null);
    let body;
    if (this.phase === 'intro') body = phaseTitle('Emoji Decode', 'Type what the emoji mean. Close spelling counts. Faster answers score more!');
    else if (this.phase === 'answer') {
      body = h('div.ff-stage',
        h('div.ed-emoji', this.q.e),
        this.hint ? h('div.ed-hint', h('span.game-chip', this.q.cat), h('span.ed-blanks', hintOf(this.q.a))) : h('p.hint', 'Type your guess on your phone. Wrong guesses are free!'),
        progressRow(this.ctx.activePlayers(), new Set(this.solved.keys())));
    } else {
      body = h('div.ff-stage', h('div.ed-emoji.small', this.q.e), h('div.ed-answer', this.q.a), this.gains());
    }
    return h('div.game.emoji', { key: 'emoji' }, header, h('div.game-body', { key: `${this.phase}-${this.round}` }, body));
  }
}
