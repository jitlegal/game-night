/**
 * Pointer drawing surface for phones. Coordinates are normalized to the 1000x1000 stroke grid.
 *  - One finger (or a pen) draws. Two fingers pinch to zoom (up to 4x) and drag to pan.
 *  - Every coalesced pointer sample is used, lightly smoothed to steady wobbly fingers.
 *  - Once a pen has been used, touches no longer draw (palm rejection), but can still pinch.
 *  - Undo / redo / clear; strokes persist in sessionStorage so a reload keeps the drawing.
 */
import { GRID, drawStroke, paintStrokes, simplify } from '../core/strokes.js';

const MAX_ZOOM = 4;
const SMOOTHING = 0.45; // 0 = raw input, closer to 1 = steadier but laggier

export class DrawPad {
  constructor(canvas, { storageKey = null, onStroke = () => {}, onUndo = () => {}, onView = () => {} } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.storageKey = storageKey;
    this.onStroke = onStroke;
    this.onUndo = onUndo;
    this.onView = onView;
    this.strokes = this._load();
    this.redoStack = [];
    this.color = 0;
    this.width = 1;
    this.current = null;
    this.view = { z: 1, x: 0, y: 0 }; // zoom, and top-left of the visible area in grid units
    this.touches = new Map();         // pointerId -> {x, y} in CSS px, for pinch
    this.penSeen = false;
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

  get zoomed() { return this.view.z > 1.01; }

  redraw() {
    const { z, x, y } = this.view;
    const size = this.canvas.width;
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, size, size);
    c.setTransform(z, 0, 0, z, (-x * size * z) / GRID, (-y * size * z) / GRID);
    paintStrokes(c, this.strokes, size);
    if (this.current) {
      c.lineCap = 'round';
      c.lineJoin = 'round';
      drawStroke(c, this.current, size / GRID);
    }
    c.setTransform(1, 0, 0, 1, 0, 0);
  }

  /** Screen position (CSS px) -> grid coordinates, through the zoom. */
  _toGrid(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const { z, x, y } = this.view;
    return [x + ((clientX - r.left) / r.width) * (GRID / z), y + ((clientY - r.top) / r.height) * (GRID / z)];
  }

  _clampView() {
    const v = this.view;
    v.z = Math.max(1, Math.min(MAX_ZOOM, v.z));
    const span = GRID / v.z;
    v.x = Math.max(0, Math.min(GRID - span, v.x));
    v.y = Math.max(0, Math.min(GRID - span, v.y));
  }

  resetZoom() {
    this.view = { z: 1, x: 0, y: 0 };
    this.redraw();
    this.onView(this.view);
  }

  _addPoint(clientX, clientY) {
    const [gx, gy] = this._toGrid(clientX, clientY);
    const s = this.current;
    // light exponential smoothing; less of it when zoomed in, where hands are already steadier
    const a = SMOOTHING / this.view.z;
    s.sx = s.sx == null ? gx : s.sx + (gx - s.sx) * (1 - a);
    s.sy = s.sy == null ? gy : s.sy + (gy - s.sy) * (1 - a);
    const p = s.pts;
    const minStep = 1.5 / this.view.z;
    if (Math.hypot(p[p.length - 2] - s.sx, p[p.length - 1] - s.sy) >= minStep) p.push(s.sx, s.sy);
  }

  _pinchState() {
    const [a, b] = [...this.touches.values()];
    return { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
  }

  _bind() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (e.pointerType === 'pen') this.penSeen = true;
      if (e.pointerType === 'touch') this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touches.size === 2) {
        // second finger: this is a pinch, not a stroke. Drop a stroke that only just started.
        if (this.current && this.pointerId !== undefined && e.pointerType === 'touch') {
          if (this.current.pts.length <= 8) this.current = null;
          else this._finish();
        }
        this.pinch = { start: this._pinchState(), view: { ...this.view } };
        this.redraw();
        return;
      }
      if (this.current || this.pinch) return;
      if (e.pointerType === 'touch' && this.penSeen) return; // palm rejection
      c.setPointerCapture(e.pointerId);
      this.pointerId = e.pointerId;
      const [x, y] = this._toGrid(e.clientX, e.clientY);
      this.current = { c: this.color, w: this.width, pts: [x, y], sx: x, sy: y };
      this.redraw();
    });
    c.addEventListener('pointermove', (e) => {
      if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch && this.touches.size === 2) {
        e.preventDefault();
        const now = this._pinchState();
        const { start, view } = this.pinch;
        const r = c.getBoundingClientRect();
        const z = Math.max(1, Math.min(MAX_ZOOM, view.z * (now.d / start.d)));
        // keep the grid point under the starting pinch centre under the current centre
        const gx = view.x + ((start.cx - r.left) / r.width) * (GRID / view.z);
        const gy = view.y + ((start.cy - r.top) / r.height) * (GRID / view.z);
        this.view = { z, x: gx - ((now.cx - r.left) / r.width) * (GRID / z), y: gy - ((now.cy - r.top) / r.height) * (GRID / z) };
        this._clampView();
        this.redraw();
        return;
      }
      if (!this.current || e.pointerId !== this.pointerId) return;
      e.preventDefault();
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      for (const ev of events.length ? events : [e]) this._addPoint(ev.clientX, ev.clientY);
      this.redraw();
    });
    const end = (e) => {
      this.touches.delete(e.pointerId);
      if (this.pinch) {
        if (this.touches.size < 2) { this.pinch = null; this.onView(this.view); }
        return;
      }
      if (!this.current || e.pointerId !== this.pointerId) return;
      if (e.type === 'pointerup') this._addPoint(e.clientX, e.clientY);
      this._finish();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  _finish() {
    const s = this.current;
    this.current = null;
    this.pointerId = undefined;
    const pts = s.pts.map((v) => Math.round(Math.max(0, Math.min(GRID, v))));
    const stroke = { c: s.c, w: s.w, pts: simplify(pts, 0.9 / this.view.z) };
    this.strokes.push(stroke);
    this.redoStack = [];
    this.cleared = null;
    this._save();
    this.redraw();
    this.onStroke(stroke, this.strokes.length - 1);
  }

  get canUndo() { return this.strokes.length > 0 || !!this.cleared; }

  undo() {
    if (!this.strokes.length && this.cleared) {
      // undoing a Clear brings the whole drawing back in one step
      this.strokes = this.cleared;
      this.cleared = null;
      this._save();
      this.redraw();
      this.strokes.forEach((s, i) => this.onStroke(s, i));
      return;
    }
    if (!this.strokes.length) return;
    this.redoStack.push(this.strokes.pop());
    this._save();
    this.redraw();
    this.onUndo(this.strokes.length);
  }

  redo() {
    if (!this.redoStack.length) return;
    const s = this.redoStack.pop();
    this.strokes.push(s);
    this._save();
    this.redraw();
    this.onStroke(s, this.strokes.length - 1);
  }

  clear() {
    if (!this.strokes.length) return;
    this.cleared = this.strokes;
    this.redoStack = [];
    this.strokes = [];
    this._save();
    this.redraw();
    this.onUndo(0);
  }

  destroy() { this._ro.disconnect(); }
}
