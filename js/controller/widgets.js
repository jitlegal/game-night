/**
 * Phone widgets. Each renders one view descriptor type from the Host. Games never ship phone code:
 * they pick a widget and fill in its descriptor. Local (unsent) UI state lives in `local`, keyed by widget id.
 */
import { h } from '../core/vdom.js';
import { pick } from '../core/util.js';
import { PALETTE, WIDTH_ORDER, encodeDrawing, encodeStroke, simplify } from '../core/strokes.js';
import { vibrate } from '../core/device.js';
import { timer } from '../ui/components.js';
import { DrawPad } from './draw-pad.js';

/** The eraser paints with the canvas background color (palette index 1, white). */
const ERASER = 1;

const MAX_DRAWING_CHARS = 60000;

export function createWidgets(ctx) {
  // ctx: { send(action) -> Promise<{ok,error}>, sendQuiet(action), hostNow(), rerender(), toast(msg) }
  const local = new Map();
  const st = (id) => { if (!local.has(id)) local.set(id, {}); return local.get(id); };

  async function act(id, action, { onFail } = {}) {
    const s = st(id);
    s.pending = true;
    ctx.rerender();
    const res = await ctx.send(action);
    s.pending = false;
    if (!res.ok) { ctx.toast(res.error || 'That did not go through'); onFail?.(); vibrate([80, 40, 80]); }
    ctx.rerender();
    return res;
  }

  /* ------------------------------------------------------------- wait */
  const wait = (v) => h('div.w-wait', { key: `wait-${v.title}` },
    v.emoji ? h('div.w-emoji', v.emoji) : null,
    v.title ? h('h2', v.title) : null,
    v.message ? h('p.w-message', v.message) : null,
    v.sub ? h('p.w-sub', v.sub) : null,
    v.deadline ? timer(v.deadline) : null);

  /* ------------------------------------------------------------- text */
  function text(v) {
    const s = st(v.id);
    const submit = () => {
      const value = (s.value || '').trim();
      if (!value) { ctx.toast('Type something first'); return; }
      act(v.id, { type: 'submit', id: v.id, text: value });
    };
    return h('form.w-text', { key: `text-${v.id}`, onsubmit: (e) => { e.preventDefault(); submit(); } },
      v.title ? h('div.w-kicker', v.title) : null,
      h('p.w-prompt', v.prompt),
      v.sub ? h('p.w-sub', v.sub) : null,
      v.letters ? letterChips(v.letters, s.value || '') : null,
      h('input.w-input', { type: 'text', inputmode: v.numeric ? 'decimal' : 'text', maxlength: String(v.maxLength || 40), placeholder: v.placeholder || '', autocomplete: 'off', autocapitalize: 'off', enterkeyhint: 'send',
        value: s.value || '', oninput: (e) => { s.value = e.target.value; if (v.letters) ctx.rerender(); } }),
      h('div.w-row',
        v.suggestions?.length ? h('button.btn.ghost', { type: 'button', onclick: () => { s.value = pick(v.suggestions); ctx.rerender(); } }, '🎲 Lie for me') : null,
        h('button.btn.primary.grow', { type: 'submit', disabled: !!s.pending }, s.pending ? 'Sending…' : v.submitLabel || 'Submit')),
      v.deadline ? timer(v.deadline) : null);
  }

  /** Backronym helper: one chip per letter, lit up as the matching word is typed. */
  function letterChips(letters, text) {
    const filler = new Set(['a', 'an', 'the', 'of', 'and', 'in', 'on', 'to', 'for', 'with', '&', '-']);
    let i = 0;
    let bad = false;
    for (const w of text.trim().split(/\s+/).filter(Boolean)) {
      const first = w.replace(/^[^\p{L}\p{N}]+/u, '')[0];
      if (i < letters.length && first && first.toUpperCase() === letters[i]) i++;
      else if (!filler.has(w.toLowerCase())) { bad = true; break; }
    }
    return h('div.letter-chips', letters.map((l, k) => h(`span.letter-chip${k < i ? '.ok' : k === i && bad ? '.bad' : ''}`, { key: String(k) }, l)),
      h('span.letter-status', bad ? `Word ${i + 1} should start with ${letters[i] || '…'}` : i === letters.length ? 'All set!' : `${i} of ${letters.length}`));
  }

  /* ---------------------------------------------------------- choices */
  function choices(v) {
    const s = st(v.id);
    const choose = (o) => { if (s.pending || o.disabled) return; s.chosen = o.id; vibrate(15); act(v.id, { type: 'choose', id: v.id, choice: o.id }, { onFail: () => { s.chosen = null; } }); };
    keyHandler = (e) => {
      const i = /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : /^[a-iA-I]$/.test(e.key) ? e.key.toUpperCase().charCodeAt(0) - 65 : -1;
      if (i >= 0 && v.options[i]) { e.preventDefault(); choose(v.options[i]); }
    };
    return h('div.w-choices', { key: `choices-${v.id}` },
      v.title ? h('div.w-kicker', v.title) : null,
      v.prompt ? h('p.w-prompt.small', v.prompt) : null,
      v.card ? h('div.w-card', { key: `card-${v.id}` }, h('div.w-card-word', v.card.word),
        v.card.banned?.length || v.card.note ? h('div.w-card-note', v.card.note || '') : null,
        v.card.banned?.length ? h('div.w-card-banned', v.card.banned.map((b) => h('span', { key: b }, b))) : null) : null,
      h(`div.w-options${v.card ? '.big' : ''}${v.grid ? '.grid' : ''}${v.menu ? '.menu' : ''}`, v.options.flatMap((o, i) => [
        // menu lists (the VIP's game picker) can group options under small headings
        o.group && o.group !== v.options[i - 1]?.group ? h('div.w-option-group', { key: `g-${o.group}` }, o.group) : null,
        h(`button.w-option${s.chosen === o.id ? '.chosen' : ''}${o.color ? '.colored' : ''}`, {
          key: o.id, style: o.color ? { '--opt': o.color } : {}, disabled: !!o.disabled || !!s.pending,
          onclick: () => choose(o),
        },
        v.menu ? h('span.w-option-icon', o.icon || '•') : h('span.w-option-letter', String.fromCharCode(65 + i)),
        h('span.w-option-body', h('span.w-option-label', o.label), o.sub ? h('span.w-option-sub', o.sub) : null, o.note ? h('span.w-option-note', o.note) : null),
        o.badge ? h('span.w-option-badge', { title: 'Players' }, `👥 ${o.badge}`) : null),
      ].filter(Boolean))),
      v.deadline ? timer(v.deadline) : null);
  }

  /* ------------------------------------------------------------- draw */
  function submitDrawing(v) {
    const s = st(v.id);
    if (s.sent || !s.pad) return;
    s.sent = true;
    let strokes = s.pad.strokes;
    let d = encodeDrawing(strokes);
    for (let eps = 3; d.length > MAX_DRAWING_CHARS && eps < 40; eps *= 2) {
      strokes = strokes.map((x) => ({ ...x, pts: simplify(x.pts, eps) }));
      d = encodeDrawing(strokes);
    }
    act(v.id, { type: 'drawing', id: v.id, d }, { onFail: () => { s.sent = false; } });
  }

  function draw(v) {
    const s = st(v.id);
    s.view = v;
    s.color = s.color ?? 0;
    s.width = s.width ?? 1;
    // small screens start in full-screen drawing mode; the ⤢ button toggles it
    s.focus = s.focus ?? (window.innerHeight < 820 || window.innerWidth < 500);
    const pad = () => s.pad;
    const setColor = (i) => { s.color = i; s.eraser = false; if (pad()) pad().color = i; ctx.rerender(); };
    const setEraser = () => {
      s.eraser = !s.eraser;
      if (pad()) pad().color = s.eraser ? ERASER : s.color;
      if (s.eraser && s.width < 1 && pad()) { pad().width = 1; }
      ctx.rerender();
    };
    const tool = (label, title, onclick, on = false, disabled = false) =>
      h(`button.btn.tool${on ? '.on' : ''}`, { key: title, title, 'aria-label': title, disabled, onclick }, label);
    return h(`div.w-draw${s.focus ? '.focus' : ''}`, { key: `draw-${v.id}` },
      h('div.draw-top',
        h('div.draw-top-text', s.focus ? null : h('div.w-kicker', v.title || 'Draw this:'), h('p.w-prompt.draw-prompt', v.prompt)),
        v.deadline ? timer(v.deadline) : null,
        h('button.btn.tool.focus-toggle', { title: s.focus ? 'Exit full screen' : 'Full screen drawing', onclick: () => { s.focus = !s.focus; ctx.rerender(); } }, s.focus ? '⤡ Exit' : '⤢ Full')),
      h('div.w-canvas-wrap',
        h('canvas.w-canvas', { key: `pad-${v.id}`, hook: {
          mount: (el) => {
            s.pad = new DrawPad(el, {
              storageKey: `gn-draw:${v.run ?? 0}:${v.id}`,
              onStroke: (stroke, i) => { ctx.sendQuiet({ type: 'stroke', id: v.id, i, s: encodeStroke(stroke) }); ctx.rerender(); },
              onUndo: (n) => { ctx.sendQuiet({ type: 'undo', id: v.id, n }); ctx.rerender(); },
              onView: () => ctx.rerender(),
            });
            s.pad.color = s.eraser ? ERASER : s.color;
            s.pad.width = s.width;
            // resend restored strokes (after a reload) so the big screen preview catches up
            s.pad.strokes.forEach((stroke, i) => ctx.sendQuiet({ type: 'stroke', id: v.id, i, s: encodeStroke(stroke) }));
          },
          unmount: () => { s.pad?.destroy(); },
        } }),
        s.pad?.zoomed ? h('button.zoom-chip', { onclick: () => pad().resetZoom() }, `${s.pad.view.z.toFixed(1)}× · tap to reset`) : null),
      h('div.w-palette', PALETTE.map((c, i) => i === ERASER ? null : h(`button.swatch${!s.eraser && s.color === i ? '.on' : ''}`, {
        key: `c${i}`, style: { '--sw': c }, 'aria-label': `color ${i + 1}`, onclick: () => setColor(i),
      }))),
      h('div.w-row.tools',
        WIDTH_ORDER.map((w) => tool(h('span.brush-dot', { style: { '--d': `${{ 3: 4, 0: 7, 1: 12, 2: 20 }[w]}px` } }), `brush ${w}`,
          () => { s.width = w; if (pad()) pad().width = w; ctx.rerender(); }, s.width === w)),
        tool(h('span.eraser-label', 'Erase'), 'Eraser', setEraser, !!s.eraser)),
      h('div.w-row.tools',
        tool('↶', 'Undo', () => pad()?.undo(), false, !pad()?.canUndo),
        tool('↷', 'Redo', () => pad()?.redo(), false, !pad()?.redoStack.length),
        tool('🗑', 'Clear', () => { pad()?.clear(); ctx.toast('Cleared. Tap ↶ Undo to bring it back.'); }, false, !pad()?.strokes.length),
        h('button.btn.primary.grow', { disabled: !!s.pending || !!s.sent, onclick: () => submitDrawing(v) }, s.sent ? 'Sending…' : v.submitLabel || 'Done')),
      pad()?.strokes.length || pad()?.zoomed ? null : h('p.w-sub.draw-tip', 'Tip: pinch with two fingers to zoom in.'));
  }

  /* -------------------------------------------------------------- tap */
  function tap(v) {
    const s = st(`${v.id}`);
    if (v.mode === 'draw' || v.mode === 'clock') {
      const clock = v.mode === 'clock';
      const label = { steady: 'WAIT…', go: clock ? 'TAP AT 10.00' : 'TAP!', done: v.result || 'Got it!', 'false-start': 'Too soon! 💥' }[v.state] || '';
      const onDown = (e) => {
        e?.preventDefault();
        if (s.tapped || (v.state !== 'steady' && v.state !== 'go')) return;
        s.tapped = true;
        vibrate(v.state === 'go' ? 20 : [100, 50, 100]);
        ctx.sendQuiet({ type: 'tap', id: v.id, t: ctx.hostNow() });
        ctx.rerender();
      };
      keyHandler = (e) => { if (e.code === 'Space' || e.key === 'Enter') onDown(e); };
      const state = s.tapped && v.state === 'go' ? 'done' : clock && v.state === 'go' ? 'clock' : v.state;
      return h('div.w-tap', { key: `tap-${v.id}` },
        h('div.w-kicker', v.title),
        h(`button.tap-pad.state-${state}`, { onpointerdown: onDown }, s.tapped && v.state === 'go' ? 'Sent!' : label),
        h('p.w-sub', clock ? 'Count in your head. Tap at exactly 10.00 seconds!' : v.state === 'steady' ? 'Watch the TV. Tap on DRAW!' : ''));
    }
    // mash
    if (v.state === 'mash' && !s.loop) {
      s.count = s.count || 0;
      let lastSent = -1;
      s.loop = setInterval(() => {
        if (s.count !== lastSent) { lastSent = s.count; ctx.sendQuiet({ type: 'mash', id: v.id, n: s.count }); }
      }, 100);
    }
    if (v.state !== 'mash' && s.loop) {
      clearInterval(s.loop);
      s.loop = null;
      ctx.sendQuiet({ type: 'mash', id: v.id, n: s.count || 0 });
    }
    const onDown = (e) => {
      e?.preventDefault();
      if (v.state !== 'mash') return;
      s.count = (s.count || 0) + 1;
      vibrate(8);
      ctx.rerender();
    };
    keyHandler = (e) => { if ((e.code === 'Space' || e.key === 'Enter') && !e.repeat) onDown(e); };
    return h('div.w-tap', { key: `mash-${v.id}` },
      h('div.w-kicker', v.title),
      h(`button.tap-pad.mash.state-${v.state}`, { onpointerdown: onDown },
        v.state === 'countdown' ? h('span', 'Get ready…') : v.state === 'mash' ? h('span.mash-count', String(s.count || 0)) : h('span', `${s.count || 0} taps`)),
      v.state === 'countdown' ? timer(v.startsAt, { big: true }) : null,
      v.state === 'mash' ? timer(v.endsAt) : null,
      h('p.w-sub', v.state === 'mash' ? 'MASH! Use every finger!' : ''));
  }

  /* ---------------------------------------------------------- results */
  function results(v) {
    const s = st('results');
    return h('div.w-results', { key: 'results' },
      h('div.w-emoji', v.rank === 1 ? '🏆' : v.rank && v.rank <= 3 ? '🎖️' : '🎈'),
      h('h2', v.title),
      v.star ? h('p.w-star', v.star) : null,
      v.team ? h(`p.w-team-result${v.teamWon ? '.won' : ''}`, v.team) : null,
      v.rank ? h('p.w-rank', `You placed #${v.rank} of ${v.total} with ${v.score} points`) : null,
      h('ol.w-top', (v.top || []).map((p, i) => h('li', { key: String(i) }, `${p.avatar} ${p.name}`, h('strong', String(p.score))))),
      v.actions ? h('div.w-options', v.actions.options.map((o) => h('button.w-option', { key: o.id, disabled: !!s.pending,
        onclick: () => act('results', { type: 'choose', id: v.actions.id, choice: o.id }) }, h('span.w-option-label', o.label)))) : h('p.w-sub', v.message || ''));
  }

  const RENDERERS = { wait, text, choices, draw, tap, results };

  // Keyboard play (laptops, tablets with keyboards): Space/Enter taps, 1-4 or A-D pick an answer.
  let keyHandler = null;
  window.addEventListener('keydown', (e) => {
    if (!keyHandler || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    keyHandler(e);
  });

  return {
    render(v) {
      keyHandler = null;
      const fn = RENDERERS[v?.type] || wait;
      return fn(v || { title: 'Look at the big screen' });
    },
    /** Called every 250 ms: auto-submit a drawing just before its deadline. */
    tick(v) {
      if (v?.type !== 'tap') for (const s of local.values()) if (s.loop) { clearInterval(s.loop); s.loop = null; }
      if (v?.type === 'draw' && v.deadline && ctx.hostNow() > v.deadline - 600) submitDrawing(v);
    },
    reset() { for (const s of local.values()) if (s.loop) clearInterval(s.loop); local.clear(); },
  };
}
