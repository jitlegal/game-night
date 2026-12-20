/**
 * Trivia Dash: quick multiple-choice trivia. Right answers score 500, plus up to 500 more for speed.
 * 8 questions, the last worth double. Everyone answers on their phone; the TV shows the race.
 */
import { h } from '../../core/vdom.js';
import { shuffle } from '../../core/util.js';
import { GameModule } from '../../engine/game-module.js';
import { avatar, phaseTitle, progressRow, timer } from '../../ui/components.js';
import { freshPick } from '../shared/pool.js';
import { TRIVIA } from './questions.js';

const ROUNDS = 8;
const T = { intro: 3500, answer: 15000, reveal: 6000 };
const BASE = 500;
const SPEED = 500;

export default class TriviaDash extends GameModule {
  static meta = { id: 'trivia', title: 'Trivia Dash', tagline: 'Fast answers win. Know it, tap it.', icon: '🧠', minPlayers: 1, maxPlayers: 10 };

  constructor(ctx) {
    super(ctx);
    this.qs = freshPick('trivia', TRIVIA, ROUNDS).picked.map((q) => {
      const opts = shuffle([q.a, ...q.w]);
      return { ...q, options: opts.map((label, i) => ({ id: `o${i}`, label })), answer: `o${opts.indexOf(q.a)}` };
    });
    this.round = 0;
  }

  onStart() {
    this.say('Eight questions. Right answers score, fast answers score more!');
    this.setPhase('intro', T.intro, () => this.nextRound());
  }

  get mult() { return this.round === ROUNDS ? 2 : 1; }
  get inputId() { return `td-${this.round}`; }
  get q() { return this.qs[this.round - 1]; }

  nextRound() {
    this.round++;
    if (this.round > ROUNDS) { this.ctx.end(); return; }
    this.answers = new Map(); // pid -> { choice, ms }
    this.deltas = new Map();
    this.startAt = this.ctx.now();
    this.answerLen = this.answerMs(T.answer);
    this.say(`${this.mult > 1 ? 'Last question, double points! ' : ''}${this.q.q}`);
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
    this.ctx.sfx('reveal');
    const right = [...this.deltas.keys()];
    const fastest = right.sort((x, y) => this.answers.get(x).ms - this.answers.get(y).ms)[0];
    const ans = this.q.options.find((o) => o.id === this.q.answer).label;
    if (!right.length) this.say(`It's ${ans}! Nobody got that one.`);
    else this.say(`It's ${ans}! Fastest right answer: ${this.names([fastest])}.`);
    this.setPhase('reveal', T.reveal, () => this.nextRound());
  }

  onPlayerInput(pid, a) {
    if (this.phase !== 'answer' || a.type !== 'choose' || a.id !== this.inputId) return { ok: false, error: 'Too late!' };
    if (this.answers.has(pid)) return { ok: false, error: 'You already answered' };
    if (!this.q.options.some((o) => o.id === a.choice)) return { ok: false, error: 'Pick an option' };
    const ms = Math.max(0, this.ctx.now() - (this.ctx.rtt(pid) || 100) / 2 - this.startAt);
    this.answers.set(pid, { choice: a.choice, ms });
    this.ctx.sfx('submit');
    if (this.everyone()) this.ctx.setTimeout(() => this.reveal(), 600);
    return { ok: true };
  }

  everyone() { const a = this.ctx.activePlayers(); return a.length > 0 && a.every((p) => this.answers.has(p.id)); }
  onPlayerDrop() { if (this.phase === 'answer' && this.everyone()) this.reveal(); }

  getControllerView(pid) {
    const label = `Question ${this.round} of ${ROUNDS}${this.mult > 1 ? ' · double points' : ''}`;
    if (this.phase === 'intro') return { type: 'wait', emoji: '🧠', title: 'Trivia Dash', message: 'Answer fast. Speed earns bonus points!', haptic: { id: 'td-intro', pattern: [30] } };
    if (this.phase === 'answer') {
      const mine = this.answers.get(pid);
      if (mine) return { type: 'wait', emoji: '🤞', title: 'Locked in', message: this.q.options.find((o) => o.id === mine.choice).label, sub: 'Waiting for the others…', deadline: this.deadline };
      return { type: 'choices', id: this.inputId, title: label, prompt: this.q.q, options: this.q.options, deadline: this.deadline, haptic: { id: this.inputId, pattern: [30] } };
    }
    const mine = this.answers.get(pid);
    const gain = this.deltas.get(pid) || 0;
    const ans = this.q.options.find((o) => o.id === this.q.answer).label;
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
    const players = this.ctx.activePlayers();
    const header = h('div.game-header', h('span.game-chip', `🧠 Trivia Dash${this.round ? ` · ${this.round}/${ROUNDS}` : ''}`),
      this.q ? h('span.game-chip', this.q.cat) : null,
      this.mult > 1 && this.round ? h('span.game-chip.hot', 'Double points') : null,
      this.phase === 'answer' ? timer(this.deadline) : null);
    let body;
    if (this.phase === 'intro') body = phaseTitle('Trivia Dash', 'Right answers score 500. Fast right answers score up to 1000!');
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
        revealed ? this.gains() : progressRow(players, new Set(this.answers.keys())));
    }
    return h('div.game.trivia', { key: 'trivia' }, header, h('div.game-body', { key: `${this.phase}-${this.round}` }, body));
  }
}
