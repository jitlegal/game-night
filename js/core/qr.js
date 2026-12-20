/** QR code rendered onto a canvas, via the vendored qrcode-generator (global `qrcode`). */
import { h } from './vdom.js';

export function qrCanvas(text, { px = 480, key = 'qr' } = {}) {
  const paint = (el) => {
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const quiet = 2;
    const cell = Math.floor(px / (n + quiet * 2));
    const size = cell * (n + quiet * 2);
    el.width = el.height = size;
    const ctx = el.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#14112a';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * cell, (r + quiet) * cell, cell, cell);
  };
  return h('canvas.qr', { key, 'data-text': text, 'aria-label': `QR code for ${text}`, role: 'img',
    hook: { mount: paint, update: (el, nv, ov) => { if (ov.props['data-text'] !== text) paint(el); } } });
}
