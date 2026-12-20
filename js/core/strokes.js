/**
 * Drawing codec. Strokes live on a 1000x1000 grid regardless of screen size.
 * stroke = { c: colorIndex, w: widthIndex, pts: [x0, y0, x1, y1, ...] } (integers)
 * Encoding: varints [c, w, n, x0, y0, zigzag(dx), zigzag(dy), ...] -> base64url. Strokes are joined with '.'.
 */
export const GRID = 1000;
export const PALETTE = ['#1b1b1f', '#ffffff', '#e63946', '#f4a261', '#ffd60a', '#2a9d8f', '#3a86ff', '#8338ec', '#ff70a6', '#8d5a3b'];
// index order is part of the wire format; 3 = extra fine was added last
export const WIDTHS = [6, 14, 32, 3];
/** Brush buttons in the order shown on phones, thinnest first. */
export const WIDTH_ORDER = [3, 0, 1, 2];
export const LIMITS = { maxStrokes: 600, maxPoints: 30000, maxChars: 200000 };

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_INDEX = new Int16Array(128).fill(-1);
for (let i = 0; i < B64.length; i++) B64_INDEX[B64.charCodeAt(i)] = i;

function toB64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    const left = bytes.length - i;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    if (left > 1) out += B64[(n >> 6) & 63];
    if (left > 2) out += B64[n & 63];
  }
  return out;
}

function fromB64(str) {
  const bytes = [];
  let buf = 0, bits = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    const v = code < 128 ? B64_INDEX[code] : -1;
    if (v < 0) throw new Error('bad base64');
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((buf >> bits) & 255); }
  }
  return bytes;
}

const zig = (n) => (n << 1) ^ (n >> 31);
const unzig = (n) => (n >>> 1) ^ -(n & 1);

function pushVarint(out, n) {
  n >>>= 0;
  while (n > 127) { out.push((n & 127) | 128); n >>>= 7; }
  out.push(n);
}

function readVarint(bytes, pos) {
  let n = 0, shift = 0, b;
  do {
    if (pos.i >= bytes.length || shift > 28) throw new Error('bad varint');
    b = bytes[pos.i++];
    n |= (b & 127) << shift;
    shift += 7;
  } while (b & 128);
  return n >>> 0;
}

const clampCoord = (v) => Math.max(0, Math.min(GRID, Math.round(v)));

export function encodeStroke(s) {
  const pts = s.pts;
  const n = pts.length >> 1;
  const out = [];
  pushVarint(out, s.c);
  pushVarint(out, s.w);
  pushVarint(out, n);
  let px = 0, py = 0;
  for (let i = 0; i < n; i++) {
    const x = clampCoord(pts[i * 2]), y = clampCoord(pts[i * 2 + 1]);
    if (i === 0) { pushVarint(out, x); pushVarint(out, y); }
    else { pushVarint(out, zig(x - px)); pushVarint(out, zig(y - py)); }
    px = x; py = y;
  }
  return toB64(out);
}

export function decodeStroke(str, budget = { points: LIMITS.maxPoints }) {
  if (typeof str !== 'string' || !str) throw new Error('empty stroke');
  const bytes = fromB64(str);
  const pos = { i: 0 };
  const c = readVarint(bytes, pos);
  const w = readVarint(bytes, pos);
  const n = readVarint(bytes, pos);
  if (c >= PALETTE.length || w >= WIDTHS.length) throw new Error('bad brush');
  if (n < 1 || n > budget.points) throw new Error('too many points');
  budget.points -= n;
  const pts = new Array(n * 2);
  let x = 0, y = 0;
  for (let i = 0; i < n; i++) {
    if (i === 0) { x = readVarint(bytes, pos); y = readVarint(bytes, pos); }
    else { x += unzig(readVarint(bytes, pos)); y += unzig(readVarint(bytes, pos)); }
    pts[i * 2] = clampCoord(x);
    pts[i * 2 + 1] = clampCoord(y);
  }
  return { c, w, pts };
}

export const encodeDrawing = (strokes) => strokes.map(encodeStroke).join('.');

export function decodeDrawing(str) {
  if (typeof str !== 'string') throw new Error('bad drawing');
  if (str.length > LIMITS.maxChars) throw new Error('drawing too large');
  if (!str) return [];
  const parts = str.split('.');
  if (parts.length > LIMITS.maxStrokes) throw new Error('too many strokes');
  const budget = { points: LIMITS.maxPoints };
  return parts.map((p) => decodeStroke(p, budget));
}

/** Ramer-Douglas-Peucker on a flat [x,y,...] array. */
export function simplify(pts, eps = 1.5) {
  const n = pts.length >> 1;
  if (n < 3) return pts.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = pts[a * 2], ay = pts[a * 2 + 1], bx = pts[b * 2], by = pts[b * 2 + 1];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    let maxD = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = len === 1 && dx === 0 && dy === 0
        ? Math.hypot(pts[i * 2] - ax, pts[i * 2 + 1] - ay)
        : Math.abs(dy * pts[i * 2] - dx * pts[i * 2 + 1] + bx * ay - by * ax) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > eps && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 2], pts[i * 2 + 1]);
  return out;
}

/** Paints strokes onto a 2D context of the given pixel size (white background). */
export function paintStrokes(ctx, strokes, size, { background = '#ffffff' } = {}) {
  const k = size / GRID;
  ctx.save();
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, size, size);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const s of strokes) drawStroke(ctx, s, k);
  ctx.restore();
}

export function drawStroke(ctx, s, k) {
  const p = s.pts;
  ctx.strokeStyle = ctx.fillStyle = PALETTE[s.c] || PALETTE[0];
  ctx.lineWidth = WIDTHS[s.w] * k;
  if (p.length <= 2) {
    ctx.beginPath();
    ctx.arc(p[0] * k, p[1] * k, (WIDTHS[s.w] * k) / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(p[0] * k, p[1] * k);
  for (let i = 2; i < p.length - 2; i += 2) {
    const mx = ((p[i] + p[i + 2]) / 2) * k, my = ((p[i + 1] + p[i + 3]) / 2) * k;
    ctx.quadraticCurveTo(p[i] * k, p[i + 1] * k, mx, my);
  }
  ctx.lineTo(p[p.length - 2] * k, p[p.length - 1] * k);
  ctx.stroke();
}
