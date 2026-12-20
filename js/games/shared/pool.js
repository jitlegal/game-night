/**
 * Picks content a group hasn't seen lately. The TV remembers which items each game has used
 * (localStorage, per game) and draws from the unseen ones first; once the pool runs low it starts over.
 * Without localStorage (tests, private mode) it is a plain random pick.
 */
import { shuffle } from '../../core/util.js';

const keyOf = (x) => (typeof x === 'string' ? x : x.q || x.id || JSON.stringify(x));

export function freshPick(gameId, pool, n) {
  const storeKey = `gn-seen-${gameId}`;
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem(storeKey) || '[]'); } catch { /* no storage */ }
  const seenSet = new Set(seen);
  let unseen = pool.filter((x) => !seenSet.has(keyOf(x)));
  if (unseen.length < n) { unseen = pool; seen = []; }
  const picked = shuffle(unseen).slice(0, n);
  const rest = shuffle(pool.filter((x) => !picked.includes(x)));
  try { localStorage.setItem(storeKey, JSON.stringify([...seen, ...picked.map(keyOf)].slice(-pool.length))); } catch { /* ignore */ }
  return { picked, rest };
}
