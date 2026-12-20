// Whole-game simulations: real HostServer + GameEngine + game modules, bot phones over the in-memory transport.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryHub } from '../js/net/transport.js';
import { HostServer } from '../js/net/host-server.js';
import { GameEngine } from '../js/engine/engine.js';
import { GAMES } from '../js/games/index.js';
import { Bot } from '../js/dev/bots.js';
import { sleep } from '../js/core/util.js';

const SPEED = 0.04;

function setup(nBots, { latency = 5 } = {}) {
  const hub = new MemoryHub({ latency });
  const server = new HostServer({ room: 'TEST', heartbeatMs: 200, dropAfterMs: 1500 });
  server.attach(hub.hostTransport());
  const phases = [];
  let renders = 0;
  const lines = [];
  const engine = new GameEngine({
    server, games: GAMES, timeScale: SPEED, announce: (t) => lines.push(t),
    onRender: () => { renders++; engine.hostView(); },
  });
  const bots = Array.from({ length: nBots }, (_, i) => new Bot({ hub, room: 'TEST', index: i, speed: SPEED, falseStartRate: 0 }).start());
  const teardown = () => { bots.forEach((b) => b.stop()); server.destroy(); engine._disposeModule(); };
  return { hub, server, engine, bots, phases, lines, teardown, renders: () => renders };
}

async function waitFor(fn, ms = 20000, step = 20) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(step); }
  throw new Error('timed out waiting');
}

for (const G of GAMES) {
  test(`${G.meta.title} plays start to finish with 4 bots`, async () => {
    const s = setup(4);
    try {
      await waitFor(() => s.server.connected().length === 4);
      assert.deepEqual(s.engine.startGame(G.meta.id), { ok: true });
      await waitFor(() => s.engine.phase === 'results', 30000);
      const st = s.engine.results.standings;
      assert.equal(st.length, 4);
      assert.ok(st[0].score > 0, `winner scored: ${JSON.stringify(st)}`);
      // totals were credited to the session scoreboard
      const total = s.server.list().reduce((a, p) => a + p.score, 0);
      assert.equal(total, st.reduce((a, r) => a + r.score, 0));
      // every bot saw a results view
      await waitFor(() => s.bots.every((b) => b.client.view?.type === 'results'));
      assert.ok(s.renders() > 5);
      // the announcer spoke: game intro, round lines, and the winner; never a half-built line
      assert.ok(s.lines.length >= 4, `announcer lines: ${JSON.stringify(s.lines)}`);
      assert.match(s.lines.find((l) => l.startsWith("Let's play")), new RegExp(G.meta.title));
      assert.match(s.lines.at(-1), /winner|tie/i);
      if (process.env.SHOW_LINES) console.log(s.lines.join("\n"));
      for (const l of s.lines) assert.doesNotMatch(l, /undefined|null|NaN|\[object|_{2,}/, l);
    } finally { s.teardown(); }
  });
}

test('a dropped phone reclaims its seat and score with its token', async () => {
  const s = setup(2);
  try {
    await waitFor(() => s.server.connected().length === 2);
    const bot = s.bots[1];
    const id = bot.client.me.id;
    s.server.players.get(id).score = 1234;
    const token = bot.client.token;
    bot.client.conn.close(); // simulate the phone's channel dying
    await waitFor(() => !s.server.players.get(id).connected || bot.client.state !== 'connected');
    await waitFor(() => bot.client.state === 'connected' && s.server.players.get(id).connected, 10000);
    assert.equal(bot.client.me.id, id);
    assert.equal(bot.client.token, token);
    assert.equal(s.server.players.get(id).score, 1234);
    assert.equal(s.server.list().length, 2, 'no duplicate player created');
  } finally { s.teardown(); }
});

test('heartbeat marks a silent phone disconnected and the game does not wait for it', async () => {
  const s = setup(3);
  try {
    await waitFor(() => s.server.connected().length === 3);
    const ghost = s.bots[2];
    ghost.stop(); // stops answering entirely (like a frozen tab) — close() also fires, so use timeout path below
    await waitFor(() => s.server.connected().length === 2, 5000);
    s.engine.startGame('fakefacts');
    await waitFor(() => s.engine.phase === 'results', 30000);
  } finally { s.teardown(); }
});

test('clock offset converges and rtt is measured', async () => {
  const s = setup(1, { latency: 40 });
  try {
    await waitFor(() => s.server.connected().length === 1);
    await sleep(1200);
    const p = s.server.connected()[0];
    assert.ok(p.rtt >= 70 && p.rtt <= 140, `rtt ${p.rtt}`);
    const err = Math.abs(s.bots[0].client.hostNow() - s.server.now());
    assert.ok(err < 30, `clock error ${err}`);
  } finally { s.teardown(); }
});
