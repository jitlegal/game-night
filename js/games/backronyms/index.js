/**
 * Backronyms: the TV shows a theme and some letters, like "A breakfast cereal: B · F · T".
 * Everyone writes a phrase whose words start with those letters ("Bacon Flavored Toast"),
 * then votes for the best one. 500 points per vote; 3 rounds, the last worth double.
 */
import { h } from '../../core/vdom.js';
import { pick, shuffle } from '../../core/util.js';
import { GameModule } from '../../engine/game-module.js';
import { avatar, leaderboard, phaseTitle, progressRow, timer } from '../../ui/components.js';
import { freshPick } from '../shared/pool.js';
import { LETTERS, THEMES } from './data.js';

const ROUNDS = 3;
const LETTER_COUNTS = [3, 3, 4];
const T = { intro: 4500, write: 60000, vote: 25000, reveal: 7000, scores: 5000 };
const VOTE_PTS = 500;

export function drawLetters(n) {
  const out = [];
  while (out.length < n) {
    const l = pick([...LETTERS]);
    if (!out.includes(l)) out.push(l);
  }
  return out;
}

/** Checks a phrase against the letters. Short joining words (a, of, the…) may go between. */
export function checkPhrase(text, letters) {
  const words = String(text).trim().split(/\s+/).filter(Boolean);
  const filler = new Set(['a', 'an', 'the', 'of', 'and', 'in', 'on', 'to', 'for', 'with', '&', '-']);
  let i = 0;
  for (const w of words) {
    const first = w.replace(/^[^\p{L}\p{N}]+/u, '')[0];
    if (i < letters.length && first && first.toUpperCase() === letters[i]) { i++; continue; }
    if (filler.has(w.toLowerCase())) continue;
    return { ok: false, error: i < letters.length ? `Word ${i + 1} should start with ${letters[i]}` : 'Too many words' };
  }
  if (i < letters.length) return { ok: false, error: `You still need a word starting with ${letters[i]}` };
  return { ok: true };
}

export default class Backronyms extends GameModule {
  static meta = { id: 'backronyms', category: 'create', title: 'Backronyms', tagline: 'Turn random letters into the best phrase', icon: '🔠', minPlayers: 3, maxPlayers: 10,
    variants: [
      { id: 'classic', label: 'Classic', desc: 'Three rounds of 3, 3 and 4 letters.' },
      { id: 'big', label: 'Big words', desc: 'Three rounds of 4, 5 and 5 letters. More room for nonsense.' },
    ] };

  constructor(ctx) {
    super(ctx);
    this.themes = freshPick('backronyms', THEMES, ROUNDS).picked;
    this.round = 0;
  }

  onStart() { this.prefetch(['Pens down! Vote for your favorite.']); this.nextRound(); }
  get mult() { return this.round === ROUNDS ? 2 : 1; }
  get theme() { return this.themes[this.round - 1]; }

  nextRound() {
    this.round++;
    if (this.round > ROUNDS) { this.ctx.end(); return; }
    this.letters = drawLetters((this.ctx.variant === 'big' ? [4, 5, 5] : LETTER_COUNTS)[this.round - 1]);
    this.entries = new Map(); // pid -> phrase
    this.votes = new Map();   // voter -> author pid
    this.deltas = new Map();
    this.say(`${this.mult > 1 ? 'Final round, double points!' : `Round ${this.round}.`} ${this.theme}, using the letters ${this.letters.join(', ')}.`);
    this.setPhase('intro', T.intro, () => this.setPhase('write', this.answerMs(T.write), () => this.startVote()));
  }

  startVote() {
    if (this.phase !== 'write') return;
    this.options = shuffle([...this.entries].map(([pid, text]) => ({ pid, text })));
    if (this.options.length < 2) { this.reveal(); return; }
    this.say('Pens down! Vote for your favorite.');
    this.setPhase('vote', this.answerMs(T.vote), () => this.reveal());
  }

  reveal() {
    if (this.phase === 'reveal' || this.phase === 'scores') return;
    for (const author of this.votes.values()) this.deltas.set(author, (this.deltas.get(author) || 0) + VOTE_PTS * this.mult);
    for (const [pid, n] of this.deltas) this.ctx.addPoints(pid, n);
    this.ctx.sfx('reveal');
    const best = Math.max(0, ...this.deltas.values());
    const top = [...this.deltas].filter(([, n]) => n === best && n > 0).map(([pid]) => pid);
    if (top.length === 1) this.say(`The crowd loves "${this.entries.get(top[0])}" by ${this.names(top)}!`);
    else if (top.length > 1) this.say(`A tie at the top! ${this.names(top)} split the votes.`);
    else this.say('No votes this round. Tough crowd!');
    this.setPhase('reveal', T.reveal, () => this.setPhase('scores', T.scores, () => this.nextRound()));
  }

  pending() {
    if (this.phase === 'write') return this.ctx.activePlayers().filter((p) => !this.entries.has(p.id)).map((p) => p.id);
    if (this.phase === 'vote') return this.voters().filter((p) => !this.votes.has(p.id)).map((p) => p.id);
    return null;
  }
  voters() { return this.ctx.activePlayers().filter((p) => this.options?.some((o) => o.pid !== p.id)); }

  onPlayerInput(pid, a) {
    if (this.phase === 'write' && a.type === 'submit' && a.id === `bk-w-${this.round}`) {
      if (this.entries.has(pid)) return { ok: false, error: 'Already submitted' };
      const text = String(a.text || '').trim().replace(/\s+/g, ' ').slice(0, 60);
      const check = checkPhrase(text, this.letters);
      if (!check.ok) return check;
      const key = text.toLowerCase();
      if ([...this.entries.values()].some((t) => t.toLowerCase() === key)) return { ok: false, error: 'Someone already wrote that one!' };
      this.entries.set(pid, text);
      this.ctx.sfx('submit');
      if (this.ctx.activePlayers().every((p) => this.entries.has(p.id))) this.ctx.setTimeout(() => this.startVote(), 600);
      return { ok: true };
    }
    if (this.phase === 'vote' && a.type === 'choose' && a.id === `bk-v-${this.round}`) {
      if (this.votes.has(pid)) return { ok: false, error: 'You already voted' };
      const o = this.options.find((x) => `e-${x.pid}` === a.choice);
      if (!o) return { ok: false, error: 'Pick one of the phrases' };
      if (o.pid === pid) return { ok: false, error: "You can't vote for your own" };
      this.votes.set(pid, o.pid);
      this.ctx.sfx('submit');
      if (this.voters().every((p) => this.votes.has(p.id))) this.ctx.setTimeout(() => this.phase === 'vote' && this.reveal(), 600);
      return { ok: true };
    }
    return { ok: false, error: 'Too late!' };
  }

  onPlayerDrop() {
    const active = this.ctx.activePlayers();
    if (!active.length) return;
    if (this.phase === 'write' && active.every((p) => this.entries.has(p.id))) this.startVote();
    if (this.phase === 'vote' && this.voters().every((p) => this.votes.has(p.id))) this.reveal();
  }

  getControllerView(pid) {
    const label = `Round ${this.round} of ${ROUNDS}${this.mult > 1 ? ' · double points' : ''}`;
    const letters = this.letters.join(' · ');
    switch (this.phase) {
      case 'intro':
        return { type: 'wait', emoji: '🔠', title: label, message: `${this.theme}: ${letters}`, sub: 'Get ready to write a phrase with these first letters', haptic: { id: `bk-${this.round}`, pattern: [30] } };
      case 'write':
        if (this.entries.has(pid)) return { type: 'wait', emoji: '✍️', title: 'Submitted!', message: `"${this.entries.get(pid)}"`, sub: 'Waiting for the others…', deadline: this.deadline };
        return { type: 'text', id: `bk-w-${this.round}`, title: label, prompt: this.theme, letters: this.letters,
          placeholder: `e.g. ${this.letters.map((l) => `${l}…`).join(' ')}`, maxLength: 60, submitLabel: 'Submit phrase', deadline: this.deadline };
      case 'vote': {
        if (this.votes.has(pid)) return { type: 'wait', emoji: '🗳️', title: 'Voted!', message: 'Waiting for the others…', deadline: this.deadline };
        const opts = this.options.filter((o) => o.pid !== pid);
        if (!opts.length) return { type: 'wait', emoji: '👀', title: 'Look at the TV', message: 'Everyone is voting on the phrases' };
        return { type: 'choices', id: `bk-v-${this.round}`, title: 'Vote for the best one', prompt: `${this.theme}: ${letters}`,
          options: opts.map((o) => ({ id: `e-${o.pid}`, label: o.text })), deadline: this.deadline };
      }
      default: {
        const gain = this.deltas.get(pid) || 0;
        if (!this.entries.has(pid)) return { type: 'wait', emoji: '😴', title: 'No phrase this round', message: 'Look at the big screen' };
        return { type: 'wait', emoji: gain ? '🎉' : '🤷', title: gain ? `+${gain}` : 'No votes', message: `"${this.entries.get(pid)}"` };
      }
    }
  }

  getHostView() {
    const players = this.ctx.activePlayers();
    const header = h('div.game-header', h('span.game-chip', `🔠 Backronyms · Round ${this.round}/${ROUNDS}`),
      this.mult > 1 ? h('span.game-chip.hot', 'Double points') : null,
      this.phase === 'write' || this.phase === 'vote' ? timer(this.deadline) : null);
    const lettersRow = h('div.bk-letters', this.letters.map((l, i) => h('span', { key: String(i), style: { '--i': String(i) } }, l)));
    let body;
    if (this.phase === 'intro') body = h('div.ff-stage', h('div.bk-theme', this.theme), lettersRow, h('p.hint', 'Write a phrase whose words start with these letters, in order.'));
    else if (this.phase === 'write') body = h('div.ff-stage', h('div.bk-theme', this.theme), lettersRow, progressRow(players, new Set(this.entries.keys())));
    else if (this.phase === 'vote') {
      body = h('div.ff-stage', h('div.bk-theme.small', `${this.theme}: ${this.letters.join(' · ')}`),
        h('div.bk-entries', this.options.map((o, i) => h('div.bk-entry', { key: o.pid, style: { '--i': String(i) } }, o.text))),
        progressRow(this.voters(), new Set(this.votes.keys())));
    } else if (this.phase === 'reveal') {
      const rows = [...this.entries].map(([pid, text]) => ({ p: this.ctx.player(pid), text, votes: [...this.votes].filter(([, a]) => a === pid).map(([v]) => this.ctx.player(v)).filter(Boolean) }))
        .filter((r) => r.p).sort((a, b) => b.votes.length - a.votes.length);
      body = h('div.ff-stage', h('div.bk-theme.small', `${this.theme}: ${this.letters.join(' · ')}`),
        h('div.bk-entries', rows.map((r, i) => h(`div.bk-entry.revealed${i === 0 && r.votes.length ? '.win' : ''}`, { key: r.p.id, style: { '--i': String(i), '--c': r.p.color } },
          h('span.bk-text', r.text),
          h('span.bk-author', avatar(r.p, { size: 'xs' })),
          h('span.bk-votes', r.votes.map((p) => avatar(p, { size: 'xs', label: false })))))));
    } else body = h('div.ff-stage', h('h2.section-title', 'Scores'), leaderboard(this.ctx.gameScores(), { deltas: this.deltas }));
    return h('div.game.backronyms', { key: 'backronyms' }, header, h('div.game-body', { key: `${this.phase}-${this.round}` }, body));
  }
}
