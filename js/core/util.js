/** Small shared helpers. Everything here is pure and safe to import in Node tests. */

/** Monotonic millisecond clock shared by host and phones (epoch-based, never jumps backwards). */
export const hostNow = () => performance.timeOrigin + performance.now();

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const randInt = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

export function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Cryptographically random hex id (works in insecure contexts, unlike randomUUID). */
export function uid(bytes = 16) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Trim, strip control characters, collapse whitespace, cap length. */
export function cleanText(value, max = 40) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function median(nums) {
  if (!nums.length) return 0;
  const s = nums.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Room codes: 4 consonants, so codes never spell words and never confuse O/0 or I/1. */
export const ROOM_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
export function makeRoomCode() {
  let code = '';
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  for (const b of buf) code += ROOM_ALPHABET[b % ROOM_ALPHABET.length];
  return code;
}
export const cleanRoomCode = (s) =>
  String(s || '').toUpperCase().replace(new RegExp(`[^${ROOM_ALPHABET}]`, 'g'), '').slice(0, 4);

export const AVATARS = ['🦊', '🐼', '🐸', '🐙', '🦄', '🐯', '🐨', '🦉', '🐵', '🐧', '🦖', '🐝',
  '🦀', '🐳', '🐲', '🦁', '🐷', '🐮', '🐰', '🐻', '👽', '🤖', '👻', '🎃'];
export const COLORS = ['#ff4d6d', '#ff9f1c', '#ffd60a', '#2ec4b6', '#3a86ff', '#8338ec',
  '#ff006e', '#06d6a0', '#a3e635', '#f472b6'];
