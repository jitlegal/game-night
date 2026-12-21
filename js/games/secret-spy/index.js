/**
 * Secret Spy: everyone's phone shows the same secret word, except one player who is the spy and only
 * sees the category. Everyone types a one-word clue, then the room votes on who the spy is.
 *   - Agents who vote for the spy score 500.
 *   - If the spy is not caught (a tie at the top counts as not caught), the spy scores 1500.
 *   - If the spy is caught, they get one guess at the word from a list: right scores them 1000,
 *     wrong gives every agent a 500 bonus.
 * One round per player (3 to 6), each with a different spy; the last round is worth double.
 * "Decoy word" mode: the spy is not told. They get a different word from the same category and
 * have to work out from the clues that their word is the odd one.
 */
import { h } from '../../core/vdom.js';
import { cleanText, shuffle } from '../../core/util.js';
import { GameModule } from '../../engine/game-module.js';
import { avatar, leaderboard, phaseTitle, progressRow, timer } from '../../ui/components.js';
import { freshPick } from '../shared/pool.js';
import { CATEGORIES } from './words.js';

const T = { intro: 7000, clue: 35000, clues: 8000, vote: 25000, accuse: 6500, guess: 20000, reveal: 7500, scores: 4500 };
const PTS = { vote: 500, escape: 1500, steal: 1000, team: 500 };
const GUESS_OPTIONS = 8;
const POOL = Object.entries(CATEGORIES).flatMap(([cat, words]) => words.map((w) => `${cat}|${w}`));

/** Lowercase letters and digits only, for comparing a clue with the secret word. */
export const norm = (s) => String(s).toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');

/** Why a clue is not allowed, or '' when it is fine. Agents may not say (part of) the word. */
export function clueProblem(clue, word, isSpy) {
  if (!clue) return 'Type a clue first';
  if (/\s/.test(clue)) return 'One word only!';
  if (!isSpy) {
    const c = norm(clue);
    const parts = word.split(/[\s-]+/).map(norm).filter((p) => p.length > 2);
    if (c === norm(word) || parts.some((p) => c.includes(p)) || (c.length > 3 && norm(word).includes(c))) return "Don't say the word! Try another clue.";
  }
  return '';
}

export default class SecretSpy extends GameModule {
  static meta = { id: 'secretspy', category: 'social', teams: false, title: 'Secret Spy', tagline: 'Everyone knows the word but one. Find the spy.', icon: '🕵️', minPlayers: 3, maxPlayers: 10,
    variants: [
      { id: 'classic', label: 'Classic', desc: 'The spy knows they are the spy, but only sees the category.' },
      { id: 'decoy', label: 'Decoy word', desc: 'The spy gets a different word and is not told. Even the spy has to work it out!' },
    ] };

  constructor(ctx) {
    super(ctx);
    const ids = ctx.activePlayers().map((p) => p.id);
    this.rounds = Math.min(6, Math.max(3, ids.length));
    this.spyOrder = [];
    while (this.spyOrder.length < this.rounds) this.spyOrder.push(...shuffle(ids));
    this.words = freshPick('secretspy', POOL, this.rounds).picked.map((s) => { const [cat, word] = s.split('|'); return { cat, word }; });
    this.round = 0;
    this.decoy = ctx.variant === 'decoy';
  }

  onStart() {
    this.prefetch(['Check your phone, and keep it secret!', 'Everyone, type one word that hints at the secret word. Not too obvious!',
      'Here are the clues. Which one sounds fishy?', 'Time to vote. Who is the spy?', ...this.words.map((w) => `The category is ${w.cat}.`)]);
    this.nextRound();
  }
  get mult() { return this.round === this.rounds ? 2 : 1; }
  get cat() { return this.words[this.round - 1].cat; }
  get word() { return this.words[this.round - 1].word; }
  inputId(kind) { return `ss-${kind}-${this.round}`; }

  nextRound() {
    this.round++;
    if (this.round > this.rounds) { this.ctx.end(); return; }
    this.players = this.ctx.activePlayers().map((p) => p.id);
    // Skip anyone who has left since the order was drawn.
    this.spy = this.spyOrder.slice(this.round - 1).find((id) => this.players.includes(id)) || shuffle(this.players)[0];
    this.clues = new Map();
    this.votes = new Map();
    this.guess = null;
    this.caught = false;
    this.deltas = new Map();
    this.spyWord = this.decoy ? shuffle(CATEGORIES[this.cat].filter((w) => w !== this.word))[0] : null;
    this.say(`${this.mult > 1 ? 'Final round, double points!' : `Round ${this.round}.`} The category is ${this.cat}. Check your phone, and keep it secret!`);
    this.setPhase('intro', T.intro, () => this.startClues());
  }

  startClues() {
    this.say('Everyone, type one word that hints at the secret word. Not too obvious!');
    this.setPhase('clue', this.answerMs(T.clue), () => this.showClues());
  }

  showClues() {
    if (this.phase !== 'clue') return;
    this.ctx.sfx('reveal');
    this.say('Here are the clues. Which one sounds fishy?');
    const ms = T.clues + 500 * this.players.length;
    this.setPhase('clues', ms, () => {
      this.say('Time to vote. Who is the spy?');
      this.setPhase('vote', this.answerMs(T.vote), () => this.accuse());
    });
  }

  tally() {
    const c = new Map(this.players.map((id) => [id, 0]));
    for (const v of this.votes.values()) c.set(v, (c.get(v) || 0) + 1);
    return c;
  }

  accuse() {
    if (this.phase !== 'vote') return;
    const c = this.tally();
    const top = Math.max(0, ...c.values());
    const leaders = [...c].filter(([, n]) => n === top && n > 0).map(([id]) => id);
    this.accused = leaders.length === 1 ? leaders[0] : null;
    this.caught = this.accused === this.spy;
    for (const [voter, pick] of this.votes) if (pick === this.spy && voter !== this.spy) this.add(voter, PTS.vote);
    this.ctx.sfx('reveal');
    const spyName = this.ctx.player(this.spy)?.name || 'The spy';
    if (!this.accused) this.say(top ? "It's a tie! Nobody gets accused." : 'Nobody voted!');
    else this.say(`The room accuses ${this.ctx.player(this.accused)?.name || 'someone'}!`);
    this.setPhase('accuse', T.accuse, () => {
      if (this.caught) {
        this.options = shuffle([this.word, ...shuffle(CATEGORIES[this.cat].filter((w) => w !== this.word)).slice(0, GUESS_OPTIONS - 1)]);
        this.say(`Caught! ${spyName} was the spy${this.spyWord ? `, with the word ${this.spyWord}` : ''}. ${spyName}, you get one guess at the real word.`);
        this.setPhase('guess', this.answerMs(T.guess), () => this.finish());
      } else this.finish();
    });
  }

  finish() {
    if (this.phase !== 'accuse' && this.phase !== 'guess') return;
    const spyName = this.ctx.player(this.spy)?.name || 'The spy';
    if (!this.caught) {
      this.outcome = 'escape';
      this.add(this.spy, PTS.escape);
      this.say(`${spyName} was the spy and got away with it! The word was ${this.word}${this.spyWord ? `, and ${spyName} had ${this.spyWord}` : ''}.`);
    } else if (this.guess && norm(this.guess) === norm(this.word)) {
      this.outcome = 'steal';
      this.add(this.spy, PTS.steal);
      this.say(`${spyName} guessed it: ${this.word}! Sneaky.`);
    } else {
      this.outcome = 'caught';
      for (const id of this.players) if (id !== this.spy) this.add(id, PTS.team);
      this.say(`Wrong guess! The word was ${this.word}. The agents win the round.`);
    }
    for (const [pid, n] of this.deltas) this.ctx.addPoints(pid, n);
    this.ctx.sfx(this.outcome === 'caught' ? 'win' : 'reveal');
    this.setPhase('reveal', T.reveal, () => this.setPhase('scores', T.scores, () => this.nextRound()));
  }

  add(pid, n) { this.deltas.set(pid, (this.deltas.get(pid) || 0) + n * this.mult); }

  onPlayerInput(pid, a) {
    if (!this.players?.includes(pid)) return { ok: false, error: 'You will join next round' };
    if (this.phase === 'clue' && a.type === 'submit' && a.id === this.inputId('clue')) {
      if (this.clues.has(pid)) return { ok: false, error: 'Clue already sent' };
      const clue = cleanText(a.text, 20);
      const problem = clueProblem(clue, this.wordFor(pid) || this.word, !this.wordFor(pid));
      if (problem) return { ok: false, error: problem };
      this.clues.set(pid, clue);
      this.ctx.sfx('submit');
      if (this.all(this.clues)) this.ctx.setTimeout(() => this.showClues(), 700);
      return { ok: true };
    }
    if (this.phase === 'vote' && a.type === 'choose' && a.id === this.inputId('vote')) {
      if (this.votes.has(pid)) return { ok: false, error: 'You already voted' };
      const target = String(a.choice).slice(2);
      if (!this.players.includes(target) || target === pid) return { ok: false, error: 'Pick another player' };
      this.votes.set(pid, target);
      this.ctx.sfx('submit');
      if (this.all(this.votes)) this.ctx.setTimeout(() => this.accuse(), 700);
      return { ok: true };
    }
    if (this.phase === 'guess' && a.type === 'choose' && a.id === this.inputId('guess')) {
      if (pid !== this.spy || this.guess) return { ok: false, error: 'Only the spy guesses' };
      if (!this.options.includes(a.choice)) return { ok: false, error: 'Pick a word' };
      this.guess = a.choice;
      this.ctx.setTimeout(() => this.finish(), 500);
      return { ok: true };
    }
    return { ok: false, error: 'Too late!' };
  }

  pending() {
    const map = this.phase === 'clue' ? this.clues : this.phase === 'vote' ? this.votes : null;
    if (map) return this.ctx.activePlayers().filter((p) => this.players.includes(p.id) && !map.has(p.id)).map((p) => p.id);
    if (this.phase === 'guess') return this.guess ? null : [this.spy];
    return null;
  }
  all(map) { const a = this.ctx.activePlayers().filter((p) => this.players.includes(p.id)); return a.length > 0 && a.every((p) => map.has(p.id)); }

  onPlayerDrop(pid) {
    if (this.phase === 'clue' && this.all(this.clues)) this.showClues();
    else if (this.phase === 'vote' && this.all(this.votes)) this.accuse();
    else if (this.phase === 'guess' && pid === this.spy) this.finish();
  }

  /** The secret, as this player's phone should show it. */
  /** The word this player's phone shows, or null for a classic spy (who only sees the category). */
  wordFor(pid) { return pid === this.spy ? this.spyWord : this.word; }

  role(pid) {
    const w = this.wordFor(pid);
    if (w && this.decoy) return { emoji: '🤫', title: `The word is: ${w.toUpperCase()}`, message: `Category: ${this.cat}`, sub: 'One player has a different word. Is it you?' };
    return pid === this.spy
      ? { emoji: '🕵️', title: "You're the SPY", message: `Category: ${this.cat}`, sub: "You don't know the word. Blend in!" }
      : { emoji: '🤫', title: `The word is: ${this.word.toUpperCase()}`, message: `Category: ${this.cat}`, sub: 'One of you is the spy. Keep the word secret.' };
  }

  getControllerView(pid) {
    const kicker = `Round ${this.round} of ${this.rounds}${this.mult > 1 ? ' · double points' : ''}`;
    if (!this.players?.includes(pid)) return { type: 'wait', emoji: '⏳', title: 'Sit tight', message: 'You will get a role next round.' };
    const isSpy = pid === this.spy;
    const knows = isSpy && !this.decoy; // a decoy spy doesn't know until the reveal
    const myWord = this.wordFor(pid);
    switch (this.phase) {
      case 'intro':
        return { type: 'wait', ...this.role(pid), haptic: { id: this.inputId('role'), pattern: isSpy ? [60, 60, 60] : [40] } };
      case 'clue': {
        if (this.clues.has(pid)) return { type: 'wait', emoji: '✅', title: `Clue: ${this.clues.get(pid)}`, message: knows ? `You're the spy · ${this.cat}` : `Word: ${myWord}`, sub: 'Waiting for the others…', deadline: this.deadline };
        return { type: 'text', id: this.inputId('clue'), title: kicker, maxLength: 20, oneWord: true, deadline: this.deadline, submitLabel: 'Send clue',
          prompt: knows ? `🕵️ You're the spy. Fake a clue for: ${this.cat}` : `🤫 Your word: ${myWord.toUpperCase()}`,
          sub: knows ? 'One word that could fit any word in this category.' : 'One word hint. Too obvious and the spy will guess it!',
          placeholder: 'One word' };
      }
      case 'clues':
        return { type: 'wait', emoji: '👀', title: 'Eyes on the TV', message: 'Read the clues. Who sounds unsure?', sub: knows ? `You're the spy · ${this.cat}` : `Word: ${myWord}` };
      case 'vote': {
        if (this.votes.has(pid)) return { type: 'wait', emoji: '🗳️', title: 'Vote locked in', message: this.ctx.player(this.votes.get(pid))?.name || '', sub: 'Waiting for the others…', deadline: this.deadline };
        return { type: 'choices', id: this.inputId('vote'), title: kicker, prompt: knows ? 'Vote for someone else to throw them off!' : this.decoy ? 'Whose clue doesn\'t fit? (It might be you!)' : 'Who is the spy?', deadline: this.deadline,
          options: this.players.filter((id) => id !== pid).map((id) => this.ctx.player(id)).filter(Boolean)
            .map((p) => ({ id: `p:${p.id}`, label: `${p.avatar} ${p.name}${this.clues.has(p.id) ? ` · "${this.clues.get(p.id)}"` : ''}` })) };
      }
      case 'accuse':
        return { type: 'wait', emoji: knows ? (this.caught ? '😱' : '😏') : '🥁', title: 'Eyes on the TV', message: knows ? (this.caught ? 'They found you! Get ready to guess the word.' : 'So far so good…') : 'Who did the room pick?' };
      case 'guess':
        if (isSpy && !this.guess) return { type: 'choices', id: this.inputId('guess'), title: 'Last chance!', prompt: `Guess the secret word (${this.cat})`, deadline: this.deadline, options: this.options.map((w) => ({ id: w, label: w })) };
        return { type: 'wait', emoji: '🤞', title: isSpy ? `You guessed: ${this.guess}` : 'The spy is guessing…', message: isSpy ? 'Fingers crossed!' : 'If they get the word, they steal the round.', deadline: this.deadline };
      default: {
        const gain = this.deltas.get(pid) || 0;
        const won = isSpy ? this.outcome !== 'caught' : this.outcome === 'caught' || (this.votes.get(pid) === this.spy);
        return { type: 'wait', emoji: won ? '🎉' : '🙈', title: gain ? `+${gain}` : 'No points this round', message: `The word was ${this.word}.`,
          sub: isSpy ? { escape: 'You got away with it!', steal: 'You guessed the word!', caught: 'Caught red-handed.' }[this.outcome]
            : `${this.ctx.player(this.spy)?.name || 'The spy'} was the spy.` };
      }
    }
  }

  clueCards({ showVotes = false, showSpy = false } = {}) {
    const c = this.tally();
    const cols = Math.min(5, Math.ceil(this.players.length / Math.ceil(this.players.length / 5)));
    return h('div.ss-grid', { style: { 'grid-template-columns': `repeat(${cols}, minmax(0, 1fr))` } }, this.players.map((id, i) => {
      const p = this.ctx.player(id);
      if (!p) return null;
      const voters = [...this.votes].filter(([, v]) => v === id).map(([vid]) => this.ctx.player(vid)).filter(Boolean);
      const cls = `${showSpy && id === this.spy ? '.spy' : ''}${showVotes && id === this.accused ? '.accused' : ''}`;
      return h(`div.ss-card${cls}`, { key: id, style: { '--i': String(i) } },
        avatar(p, { size: 'sm' }),
        h('div.ss-clue', this.clues.get(id) || '…'),
        showVotes ? h('div.ss-votes', voters.map((v) => avatar(v, { size: 'xs', label: false })), c.get(id) ? null : h('span.ss-none', 'no votes')) : null,
        showSpy && id === this.spy ? h('div.ss-badge', '🕵️ SPY') : null);
    }));
  }

  getHostView() {
    const header = h('div.game-header', h('span.game-chip', `🕵️ Secret Spy · Round ${this.round}/${this.rounds}`),
      h('span.game-chip', `Category: ${this.cat}`),
      this.mult > 1 ? h('span.game-chip.hot', 'Double points') : null,
      ['clue', 'vote', 'guess'].includes(this.phase) ? timer(this.deadline) : null);
    const active = this.ctx.activePlayers().filter((p) => this.players.includes(p.id));
    const spyName = this.ctx.player(this.spy)?.name || 'The spy';
    let body;
    switch (this.phase) {
      case 'intro':
        body = h('div.ff-stage', phaseTitle(`Round ${this.round}`, 'Check your phone, and keep it secret!'),
          h('div.prompt-card', `Category: ${this.cat}`),
          h('p.hint', 'Everyone sees the secret word except the spy. 🕵️'));
        break;
      case 'clue':
        body = h('div.ff-stage', h('div.prompt-card', 'Type ONE word that hints at the secret word'),
          h('p.hint', 'Agents: not too obvious, or the spy will guess it. Spy: blend in!'),
          progressRow(active, new Set(this.clues.keys())));
        break;
      case 'clues':
        body = h('div.ff-stage', h('h2.section-title', 'The clues'), this.clueCards(), h('p.hint', 'Which clue sounds like a guess?'));
        break;
      case 'vote':
        body = h('div.ff-stage', h('h2.section-title', 'Who is the spy? Vote on your phone'), this.clueCards(), progressRow(active, new Set(this.votes.keys())));
        break;
      case 'accuse':
        body = h('div.ff-stage', h('h2.section-title', this.accused ? `The room accuses ${this.ctx.player(this.accused)?.name}!` : 'A tie! Nobody is accused.'),
          this.clueCards({ showVotes: true }));
        break;
      case 'guess':
        body = h('div.ff-stage', phaseTitle(`Caught! ${spyName} was the spy`, 'One guess at the secret word to steal the round…'),
          h('div.ss-options', this.options.map((w) => h('span.ss-option', w))));
        break;
      case 'reveal': {
        const line = { escape: `${spyName} got away with it! 🕵️`, steal: `${spyName} guessed the word! 🕵️`, caught: 'The agents win the round! 🎉' }[this.outcome];
        body = h('div.ff-stage', h('div.ss-word', h('span.ss-word-label', 'The secret word was'), h('span.ss-word-value', this.word),
            this.spyWord ? h('span.ss-word-label', `${spyName}'s decoy word: ${this.spyWord}`) : null),
          h('h2.section-title', line), this.clueCards({ showVotes: true, showSpy: true }));
        break;
      }
      default:
        body = h('div.ff-stage', h('h2.section-title', 'Scores'), leaderboard(this.ctx.gameScores(), { deltas: this.deltas }));
    }
    return h('div.game.secretspy', { key: 'secretspy' }, header, h('div.game-body', { key: `${this.phase}-${this.round}` }, body));
  }
}
