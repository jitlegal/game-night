/**
 * Majority Rules: a poll with no right answer. Everyone picks; whoever matches the most popular
 * choice scores. Tied top choices all count. 5 rounds, the last worth double.
 */
import { h } from '../../core/vdom.js';
import { shuffle } from '../../core/util.js';
import { GameModule } from '../../engine/game-module.js';
import { avatar, leaderboard, phaseTitle, progressRow, timer } from '../../ui/components.js';
import { POLLS } from './questions.js';
import { freshPick } from '../shared/pool.js';

const ROUNDS = 5;
const T = { intro: 3000, answer: 20000, reveal: 6000, scores: 4500 };
const MAJORITY_PTS = 1000;

export default class MajorityRules extends GameModule {
  static meta = { id: 'majority', title: 'Majority Rules', tagline: 'Pick what everyone else picks', icon: '🗳️', minPlayers: 3, maxPlayers: 10 };

  constructor(ctx) {
    super(ctx);
    this.polls = freshPick('majority', POLLS, ROUNDS).picked;
    this.round = 0;
  }

  onStart() { this.nextRound(); }
  get mult() { return this.round === ROUNDS ? 2 : 1; }
  get inputId() { return `mr-${this.round}`; }

  nextRound() {
    this.round++;
    if (this.round > ROUNDS) { this.ctx.end(); return; }
    this.poll = this.polls[this.round - 1];
    this.answers = new Map(); // pid -> option index
    this.deltas = new Map();
    this.say(`${this.mult > 1 ? 'Final round, double points!' : `Round ${this.round}.`} ${this.poll.q} Pick what everyone else will pick.`);
    this.setPhase('intro', T.intro, () => this.setPhase('answer', this.answerMs(T.answer), () => this.reveal()));
  }

  counts() {
    const c = this.poll.options.map(() => 0);
    for (const i of this.answers.values()) c[i]++;
    return c;
  }

  reveal() {
    const c = this.counts();
    const top = Math.max(...c);
    this.winners = new Set(top > 0 ? c.map((n, i) => (n === top ? i : -1)).filter((i) => i >= 0) : []);
    for (const [pid, i] of this.answers) if (this.winners.has(i)) this.deltas.set(pid, MAJORITY_PTS * this.mult);
    for (const [pid, n] of this.deltas) this.ctx.addPoints(pid, n);
    this.ctx.sfx('reveal');
    const tops = [...this.winners].map((i) => this.poll.options[i]);
    if (!tops.length) this.say('Nobody answered? Come on!');
    else if (tops.length === 1) this.say(`The crowd has spoken: ${tops[0]}!`);
    else this.say(`A split decision! ${tops.join(' and ')} tie for the top.`);
    this.setPhase('reveal', T.reveal, () => this.setPhase('scores', T.scores, () => this.nextRound()));
  }

  onPlayerInput(pid, a) {
    if (this.phase !== 'answer' || a.type !== 'choose' || a.id !== this.inputId) return { ok: false, error: 'Too late!' };
    if (this.answers.has(pid)) return { ok: false, error: 'You already answered' };
    const i = Number(String(a.choice).slice(1));
    if (!Number.isInteger(i) || i < 0 || i >= this.poll.options.length) return { ok: false, error: 'Pick an option' };
    this.answers.set(pid, i);
    this.ctx.sfx('submit');
    if (this.everyone()) this.ctx.setTimeout(() => this.phase === 'answer' && this.reveal(), 700);
    return { ok: true };
  }

  everyone() { const a = this.ctx.activePlayers(); return a.length > 0 && a.every((p) => this.answers.has(p.id)); }
  onPlayerDrop() { if (this.phase === 'answer' && this.everyone()) this.reveal(); }

  getControllerView(pid) {
    const label = `Round ${this.round} of ${ROUNDS}${this.mult > 1 ? ' · double points' : ''}`;
    switch (this.phase) {
      case 'intro':
        return { type: 'wait', emoji: '🗳️', title: label, message: "Don't pick what you like. Pick what everyone else will pick!", haptic: { id: `mr-${this.round}`, pattern: [30] } };
      case 'answer':
        if (this.answers.has(pid)) return { type: 'wait', emoji: '🤞', title: 'Locked in', message: `"${this.poll.options[this.answers.get(pid)]}"`, sub: 'Waiting for the others…', deadline: this.deadline };
        return { type: 'choices', id: this.inputId, title: label, prompt: this.poll.q, deadline: this.deadline,
          options: this.poll.options.map((o, i) => ({ id: `o${i}`, label: o })) };
      default: {
        const mine = this.answers.get(pid);
        const gain = this.deltas.get(pid) || 0;
        if (mine == null) return { type: 'wait', emoji: '😴', title: 'You did not answer', message: 'Look at the big screen' };
        return { type: 'wait', emoji: gain ? '🙌' : '🦄', title: gain ? `+${gain} · with the crowd` : 'Unique!', message: gain ? 'You think like everyone else.' : 'You stood out from the crowd. No points though.' };
      }
    }
  }

  getHostView() {
    const players = this.ctx.activePlayers();
    const header = h('div.game-header', h('span.game-chip', `🗳️ Majority Rules · Round ${this.round}/${ROUNDS}`),
      this.mult > 1 ? h('span.game-chip.hot', 'Double points') : null, timer(this.deadline));
    let body;
    if (this.phase === 'intro') body = phaseTitle(`Round ${this.round}`, 'Score by picking the most popular answer.');
    else if (this.phase === 'answer') {
      body = h('div.ff-stage',
        h('div.prompt-card', this.poll.q),
        h('div.options-grid', this.poll.options.map((o, i) => h('div.option', { key: `o${i}`, style: { '--i': String(i) } }, h('span.option-letter', String.fromCharCode(65 + i)), h('span.option-text', o)))),
        progressRow(players, new Set(this.answers.keys())));
    } else if (this.phase === 'reveal') {
      const c = this.counts();
      const max = Math.max(1, ...c);
      body = h('div.ff-stage',
        h('div.prompt-card.small', this.poll.q),
        h('div.mr-bars', this.poll.options.map((o, i) => {
          const voters = [...this.answers].filter(([, v]) => v === i).map(([pid]) => this.ctx.player(pid)).filter(Boolean);
          return h(`div.mr-row${this.winners.has(i) ? '.win' : ''}`, { key: `r${i}`, style: { '--i': String(i) } },
            h('div.mr-label', o, h('span.mr-count', `${c[i]} vote${c[i] === 1 ? '' : 's'}`)),
            h('div.mr-track', h('div.mr-fill', { style: { width: `${(c[i] / max) * 100}%` } })),
            h('div.mr-voters', voters.map((p) => avatar(p, { size: 'xs', label: false }))));
        })));
    } else body = h('div.ff-stage', h('h2.section-title', 'Scores'), leaderboard(this.ctx.gameScores(), { deltas: this.deltas }));
    return h('div.game.majority', { key: 'majority' }, header, h('div.game-body', { key: `${this.phase}-${this.round}` }, body));
  }
}
