/**
 * Most Likely To: "Who is most likely to survive a zombie apocalypse?" Everyone votes for a player
 * in the room (yourself included). Vote with the majority to score; tied top picks all count.
 * 5 rounds, the last worth double.
 * "Would you rather" mode: two choices instead of players. Pick the one the room picks.
 */
import { h } from '../../core/vdom.js';
import { GameModule } from '../../engine/game-module.js';
import { avatar, leaderboard, phaseTitle, progressRow, timer } from '../../ui/components.js';
import { freshPick } from '../shared/pool.js';
import { PROMPTS } from './questions.js';
import { WYR } from './would-you-rather.js';

const ROUNDS = 5;
const T = { intro: 3500, answer: 20000, reveal: 7000, scores: 4500 };
const MAJORITY_PTS = 1000;

export default class MostLikely extends GameModule {
  static meta = { id: 'mostlikely', category: 'social', title: 'Most Likely To', tagline: 'Vote for a friend. Side with the majority.', icon: '👉', minPlayers: 3, maxPlayers: 10,
    variants: [
      { id: 'classic', label: 'Most likely to', desc: 'Who is most likely to...? Vote for a player.' },
      { id: 'wyr', label: 'Would you rather', desc: 'Pick one of two options. Score by picking what the room picks.' },
    ] };

  constructor(ctx) {
    super(ctx);
    this.wyr = ctx.variant === 'wyr';
    this.prompts = this.wyr ? freshPick('wyr', WYR.map((p) => p.join('|')), ROUNDS).picked.map((p) => p.split('|'))
      : freshPick('mostlikely', PROMPTS, ROUNDS).picked;
    this.round = 0;
  }

  onStart() {
    this.prefetch(this.prompts.map((_, i) => { this.round = i + 1; return this.q; }));
    this.round = 0;
    if (!this.wyr) this.prefetch(this.ctx.activePlayers().map((p) => `The room has spoken: ${p.name}!`));
    this.nextRound();
  }
  get mult() { return this.round === ROUNDS ? 2 : 1; }
  get inputId() { return `ml-${this.round}`; }
  get q() {
    const p = this.prompts[this.round - 1];
    return this.wyr ? `Would you rather ${p[0]}, or ${p[1]}?` : `Who is most likely to ${p}?`;
  }
  /** Display for a candidate: a player, or one of the two would-you-rather options. */
  cand(id) {
    if (!this.wyr) return this.ctx.player(id);
    const i = id === 'a' ? 0 : 1;
    return { id, name: this.prompts[this.round - 1][i], avatar: i ? '🅱️' : '🅰️', color: i ? '#ef476f' : '#118ab2', option: true };
  }

  nextRound() {
    this.round++;
    if (this.round > ROUNDS) { this.ctx.end(); return; }
    this.candidates = this.wyr ? ['a', 'b'] : this.ctx.activePlayers().map((p) => p.id);
    this.votes = new Map(); // voter -> candidate
    this.deltas = new Map();
    this.say(`${this.mult > 1 ? 'Final round, double points!' : `Round ${this.round}.`} ${this.q}`);
    this.setPhase('intro', T.intro, () => this.setPhase('answer', this.answerMs(T.answer), () => this.reveal()));
  }

  counts() {
    const c = new Map(this.candidates.map((id) => [id, 0]));
    for (const v of this.votes.values()) c.set(v, (c.get(v) || 0) + 1);
    return c;
  }

  reveal() {
    if (this.phase !== 'answer') return;
    const c = this.counts();
    const top = Math.max(0, ...c.values());
    this.winners = new Set(top > 0 ? [...c].filter(([, n]) => n === top).map(([id]) => id) : []);
    for (const [voter, pick] of this.votes) if (this.winners.has(pick)) this.deltas.set(voter, MAJORITY_PTS * this.mult);
    for (const [pid, n] of this.deltas) this.ctx.addPoints(pid, n);
    this.ctx.sfx('reveal');
    const names = this.wyr ? [...this.winners].map((id) => this.cand(id).name).join(' and ') : this.names([...this.winners]);
    if (!this.winners.size) this.say('Nobody voted? Come on!');
    else if (this.winners.size === 1) this.say(this.wyr ? `The room would rather ${names}!` : `The room has spoken: ${names}!`);
    else this.say(`It's a tie between ${names}!`);
    this.setPhase('reveal', T.reveal, () => this.setPhase('scores', T.scores, () => this.nextRound()));
  }

  onPlayerInput(pid, a) {
    if (this.phase !== 'answer' || a.type !== 'choose' || a.id !== this.inputId) return { ok: false, error: 'Too late!' };
    if (this.votes.has(pid)) return { ok: false, error: 'You already voted' };
    const target = String(a.choice).slice(2);
    if (!this.candidates.includes(target)) return { ok: false, error: 'Pick a player' };
    this.votes.set(pid, target);
    this.ctx.sfx('submit');
    if (this.everyone()) this.ctx.setTimeout(() => this.reveal(), 700);
    return { ok: true };
  }

  pending() { return this.phase === 'answer' ? this.ctx.activePlayers().filter((p) => !this.votes.has(p.id)).map((p) => p.id) : null; }
  everyone() { const a = this.ctx.activePlayers(); return a.length > 0 && a.every((p) => this.votes.has(p.id)); }
  onPlayerDrop() { if (this.phase === 'answer' && this.everyone()) this.reveal(); }

  getControllerView(pid) {
    const label = `Round ${this.round} of ${ROUNDS}${this.mult > 1 ? ' · double points' : ''}`;
    switch (this.phase) {
      case 'intro':
        return { type: 'wait', emoji: '👉', title: label, message: this.wyr ? 'Pick the option you think most of the room will pick.' : "Vote for who you think the room will pick. Yes, you can pick yourself.", haptic: { id: this.inputId, pattern: [30] } };
      case 'answer': {
        if (this.votes.has(pid)) return { type: 'wait', emoji: '🤞', title: 'Vote locked in', message: this.cand(this.votes.get(pid))?.name || '', sub: 'Waiting for the others…', deadline: this.deadline };
        return { type: 'choices', id: this.inputId, title: label, prompt: this.q, deadline: this.deadline,
          options: this.candidates.map((id) => this.cand(id)).filter(Boolean).map((p) => ({ id: `p:${p.id}`, label: `${p.avatar} ${p.name}${p.id === pid ? ' (you)' : ''}` })) };
      }
      case 'reveal':
        return { type: 'wait', emoji: '👀', title: 'Eyes on the TV', message: 'Counting the votes…' };
      default: {
        const gain = this.deltas.get(pid) || 0;
        const picked = this.winners?.has(pid);
        if (!this.votes.has(pid)) return { type: 'wait', emoji: '😴', title: 'You did not vote', message: picked ? 'But the room picked you! 😄' : 'Look at the big screen' };
        if (this.wyr) return { type: 'wait', emoji: gain ? '🙌' : '🦄', title: gain ? `+${gain} · with the majority` : 'Against the crowd', message: gain ? 'You read the room perfectly.' : 'Bold choice. No points though.' };
        return { type: 'wait', emoji: picked ? '😳' : gain ? '🙌' : '🦄', title: gain ? `+${gain} · with the majority` : 'Against the crowd', message: picked ? 'The room picked YOU!' : gain ? 'You read the room perfectly.' : 'Bold choice. No points though.' };
      }
    }
  }

  getHostView() {
    const header = h('div.game-header', h('span.game-chip', `👉 ${this.wyr ? 'Would You Rather' : 'Most Likely To'} · Round ${this.round}/${ROUNDS}`),
      this.mult > 1 ? h('span.game-chip.hot', 'Double points') : null, this.phase === 'answer' ? timer(this.deadline) : null);
    const people = this.candidates.map((id) => this.cand(id)).filter(Boolean);
    let body;
    if (this.phase === 'intro') body = h('div.ff-stage', phaseTitle(`Round ${this.round}`, 'Vote with the majority to score.'), h('div.prompt-card', this.q));
    else if (this.phase === 'answer') {
      body = h('div.ff-stage', h('div.prompt-card', this.q),
        this.wyr ? h('div.wyr-pair', people.map((p) => h('div.wyr-opt', { key: p.id, style: { '--c': p.color } }, h('span.wyr-letter', p.avatar), p.name))) : null,
        h('p.hint', this.wyr ? 'Pick on your phone. Score by matching the majority.' : 'Vote on your phone. You can pick yourself.'),
        progressRow(this.ctx.activePlayers(), new Set(this.votes.keys())));
    } else if (this.phase === 'reveal') {
      const c = this.counts();
      const max = Math.max(1, ...c.values());
      const rows = people.filter((p) => this.wyr || c.get(p.id) > 0).sort((a, b) => c.get(b.id) - c.get(a.id));
      body = h('div.ff-stage', h('div.prompt-card.small', this.q),
        h('div.mr-bars', rows.map((p, i) => {
          const voters = [...this.votes].filter(([, v]) => v === p.id).map(([id]) => this.ctx.player(id)).filter(Boolean);
          return h(`div.mr-row${this.winners.has(p.id) ? '.win' : ''}`, { key: p.id, style: { '--i': String(i) } },
            h('div.mr-label', p.option ? h('span.wyr-name', `${p.avatar} ${p.name}`) : avatar(p, { size: 'sm' }), h('span.mr-count', `${c.get(p.id)} vote${c.get(p.id) === 1 ? '' : 's'}`)),
            h('div.mr-track', h('div.mr-fill', { style: { width: `${(c.get(p.id) / max) * 100}%` } })),
            h('div.mr-voters', voters.map((v) => avatar(v, { size: 'xs', label: false }))));
        })));
    } else body = h('div.ff-stage', h('h2.section-title', 'Scores'), leaderboard(this.ctx.gameScores(), { deltas: this.deltas }));
    return h('div.game.majority', { key: 'mostlikely' }, header, h('div.game-body', { key: `${this.phase}-${this.round}` }, body));
  }
}
