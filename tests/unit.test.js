import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diff, applyPatch, deepEqual, MSG, PROTOCOL_VERSION } from '../js/net/protocol.js';
import { encodeDrawing, decodeDrawing, encodeStroke, decodeStroke, simplify, LIMITS } from '../js/core/strokes.js';
import { BluffRound, matchesTruth, norm } from '../js/games/shared/bluff.js';
import { cleanText, cleanRoomCode, makeRoomCode, ROOM_ALPHABET } from '../js/core/util.js';
import { HostServer } from '../js/net/host-server.js';
import { MemoryHub } from '../js/net/transport.js';
import { sleep } from '../js/core/util.js';

test('diff/patch round-trips nested views', () => {
  const cases = [
    [{ a: 1, b: { c: 2, d: [1, 2] } }, { a: 1, b: { c: 3, d: [1, 2, 3] }, e: 'x' }],
    [{ type: 'wait', title: 'x', me: { score: 1 } }, { type: 'text', id: 't', me: { score: 1 } }],
    [{ a: { b: { c: 1 } } }, { a: {} }],
    [null, { a: 1 }],
  ];
  for (const [a, b] of cases) assert.deepEqual(applyPatch(a, diff(a, b)), b);
  assert.deepEqual(diff({ a: 1 }, { a: 1 }), []);
});

test('applyPatch ignores prototype pollution paths', () => {
  const out = applyPatch({}, [[['__proto__', 'polluted'], true]]);
  assert.equal({}.polluted, undefined);
  assert.deepEqual(out, {});
});

test('stroke codec round-trips and stays compact', () => {
  const strokes = [{ c: 2, w: 1, pts: [10, 20, 15, 25, 900, 990, 1000, 0] }, { c: 0, w: 2, pts: [500, 500] }];
  assert.deepEqual(decodeDrawing(encodeDrawing(strokes)), strokes);
  const long = { c: 1, w: 0, pts: Array.from({ length: 400 }, (_, i) => (i % 2 ? 500 + Math.round(Math.sin(i / 10) * 100) : i)) };
  const enc = encodeStroke(long);
  assert.ok(enc.length < 1000, `encoded ${enc.length} chars`);
  assert.deepEqual(decodeStroke(enc), long);
});

test('stroke decoder rejects malformed and oversized input', () => {
  assert.throws(() => decodeDrawing('!!!'));
  assert.throws(() => decodeDrawing('x'.repeat(LIMITS.maxChars + 1)));
  assert.throws(() => decodeStroke(encodeStroke({ c: 0, w: 0, pts: [1, 1] }).slice(0, 2)));
  const bad = encodeStroke({ c: 0, w: 0, pts: [1, 1] });
  assert.throws(() => decodeDrawing(Array(LIMITS.maxStrokes + 1).fill(bad).join('.')));
});

test('simplify keeps the shape and drops collinear points', () => {
  const line = [];
  for (let i = 0; i <= 100; i++) line.push(i * 5, 100);
  assert.deepEqual(simplify(line, 1.5), [0, 100, 500, 100]);
});

test('bluff: truth detection, merging, voting rules, scoring', () => {
  assert.equal(norm('The  Laser-Pointer!'), 'laser pointer');
  assert.ok(matchesTruth('a lazer pointer', ['laser pointer']));
  assert.ok(!matchesTruth('toaster', ['laser pointer']));
  const r = new BluffRound({ truth: 'laser pointer', houseLies: ['toaster', 'stapler', 'game boy'] });
  assert.equal(r.addLie('p1', 'Laser pointer').ok, false);
  assert.ok(r.addLie('p1', 'a toaster').ok);
  assert.ok(r.addLie('p2', 'Toaster').ok);
  assert.ok(r.addLie('p3', 'rubber duck').ok);
  assert.equal(r.addLie('p3', 'again').ok, false);
  const opts = r.buildOptions();
  assert.equal(opts.filter((o) => norm(o.text) === 'toaster').length, 1, 'duplicate lies merged');
  assert.ok(opts.length >= 4);
  const toaster = opts.find((o) => norm(o.text) === 'toaster');
  const truth = opts.find((o) => o.truth);
  assert.deepEqual(toaster.authors.sort(), ['p1', 'p2']);
  assert.equal(r.vote('p1', toaster.id).ok, false, 'no voting for own lie');
  assert.ok(r.vote('p3', toaster.id).ok);
  assert.ok(r.vote('p1', truth.id).ok);
  assert.ok(r.vote('p2', truth.id).ok);
  const { deltas, steps } = r.score({ truthPts: 1000, foolPts: 500 });
  assert.equal(deltas.get('p1'), 1500);
  assert.equal(deltas.get('p2'), 1500);
  assert.equal(deltas.get('p3') || 0, 0);
  assert.equal(steps.at(-1).truth, true);
});

test('text cleaning and room codes', () => {
  assert.equal(cleanText('  hi\u0000 \n there\u202e  ', 40), 'hi there');
  assert.equal(cleanText('x'.repeat(50), 12).length, 12);
  for (let i = 0; i < 50; i++) assert.match(makeRoomCode(), new RegExp(`^[${ROOM_ALPHABET}]{4}$`));
  assert.equal(cleanRoomCode('ab c-d1fgh'), 'BCDF');
});

test('host rejects bad versions, full rooms, and rate-limits floods', async () => {
  const hub = new MemoryHub({ latency: 1 });
  const server = new HostServer({ room: 'TEST', maxPlayers: 1, heartbeatMs: 10000 });
  server.attach(hub.hostTransport());
  let actions = 0;
  server.onAction = () => { actions++; return { ok: true }; };
  const t = hub.clientTransport();
  const msgs = (conn) => { const out = []; conn.onMessage((m) => out.push(m)); return out; };

  const c0 = await t.connect(); const m0 = msgs(c0);
  c0.send({ t: MSG.HELLO, v: 999, name: 'x' });
  await sleep(20);
  assert.equal(m0[0].t, MSG.REJECT); assert.equal(m0[0].reason, 'version');

  const c1 = await t.connect(); const m1 = msgs(c1);
  c1.send({ t: MSG.HELLO, v: PROTOCOL_VERSION, name: '<b>Al</b>', avatar: 'not-an-emoji', color: 'red' });
  await sleep(20);
  assert.equal(m1[0].t, MSG.WELCOME);
  assert.equal(m1[0].you.name, '<b>Al</b>', 'text kept as text (rendered via text nodes)');
  assert.notEqual(m1[0].you.color, 'red');

  const c2 = await t.connect(); const m2 = msgs(c2);
  c2.send({ t: MSG.HELLO, v: PROTOCOL_VERSION, name: 'Bo' });
  await sleep(20);
  assert.equal(m2[0].reason, 'full');

  for (let i = 0; i < 300; i++) c1.send({ t: MSG.PLAYER_ACTION, a: { type: 'x' } });
  await sleep(50);
  assert.ok(actions <= 70 && actions >= 55, `rate limited to burst: ${actions}`);
  server.destroy();
});

test('deepEqual basics', () => {
  assert.ok(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }));
  assert.ok(!deepEqual({ a: 1 }, { a: 1, b: undefined }));
});

import { parseGuess } from '../js/games/closest-guess/index.js';
test('closest guess parses friendly numbers', () => {
  assert.equal(parseGuess('1,234'), 1234);
  assert.equal(parseGuess('3k'), 3000);
  assert.equal(parseGuess('1.2 million'), 1200000);
  assert.equal(parseGuess('42.195 km'), 42.195);
  assert.ok(Number.isNaN(parseGuess('lots')));
});

test('answer-time setting stretches input phases but not reveals', async () => {
  const { GameEngine } = await import('../js/engine/engine.js');
  const { HostServer } = await import('../js/net/host-server.js');
  const { MemoryHub } = await import('../js/net/transport.js');
  const { GAMES } = await import('../js/games/index.js');
  const hub = new MemoryHub({ latency: 1 });
  const server = new HostServer({ room: 'TIME' });
  server.attach(hub.hostTransport());
  const engine = new GameEngine({ server, games: GAMES });
  try {
    const FF = GAMES.find((g) => g.meta.id === 'fakefacts');
    const phaseLen = (scale, step) => {
      engine.answerScale = scale;
      const m = new FF(engine.makeCtx());
      engine.mod = m;
      m.round = 1;
      step(m);
      const len = m.deadline - engine.now();
      engine._disposeModule();
      return Math.round(len / 100) / 10; // seconds, 0.1 s precision
    };
    // the write phase follows the setting...
    assert.equal(phaseLen(1, (m) => m.startWrite()), 60);
    assert.equal(phaseLen(2, (m) => m.startWrite()), 120);
    assert.equal(phaseLen(0.75, (m) => m.startWrite()), 45);
    // ...the round intro (a non-answer phase) does not
    assert.equal(phaseLen(2, (m) => m.nextRound()), 3.5);
  } finally { server.destroy(); engine._disposeModule(); }
});

test('backronym phrases must follow the letters, allowing little joining words', async () => {
  const { checkPhrase, drawLetters } = await import('../js/games/backronyms/index.js');
  assert.ok(checkPhrase('Bacon Flavored Toast', ['B', 'F', 'T']).ok);
  assert.ok(checkPhrase('bears of the forest tonight', ['B', 'F', 'T']).ok);
  assert.ok(checkPhrase('"Big" fun, totally!', ['B', 'F', 'T']).ok);
  assert.equal(checkPhrase('Bacon Toast', ['B', 'F', 'T']).ok, false);
  assert.equal(checkPhrase('Bacon Flavored Toast Again', ['B', 'F', 'T']).ok, false);
  const l = drawLetters(4);
  assert.equal(new Set(l).size, 4);
});

test('content pools are big, unique and well formed', async () => {
  const { PROMPTS } = await import('../js/games/fake-facts/prompts.js');
  const { TRIVIA } = await import('../js/games/trivia-dash/questions.js');
  const { PROMPTS: LIKELY } = await import('../js/games/most-likely/questions.js');
  const { PROMPTS: PUNCH, ANSWERS } = await import('../js/games/punchline-cards/deck.js');
  const { QUESTIONS } = await import('../js/games/closest-guess/questions.js');
  const { DRAW_PROMPTS } = await import('../js/games/doodle-dupes/prompts.js');
  const { matchesTruth } = await import('../js/games/shared/bluff.js');
  const uniq = (xs) => new Set(xs).size === xs.length;
  assert.ok(PROMPTS.length >= 100 && uniq(PROMPTS.map((p) => p.q)));
  for (const p of PROMPTS) {
    assert.match(p.q, /_{5}/, p.q);
    for (const d of p.decoys) assert.ok(!matchesTruth(d, [p.a, ...(p.alt || [])]), `decoy "${d}" matches the truth of: ${p.q}`);
  }
  assert.ok(TRIVIA.length >= 120 && uniq(TRIVIA.map((q) => q.q)));
  for (const q of TRIVIA) assert.ok(q.w.length === 3 && uniq([q.a, ...q.w]), q.q);
  assert.ok(LIKELY.length >= 90 && uniq(LIKELY));
  assert.ok(PUNCH.length >= 100 && uniq(PUNCH) && PUNCH.every((p) => /_{5}/.test(p)));
  assert.ok(ANSWERS.length >= 250 && uniq(ANSWERS));
  assert.ok(QUESTIONS.length >= 90 && uniq(QUESTIONS.map((q) => q.q)));
  assert.ok(DRAW_PROMPTS.length >= 190 && uniq(DRAW_PROMPTS));
});

test('Secret Spy: word bank and clue rules', async () => {
  const { CATEGORIES } = await import('../js/games/secret-spy/words.js');
  const { clueProblem } = await import('../js/games/secret-spy/index.js');
  const cats = Object.entries(CATEGORIES);
  assert.ok(cats.length >= 20);
  assert.ok(cats.reduce((n, [, w]) => n + w.length, 0) >= 350);
  for (const [cat, words] of cats) assert.ok(words.length >= 12 && new Set(words).size === words.length, cat);
  // agents may not say the word or part of it; the spy can type anything; always one word
  assert.equal(clueProblem('waddle', 'penguin', false), '');
  assert.match(clueProblem('Penguin', 'penguin', false), /say the word/);
  assert.match(clueProblem('penguins', 'penguin', false), /say the word/);
  assert.match(clueProblem('balloon', 'hot air balloon', false), /say the word/);
  assert.match(clueProblem('ice cold', 'ice cream', false), /One word/);
  assert.equal(clueProblem('penguin', 'penguin', true), '');
  assert.equal(clueProblem('cat', 'caterpillar', false), '');
});

test('Emoji Decode: forgiving answer matching and hints', async () => {
  const { isRight, hintOf } = await import('../js/games/emoji-decode/index.js');
  const { PUZZLES } = await import('../js/games/emoji-decode/puzzles.js');
  const lion = { a: 'The Lion King' };
  assert.ok(isRight('lion king', lion));
  assert.ok(isRight('The Loin King', lion));
  assert.ok(!isRight('king', lion));
  assert.ok(isRight('spiderman', PUZZLES.find((p) => p.a === 'Spider-Man')));
  assert.ok(isRight('Monsters Inc', PUZZLES.find((p) => p.a === 'Monsters, Inc.')));
  assert.ok(!isRight('Cats', { a: 'Cars' }));
  assert.equal(hintOf('The Lion King'), 'T__  L___  K___');
  assert.ok(PUZZLES.length >= 100 && new Set(PUZZLES.map((p) => p.e)).size === PUZZLES.length);
  const { POLLS } = await import('../js/games/poll-position/questions.js');
  assert.ok(POLLS.length >= 75 && new Set(POLLS).size === POLLS.length && POLLS.every((q) => q.endsWith('?')));
});
