/**
 * Word Rush (team game): the teams take turns. On each turn one player's phone shows a word, and they
 * describe it out loud, without saying the word or its three off-limits words, while their team
 * shouts guesses. They tap "Got it" or "Skip". The other team sees the same card on their phones and
 * can buzz if an off-limits word slips out. Describers rotate, so everyone gets a go.
 * "Free talk" mode drops the off-limits words: easier, good with kids.
 * The TV never shows the word in play (the guessers are watching it), only the cards already done.
 */
import { h } from '../../core/vdom.js';
import { GameModule } from '../../engine/game-module.js';
import { avatar, phaseTitle, timer } from '../../ui/components.js';
import { freshPick } from '../shared/pool.js';
import { TEAMS } from '../../engine/teams.js';
import { CARDS } from './words.js';

const T = { intro: 6000, ready: 6000, turn: 45000, turnEnd: 6500 };
const DESCRIBER_PTS = 250;
const GUESSER_PTS = 200;
const MAX_TURNS_PER_TEAM = 3;

export default class WordRush extends GameModule {
  static meta = { id: 'wordrush', category: 'social', teamGame: true, title: 'Word Rush', tagline: 'Describe the word without saying it. Your team shouts guesses.', icon: '🗣️', minPlayers: 4, maxPlayers: 10,
    variants: [
      { id: 'classic', label: 'Off-limits words', desc: 'Each card has three words you cannot say. The other team can buzz you.' },
      { id: 'free', label: 'Free talk', desc: 'No off-limits words, anything goes except the word itself. Great with kids.' },
    ] };

  constructor(ctx) {
    super(ctx);
    this.free = ctx.variant === 'free';
    const { picked, rest } = freshPick('wordrush', CARDS.map((c) => c[0]), 40);
    const byWord = new Map(CARDS);
    this.deck = [...picked, ...rest].map((w) => ({ word: w, banned: byWord.get(w) || [] }));
    this.next = 0;          // next card in the deck
    this.turn = 0;
    this.cardsBy = [0, 0];  // cards guessed, per team id
    this.nextDescriber = [0, 0];
  }

  onStart() {
    const teams = this.teamsNow();
    const turnsPerTeam = Math.min(MAX_TURNS_PER_TEAM, Math.max(...teams.map((t) => t.members.length)));
    const first = Math.random() < 0.5 ? 0 : 1;
    this.order = Array.from({ length: turnsPerTeam * 2 }, (_, i) => (i % 2 === 0 ? first : 1 - first));
    this.prefetch([
      ...this.ctx.activePlayers().map((p) => `${p.name} is describing.`),
      'Buzz! That was an off-limits word.', 'Time!', "You're up!",
    ]);
    this.say(this.free
      ? 'One player describes a word, without saying it. Their team shouts guesses. Most words before the buzzer wins!'
      : "One player describes a word, without saying it or the three off-limits words. Their team shouts guesses. Other team: watch your phones, and buzz if they slip up!");
    this.setPhase('intro', T.intro, () => this.nextTurn());
  }

  /** Both teams with their connected members: [{ id, name, short, emoji, color, members: [pid] }]. */
  teamsNow() {
    const active = this.ctx.activePlayers();
    return TEAMS.map((t) => ({ ...t, members: active.filter((p) => this.ctx.team(p.id)?.id === t.id).map((p) => p.id) }));
  }

  get team() { return this.teamsNow()[this.teamId]; }

  nextTurn() {
    this.turn++;
    if (this.turn > this.order.length) { this.ctx.end(); return; }
    this.teamId = this.order[this.turn - 1];
    const team = this.team;
    if (!team.members?.length) { this.nextTurn(); return; } // nobody left on that team
    this.describer = team.members[this.nextDescriber[this.teamId]++ % team.members.length];
    this.log = [];
    this.card = null;
    this.buzzed = false;
    const name = this.ctx.player(this.describer)?.name;
    this.say(`${this.turn === this.order.length ? 'Last turn! ' : ''}${team.name}, you're up! ${name} is describing.`);
    this.setPhase('ready', T.ready, () => this.startTurn());
  }

  startTurn() {
    this.drawCard();
    this.setPhase('turn', this.answerMs(T.turn), () => this.endTurn());
  }

  drawCard() {
    if (this.next >= this.deck.length) this.next = 0;
    this.card = { ...this.deck[this.next++], n: (this.card?.n || 0) + 1, shownAt: this.ctx.now() };
  }

  resolve(result) {
    this.log.push({ word: this.card.word, result });
    if (result === 'got') {
      this.cardsBy[this.teamId]++;
      for (const pid of this.team.members) this.ctx.addPoints(pid, pid === this.describer ? DESCRIBER_PTS : GUESSER_PTS);
      this.ctx.sfx('submit');
    } else if (result === 'buzz') {
      this.ctx.sfx('boo');
      this.say('Buzz! That was an off-limits word.');
    }
    this.drawCard();
    this.ctx.update(true);
  }

  endTurn() {
    if (this.phase !== 'turn') return;
    const got = this.log.filter((l) => l.result === 'got').length;
    this.ctx.sfx('reveal');
    this.say(`Time! The ${this.team.name} got ${got === 0 ? 'nothing that time' : `${got} word${got === 1 ? '' : 's'}`}${got >= 8 ? '. On fire!' : '.'}`);
    this.lastTurn = { team: this.team, got, log: this.log, describer: this.describer };
    if (this.turn < this.order.length && this.turn % 2 === 0) {
      const [a, b] = [...this.teamsNow()].sort((x, y) => this.cardsBy[y.id] - this.cardsBy[x.id]);
      const [na, nb] = [this.cardsBy[a.id], this.cardsBy[b.id]];
      this.say(na === nb ? `All square at ${na} words each!` : `${a.name} lead, ${na} words to ${nb}.`);
    }
    this.setPhase('turnEnd', T.turnEnd, () => this.nextTurn());
  }

  isFinal() { return this.turn >= this.order.length; }

  /* Live narration: only the time warnings ("Ten seconds! Come on, Ana!"), never "waiting on". */
  pending() { return this.phase === 'turn' && this.ctx.isConnected(this.describer) ? [this.describer] : null; }
  narrateProgress() {}

  onPlayerInput(pid, a) {
    if (this.phase !== 'turn' || a.type !== 'choose') return { ok: false, error: 'Too late!' };
    if (a.id === this.cardId('c')) {
      if (pid !== this.describer) return { ok: false, error: 'Only the describer can do that' };
      if (a.choice !== 'got' && a.choice !== 'skip') return { ok: false, error: 'Pick one' };
      this.resolve(a.choice);
      return { ok: true };
    }
    if (a.id === this.cardId('b')) {
      if (this.free) return { ok: false, error: 'No buzzing in Free talk' };
      if (this.ctx.team(pid)?.id === this.teamId) return { ok: false, error: "That's your own team!" };
      if (this.ctx.now() - this.card.shownAt < 800) return { ok: false, error: 'Give them a second!' };
      this.resolve('buzz');
      return { ok: true };
    }
    return { ok: false, error: 'That card is done' };
  }

  cardId(kind) { return `wr-${kind}-${this.turn}-${this.card?.n || 0}`; }

  onPlayerDrop(pid) { if (this.phase === 'turn' && pid === this.describer) this.endTurn(); }

  /* ----------------------------------------------------------- views */

  getControllerView(pid) {
    const myTeam = this.ctx.team(pid);
    const team = this.turn ? this.team : null;
    const dName = this.ctx.player(this.describer)?.name || 'Someone';
    const label = `Turn ${this.turn} of ${this.order?.length || 0}`;
    switch (this.phase) {
      case 'intro':
        return { type: 'wait', emoji: myTeam?.emoji || '🗣️', title: `You're on the ${myTeam?.name || 'team'}`, message: 'Describe the word without saying it. Your team shouts guesses!' };
      case 'ready':
        if (pid === this.describer) return { type: 'wait', emoji: '🎤', title: "You're describing!", message: 'Get ready. Your word appears in a moment. Hold your phone so your team can\'t see it.', deadline: this.deadline, haptic: { id: `wr-ready-${this.turn}`, pattern: [60, 40, 60] } };
        if (myTeam?.id === this.teamId) return { type: 'wait', emoji: '🗣️', title: 'Your team is up!', message: `${dName} is describing. Get ready to shout guesses!`, deadline: this.deadline };
        return { type: 'wait', emoji: '👀', title: `${team?.name} are up`, message: this.free ? 'Sit back and enjoy the chaos.' : `Watch your phone. If ${dName} says an off-limits word, buzz!`, deadline: this.deadline };
      case 'turn': {
        const c = this.card;
        if (pid === this.describer) {
          return { type: 'choices', id: this.cardId('c'), title: `${label} · ${this.log.filter((l) => l.result === 'got').length} so far`, deadline: this.deadline,
            card: { word: c.word, banned: this.free ? [] : c.banned, note: this.free ? "Don't say the word itself!" : "Don't say these:" },
            options: [{ id: 'got', label: '✅ Got it!', color: '#06d6a0' }, { id: 'skip', label: '⏭ Skip', color: '#6c757d' }] };
        }
        if (myTeam?.id === this.teamId) return { type: 'wait', key: `wr-guess-${this.turn}`, emoji: '🗣️', title: 'Shout your guesses!', message: `${dName} is describing`, deadline: this.deadline };
        if (this.free) return { type: 'wait', key: `wr-watch-${this.turn}-${c.n}`, emoji: '🤫', title: `The word is: ${c.word}`, message: "Shh! Don't give it away.", deadline: this.deadline };
        return { type: 'choices', id: this.cardId('b'), title: `${team?.name} are describing`, deadline: this.deadline,
          card: { word: c.word, banned: c.banned, note: `${dName} can't say:` },
          options: [{ id: 'buzz', label: '🚨 Buzz! They said one', color: '#ef476f' }] };
      }
      default: {
        const t = this.lastTurn;
        return { type: 'wait', emoji: t?.got ? '🎉' : '😅', title: t ? `${t.team.name}: ${t.got} word${t.got === 1 ? '' : 's'}` : 'Look at the TV', message: 'Look at the TV' };
      }
    }
  }

  teamBar() {
    const teams = this.teamsNow();
    return h('div.wr-teams', teams.map((t) => h(`div.wr-team${this.turn && t.id === this.teamId && this.phase !== 'intro' ? '.up' : ''}`, { key: `t${t.id}`, style: { '--c': t.color } },
      h('span.wr-team-name', `${t.emoji} ${t.name}`), h('span.wr-team-score', String(this.cardsBy[t.id])))));
  }

  getHostView() {
    const header = h('div.game-header', h('span.game-chip', `🗣️ Word Rush${this.turn ? ` · Turn ${this.turn}/${this.order.length}` : ''}`),
      this.free ? h('span.game-chip', 'Free talk') : null, this.phase === 'turn' || this.phase === 'ready' ? timer(this.deadline) : null);
    const team = this.turn ? this.team : null;
    const d = this.ctx.player(this.describer);
    const chips = (log) => h('div.wr-log', log.map((l, i) => h(`span.wr-word.${l.result}`, { key: String(i) }, `${l.result === 'got' ? '✓ ' : l.result === 'buzz' ? '🚨 ' : ''}${l.word}`)));
    let body;
    if (this.phase === 'intro') {
      body = h('div.ff-stage', phaseTitle('Word Rush', this.free ? 'Describe the word without saying it. Your team guesses.' : "Describe the word without saying it, or the off-limits words. The other team can buzz."),
        this.teamBar(),
        h('div.wr-rosters', this.teamsNow().map((t) => h('div.wr-roster', { key: `r${t.id}`, style: { '--c': t.color } },
          (t.members || []).map((id) => avatar(this.ctx.player(id), { size: 'sm' }))))));
    } else if (this.phase === 'ready') {
      body = h('div.ff-stage', this.teamBar(),
        h('div.wr-up', { style: { '--c': team.color } }, h('div.wr-up-team', `${team.emoji} ${team.name}, you're up!`),
          avatar(d, { size: 'lg' }), h('p.wr-up-sub', `${d?.name || ''} is describing. The word is on their phone.`)));
    } else if (this.phase === 'turn') {
      const got = this.log.filter((l) => l.result === 'got').length;
      body = h('div.ff-stage', this.teamBar(),
        h('div.wr-live', { style: { '--c': team.color } },
          h('div.wr-live-who', avatar(d, { size: 'sm', label: false }), h('span', `${d?.name || ''} is describing`)),
          h('div.wr-count', { key: `n${got}` }, String(got)),
          h('div.wr-count-label', got === 1 ? 'word' : 'words')),
        chips(this.log.slice(-8)));
    } else {
      const t = this.lastTurn;
      body = h('div.ff-stage', this.teamBar(),
        h('h2.section-title', t ? `${t.team.emoji} ${t.team.name}: ${t.got} word${t.got === 1 ? '' : 's'} this turn` : ''),
        t ? chips(t.log) : null);
    }
    return h('div.game.word-rush', { key: 'wordrush' }, header, h('div.game-body', { key: `${this.phase}-${this.turn}` }, body));
  }
}
