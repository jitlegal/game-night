/**
 * Wire protocol shared by Host and phones. Every message is one JSON object with a `t` field.
 * See docs/ARCHITECTURE.md for the full table.
 */
import { isPlainObject } from '../core/util.js';

export const PROTOCOL_VERSION = 1;

export const MSG = Object.freeze({
  HELLO: 'HELLO',                 // phone -> host  {v, token?, name, avatar, color}
  WELCOME: 'WELCOME',             // host  -> phone {you, token, room, hostTime, rejoin}
  REJECT: 'REJECT',               // host  -> phone {reason, message}
  LOBBY_UPDATE: 'LOBBY_UPDATE',   // host  -> all   {players, vip, phase, game, room}
  HOST_STATE_SYNC: 'HOST_STATE_SYNC', // host -> phone {rev, full} | {rev, base, ops}
  PLAYER_ACTION: 'PLAYER_ACTION', // phone -> host  {s?, a}
  ACK: 'ACK',                     // host  -> phone {s, ok, e?}
  PING: 'PING',                   // host  -> phone {id, ht, rtt}
  PONG: 'PONG',                   // phone -> host  {id, ht}
  RESYNC: 'RESYNC',               // phone -> host  {}
  BYE: 'BYE',                     // phone -> host  {}
  KICK: 'KICK',                   // host  -> phone {}
});

export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k])) return false;
  return true;
}

/**
 * Structural diff of two JSON values. Objects are diffed key by key; arrays and primitives are
 * replaced whole. Returns ops: [path, value] to set, [path] to delete. [[], value] replaces the root.
 */
export function diff(prev, next, path = [], ops = []) {
  if (isPlainObject(prev) && isPlainObject(next)) {
    for (const k of Object.keys(prev)) if (!(k in next)) ops.push([[...path, k]]);
    for (const k of Object.keys(next)) {
      if (!(k in prev)) ops.push([[...path, k], next[k]]);
      else if (!deepEqual(prev[k], next[k])) diff(prev[k], next[k], [...path, k], ops);
    }
    return ops;
  }
  if (!deepEqual(prev, next)) ops.push([path, next]);
  return ops;
}

const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);

/** Applies diff ops immutably (copies along each touched path). */
export function applyPatch(obj, ops) {
  let root = obj;
  for (const op of ops) {
    const [path, value] = op;
    if (!Array.isArray(path) || path.some((k) => FORBIDDEN.has(k))) continue;
    if (path.length === 0) { root = value; continue; }
    root = isPlainObject(root) ? { ...root } : {};
    let cur = root;
    for (let i = 0; i < path.length - 1; i++) {
      const k = path[i];
      cur[k] = isPlainObject(cur[k]) ? { ...cur[k] } : {};
      cur = cur[k];
    }
    const last = path[path.length - 1];
    if (op.length === 1) delete cur[last];
    else cur[last] = value;
  }
  return root;
}

/** JSON clone: strips functions/undefined, which is exactly what goes over the wire. */
export const wireClone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
