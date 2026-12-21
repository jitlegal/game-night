/**
 * Fake Facts: bluffing trivia. The screen shows a true fact with a blank; players write convincing
 * lies, then try to pick the truth from the lineup. 3 rounds, the last one worth double.
 */
import { h } from '../../core/vdom.js';
import { shuffle } from '../../core/util.js';
import { GameModule } from '../../engine/game-module.js';
import { BluffRound, revealLine } from '../shared/bluff.js';
import { leaderboard, phaseTitle, progressRow, promptText, revealCard, timer } from '../../ui/components.js';
import { PROMPTS } from './prompts.js';
import { freshPick } from '../shared/pool.js';

const ROUNDS = 3;
const T = { intro: 3500, write: 60000, vote: 30000, reveal: 4000, scores: 6000 };

/** Reads a fill-in-the-blank prompt aloud. */
export function spoken(q) { return q.replace(/_{2,}/g, 'blank'); }

export default class FakeFacts extends GameModule {
  static meta = { id: 'fakefacts', category: 'create', title: 'Fake Facts', tagline: 'Bluff your friends with believable lies', icon: '🤥', minPlayers: 2, maxPlayers: 10 };

  constructor(ctx) {
    super(ctx);
    this.prompts = freshPick('fakefacts', PROMPTS, ROUNDS).picked;
    this.round = 0;
  }

  onStart() { this.prefetch(['Final round! Everything is worth double.', ...this.prompts.map((p) => spoken(p.q)), 'Pens down! Now find the truth.']); this.nextRound(); }

  get mult() { return this.round === ROUNDS ? 2 : 1; }
  inputId(kind) { return `ff-${this.round}-${kind}`; }

  nextRound() {
    this.round++;
    if (this.round > ROUNDS) { this.ctx.end(); return; }
    this.q = this.prompts[this.round - 1];
    this.bluff = new BluffRound({ truth: this.q.a, alts: this.q.alt || [], houseLies: this.q.decoys });
    this.result = null;
    this.say(this.mult > 1 ? 'Final round! Everything is worth double. ' + spoken(this.q.q) : `Round ${this.round}. ${spoken(this.q.q)}`);
    this.setPhase('intro', T.intro, () => this.startWrite());
  }

  startWrite() { this.setPhase('write', this.answerMs(T.write), () => this.startVote()); }

  startVote() {
    this.bluff.buildOptions();
    this.say('Pens down! Now find the truth.');
    this.setPhase('vote', this.answerMs(T.vote), () => this.startReveal());
  }

  startReveal() {
    this.result = this.bluff.score({ truthPts: 1000 * this.mult, foolPts: 500 * this.mult });
    this.step = 0;
    this.showStep();
  }

  showStep() {
    const s = this.result.steps[this.step];
    this.ctx.sfx(s.truth ? 'reveal' : 'boo');
    this.say(revealLine(s, (ids) => this.names(ids)));
    this.setPhase('reveal', T.reveal, () => {
      this.step++;
      if (this.step < this.result.steps.length) this.showStep();
      else this.showScores();
    });
  }

  showScores() {
    for (const [pid, n] of this.result.deltas) this.ctx.addPoints(pid, n);
    this.setPhase('scores', T.scores, () => this.nextRound());
  }

  /* ----------------------------------------------------------- input */

  pending() {
    const set = this.phase === 'write' ? this.bluff?.lies : this.phase === 'vote' ? this.bluff?.votes : null;
    return set ? this.ctx.activePlayers().filter((p) => !set.has(p.id)).map((p) => p.id) : null;
  }
  everyone(set) { return this.ctx.activePlayers().every((p) => set.has(p.id)); }

  onPlayerInput(pid, a) {
    if (this.phase === 'write' && a.type === 'submit' && a.id === this.inputId('lie')) {
      const r = this.bluff.addLie(pid, a.text);
      if (r.ok) {
        this.ctx.sfx('submit');
        if (this.everyone(new Set(this.bluff.lies.keys()))) this.ctx.setTimeout(() => this.phase === 'write' && this.startVote(), 800);
      }
      return r;
    }
    if (this.phase === 'vote' && a.type === 'choose' && a.id === this.inputId('vote')) {
      const r = this.bluff.vote(pid, String(a.choice));
      if (r.ok) {
        this.ctx.sfx('submit');
        if (this.everyone(new Set(this.bluff.votes.keys()))) this.ctx.setTimeout(() => this.phase === 'vote' && this.startReveal(), 800);
      }
      return r;
    }
    return { ok: false, error: 'Too late!' };
  }

  onPlayerDrop() {
    if (this.phase === 'write' && this.ctx.activePlayers().length && this.everyone(new Set(this.bluff.lies.keys()))) this.startVote();
    else if (this.phase === 'vote' && this.ctx.activePlayers().length && this.everyone(new Set(this.bluff.votes.keys()))) this.startReveal();
  }

  /* ----------------------------------------------------------- views */

  getControllerView(pid) {
    const roundLabel = `Round ${this.round} of ${ROUNDS}${this.mult > 1 ? ' · double points' : ''}`;
    switch (this.phase) {
      case 'intro':
        return { type: 'wait', emoji: '🤥', title: roundLabel, message: 'Look at the big screen', haptic: { id: `ff-${this.round}`, pattern: [30] } };
      case 'write':
        if (this.bluff.lies.has(pid)) return { type: 'wait', emoji: '🤫', title: 'Lie submitted', message: `"${this.bluff.lies.get(pid)}"`, sub: 'Waiting for the others…', deadline: this.deadline };
        return { type: 'text', id: this.inputId('lie'), title: roundLabel, prompt: this.q.q, placeholder: 'Write a believable lie', maxLength: 40,
          submitLabel: 'Submit lie', suggestions: this.q.decoys, deadline: this.deadline };
      case 'vote': {
        if (this.bluff.votes.has(pid)) return { type: 'wait', emoji: '🗳️', title: 'Vote locked in', message: 'Waiting for the others…', deadline: this.deadline };
        return { type: 'choices', id: this.inputId('vote'), title: 'Find the truth', prompt: this.q.q, deadline: this.deadline,
          options: this.bluff.options.map((o) => {
            const mine = o.authors.includes(pid);
            return { id: o.id, label: o.text, disabled: mine, note: mine ? 'your lie' : '' };
          }) };
      }
      case 'reveal':
        return { type: 'wait', key: 'ff-eyes', emoji: '👀', title: 'Eyes on the TV', message: 'The answers are being revealed…' };
      case 'scores': {
        const voted = this.bluff.options.find((o) => o.id === this.bluff.votes.get(pid));
        const gain = this.result?.deltas.get(pid) || 0;
        let message = 'Watch the screen';
        if (voted?.truth) message = 'You found the truth!';
        else if (voted) message = `You fell for "${voted.text}"`;
        else if (this.bluff.votes.size) message = 'You did not vote';
        return { type: 'wait', emoji: voted?.truth ? '🎯' : '🙈', title: gain ? `+${gain} this round` : 'No points this round', message };
      }
      default:
        return { type: 'wait', title: 'Look at the big screen' };
    }
  }

  getHostView() {
    const players = this.ctx.activePlayers();
    const pOf = (id) => this.ctx.player(id);
    const header = h('div.game-header', h('span.game-chip', `🤥 Fake Facts · Round ${this.round}/${ROUNDS}`), this.mult > 1 ? h('span.game-chip.hot', 'Double points') : null, timer(this.deadline));
    let body;
    switch (this.phase) {
      case 'intro':
        body = phaseTitle(`Round ${this.round}`, this.mult > 1 ? 'Final round. Everything is worth double!' : 'Write a lie so good your friends pick it.');
        break;
      case 'write':
        body = h('div.ff-stage',
          h('div.prompt-card', promptText(this.q.q)),
          h('p.hint', 'Write a believable fake answer on your phone'),
          progressRow(players, new Set(this.bluff.lies.keys())));
        break;
      case 'vote':
        body = h('div.ff-stage',
          h('div.prompt-card.small', promptText(this.q.q)),
          h(`div.options-grid${this.bluff.options.length > 6 ? '.many' : ''}`, this.bluff.options.map((o, i) => h('div.option', { key: o.id, style: { '--i': String(i) } },
            h('span.option-letter', String.fromCharCode(65 + i)), h('span.option-text', o.text)))),
          progressRow(players, new Set(this.bluff.votes.keys())));
        break;
      case 'reveal': {
        const s = this.result.steps[this.step];
        body = h('div.ff-stage',
          h('div.prompt-card.small', promptText(this.q.q, s.truth ? this.q.a : null)),
          revealCard(s, pOf));
        break;
      }
      case 'scores':
        body = h('div.ff-stage', h('h2.section-title', 'Scores'), leaderboard(this.ctx.gameScores(), { deltas: this.result?.deltas }));
        break;
      default:
        body = null;
    }
    return h('div.game.fakefacts', { key: 'fakefacts' }, header, h('div.game-body', { key: `${this.phase}-${this.round}-${this.step || 0}` }, body));
  }
}

