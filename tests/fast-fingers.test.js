// Anti-cheat timing: a phone cannot claim a reaction faster than its measured latency allows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import FastFingers from '../js/games/fast-fingers/index.js';

function fakeCtx(now, rtt) {
  const scores = new Map();
  return {
    scores,
    activePlayers: () => [{ id: 'a' }, { id: 'b' }],
    player: (id) => ({ id, name: id, avatar: 'x', color: '#000' }),
    isConnected: () => true,
    rtt: (id) => rtt[id],
    addPoints: (id, n) => scores.set(id, (scores.get(id) || 0) + n),
    gameScores: () => [],
    now: () => now.t,
    scale: (ms) => ms,
    setTimeout: () => 0, clearTimeout() {}, clearTimers() {},
    update() {}, sfx() {}, end() {},
  };
}

test('fast fingers clamps forged early timestamps and flags false starts', () => {
  const now = { t: 10000 };
  const g = new FastFingers(fakeCtx(now, { a: 100, b: 100 }));
  g.onStart();
  g.r = 0;
  g.taps = new Map();
  g.phase = 'steady';
  assert.ok(g.onPlayerInput('b', { type: 'tap', id: g.tapId, t: now.t }).ok);
  assert.ok(g.taps.get('b').falseStart, 'tap during steady is a false start');

  g.go(); // goAt = 10000
  now.t = 10400;
  // forged: claims to have tapped 1 ms after GO, but arrived 400 ms later with a 100 ms RTT
  g.onPlayerInput('a', { type: 'tap', id: g.tapId, t: 10001 });
  const ms = g.taps.get('a').ms;
  assert.ok(ms >= 400 - 50 - 120 && ms <= 400, `clamped reaction ${ms}`);
});

test('mash counts are capped to a human tap rate', () => {
  const now = { t: 0 };
  const g = new FastFingers(fakeCtx(now, {}));
  g.onStart();
  g.r = 1;
  g.counts = new Map();
  g.startMash();
  now.t = 1000;
  g.onPlayerInput('a', { type: 'mash', id: g.tapId, n: 500 });
  assert.ok(g.counts.get('a') <= 21, `capped to ${g.counts.get('a')}`);
  g.onPlayerInput('a', { type: 'mash', id: g.tapId, n: 5 });
  assert.ok(g.counts.get('a') >= 5, 'counts never go down');
});
