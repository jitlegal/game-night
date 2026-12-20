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

test('quick math and odd one out: fastest right answer wins, wrong answers cost points', () => {
  const now = { t: 0 };
  const ctx = fakeCtx(now, { a: 100, b: 100 });
  ctx.activePlayers = () => [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const g = new FastFingers(ctx);
  g.onStart();
  for (const r of [2, 4]) {
    g.r = r;
    g.picks = new Map();
    g.startPick();
    const wrong = g.puzzle.options.find((o) => o.id !== g.puzzle.answer).id;
    now.t += 1500;
    assert.ok(g.onPlayerInput('b', { type: 'choose', id: g.tapId, choice: wrong }).ok);
    now.t += 500;
    assert.ok(g.onPlayerInput('a', { type: 'choose', id: g.tapId, choice: g.puzzle.answer }).ok);
    assert.equal(g.onPlayerInput('a', { type: 'choose', id: g.tapId, choice: wrong }).ok, false, 'one answer each');
    g.finishPick();
    const row = (id) => g.results.find((x) => x.pid === id);
    const mult = r === 4 ? 2 : 1;
    assert.equal(row('a').pts, 1000 * mult);
    assert.ok(row('b').wrong && row('b').pts < 0);
    assert.ok(row('c').missed && row('c').pts === 0);
  }
});

test('stop the clock ranks taps by distance from 10.00 s', () => {
  const now = { t: 0 };
  const ctx = fakeCtx(now, { a: 0, b: 0 });
  const g = new FastFingers(ctx);
  g.onStart();
  g.r = 3;
  g.taps = new Map();
  g.startClock();
  now.t = 9000;
  g.onPlayerInput('a', { type: 'tap', id: g.tapId, t: 9000 });
  now.t = 10300;
  g.onPlayerInput('b', { type: 'tap', id: g.tapId, t: 10300 });
  g.finishClock();
  const [first, second] = g.results;
  assert.equal(first.pid, 'b');
  assert.equal(first.off, 300);
  assert.equal(second.off, -1000);
  assert.equal(g.metric(first), '10.30 s (+0.30)');
});

test('every fast fingers round is a different kind', () => {
  const g = new FastFingers({ ...fakeCtx({ t: 0 }, {}) });
  const kinds = [];
  for (g.r = 0; g.r < 5; g.r++) kinds.push(g.round.kind);
  assert.equal(new Set(kinds).size, 5);
});
