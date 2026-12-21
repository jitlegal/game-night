/**
 * Trivia Dash: quick multiple-choice trivia. Right answers score 500, plus up to 500 more for speed.
 * Modes:
 *  - classic: 8 questions, 15 s each, the last worth double.
 *  - lightning: 12 questions, 8 s each.
 *  - survival: a wrong or missing answer knocks you out (unless everyone misses). Up to 15
 *    questions; survivors get a 1500 bonus at the end.
 */
import { h } from '../../core/vdom.js';
import { shuffle } from '../../core/util.js';
import { GameModule } from '../../engine/game-module.js';
import { avatar, phaseTitle, progressRow, timer } from '../../ui/components.js';
import { freshPick } from '../shared/pool.js';
import { TRIVIA } from './questions.js';

const MODES = {
  classic: { rounds: 8, answer: 15000 },
  lightning: { rounds: 12, answer: 8000 },
  survival: { rounds: 15, answer: 15000 },
};
const T = { intro: 3500, reveal: 6000 };
const SURVIVOR_BONUS = 1500;
const BASE = 500;
const SPEED = 500;

export default class TriviaDash extends GameModule {
  static meta = { id: 'trivia', category: 'quick', title: 'Trivia Dash', tagline: 'Fast answers win. Know it, tap it.', icon: '🧠', minPlayers: 1, maxPlayers: 10,
    variants: [
      { id: 'classic', label: 'Classic', desc: 'Eight questions. Fast right answers score more.' },
      { id: 'lightning', label: 'Lightning', desc: 'Twelve questions, eight seconds each.' },
      { id: 'survival', label: 'Survival', desc: 'One wrong answer and you are out. Last ones standing win a bonus.' },
    ] };

  constructor(ctx) {
    super(ctx);
    this.mode = MODES[ctx.variant] ? ctx.variant : 'classic';
    this.cfg = MODES[this.mode];
    this.out = new Set();
    this.qs = freshPick('trivia', TRIVIA, this.cfg.rounds).picked.map((q) => {
      const opts = shuffle([q.a, ...q.w]);
      return { ...q, options: opts.map((label, i) => ({ id: `o${i}`, label })), answer: `o${opts.indexOf(q.a)}` };
    });
    this.round = 0;
  }

  onStart() {
    const names = this.ctx.activePlayers().map((p) => p.name);
    // In the order they'll be needed: first question and answer, the winner lines, then the rest.
    const qa = this.qs.flatMap((q) => [q.q, ...(this.readOptions ? [this.optionsLine(q)] : []), `It's ${q.a}!`]);
    this.prefetch([...qa.slice(0, 2), 'Nobody got that one.', ...names.map((n) => `Fastest right answer: ${n}.`), ...qa.slice(2)]);
    this.say({ classic: 'Eight questions. Right answers score, fast answers score more!', lightning: 'Lightning round! Twelve questions, eight seconds each. Go go go!', survival: 'Survival mode! One wrong answer and you are out.' }[this.mode]);
    this.setPhase('intro', T.intro, () => this.nextRound());
  }

  get rounds() { return this.cfg.rounds; }
  /** Lightning rounds are too short to read the options aloud. */
  get readOptions() { return this.mode !== 'lightning'; }
  optionsLine(q) { const o = q.options.map((x) => x.label.replace(/\s*\([^)]*\)/g, '')); return `Is it ${o.slice(0, -1).join(', ')}, or ${o.at(-1)}?`; }
  get mult() { return this.mode !== 'survival' && this.round === this.rounds ? 2 : 1; }
  alive() { return this.ctx.activePlayers().filter((p) => !this.out.has(p.id)); }
  get inputId() { return `td-${this.round}`; }
  get q() { return this.qs[this.round - 1]; }

  nextRound() {
    this.round++;
    const players = this.ctx.activePlayers().length;
    const survivors = this.alive().length;
    if (this.round > this.rounds || (this.mode === 'survival' && (survivors === 0 || (players > 1 && survivors <= 1)))) { this.finishGame(); return; }
    this.answers = new Map(); // pid -> { choice, ms }
    this.deltas = new Map();
    this.knocked = [];
    this.startAt = this.ctx.now();
    this.answerLen = this.answerMs(this.cfg.answer);
    this.say(`${this.mult > 1 ? 'Last question, double points! ' : ''}${this.q.q}${this.readOptions ? ` ${this.optionsLine(this.q)}` : ''}`);
    this.setPhase('answer', this.answerLen, () => this.reveal());
  }

  reveal() {
    if (this.phase !== 'answer') return;
    const span = this.ctx.scale(this.answerLen);
    for (const [pid, a] of this.answers) {
      if (a.choice !== this.q.answer) continue;
      const left = Math.max(0, 1 - a.ms / span);
      const pts = Math.round((BASE + SPEED * left) / 10) * 10 * this.mult;
      this.deltas.set(pid, pts);
      this.ctx.addPoints(pid, pts);
    }
    if (this.mode === 'survival') {
      const alive = this.alive().map((p) => p.id);
      const missed = alive.filter((id) => !this.deltas.has(id));
      if (missed.length < alive.length) { this.knocked = missed; missed.forEach((id) => this.out.add(id)); }
    }
    this.ctx.sfx('reveal');
    const right = [...this.deltas.keys()];
    const fastest = right.sort((x, y) => this.answers.get(x).ms - this.answers.get(y).ms)[0];
    const ans = this.q.options.find((o) => o.id === this.q.answer).label;
    if (!right.length) this.say(`It's ${ans}! Nobody got that one.`);
    else this.say(`It's ${ans}! Fastest right answer: ${this.names([fastest])}.`);
    if (this.knocked.length) this.say(`Knocked out: ${this.names(this.knocked)}.`);
    else if (this.mode === 'survival' && !right.length) this.say('Everyone missed, so everyone survives!');
    if (this.mode !== 'survival' && this.round % 3 === 0) this.recap();
    this.setPhase('reveal', T.reveal, () => this.nextRound());
  }

  finishGame() {
    if (this.mode === 'survival') {
      const alive = this.alive();
      for (const p of alive) this.ctx.addPoints(p.id, SURVIVOR_BONUS);
      if (alive.length) this.say(`Still standing: ${this.names(alive.map((p) => p.id))}! That's a ${SURVIVOR_BONUS} point bonus.`);
    }
    this.ctx.end();
  }

  onPlayerInput(pid, a) {
    if (this.phase !== 'answer' || a.type !== 'choose' || a.id !== this.inputId) return { ok: false, error: 'Too late!' };
    if (this.answers.has(pid)) return { ok: false, error: 'You already answered' };
    if (this.out.has(pid)) return { ok: false, error: "You're out this game" };
    if (!this.q.options.some((o) => o.id === a.choice)) return { ok: false, error: 'Pick an option' };
    const ms = Math.max(0, this.ctx.now() - (this.ctx.rtt(pid) || 100) / 2 - this.startAt);
    this.answers.set(pid, { choice: a.choice, ms });
    this.ctx.sfx('submit');
    if (this.everyone()) this.ctx.setTimeout(() => this.reveal(), 600);
    return { ok: true };
  }

  pending() { return this.phase === 'answer' ? this.alive().filter((p) => !this.answers.has(p.id)).map((p) => p.id) : null; }
  everyone() { const a = this.alive(); return a.length > 0 && a.every((p) => this.answers.has(p.id)); }
  onPlayerDrop() { if (this.phase === 'answer' && this.everyone()) this.reveal(); }

  getControllerView(pid) {
    const label = `Question ${this.round} of ${this.rounds}${this.mult > 1 ? ' · double points' : ''}`;
    if (this.phase === 'intro') return { type: 'wait', emoji: '🧠', title: 'Trivia Dash', message: this.mode === 'survival' ? 'One wrong answer and you are out!' : 'Answer fast. Speed earns bonus points!', haptic: { id: 'td-intro', pattern: [30] } };
    if (this.out.has(pid) && !this.knocked?.includes(pid)) return { type: 'wait', emoji: '👻', title: "You're out", message: 'Cheer on the survivors on the TV!', sub: `Question ${this.round} of ${this.rounds}` };
    if (this.phase === 'answer') {
      const mine = this.answers.get(pid);
      if (mine) return { type: 'wait', emoji: '🤞', title: 'Locked in', message: this.q.options.find((o) => o.id === mine.choice).label, sub: 'Waiting for the others…', deadline: this.deadline };
      return { type: 'choices', id: this.inputId, title: label, prompt: this.q.q, options: this.q.options, deadline: this.deadline, haptic: { id: this.inputId, pattern: [30] } };
    }
    const mine = this.answers.get(pid);
    const gain = this.deltas.get(pid) || 0;
    const ans = this.q.options.find((o) => o.id === this.q.answer).label;
    if (this.knocked?.includes(pid)) return { type: 'wait', emoji: '💥', title: 'Knocked out!', message: `It was ${ans}`, sub: 'You can still watch the rest.' };
    if (!mine) return { type: 'wait', emoji: '⏰', title: 'Too slow!', message: `It was ${ans}` };
    return { type: 'wait', emoji: gain ? '✅' : '❌', title: gain ? `+${gain}` : 'Not quite', message: gain ? `${(mine.ms / 1000).toFixed(1)} s` : `It was ${ans}` };
  }

  /** Row of chips for this question's points, fastest first. */
  gains() {
    const rows = [...this.deltas].map(([pid, pts]) => ({ p: this.ctx.player(pid), pts })).filter((r) => r.p).sort((a, b) => b.pts - a.pts);
    if (!rows.length) return h('p.td-none', 'Nobody got it!');
    return h('div.td-gains', rows.map((r, i) => h('span.td-gain', { key: r.p.id, style: { '--c': r.p.color, '--i': String(i) } }, avatar(r.p, { size: 'xs' }), h('strong', `+${r.pts}`))));
  }

  getHostView() {
    const players = this.alive();
    const header = h('div.game-header', h('span.game-chip', `🧠 Trivia Dash${this.ctx.variantLabel ? ` · ${this.ctx.variantLabel}` : ''}${this.round ? ` · ${this.round}/${this.rounds}` : ''}`),
      this.mode === 'survival' && this.round ? h('span.game-chip', `❤️ ${this.alive().length} standing`) : null,
      this.q ? h('span.game-chip', this.q.cat) : null,
      this.mult > 1 && this.round ? h('span.game-chip.hot', 'Double points') : null,
      this.phase === 'answer' ? timer(this.deadline) : null);
    let body;
    if (this.phase === 'intro') body = phaseTitle(this.ctx.variantLabel ? `Trivia Dash: ${this.ctx.variantLabel}` : 'Trivia Dash',
      this.mode === 'survival' ? 'A wrong answer knocks you out. Survivors win a 1500 bonus!' : 'Right answers score 500. Fast right answers score up to 1000!');
    else {
      const revealed = this.phase === 'reveal';
      body = h('div.ff-stage',
        h('div.prompt-card', this.q.q),
        h('div.options-grid', this.q.options.map((o, i) => {
          const who = revealed ? [...this.answers].filter(([, a]) => a.choice === o.id).map(([id]) => this.ctx.player(id)).filter(Boolean) : [];
          const cls = revealed ? (o.id === this.q.answer ? '.td-right' : '.td-wrong') : '';
          return h(`div.option${cls}`, { key: o.id, style: { '--i': String(i) } },
            h('span.option-letter', String.fromCharCode(65 + i)), h('span.option-text', o.label),
            who.length ? h('span.td-who', who.map((p) => avatar(p, { size: 'xs', label: false }))) : null);
        })),
        revealed ? this.gains() : progressRow(players, new Set(this.answers.keys())),
        revealed && this.knocked.length ? h('p.td-out', `💥 Knocked out: ${this.names(this.knocked)}`) : null);
    }
    return h('div.game.trivia', { key: 'trivia' }, header, h('div.game-body', { key: `${this.phase}-${this.round}` }, body));
  }
}
