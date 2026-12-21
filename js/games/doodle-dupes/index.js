/**
 * Doodle Dupes: everyone draws a secret prompt on their phone, then for each drawing the others
 * invent fake titles and everyone votes for the real one. Strokes arrive live (preview) and a final
 * compressed drawing is submitted with an ack. Phones auto-submit at the deadline.
 */
import { h } from '../../core/vdom.js';
import { shuffle } from '../../core/util.js';
import { decodeDrawing, decodeStroke } from '../../core/strokes.js';
import { GameModule } from '../../engine/game-module.js';
import { BluffRound, revealLine } from '../shared/bluff.js';
import { avatar, drawingCanvas, leaderboard, phaseTitle, progressRow, revealCard, timer } from '../../ui/components.js';
import { DRAW_PROMPTS } from './prompts.js';
import { freshPick } from '../shared/pool.js';

const T = { intro: 3500, draw: 90000, grace: 1500, caption: 45000, vote: 25000, reveal: 4000, scores: 6000 };
const MAX_PREVIEW_STROKES = 600;

export default class DoodleDupes extends GameModule {
  static meta = { id: 'doodle', category: 'create', title: 'Doodle Dupes', tagline: 'Draw it badly. Name it wrongly.', icon: '🎨', minPlayers: 2, maxPlayers: 10,
    variants: [
      { id: 'classic', label: 'Classic', desc: '90 seconds to draw your secret prompt.' },
      { id: 'speed', label: 'Speed sketch', desc: 'Only 30 seconds to draw. Chaos guaranteed.' },
    ] };

  constructor(ctx) {
    super(ctx);
    this.drawMs = ctx.variant === 'speed' ? 30000 : T.draw;
    this.artists = [];          // player ids, fixed at start
    this.prompt = new Map();    // pid -> prompt
    this.preview = new Map();   // pid -> strokes[] (live)
    this.final = new Map();     // pid -> strokes[]
    this.version = new Map();   // pid -> repaint counter
    this.queue = [];
    this.idx = -1;
  }

  onStart() {
    this.artists = this.ctx.activePlayers().map((p) => p.id);
    const { picked, rest } = freshPick('doodle', DRAW_PROMPTS, this.artists.length);
    const prompts = [...picked, ...rest];
    this.artists.forEach((pid, i) => { this.prompt.set(pid, prompts[i]); this.preview.set(pid, []); this.version.set(pid, 0); });
    this.spare = prompts.slice(this.artists.length);
    this.say(this.ctx.variant === 'speed' ? 'Speed sketch! Thirty seconds to draw your secret prompt. Go!' : 'Check your phones for your secret prompt, and start drawing!');
    this.setPhase('intro', T.intro, () => this.setPhase('draw', this.answerMs(this.drawMs), () => this.endDrawing()));
  }

  drawId(pid) { return `dd-draw-${pid}`; }
  bump(pid) { this.version.set(pid, (this.version.get(pid) || 0) + 1); }
  strokesOf(pid) { return this.final.get(pid) || this.preview.get(pid) || []; }

  endDrawing() {
    const missing = this.artists.some((pid) => this.ctx.isConnected(pid) && !this.final.has(pid));
    if (missing && this.phase === 'draw') { this.setPhase('collect', T.grace, () => this.buildQueue()); return; }
    this.buildQueue();
  }

  isFinal() { return this.idx >= (this.queue?.length || 0) - 1; }

  buildQueue() {
    this.queue = shuffle(this.artists.filter((pid) => this.strokesOf(pid).length > 0));
    this.idx = -1;
    this.nextDrawing();
  }

  nextDrawing() {
    this.idx++;
    if (this.idx >= this.queue.length) { this.ctx.end(); return; }
    this.artist = this.queue[this.idx];
    this.bluff = new BluffRound({ truth: this.prompt.get(this.artist), houseLies: shuffle(this.spare).slice(0, 6), maxLength: 45 });
    this.result = null;
    this.say(this.idx === 0 ? 'Masterpieces are in! What on earth is this one?' : 'Next drawing. What do you think it is?');
    this.setPhase('caption', this.answerMs(T.caption), () => this.startVote());
  }

  guessers() { return this.ctx.activePlayers().filter((p) => p.id !== this.artist); }
  pending() {
    if (this.phase === 'draw') return this.artists.filter((pid) => this.ctx.isConnected(pid) && !this.final.has(pid));
    const set = this.phase === 'caption' ? this.bluff?.lies : this.phase === 'vote' ? this.bluff?.votes : null;
    return set ? this.guessers().filter((p) => !set.has(p.id)).map((p) => p.id) : null;
  }
  allDone(set) { const g = this.guessers(); return g.length > 0 && g.every((p) => set.has(p.id)); }

  startVote() { this.bluff.buildOptions(); this.setPhase('vote', this.answerMs(T.vote), () => this.startReveal()); }

  startReveal() {
    this.result = this.bluff.score({ truthPts: 1000, foolPts: 500, artist: this.artist, artistPts: 500 });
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
      else {
        for (const [pid, n] of this.result.deltas) this.ctx.addPoints(pid, n);
        this.setPhase('scores', T.scores, () => this.nextDrawing());
      }
    });
  }

  /* ----------------------------------------------------------- input */

  onPlayerInput(pid, a) {
    if (a.type === 'stroke' || a.type === 'undo' || a.type === 'drawing') return this.drawingInput(pid, a);
    if (this.phase === 'caption' && a.type === 'submit' && a.id === `dd-cap-${this.idx}`) {
      if (pid === this.artist) return { ok: false, error: "That's your drawing!" };
      const r = this.bluff.addLie(pid, a.text, { truthError: 'Too close to the real title! Try something else.' });
      if (r.ok) {
        this.ctx.sfx('submit');
        if (this.allDone(new Set(this.bluff.lies.keys()))) this.ctx.setTimeout(() => this.phase === 'caption' && this.startVote(), 800);
      }
      return r;
    }
    if (this.phase === 'vote' && a.type === 'choose' && a.id === `dd-vote-${this.idx}`) {
      if (pid === this.artist) return { ok: false, error: "You can't vote on your own drawing" };
      const r = this.bluff.vote(pid, String(a.choice));
      if (r.ok) {
        this.ctx.sfx('submit');
        if (this.allDone(new Set(this.bluff.votes.keys()))) this.ctx.setTimeout(() => this.phase === 'vote' && this.startReveal(), 800);
      }
      return r;
    }
    return { ok: false, error: 'Too late!' };
  }

  drawingInput(pid, a) {
    const drawing = this.phase === 'draw' || this.phase === 'collect' || this.phase === 'intro';
    if (!drawing || !this.prompt.has(pid) || a.id !== this.drawId(pid)) return { ok: false, error: 'Drawing time is over' };
    if (this.final.has(pid)) return { ok: false, error: 'Already submitted' };
    try {
      if (a.type === 'stroke') {
        const i = Number(a.i);
        if (!Number.isInteger(i) || i < 0 || i >= MAX_PREVIEW_STROKES) return { ok: false };
        // Ordered channel: stroke i replaces anything from i on (after an undo the phone reuses indexes).
        const list = this.preview.get(pid).slice(0, i);
        list.push(decodeStroke(String(a.s)));
        this.preview.set(pid, list);
        this.bump(pid);
      } else if (a.type === 'undo') {
        const n = Math.max(0, Math.floor(Number(a.n)) || 0);
        this.preview.set(pid, this.preview.get(pid).slice(0, n));
        this.bump(pid);
      } else {
        const strokes = decodeDrawing(String(a.d));
        this.final.set(pid, strokes);
        this.bump(pid);
        this.ctx.sfx('submit');
        if (this.phase === 'collect' || this.artists.every((id) => this.final.has(id) || !this.ctx.isConnected(id))) {
          this.ctx.setTimeout(() => (this.phase === 'draw' || this.phase === 'collect') && this.buildQueue(), 600);
        }
      }
    } catch {
      return { ok: false, error: 'That drawing could not be read' };
    }
    return { ok: true };
  }

  onPlayerDrop() {
    if (this.phase === 'draw' && this.artists.every((id) => this.final.has(id) || !this.ctx.isConnected(id))) this.buildQueue();
    else if (this.phase === 'caption' && this.allDone(new Set(this.bluff.lies.keys()))) this.startVote();
    else if (this.phase === 'vote' && this.allDone(new Set(this.bluff.votes.keys()))) this.startReveal();
  }

  /* ----------------------------------------------------------- views */

  getControllerView(pid) {
    switch (this.phase) {
      case 'intro':
        return { type: 'wait', emoji: '🎨', title: 'Doodle Dupes', message: 'You will get a secret thing to draw. No letters or words!', haptic: { id: 'dd-intro', pattern: [30] } };
      case 'draw':
      case 'collect':
        if (!this.prompt.has(pid)) return { type: 'wait', emoji: '👀', title: 'Drawing in progress', message: 'You joined mid-game. You can still guess titles in a moment!' };
        if (this.final.has(pid)) return { type: 'wait', emoji: '🖼️', title: 'Masterpiece sent!', message: 'Waiting for the other artists…', deadline: this.deadline };
        return { type: 'draw', id: this.drawId(pid), title: 'Draw this:', prompt: this.prompt.get(pid), deadline: this.deadline, submitLabel: 'Done drawing' };
      case 'caption':
        if (pid === this.artist) return { type: 'wait', emoji: '🧑‍🎨', title: "That's your drawing!", message: 'Sit back while the others make up titles.' };
        if (this.bluff.lies.has(pid)) return { type: 'wait', emoji: '🤫', title: 'Title submitted', message: `"${this.bluff.lies.get(pid)}"`, deadline: this.deadline };
        return { type: 'text', id: `dd-cap-${this.idx}`, title: 'What is this drawing?', prompt: 'Write a fake title that fools the others', placeholder: 'e.g. a frog on a unicycle', maxLength: 45, submitLabel: 'Submit title', suggestions: this.bluff.houseLies.slice(0, 3), deadline: this.deadline };
      case 'vote':
        if (pid === this.artist) return { type: 'wait', emoji: '🧑‍🎨', title: 'Your drawing is up', message: 'You get 500 points for each player who finds your real title.' };
        if (this.bluff.votes.has(pid)) return { type: 'wait', emoji: '🗳️', title: 'Vote locked in', message: 'Waiting for the others…', deadline: this.deadline };
        return { type: 'choices', id: `dd-vote-${this.idx}`, title: 'Which is the real title?', deadline: this.deadline,
          options: this.bluff.options.map((o) => ({ id: o.id, label: o.text, disabled: o.authors.includes(pid), note: o.authors.includes(pid) ? 'your title' : '' })) };
      case 'reveal':
        return { type: 'wait', emoji: '👀', title: 'Eyes on the TV', message: 'The titles are being revealed…' };
      case 'scores': {
        const gain = this.result?.deltas.get(pid) || 0;
        return { type: 'wait', emoji: gain ? '🎉' : '🙃', title: gain ? `+${gain} this drawing` : 'No points this time', message: 'Look at the big screen' };
      }
      default:
        return { type: 'wait', title: 'Look at the big screen' };
    }
  }

  getHostView() {
    const pOf = (id) => this.ctx.player(id);
    const header = h('div.game-header', h('span.game-chip', '🎨 Doodle Dupes'),
      this.idx >= 0 ? h('span.game-chip', `Drawing ${this.idx + 1} of ${this.queue.length}`) : null,
      timer(this.deadline));
    let body;
    if (this.phase === 'intro') body = phaseTitle('Doodle Dupes', 'Draw your secret prompt. Then fool everyone with fake titles.');
    else if (this.phase === 'draw' || this.phase === 'collect') {
      body = h('div.dd-gallery', this.artists.map((pid) => {
        const p = pOf(pid);
        if (!p) return null;
        return h(`div.dd-tile${this.final.has(pid) ? '.done' : ''}`, { key: pid, style: { '--c': p.color } },
          drawingCanvas(this.strokesOf(pid), { version: this.version.get(pid), size: 300, key: `c-${pid}` }),
          h('div.dd-tile-name', `${p.avatar} ${p.name}`, this.final.has(pid) ? ' ✓' : ''));
      }));
    } else {
      const art = drawingCanvas(this.strokesOf(this.artist), { version: this.version.get(this.artist), size: 640, key: `big-${this.artist}`, cls: 'dd-big' });
      const artist = pOf(this.artist);
      let side;
      if (this.phase === 'caption') side = h('div.dd-side', h('h2.section-title', 'What is this?'), h('p.hint', 'Write a fake title on your phone'), progressRow(this.guessers(), new Set(this.bluff.lies.keys())));
      else if (this.phase === 'vote') {
        side = h('div.dd-side', h('h2.section-title', 'Find the real title'),
          h('div.options-list', this.bluff.options.map((o, i) => h('div.option', { key: o.id, style: { '--i': String(i) } }, h('span.option-letter', String.fromCharCode(65 + i)), h('span.option-text', o.text)))),
          progressRow(this.guessers(), new Set(this.bluff.votes.keys())));
      } else if (this.phase === 'reveal') side = h('div.dd-side', revealCard(this.result.steps[this.step], pOf));
      else side = h('div.dd-side', h('h2.section-title', 'Scores'), leaderboard(this.ctx.gameScores(), { deltas: this.result?.deltas, max: 8 }));
      body = h('div.dd-stage',
        h('div.dd-art', art, artist && (this.phase === 'reveal' || this.phase === 'scores') ? h('div.dd-artist', avatar(artist, { size: 'xs', label: false }), h('span', `${artist.name} drew this`)) : null),
        side);
    }
    return h('div.game.doodle', { key: 'doodle' }, header, h('div.game-body', { key: `${this.phase === 'collect' ? 'draw' : this.phase}-${this.idx}-${this.step || 0}` }, body));
  }
}
