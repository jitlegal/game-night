/** Presentational helpers shared by the Host shell and game modules. Pure vnode builders. */
import { h } from '../core/vdom.js';
import { paintStrokes } from '../core/strokes.js';

export function avatar(p, { size = 'md', badge = null, dim = false, label = true, extraClass = '' } = {}) {
  if (!p) return null;
  return h(`div.avatar.avatar-${size}${dim || p.connected === false ? '.dim' : ''}${extraClass ? '.' + extraClass : ''}`,
    { key: p.id, style: { '--c': p.color } },
    h('div.avatar-face', p.avatar),
    badge ? h('div.avatar-badge', badge) : null,
    label ? h('div.avatar-name', p.name) : null);
}

/** Countdown whose text is owned by the deadline ticker (so re-renders never fight it). */
export function timer(deadline, { big = false } = {}) {
  if (!deadline) return null;
  return h(`div.timer${big ? '.timer-big' : ''}`, { 'data-deadline': String(Math.round(deadline)), hook: { mount: (el) => tickOne(el) } });
}

let nowFn = () => performance.timeOrigin + performance.now();
let tickHandle = null;
function tickOne(el) {
  const left = Math.max(0, Math.ceil((Number(el.dataset.deadline) - nowFn()) / 1000));
  const text = String(left);
  if (el.textContent !== text) el.textContent = text;
  el.classList.toggle('urgent', left <= 5);
}
export function startDeadlineTicker(fn) {
  if (fn) nowFn = fn;
  if (tickHandle) return;
  tickHandle = setInterval(() => document.querySelectorAll('[data-deadline]').forEach(tickOne), 200);
}

/** Splits "text with _____ blank" and highlights the blank (or a filled-in answer). */
export function promptText(text, fill = null) {
  const parts = String(text).split(/_{3,}/);
  const out = [];
  parts.forEach((part, i) => {
    out.push(part);
    if (i < parts.length - 1) out.push(h(`span.blank${fill ? '.filled' : ''}`, fill || '\u2003\u2003\u2003\u2003'));
  });
  return out;
}

export function leaderboard(rows, { deltas = null, max = 10 } = {}) {
  return h('ol.leaderboard', rows.slice(0, max).map((r, i) =>
    h('li.lb-row', { key: r.id, style: { '--c': r.color, '--i': String(i) } },
      h('span.lb-rank', String(i + 1)),
      h('span.lb-face', r.avatar),
      h('span.lb-name', r.name),
      deltas && deltas.get(r.id) ? h('span.lb-delta', `+${deltas.get(r.id)}`) : null,
      h('span.lb-score', String(r.score)))));
}

/** Canvas that repaints when `version` changes. */
export function drawingCanvas(strokes, { version = 0, size = 600, key, cls = '' } = {}) {
  const paint = (el) => paintStrokes(el.getContext('2d'), strokes || [], size);
  return h(`canvas.drawing${cls ? '.' + cls : ''}`, {
    key, width: size, height: size, 'data-v': String(version),
    hook: { mount: paint, update: (el, nv, ov) => { if (ov.props['data-v'] !== nv.props['data-v']) paint(el); } },
  });
}

/** A reveal card for bluff games: the option, who fell for it, and whose lie it was. */
export function revealCard(step, playerOf) {
  const voters = step.voters.map(playerOf).filter(Boolean);
  const authors = step.authors.map(playerOf).filter(Boolean);
  return h(`div.reveal-card${step.truth ? '.truth' : '.lie'}`, { key: `rv-${step.option.id}` },
    h('div.reveal-answer', step.option.text),
    h('div.reveal-voters',
      voters.length ? voters.map((p) => avatar(p, { size: 'sm' })) : h('div.reveal-none', 'Nobody picked it')),
    h('div.reveal-stamp',
      step.truth
        ? `THE TRUTH${voters.length ? `  +${step.points} each` : ''}`
        : authors.length
          ? `A LIE by ${authors.map((a) => a.name).join(' & ')}  +${step.points}`
          : 'A HOUSE LIE'));
}

export function phaseTitle(title, sub) {
  return h('div.phase-title', h('h1', title), sub ? h('p', sub) : null);
}

/** Row of player avatars with a check mark for those in `done`. */
export function progressRow(players, done) {
  return h('div.progress-row', players.map((p) => avatar(p, { size: 'sm', badge: done.has(p.id) ? '✓' : null, extraClass: done.has(p.id) ? 'done' : '' })));
}
