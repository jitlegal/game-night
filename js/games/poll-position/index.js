/**
 * Poll Position: a yes/no question about the room ("Have you ever been on a plane?"). Everyone answers
 * secretly, then guesses how many people said YES. Exact guess 1000, off by one 400, off by two 100.
 * 6 rounds, the last worth double. "Open book" mode also shows who said what.
 */
import { h } from '../../core/vdom.js';
import { GameModule } from '../../engine/game-module.js';
import { avatar, leaderboard, phaseTitle, progressRow, timer } from '../../ui/components.js';
import { freshPick } from '../shared/pool.js';
import { POLLS } from './questions.js';

const ROUNDS = 6;
const T = { intro: 3500, answer: 30000, reveal: 8000, scores: 4500 };
const PTS = [1000, 400, 100]; // by how far off the guess was

export default class PollPosition extends GameModule {
  static meta = { id: 'poll', category: 'social', title: 'Poll Position', tagline: 'Answer yes or no, then guess how many said yes.', icon: '📊', minPlayers: 3, maxPlayers: 10,
    variants: [
      { id: 'classic', label: 'Secret ballot', desc: 'Answers stay anonymous. Only the count is shown.' },
      { id: 'open', label: 'Open book', desc: 'The TV shows who said yes and who said no.' },
    ] };

  constructor(ctx) {
    super(ctx);
    this.open = ctx.variant === 'open';
    this.qs = freshPick('poll', POLLS, ROUNDS).picked;
    this.round = 0;
  }

  onStart() {
    const n = this.ctx.activePlayers().length;
    this.prefetch(['Answer, then guess how many of you said yes.', ...this.qs, 'Nobody guessed it exactly.', ...Array.from({ length: n + 1 }, (_, i) => `${i} out of ${n} said yes!`)]);
    this.nextRound();
  }
  get mult() { return this.round === ROUNDS ? 2 : 1; }
  get q() { return this.qs[this.round - 1]; }
  id(kind) { return `pp-${kind}-${this.round}`; }

  nextRound() {
    this.round++;
    if (this.round > ROUNDS) { this.ctx.end(); return; }
    this.players = this.ctx.activePlayers().map((p) => p.id);
    this.answers = new Map(); // pid -> true/false
    this.guesses = new Map(); // pid -> number
    this.deltas = new Map();
    this.say(`${this.mult > 1 ? 'Final round, double points!' : `Round ${this.round}.`} ${this.q} Answer, then guess how many of you said yes.`);
    this.setPhase('intro', T.intro, () => this.setPhase('answer', this.answerMs(T.answer), () => this.reveal()));
  }

  reveal() {
    if (this.phase !== 'answer') return;
    this.yes = [...this.answers.values()].filter(Boolean).length;
    for (const [pid, g] of this.guesses) {
      const pts = (PTS[Math.abs(g - this.yes)] || 0) * this.mult;
      if (pts) { this.deltas.set(pid, pts); this.ctx.addPoints(pid, pts); }
    }
    this.ctx.sfx('reveal');
    const exact = [...this.guesses].filter(([, g]) => g === this.yes).map(([pid]) => pid);
    const n = this.answers.size;
    this.say(`${this.yes} out of ${n} said yes! ${exact.length ? `Spot on: ${this.names(exact)}.` : 'Nobody guessed it exactly.'}`);
    this.setPhase('reveal', T.reveal, () => this.setPhase('scores', T.scores, () => this.nextRound()));
  }

  onPlayerInput(pid, a) {
    if (this.phase !== 'answer' || a.type !== 'choose' || !this.players.includes(pid)) return { ok: false, error: 'Too late!' };
    if (a.id === this.id('a')) {
      if (this.answers.has(pid)) return { ok: false, error: 'Already answered' };
      if (a.choice !== 'yes' && a.choice !== 'no') return { ok: false, error: 'Yes or no?' };
      this.answers.set(pid, a.choice === 'yes');
      return { ok: true };
    }
    if (a.id === this.id('g')) {
      if (!this.answers.has(pid)) return { ok: false, error: 'Answer the question first' };
      if (this.guesses.has(pid)) return { ok: false, error: 'Already guessed' };
      const g = Number(String(a.choice).slice(1));
      if (!Number.isInteger(g) || g < 0 || g > this.players.length) return { ok: false, error: 'Pick a number' };
      this.guesses.set(pid, g);
      this.ctx.sfx('submit');
      if (this.everyone()) this.ctx.setTimeout(() => this.reveal(), 700);
      return { ok: true };
    }
    return { ok: false, error: 'Too late!' };
  }

  pending() { return this.phase === 'answer' ? this.ctx.activePlayers().filter((p) => this.players.includes(p.id) && !this.guesses.has(p.id)).map((p) => p.id) : null; }
  everyone() { const a = this.ctx.activePlayers().filter((p) => this.players.includes(p.id)); return a.length > 0 && a.every((p) => this.guesses.has(p.id)); }
  onPlayerDrop() { if (this.phase === 'answer' && this.everyone()) this.reveal(); }

  getControllerView(pid) {
    const label = `Round ${this.round} of ${ROUNDS}${this.mult > 1 ? ' · double points' : ''}`;
    if (!this.players?.includes(pid)) return { type: 'wait', emoji: '⏳', title: 'Sit tight', message: 'You can join in next round.' };
    switch (this.phase) {
      case 'intro':
        return { type: 'wait', emoji: '📊', title: label, message: this.q, haptic: { id: this.id('h'), pattern: [30] } };
      case 'answer':
        if (!this.answers.has(pid)) return { type: 'choices', id: this.id('a'), title: `${label} · ${this.open ? 'everyone will see your answer' : 'your answer is secret'}`, prompt: this.q, deadline: this.deadline,
          options: [{ id: 'yes', label: '👍 Yes', color: '#06d6a0' }, { id: 'no', label: '👎 No', color: '#ef476f' }], grid: true };
        if (!this.guesses.has(pid)) return { type: 'choices', id: this.id('g'), title: `You said ${this.answers.get(pid) ? 'YES' : 'NO'}`, prompt: `How many of the ${this.players.length} players said YES?`, deadline: this.deadline, grid: true,
          options: Array.from({ length: this.players.length + 1 }, (_, i) => ({ id: `n${i}`, label: String(i) })) };
        return { type: 'wait', emoji: '🤔', title: `Your guess: ${this.guesses.get(pid)}`, message: `You said ${this.answers.get(pid) ? 'yes' : 'no'}`, sub: 'Waiting for the others…', deadline: this.deadline };
      case 'reveal':
      case 'scores': {
        const gain = this.deltas.get(pid) || 0;
        const g = this.guesses.get(pid);
        return { type: 'wait', emoji: g === this.yes ? '🎯' : gain ? '👌' : '🙃', title: gain ? `+${gain}` : 'No points', message: `${this.yes} said yes`, sub: g === undefined ? 'You did not guess' : `You guessed ${g}` };
      }
      default:
        return { type: 'wait', emoji: '📊', title: 'Poll Position' };
    }
  }

  getHostView() {
    const header = h('div.game-header', h('span.game-chip', `📊 Poll Position${this.open ? ' · Open book' : ''} · Round ${this.round}/${ROUNDS}`),
      this.mult > 1 ? h('span.game-chip.hot', 'Double points') : null,
      this.phase === 'answer' ? timer(this.deadline) : null);
    const people = this.players.map((id) => this.ctx.player(id)).filter(Boolean);
    let body;
    if (this.phase === 'intro') body = h('div.ff-stage', phaseTitle(`Round ${this.round}`, 'Answer yes or no, then guess how many said yes.'), h('div.prompt-card', this.q));
    else if (this.phase === 'answer') {
      body = h('div.ff-stage', h('div.prompt-card', this.q),
        h('p.hint', 'Answer on your phone, then guess how many people said YES.'),
        progressRow(this.ctx.activePlayers().filter((p) => this.players.includes(p.id)), new Set(this.guesses.keys())));
    } else if (this.phase === 'reveal') {
      const n = this.answers.size;
      body = h('div.ff-stage', h('div.prompt-card.small', this.q),
        h('div.pp-count', h('span.pp-yes', String(this.yes)), h('span.pp-of', `of ${n} said YES`)),
        this.open ? h('div.pp-sides',
          h('div.pp-side.yes', h('strong', '👍 Yes'), h('div.pp-who', people.filter((p) => this.answers.get(p.id) === true).map((p) => avatar(p, { size: 'sm' })))),
          h('div.pp-side.no', h('strong', '👎 No'), h('div.pp-who', people.filter((p) => this.answers.get(p.id) === false).map((p) => avatar(p, { size: 'sm' }))))) : null,
        h('div.pp-guesses', people.filter((p) => this.guesses.has(p.id)).sort((a, b) => Math.abs(this.guesses.get(a.id) - this.yes) - Math.abs(this.guesses.get(b.id) - this.yes)).map((p, i) =>
          h(`div.pp-guess${this.guesses.get(p.id) === this.yes ? '.exact' : ''}`, { key: p.id, style: { '--i': String(i) } },
            avatar(p, { size: 'xs' }), h('span.pp-num', String(this.guesses.get(p.id))), this.deltas.get(p.id) ? h('span.lb-delta', `+${this.deltas.get(p.id)}`) : null))));
    } else body = h('div.ff-stage', h('h2.section-title', 'Scores'), leaderboard(this.ctx.gameScores(), { deltas: this.deltas }));
    return h('div.game.poll', { key: 'poll' }, header, h('div.game-body', { key: `${this.phase}-${this.round}` }, body));
  }
}
