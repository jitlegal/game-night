/**
 * Punchline Cards: a fill-in-the-blank card game with a rotating judge.
 * Each round the TV shows a prompt card ("My superpower is _____."). Everyone except the judge
 * picks the funniest answer card from their hand of 7. The TV reveals the picks anonymously and
 * the judge chooses a winner on their phone. Each player judges once (3 to 8 rounds).
 */
import { h } from '../../core/vdom.js';
import { shuffle } from '../../core/util.js';
import { GameModule } from '../../engine/game-module.js';
import { avatar, leaderboard, phaseTitle, progressRow, promptText, timer } from '../../ui/components.js';
import { freshPick } from '../shared/pool.js';
import { ANSWERS, PROMPTS } from './deck.js';

const HAND = 7;
const WIN_PTS = 1000;
const T = { intro: 4500, pick: 40000, judge: 40000, winner: 6500, scores: 5000 };

export default class PunchlineCards extends GameModule {
  static meta = { id: 'punchline', title: 'Punchline Cards', tagline: 'Play your funniest card. The judge picks a winner.', icon: '🃏', minPlayers: 3, maxPlayers: 10 };

  constructor(ctx) {
    super(ctx);
    this.round = 0;
    this.hands = new Map();
  }

  onStart() {
    this.judges = shuffle(this.ctx.activePlayers().map((p) => p.id));
    this.rounds = Math.max(3, Math.min(8, this.judges.length));
    this.prompts = freshPick('punchline', PROMPTS, this.rounds).picked;
    this.deck = shuffle(ANSWERS);
    this.say('Punchline Cards! Play your funniest card, and the judge picks the winner.');
    this.nextRound();
  }

  get mult() { return this.round === this.rounds ? 2 : 1; }
  get prompt() { return this.prompts[this.round - 1]; }

  draw() { if (!this.deck.length) this.deck = shuffle(ANSWERS.filter((a) => ![...this.hands.values()].some((hd) => hd.includes(a)))); return this.deck.pop(); }

  dealTo(pid) {
    const hand = this.hands.get(pid) || [];
    while (hand.length < HAND) hand.push(this.draw());
    this.hands.set(pid, hand);
  }

  nextRound() {
    this.round++;
    if (this.round > this.rounds) { this.ctx.end(); return; }
    const active = new Set(this.ctx.activePlayers().map((p) => p.id));
    // next judge who is still here; new players join the rotation at the end
    for (const p of active) if (!this.judges.includes(p)) this.judges.push(p);
    const live = this.judges.filter((id) => active.has(id));
    this.judge = live[(this.round - 1) % live.length];
    for (const pid of active) this.dealTo(pid);
    this.picks = new Map();  // pid -> card text
    this.order = null;       // shuffled reveal order
    this.winner = null;
    this.deltas = new Map();
    const judgeName = this.ctx.player(this.judge)?.name || 'The judge';
    this.say(`${this.mult > 1 ? 'Final round, double points! ' : ''}${judgeName} is the judge. ${this.prompt.replace(/_{2,}/g, 'blank')}`);
    this.setPhase('intro', T.intro, () => this.setPhase('pick', this.answerMs(T.pick), () => this.startJudging()));
  }

  players() { return this.ctx.activePlayers().filter((p) => p.id !== this.judge); }

  startJudging() {
    if (this.phase !== 'pick') return;
    if (this.picks.size === 0) { this.say('Nobody played a card!'); this.setPhase('scores', T.scores, () => this.nextRound()); return; }
    this.order = shuffle([...this.picks.keys()]);
    if (!this.ctx.isConnected(this.judge) || this.picks.size === 1) { this.chooseWinner(this.order[0]); return; }
    this.say(`Judge, pick your favorite.`);
    this.setPhase('judge', this.answerMs(T.judge), () => this.chooseWinner(this.order[0], true));
  }

  chooseWinner(pid, timedOut = false) {
    if (this.phase === 'winner' || this.phase === 'scores') return;
    this.winner = pid;
    const pts = WIN_PTS * this.mult;
    this.deltas.set(pid, pts);
    this.ctx.addPoints(pid, pts);
    this.ctx.sfx('win');
    const card = this.picks.get(pid);
    const name = this.ctx.player(pid)?.name || 'Someone';
    this.say(`${timedOut ? 'The judge ran out of time, so the first card wins! ' : ''}${this.prompt.replace(/_{2,}/g, card.replace(/\.$/, ''))} ${name} takes the point!`);
    this.setPhase('winner', T.winner, () => this.setPhase('scores', T.scores, () => this.nextRound()));
  }

  onPlayerInput(pid, a) {
    if (this.phase === 'pick' && a.type === 'choose' && a.id === `pc-pick-${this.round}`) {
      if (pid === this.judge) return { ok: false, error: "You're the judge this round" };
      if (this.picks.has(pid)) return { ok: false, error: 'You already played a card' };
      const hand = this.hands.get(pid) || [];
      const i = Number(String(a.choice).slice(1));
      if (!Number.isInteger(i) || !hand[i]) return { ok: false, error: 'Pick a card from your hand' };
      const [card] = hand.splice(i, 1);
      this.picks.set(pid, card);
      this.ctx.sfx('submit');
      if (this.players().every((p) => this.picks.has(p.id))) this.ctx.setTimeout(() => this.startJudging(), 700);
      return { ok: true };
    }
    if (this.phase === 'judge' && a.type === 'choose' && a.id === `pc-judge-${this.round}`) {
      if (pid !== this.judge) return { ok: false, error: 'Only the judge picks' };
      const target = String(a.choice).slice(2);
      if (!this.picks.has(target)) return { ok: false, error: 'Pick one of the cards' };
      this.chooseWinner(target);
      return { ok: true };
    }
    return { ok: false, error: 'Too late!' };
  }

  onPlayerJoin(pid) { if (this.hands.size) this.dealTo(pid); }
  onPlayerDrop() {
    if (this.phase === 'pick' && this.players().length && this.players().every((p) => this.picks.has(p.id))) this.startJudging();
    if (this.phase === 'judge' && !this.ctx.isConnected(this.judge)) this.chooseWinner(this.order[0], true);
  }

  getControllerView(pid) {
    const label = `Round ${this.round} of ${this.rounds}${this.mult > 1 ? ' · double points' : ''}`;
    const judgeName = this.ctx.player(this.judge)?.name || 'the judge';
    const isJudge = pid === this.judge;
    switch (this.phase) {
      case 'intro':
        return isJudge
          ? { type: 'wait', emoji: '⚖️', title: "You're the judge!", message: 'Sit back. You will pick the funniest card.', haptic: { id: `pc-j-${this.round}`, pattern: [40, 40, 40] } }
          : { type: 'wait', emoji: '🃏', title: label, message: `${judgeName} is judging this round`, haptic: { id: `pc-${this.round}`, pattern: [30] } };
      case 'pick': {
        if (isJudge) return { type: 'wait', emoji: '⚖️', title: "You're the judge", message: 'Waiting for everyone to play a card…', deadline: this.deadline };
        if (this.picks.has(pid)) return { type: 'wait', emoji: '🤫', title: 'Card played', message: `"${this.picks.get(pid)}"`, sub: 'Waiting for the others…', deadline: this.deadline };
        return { type: 'choices', id: `pc-pick-${this.round}`, title: `${label} · judge: ${judgeName}`, prompt: this.prompt, deadline: this.deadline,
          options: (this.hands.get(pid) || []).map((c, i) => ({ id: `c${i}`, label: c })) };
      }
      case 'judge':
        if (isJudge) return { type: 'choices', id: `pc-judge-${this.round}`, title: 'Pick the winner', prompt: this.prompt, deadline: this.deadline,
          options: this.order.map((p) => ({ id: `w:${p}`, label: this.picks.get(p) })) };
        return { type: 'wait', emoji: '🤞', title: `${judgeName} is choosing…`, message: this.picks.has(pid) ? `You played "${this.picks.get(pid)}"` : 'Look at the TV', deadline: this.deadline };
      default: {
        if (this.winner === pid) return { type: 'wait', emoji: '🏆', title: `+${this.deltas.get(pid)}`, message: 'The judge picked your card!' };
        return { type: 'wait', emoji: isJudge ? '⚖️' : '🃏', title: isJudge ? 'Good call, judge' : 'Not this time', message: 'Look at the TV' };
      }
    }
  }

  getHostView() {
    const judge = this.ctx.player(this.judge);
    const header = h('div.game-header', h('span.game-chip', `🃏 Punchline Cards · Round ${this.round}/${this.rounds}`),
      judge ? h('span.game-chip', '⚖️ Judge: ', judge.name) : null,
      this.mult > 1 ? h('span.game-chip.hot', 'Double points') : null,
      this.phase === 'pick' || this.phase === 'judge' ? timer(this.deadline) : null);
    const card = (fill) => h('div.pc-prompt', promptText(this.prompt, fill));
    let body;
    switch (this.phase) {
      case 'intro':
        body = h('div.ff-stage', judge ? h('div.pc-judge', avatar(judge, { size: 'md' }), h('span', 'is the judge')) : null, card(null));
        break;
      case 'pick':
        body = h('div.ff-stage', card(null), h('p.hint', 'Pick your funniest card on your phone.'), progressRow(this.players(), new Set(this.picks.keys())));
        break;
      case 'judge':
        body = h('div.ff-stage', card(null),
          h('div.pc-cards', this.order.map((p, i) => h('div.pc-card', { key: p, style: { '--i': String(i) } }, this.picks.get(p)))),
          h('p.hint', `${judge?.name || 'The judge'} is choosing on their phone…`));
        break;
      case 'winner': {
        const w = this.ctx.player(this.winner);
        body = h('div.ff-stage', card(this.picks.get(this.winner)),
          h('div.pc-cards', this.order.map((p, i) => {
            const who = this.ctx.player(p);
            return h(`div.pc-card.revealed${p === this.winner ? '.win' : ''}`, { key: p, style: { '--i': String(i), '--c': who?.color || '#fff' } },
              h('span', this.picks.get(p)), who ? h('span.pc-by', avatar(who, { size: 'xs' })) : null);
          })),
          w ? h('div.pc-winner', '🏆 ', w.name, ` +${this.deltas.get(this.winner)}`) : null);
        break;
      }
      default:
        body = h('div.ff-stage', h('h2.section-title', 'Scores'), leaderboard(this.ctx.gameScores(), { deltas: this.deltas }));
    }
    return h('div.game.punchline', { key: 'punchline' }, header, h('div.game-body', { key: `${this.phase}-${this.round}` }, body));
  }
}
