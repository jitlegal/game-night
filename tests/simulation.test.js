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
      assert.match(s.lines.at(-1), /winner|tie|win |dead heat/i);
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

test('Secret Spy: catching the spy pays the agents; an escaped spy scores', async () => {
  const s = setup(4);
  try {
    await waitFor(() => s.server.connected().length === 4);
    s.bots.forEach((b) => { b.stop(); });
    s.engine.startGame('secretspy');
    const g = s.engine.mod;
    await waitFor(() => g.phase === 'clue');
    const ids = g.players;
    for (const id of ids) {
      const r = g.onPlayerInput(id, { type: 'submit', id: g.inputId('clue'), text: id === g.spy ? 'hmm' : g.word });
      if (id !== g.spy) assert.match(r.error, /say the word|One word only/);
      g.onPlayerInput(id, { type: 'submit', id: g.inputId('clue'), text: 'clue' });
    }
    await waitFor(() => g.phase === 'vote', 20000);
    assert.equal(g.onPlayerInput(ids[0], { type: 'choose', id: g.inputId('vote'), choice: `p:${ids[0]}` }).ok, false);
    for (const id of ids) g.onPlayerInput(id, { type: 'choose', id: g.inputId('vote'), choice: `p:${id === g.spy ? ids.find((x) => x !== g.spy) : g.spy}` });
    await waitFor(() => g.phase === 'guess', 20000);
    const wrong = g.options.find((w) => w !== g.word);
    assert.ok(g.options.includes(g.word));
    g.onPlayerInput(g.spy, { type: 'choose', id: g.inputId('guess'), choice: wrong });
    await waitFor(() => g.phase === 'reveal');
    assert.equal(g.outcome, 'caught');
    assert.equal(g.deltas.get(g.spy) || 0, 0);
    for (const id of ids) if (id !== g.spy) assert.equal(g.deltas.get(id), 1000);
    assert.equal(g.getControllerView(g.spy).sub, 'Caught red-handed.');
  } finally { s.teardown(); }
});

for (const G of GAMES) {
  for (const v of (G.meta.variants || []).slice(1)) {
    test(`${G.meta.title} (${v.label} mode) plays start to finish`, async () => {
      const s = setup(Math.max(4, v.minPlayers || 0));
      try {
        await waitFor(() => s.server.connected().length === Math.max(4, v.minPlayers || 0));
        assert.deepEqual(s.engine.startGame(G.meta.id, v.id), { ok: true });
        assert.equal(s.engine.mod.ctx.variant, v.id);
        await waitFor(() => s.engine.phase === 'results', 40000);
        assert.equal(s.engine.results.variant, v.id);
        assert.ok(s.engine.results.standings[0].score > 0);
        assert.match(s.lines.find((l) => l.startsWith("Let's play")), new RegExp(`${v.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} mode`));
        for (const l of s.lines) assert.doesNotMatch(l, /undefined|null|NaN|\[object|_{2,}/, l);
      } finally { s.teardown(); }
    });
  }
}

test('VIP picks a game with modes in two steps from the phone', async () => {
  const s = setup(3);
  try {
    await waitFor(() => s.server.connected().length === 3);
    const vip = s.engine.vipId();
    let view = s.engine.lobbyView(vip, vip);
    assert.ok(view.options.some((o) => o.id === 'trivia'));
    assert.deepEqual(s.engine.handleAction(vip, { type: 'choose', id: view.id, choice: 'trivia' }), { ok: true });
    view = s.engine.lobbyView(vip, vip);
    assert.equal(view.prompt, 'Pick a mode');
    assert.deepEqual(view.options.map((o) => o.id), ['trivia:classic', 'trivia:lightning', 'trivia:survival', 'back']);
    s.engine.handleAction(vip, { type: 'choose', id: view.id, choice: 'back' });
    assert.equal(s.engine.lobbyView(vip, vip).prompt, 'Pick a game to start');
    s.engine.handleAction(vip, { type: 'choose', id: view.id, choice: 'trivia' });
    assert.deepEqual(s.engine.handleAction(vip, { type: 'choose', id: view.id, choice: 'trivia:lightning' }), { ok: true });
    assert.equal(s.engine.mod.rounds, 12);
  } finally { s.teardown(); }
});

test('Auto-host picks, starts and moves on to a different game; the VIP can take over', async () => {
  const s = setup(4);
  try {
    await waitFor(() => s.server.connected().length === 4);
    s.engine.setAutopilot(true);
    await waitFor(() => s.engine.auto);
    const vip = s.engine.vipId();
    assert.equal(s.engine.lobbyView(vip, vip).title, 'Spinning…'); // the roulette spins on the TV first
    await waitFor(() => s.engine.auto && !s.engine.spinning);
    await waitFor(() => s.lines.some((l) => /Starting in/.test(l)));
    assert.equal(s.engine.lobbyView(vip, vip).options[0].id, 'auto:start');
    await waitFor(() => s.engine.phase === 'game', 5000);
    const first = s.engine.meta.id;
    await waitFor(() => s.engine.phase === 'results', 40000);
    await waitFor(() => s.engine.phase === 'game', 10000);
    assert.notEqual(s.engine.meta.id, first, 'the next game is a different one');
    // VIP override: cancel the countdown and the auto-host waits
    s.engine.toLobby();
    await waitFor(() => s.engine.auto && !s.engine.spinning);
    s.engine.handleAction(vip, { type: 'choose', id: s.engine.lobbyView(vip, vip).id, choice: 'auto:choose' });
    assert.equal(s.engine.auto, null);
    assert.equal(s.engine.autoPaused, true);
    assert.equal(s.engine.lobbyView(vip, vip).prompt, 'Pick a game to start');
    assert.equal(s.engine.lobbyView(vip, vip).options[0].id, 'spin');
    await sleep(1500);
    assert.equal(s.engine.phase, 'lobby');
  } finally { s.engine.setAutopilot(false); s.teardown(); }
});

test('the announcer narrates answer phases: waiting on, time warnings, everyone in, the leader', async () => {
  const s = setup(4);
  try {
    await waitFor(() => s.server.connected().length === 4);
    s.bots.forEach((b) => { b.idle = true; });
    s.engine.startGame('fakefacts');
    const g = s.engine.mod;
    await waitFor(() => g.phase === 'write');
    const ids = s.server.connected().map((p) => p.id);
    const late = g.ctx.player(ids[3]).name;
    await sleep(400); // call-outs wait until the phase is a few seconds old
    for (const [i, id] of ids.slice(0, 3).entries()) assert.ok(s.engine.handleAction(id, { type: 'submit', id: g.inputId('lie'), text: `made up thing ${i}` }).ok);
    assert.ok(s.lines.some((l) => l.includes(late) && /waiting on|except|No pressure/.test(l)), JSON.stringify(s.lines));
    await waitFor(() => s.lines.some((l) => /^Ten seconds/.test(l)), 20000);
    assert.match(s.lines.find((l) => /^Ten seconds/.test(l)), new RegExp(`Come on, ${late}!`));
    await waitFor(() => g.phase === 'vote', 20000);
    const truth = g.bluff.options.find((o) => o.truth).id;
    for (const id of ids) s.engine.handleAction(id, { type: 'choose', id: g.inputId('vote'), choice: truth });
    assert.ok(s.lines.some((l) => /Everyone's in|That's everybody|All in|Everybody locked in/.test(l)), JSON.stringify(s.lines));
    await waitFor(() => g.phase === 'scores', 20000);
    assert.ok(s.lines.some((l) => /tied for the lead|tie at the top|takes the lead|first place|New leader/.test(l)), JSON.stringify(s.lines));
  } finally { s.teardown(); }
});

test('Word Rush: two teams take turns, cards score for the describing team, the other team can buzz', async () => {
  const s = setup(4);
  try {
    await waitFor(() => s.server.connected().length === 4);
    assert.deepEqual(s.engine.startGame('wordrush'), { ok: true });
    assert.equal(s.engine.teamMode, true);
    const sizes = [0, 1].map((t) => [...s.engine.teamOf.values()].filter((x) => x === t).length);
    assert.deepEqual(sizes, [2, 2]);
    await waitFor(() => s.engine.phase === 'results', 40000);
    const r = s.engine.results;
    assert.equal(r.teams.length, 2);
    assert.ok(r.teams[0].score >= r.teams[1].score);
    assert.ok(r.teams[0].score > 0, JSON.stringify(r.teams));
    assert.ok(s.lines.some((l) => /you're up!/.test(l)));
    assert.match(s.lines.at(-1), /win Word Rush|dead heat/);
    for (const l of s.lines) assert.doesNotMatch(l, /undefined|null|NaN|\[object/, l);
  } finally { s.teardown(); }
});

test('Word Rush rules: only the describer moves the card, teammates cannot buzz, opponents can', async () => {
  const s = setup(4);
  try {
    await waitFor(() => s.server.connected().length === 4);
    s.bots.forEach((b) => { b.idle = true; });
    s.engine.startGame('wordrush');
    const g = s.engine.mod;
    await waitFor(() => g.phase === 'turn', 20000);
    const ids = s.server.connected().map((p) => p.id);
    const mate = ids.find((id) => id !== g.describer && s.engine.teamOf.get(id) === g.teamId);
    const rival = ids.find((id) => s.engine.teamOf.get(id) !== g.teamId);
    assert.equal(s.engine.handleAction(mate, { type: 'choose', id: g.cardId('c'), choice: 'got' }).ok, false);
    assert.equal(s.engine.handleAction(mate, { type: 'choose', id: g.cardId('b'), choice: 'buzz' }).ok, false);
    const before = s.engine.gameScores.get(g.describer) || 0;
    assert.ok(s.engine.handleAction(g.describer, { type: 'choose', id: g.cardId('c'), choice: 'got' }).ok);
    assert.equal(s.engine.gameScores.get(g.describer), before + 250);
    assert.equal(s.engine.gameScores.get(mate), 200);
    assert.equal(s.engine.gameScores.get(rival) || 0, 0);
    g.card.shownAt -= 5000;
    assert.ok(s.engine.handleAction(rival, { type: 'choose', id: g.cardId('b'), choice: 'buzz' }).ok);
    assert.deepEqual(g.log.map((l) => l.result), ['got', 'buzz']);
    const v = s.engine.controllerView(g.describer);
    assert.ok(v.card.word && v.card.banned.length === 3);
    assert.equal(s.engine.controllerView(mate).type, 'wait'); // teammates never see the word
  } finally { s.teardown(); }
});

test('Teams switch: any game in two teams, team scores scale for uneven teams, Secret Spy stays solo', async () => {
  const s = setup(5);
  try {
    await waitFor(() => s.server.connected().length === 5);
    s.engine.setTeams(true);
    const sizes = [0, 1].map((t) => [...s.engine.teamOf.values()].filter((x) => x === t).length).sort();
    assert.deepEqual(sizes, [2, 3]);
    s.engine.startGame('secretspy');
    assert.equal(s.engine.teamMode, false);
    s.engine.toLobby();
    s.engine.startGame('trivia');
    assert.equal(s.engine.teamMode, true);
    assert.ok(s.engine.controllerView(s.server.connected()[0].id).me.team.name);
    await waitFor(() => s.engine.phase === 'results', 40000);
    const t = s.engine.results.teams;
    for (const row of t) {
      const raw = row.members.reduce((a, id) => a + (s.engine.results.standings.find((x) => x.id === id)?.score || 0), 0);
      assert.equal(row.score, Math.round((raw * 3) / row.members.length / 10) * 10);
    }
    assert.match(s.lines.at(-1), /win Trivia Dash|dead heat/);
    assert.ok(s.engine.resultsView(s.server.connected()[0].id).team);
  } finally { s.teardown(); }
});

test('Medals: gold, silver and bronze per game, tonight ranks by medals; the VIP can spin the wheel', async () => {
  const s = setup(4);
  try {
    await waitFor(() => s.server.connected().length === 4);
    const vip = s.engine.vipId();
    for (let i = 0; i < 2; i++) {
      s.engine.startGame('closest');
      await waitFor(() => s.engine.phase === 'results', 40000);
      const st = s.engine.results.standings;
      const golds = Object.entries(s.engine.results.medals).filter(([, m]) => m === 0).map(([id]) => id);
      assert.deepEqual(golds.sort(), st.filter((x) => x.score === st[0].score).map((x) => x.id).sort());
      s.engine.toLobby();
    }
    const table = s.engine.partyStandings();
    for (let i = 1; i < table.length; i++) assert.ok(table[i - 1].medals[0] >= table[i].medals[0]);
    assert.equal(table.reduce((a, p) => a + p.medals[0], 0) >= 2, true);
    assert.ok(s.engine.handleAction(vip, { type: 'choose', id: s.engine.lobbyView(vip, vip).id, choice: 'spin' }).ok);
    assert.ok(s.engine.spinning);
    await waitFor(() => s.engine.phase === 'game', 10000);
  } finally { s.teardown(); }
});
