/**
 * Closest Guess: estimation trivia. Everyone types a number; the closest guesses score.
 * Closeness is relative error, so "off by 50" means more for 88 piano keys than for 8,849 m.
 * Years use absolute error. Ties share a place. An exact answer earns a bonus.
 */
import { h } from '../../core/vdom.js';
import { shuffle } from '../../core/util.js';
import { GameModule } from '../../engine/game-module.js';
import { avatar, leaderboard, phaseTitle, progressRow, timer } from '../../ui/components.js';
import { QUESTIONS } from './questions.js';
import { freshPick } from '../shared/pool.js';

const ROUNDS = 5;
const T = { intro: 3000, guess: 30000, reveal: 7000, scores: 4500 };
const PLACE_POINTS = [1000, 700, 500, 350];
const TAKE_PART = 150;
const EXACT_BONUS = 500;

/** Parses "1,234", "12.5", "3k", "1.2 million" -> number, or NaN. */
export function parseGuess(raw) {
  const s = String(raw || '').toLowerCase().replace(/,/g, '').trim();
  const m = s.match(/^(-?\d+(?:\.\d+)?)\s*(k|thousand|m|million|b|billion)?\b/);
  if (!m) return NaN;
  const mult = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9 }[m[2]] || 1;
  return Number(m[1]) * mult;
}

export const fmt = (n) => (Number.isInteger(n) ? n.toLocaleString('en-US') : n.toLocaleString('en-US', { maximumFractionDigits: 3 }));

export default class ClosestGuess extends GameModule {
  static meta = { id: 'closest', category: 'quick', title: 'Closest Guess', tagline: 'Estimate the number, beat the room', icon: '🎯', minPlayers: 1, maxPlayers: 10,
    variants: [
      { id: 'classic', label: 'Classic', desc: 'Five questions about all kinds of numbers.' },
      { id: 'years', label: 'Time travel', desc: 'Five "what year was it?" questions. Every year off counts.' },
      { id: 'quick', label: 'Quick fire', desc: 'Eight questions, 15 seconds each. Go with your gut.' },
    ] };

  constructor(ctx) {
    super(ctx);
    this.mode = ['years', 'quick'].includes(ctx.variant) ? ctx.variant : 'classic';
    this.rounds = this.mode === 'quick' ? 8 : ROUNDS;
    const pool = this.mode === 'years' ? QUESTIONS.filter((q) => q.year) : QUESTIONS;
    this.qs = freshPick(this.mode === 'years' ? 'closest-years' : 'closest', pool, this.rounds).picked;
    this.round = 0;
  }

  onStart() {
    const lines = this.qs.flatMap((q) => { this.q = q; return [q.q, `The answer is ${this.answerText()}.`]; });
    this.prefetch([...lines, ...this.ctx.activePlayers().map((p) => `Closest guess goes to ${p.name}.`)]);
    this.nextRound();
  }
  get mult() { return this.round === this.rounds ? 2 : 1; }
  get inputId() { return `cg-${this.round}`; }

  nextRound() {
    this.round++;
    if (this.round > this.rounds) { this.ctx.end(); return; }
    this.q = this.qs[this.round - 1];
    this.guesses = new Map();
    this.rows = null;
    this.deltas = new Map();
    this.say(`${this.mult > 1 ? 'Final round, double points!' : `Round ${this.round}.`} ${this.q.q}`);
    this.setPhase('intro', T.intro, () => this.setPhase('guess', this.answerMs(this.mode === 'quick' ? 15000 : T.guess), () => this.reveal()));
  }

  error(g) { return this.q.year ? Math.abs(g - this.q.a) : Math.abs(g - this.q.a) / Math.max(Math.abs(this.q.a), 1e-9); }

  reveal() {
    const entries = [...this.guesses].map(([pid, g]) => ({ pid, g, err: this.error(g) }));
    entries.sort((x, y) => x.err - y.err);
    this.rows = entries.map((e) => {
      const better = entries.filter((o) => o.err < e.err).length;
      const exact = e.err === 0;
      const pts = ((PLACE_POINTS[better] ?? TAKE_PART) + (exact ? EXACT_BONUS : 0)) * this.mult;
      return { ...e, pts, exact, place: better + 1 };
    });
    for (const r of this.rows) { this.deltas.set(r.pid, r.pts); this.ctx.addPoints(r.pid, r.pts); }
    this.ctx.sfx('reveal');
    const best = this.rows.filter((r) => r.place === 1);
    const ans = `The answer is ${this.answerText()}.`;
    if (!best.length) this.say(`${ans} No guesses this time!`);
    else if (best[0].exact) this.say(`${ans} Spot on, ${this.names(best.map((r) => r.pid))}! Bullseye!`);
    else this.say(`${ans} Closest guess goes to ${this.names(best.map((r) => r.pid))}.`);
    this.setPhase('reveal', T.reveal, () => this.setPhase('scores', T.scores, () => this.nextRound()));
  }

  onPlayerInput(pid, a) {
    if (this.phase !== 'guess' || a.type !== 'submit' || a.id !== this.inputId) return { ok: false, error: 'Too late!' };
    if (this.guesses.has(pid)) return { ok: false, error: 'You already guessed' };
    const g = parseGuess(a.text);
    if (!Number.isFinite(g) || Math.abs(g) > 1e12) return { ok: false, error: 'Type a number, like 250 or 1.5' };
    this.guesses.set(pid, g);
    this.ctx.sfx('submit');
    if (this.everyone()) this.ctx.setTimeout(() => this.phase === 'guess' && this.reveal(), 700);
    return { ok: true };
  }

  pending() { return this.phase === 'guess' ? this.ctx.activePlayers().filter((p) => !this.guesses.has(p.id)).map((p) => p.id) : null; }
  everyone() { const a = this.ctx.activePlayers(); return a.length > 0 && a.every((p) => this.guesses.has(p.id)); }
  onPlayerDrop() { if (this.phase === 'guess' && this.everyone()) this.reveal(); }

  /** Years read as 2007, not 2,007. */
  fmt(n) { return this.q.year ? String(n) : fmt(n); }

  answerText() { return `${this.fmt(this.q.a)}${this.q.unit ? ` ${this.q.unit}` : ''}`; }

  getControllerView(pid) {
    const label = `Round ${this.round} of ${this.rounds}${this.mult > 1 ? ' · double points' : ''}`;
    switch (this.phase) {
      case 'intro':
        return { type: 'wait', emoji: '🎯', title: label, message: 'Get ready to guess a number', haptic: { id: `cg-${this.round}`, pattern: [30] } };
      case 'guess':
        if (this.guesses.has(pid)) return { type: 'wait', emoji: '🤔', title: 'Guess locked in', message: this.fmt(this.guesses.get(pid)), sub: 'Waiting for the others…', deadline: this.deadline };
        return { type: 'text', id: this.inputId, title: label, prompt: this.q.q, placeholder: this.q.year ? 'A year, like 1990' : this.q.unit ? `Your guess (${this.q.unit})` : 'Your guess', maxLength: 20, numeric: true, submitLabel: 'Lock it in', deadline: this.deadline };
      default: {
        const r = this.rows?.find((x) => x.pid === pid);
        if (!r) return { type: 'wait', emoji: '😴', title: 'No guess this round', message: `The answer was ${this.answerText()}` };
        return { type: 'wait', emoji: r.exact ? '🎯' : r.place === 1 ? '🏆' : '📏', title: `#${r.place} · +${r.pts}`, message: `The answer was ${this.answerText()}`, sub: `You guessed ${this.fmt(r.g)}` };
      }
    }
  }

  getHostView() {
    const players = this.ctx.activePlayers();
    const header = h('div.game-header', h('span.game-chip', `🎯 Closest Guess${this.ctx.variantLabel ? ` · ${this.ctx.variantLabel}` : ''} · Round ${this.round}/${this.rounds}`),
      this.mult > 1 ? h('span.game-chip.hot', 'Double points') : null, timer(this.deadline));
    let body;
    if (this.phase === 'intro') body = phaseTitle(`Round ${this.round}`, 'Closest guess wins. Exact answers get a bonus!');
    else if (this.phase === 'guess') {
      body = h('div.ff-stage', h('div.prompt-card', this.q.q), h('p.hint', 'Type your best guess on your phone'), progressRow(players, new Set(this.guesses.keys())));
    } else if (this.phase === 'reveal') {
      body = h('div.ff-stage',
        h('div.prompt-card.small', this.q.q),
        h('div.cg-answer', this.answerText()),
        this.numberLine(),
        h('ol.qd-result-list.cg-list', this.rows.map((r, i) => {
          const p = this.ctx.player(r.pid);
          return p ? h('li', { key: r.pid, style: { '--c': p.color, '--i': String(i) } },
            h('span.lb-face', p.avatar), h('span.lb-name', p.name),
            h('span.qd-metric', `${this.fmt(r.g)}${r.exact ? ' 🎯' : ''}`), h('span.lb-delta', `+${r.pts}`)) : null;
        })));
    } else body = h('div.ff-stage', h('h2.section-title', 'Scores'), leaderboard(this.ctx.gameScores(), { deltas: this.deltas }));
    return h('div.game.closest', { key: 'closest' }, header, h('div.game-body', { key: `${this.phase}-${this.round}` }, body));
  }

  /** Guesses and the answer on one scale (clipped to 3x the answer so one wild guess can't squash the rest). */
  numberLine() {
    const a = this.q.a;
    const vals = this.rows.map((r) => r.g);
    let lo = Math.min(a, ...vals), hi = Math.max(a, ...vals);
    if (!this.q.year && a > 0) { lo = Math.max(lo, 0); hi = Math.min(hi, a * 3); }
    if (hi === lo) { hi = lo + 1; lo -= 1; }
    const pos = (v) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100))}%`;
    return h('div.cg-line',
      h('div.cg-axis'),
      h('div.cg-truth', { style: { left: pos(a) } }, h('span', 'Answer')),
      this.rows.map((r) => {
        const p = this.ctx.player(r.pid);
        return p ? h('div.cg-mark', { key: r.pid, style: { left: pos(r.g) } }, avatar(p, { size: 'xs', label: false })) : null;
      }));
  }
}
