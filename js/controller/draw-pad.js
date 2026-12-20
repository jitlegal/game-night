/** Pointer drawing surface for phones. Coordinates are normalized to the 1000x1000 stroke grid. */
import { GRID, drawStroke, paintStrokes, simplify } from '../core/strokes.js';

export class DrawPad {
  constructor(canvas, { storageKey = null, onStroke = () => {}, onUndo = () => {} } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.storageKey = storageKey;
    this.onStroke = onStroke;
    this.onUndo = onUndo;
    this.strokes = this._load();
    this.color = 0;
    this.width = 1;
    this.current = null;
    this._bind();
    this.resize();
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(canvas);
  }

  _load() {
    try { return (this.storageKey && JSON.parse(sessionStorage.getItem(this.storageKey) || '[]')) || []; } catch { return []; }
  }
  _save() {
    try { if (this.storageKey) sessionStorage.setItem(this.storageKey, JSON.stringify(this.strokes)); } catch { /* full */ }
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const size = Math.max(1, Math.round(r.width * (window.devicePixelRatio || 1)));
    if (this.canvas.width !== size) { this.canvas.width = this.canvas.height = size; }
    this.redraw();
  }

  redraw() {
    paintStrokes(this.ctx, this.strokes, this.canvas.width);
    if (this.current) this._drawCurrent();
  }

  _point(e) {
    const r = this.canvas.getBoundingClientRect();
    return [Math.round(((e.clientX - r.left) / r.width) * GRID), Math.round(((e.clientY - r.top) / r.height) * GRID)];
  }

  _drawCurrent() {
    const k = this.canvas.width / GRID;
    this.ctx.save();
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    drawStroke(this.ctx, this.current, k);
    this.ctx.restore();
  }

  _bind() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      if (this.current) return;
      e.preventDefault();
      c.setPointerCapture(e.pointerId);
      this.pointerId = e.pointerId;
      this.current = { c: this.color, w: this.width, pts: this._point(e) };
      this.redraw();
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.current || e.pointerId !== this.pointerId) return;
      e.preventDefault();
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of events) {
        const [x, y] = this._point(ev);
        const p = this.current.pts;
        if (Math.abs(p[p.length - 2] - x) + Math.abs(p[p.length - 1] - y) >= 3) p.push(x, y);
      }
      this.redraw();
    });
    const end = (e) => {
      if (!this.current || e.pointerId !== this.pointerId) return;
      const s = this.current;
      this.current = null;
      s.pts = simplify(s.pts.map((v) => Math.max(0, Math.min(GRID, v))), 1.5);
      this.strokes.push(s);
      this._save();
      this.redraw();
      this.onStroke(s, this.strokes.length - 1);
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  undo() {
    if (!this.strokes.length) return;
    this.strokes.pop();
    this._save();
    this.redraw();
    this.onUndo(this.strokes.length);
  }

  clear() {
    this.strokes = [];
    this._save();
    this.redraw();
    this.onUndo(0);
  }

  destroy() { this._ro.disconnect(); }
}
