/**
 * Shared bluffing mechanics for Fake Facts and Doodle Dupes:
 * collect fake answers, merge duplicates, build the vote lineup, score votes, produce reveal steps.
 */
import { cleanText, shuffle } from '../../core/util.js';

export function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(a|an|the)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m || !n) return m || n;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

/** True when a guess is the truth (exact after normalizing, or one typo away for longer answers). */
export function matchesTruth(text, truths) {
  const x = norm(text);
  if (!x) return false;
  return truths.some((t) => {
    const y = norm(t);
    return x === y || (y.length >= 6 && levenshtein(x, y) <= 1);
  });
}

export class BluffRound {
  constructor({ truth, alts = [], houseLies = [], minOptions = 4, maxLength = 40 }) {
    this.truth = truth;
    this.truths = [truth, ...alts];
    this.houseLies = houseLies;
    this.minOptions = minOptions;
    this.maxLength = maxLength;
    this.lies = new Map();   // playerId -> text
    this.votes = new Map();  // playerId -> optionId
    this.options = null;
  }

  addLie(pid, raw, { truthError = "That's the real answer! Write a lie instead." } = {}) {
    if (this.options) return { ok: false, error: 'Too late, voting has started' };
    if (this.lies.has(pid)) return { ok: false, error: 'You already submitted' };
    const text = cleanText(raw, this.maxLength);
    if (!norm(text)) return { ok: false, error: 'Type something first' };
    if (matchesTruth(text, this.truths)) return { ok: false, error: truthError };
    this.lies.set(pid, text);
    return { ok: true };
  }

  /** Builds the shuffled lineup. Identical lies merge; house lies fill up to minOptions. */
  buildOptions() {
    const byKey = new Map();
    const add = (text, author, extra = {}) => {
      const key = norm(text);
      if (!byKey.has(key)) byKey.set(key, { text, authors: [], truth: false, house: false, ...extra });
      const o = byKey.get(key);
      if (author) o.authors.push(author);
      Object.assign(o, extra.truth ? { truth: true } : {});
      return o;
    };
    add(this.truth, null, { truth: true });
    for (const [pid, text] of this.lies) add(text, pid);
    for (const h of shuffle(this.houseLies)) {
      if (byKey.size >= this.minOptions) break;
      if (!byKey.has(norm(h)) && !matchesTruth(h, this.truths)) add(h, null, { house: true });
    }
    this.options = shuffle([...byKey.values()]).map((o, i) => ({ id: `o${i + 1}`, ...o }));
    return this.options;
  }

  canVote(pid, optionId) {
    const o = this.options?.find((x) => x.id === optionId);
    if (!o) return { ok: false, error: 'Pick one of the options' };
    if (o.authors.includes(pid)) return { ok: false, error: "You can't vote for your own lie" };
    if (this.votes.has(pid)) return { ok: false, error: 'You already voted' };
    return { ok: true };
  }

  vote(pid, optionId) {
    const r = this.canVote(pid, optionId);
    if (r.ok) this.votes.set(pid, optionId);
    return r;
  }

  /**
   * Scores the round. Returns { deltas: Map(pid -> points), steps: [...] } where steps are reveal cards:
   * every option that fooled someone (fewest votes first), then the truth.
   * artist: optional player who earns artistPts per truth finder.
   */
  score({ truthPts = 1000, foolPts = 500, artist = null, artistPts = 0 } = {}) {
    const deltas = new Map();
    const add = (id, n) => deltas.set(id, (deltas.get(id) || 0) + n);
    const votersOf = (o) => [...this.votes].filter(([, v]) => v === o.id).map(([pid]) => pid);
    const steps = [];
    for (const o of this.options) {
      if (o.truth) continue;
      const voters = votersOf(o);
      if (!voters.length) continue;
      for (const a of o.authors) add(a, foolPts * voters.length);
      steps.push({ option: o, voters, authors: o.authors, points: foolPts * voters.length });
    }
    steps.sort((a, b) => a.voters.length - b.voters.length);
    const truth = this.options.find((o) => o.truth);
    const finders = votersOf(truth);
    for (const pid of finders) add(pid, truthPts);
    if (artist && artistPts) add(artist, artistPts * finders.length);
    steps.push({ option: truth, voters: finders, authors: [], points: truthPts, truth: true });
    return { deltas, steps };
  }
}

/** Announcer line for one bluff reveal card (Fake Facts and Doodle Dupes). */
export function revealLine(step, names) {
  const who = names(step.voters);
  if (step.truth) return step.voters.length ? `The truth is ${step.option.text}! Nice work, ${who}.` : `The truth is ${step.option.text}. Nobody found it!`;
  const by = step.option.house ? 'our house lie' : `a lie by ${names(step.option.authors)}`;
  return `${step.option.text}... is ${by}! ${who} fell for it.`;
}
