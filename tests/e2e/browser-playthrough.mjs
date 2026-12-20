// Optional browser playthrough over real WebRTC (not part of npm test).
// Setup: npm i -D puppeteer-core peer; node tests/e2e/peer-server.mjs & npx serve -l 8080 . &
// Run:   CHROME=/path/to/chrome node tests/e2e/browser-playthrough.mjs   (LOCAL=1 for BroadcastChannel mode)
import puppeteer from 'puppeteer-core';
const BASE = 'http://127.0.0.1:8080';
const PEER = process.env.LOCAL ? 'transport=local' : 'peerHost=127.0.0.1&peerPort=9000&peerSecure=0';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(14, 23), ...a);

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--no-proxy-server', '--disable-features=WebRtcHideLocalIpsWithMdns', '--autoplay-policy=no-user-gesture-required'],
});
const errors = [];
const watch = (page, name) => {
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name} console: ${m.text()}`); });
};
// local mode needs a shared context (BroadcastChannel); peer mode uses separate contexts like real phones
const ctxFor = async () => (process.env.LOCAL ? browser.defaultBrowserContext() : browser.createBrowserContext());

const host = await (await ctxFor()).newPage();
watch(host, 'host');
await host.setViewport({ width: 1600, height: 900 });
await host.goto(`${BASE}/host/?${PEER}`);
await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/01-host-start.png' });
await host.click('.btn.primary.huge');
await host.waitForSelector('.room-code', { timeout: 20000 });
const room = await host.$eval('.room-code', (e) => e.textContent);
log('room', room);

const names = ['Susan', 'Max', 'Priya'];
const phones = [];
for (const [i, n] of names.entries()) {
  const ctx = await ctxFor();
  const p = await ctx.newPage();
  watch(p, n);
  await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await p.goto(`${BASE}/join/?room=${room}&${PEER}`);
  await p.waitForSelector('input[autocomplete=nickname]');
  await p.type('input[autocomplete=nickname]', n);
  await p.click(`.pick-avatar:nth-child(${i * 4 + 2})`);
  await p.click(`.pick-color:nth-child(${i * 3 + 1})`);
  if (i === 0) await p.screenshot({ path: (process.env.SHOTS || '/tmp') + '/02-phone-join.png' });
  await p.click('button[type=submit]');
  phones.push(p);
}
const waitAll = async (sel, ms = 20000) => Promise.all(phones.map((p) => p.waitForSelector(sel, { timeout: ms })));
await waitAll('.c-header');
await sleep(800);
log('phones joined');
await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/03-host-lobby.png' });
await phones[0].screenshot({ path: (process.env.SHOTS || '/tmp') + '/04-phone-vip.png' });
await phones[1].screenshot({ path: (process.env.SHOTS || '/tmp') + '/05-phone-wait.png' });

// --- Fake Facts, started from the VIP phone
await phones[0].evaluate(() => [...document.querySelectorAll('.w-option')].find((b) => b.textContent.includes('Fake Facts')).click());
await waitAll('.w-input', 15000);
log('fake facts write phase');
await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/06-host-ff-write.png' });
const lies = ['a rubber chicken', 'a toaster oven', 'a tiny hat'];
for (const [i, p] of phones.entries()) {
  if (i === 0) {
    await p.click('.btn.ghost'); // lie for me
    await p.screenshot({ path: (process.env.SHOTS || '/tmp') + '/07-phone-ff-write.png' });
    const v = await p.$eval('.w-input', (e) => e.value);
    if (!v) throw new Error('lie for me did nothing');
  } else await p.type('.w-input', lies[i]);
  await p.click('button[type=submit]');
}
await waitAll('.w-option', 15000);
log('vote phase');
await sleep(500);
await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/08-host-ff-vote.png' });
await phones[1].screenshot({ path: (process.env.SHOTS || '/tmp') + '/09-phone-ff-vote.png' });
for (const p of phones) await p.evaluate(() => [...document.querySelectorAll('.w-option')].find((b) => !b.disabled).click());
await host.waitForSelector('.reveal-card', { timeout: 15000 });
await sleep(1200);
await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/10-host-ff-reveal.png' });
await host.waitForSelector('.reveal-card.truth', { timeout: 30000 });
await sleep(1000);
await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/11-host-ff-truth.png' });
await host.waitForSelector('.leaderboard', { timeout: 20000 });
await sleep(800);
await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/12-host-ff-scores.png' });

// --- reconnect: reload Max's phone mid-game; must come back as the same player with the same score
const scoreBefore = await phones[1].$eval('.c-score', (e) => e.textContent);
const playersBefore = await host.$$eval('.strip-player', (e) => e.length);
await phones[1].reload();
await phones[1].waitForSelector('.c-header', { timeout: 20000 });
await sleep(1500);
const scoreAfter = await phones[1].$eval('.c-score', (e) => e.textContent);
const playersAfter = await host.$$eval('.strip-player', (e) => e.length);
log('reconnect score', scoreBefore, '->', scoreAfter, 'players', playersBefore, '->', playersAfter);
if (scoreBefore !== scoreAfter || playersBefore !== playersAfter) throw new Error('reconnect lost state');

// end game from host top bar
host.once('dialog', (d) => d.accept());
await host.evaluate(() => [...document.querySelectorAll('.topbar .btn')].find((b) => b.textContent.includes('End game')).click());
await host.waitForSelector('.lobby', { timeout: 5000 });
log('back in lobby');

// --- Doodle Dupes, started from host card
await host.click('.game-card.game-doodle');
await waitAll('.w-canvas', 15000);
log('draw phase');
for (const [i, p] of phones.entries()) {
  const box = await (await p.$('.w-canvas')).boundingBox();
  for (let s = 0; s < 4; s++) {
    await p.click(`.swatch:nth-child(${((i + s) % 9) + 1})`);
    const cx = box.x + box.width * (0.2 + 0.15 * s), cy = box.y + box.height * 0.5;
    await p.mouse.move(cx, cy); await p.mouse.down();
    for (let k = 0; k < 20; k++) await p.mouse.move(cx + Math.cos(k / 3) * 40 * (i + 1), cy + Math.sin(k / 3) * 60 + k * 4, { steps: 2 });
    await p.mouse.up();
  }
}
await sleep(800);
await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/13-host-dd-draw.png' });
await phones[2].screenshot({ path: (process.env.SHOTS || '/tmp') + '/14-phone-dd-draw.png' });
for (const p of phones) await p.evaluate(() => [...document.querySelectorAll('.btn.primary')].find((b) => b.textContent.includes('Done')).click());
await host.waitForSelector('.dd-big', { timeout: 15000 });
log('caption phase');
await sleep(600);
await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/15-host-dd-caption.png' });
// whoever has a text input writes a caption
for (const p of phones) if (await p.$('.w-input')) { await p.type('.w-input', 'a very confused hamster'); await p.click('button[type=submit]'); }
await host.waitForSelector('.options-list', { timeout: 15000 });
await sleep(600);
await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/16-host-dd-vote.png' });
for (const p of phones) if (await p.$('.w-option')) await p.evaluate(() => [...document.querySelectorAll('.w-option')].find((b) => !b.disabled).click());
await host.waitForSelector('.reveal-card', { timeout: 15000 });
await sleep(1200);
await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/17-host-dd-reveal.png' });
host.once('dialog', (d) => d.accept());
await host.evaluate(() => [...document.querySelectorAll('.topbar .btn')].find((b) => b.textContent.includes('End game')).click());
await host.waitForSelector('.lobby');

// --- Quick Draw: full game, phones tap on GO / mash
await host.click('.game-card.game-fastfingers');
let shotSteady = false, shotGo = false, shotMash = false, shotResult = false;
const deadline = Date.now() + 120000;
while (Date.now() < deadline) {
  if (await host.$('.results')) break;
  if (!shotSteady && await host.$('.qd-standoff:not(.go)')) { await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/18-host-qd-steady.png' }); await phones[0].screenshot({ path: (process.env.SHOTS || '/tmp') + '/19-phone-qd-steady.png' }); shotSteady = true; }
  for (const p of phones) {
    const st = await p.$eval('.tap-pad', (e) => e.className).catch(() => '');
    if (st.includes('state-go')) { await p.$eval('.tap-pad', (e) => e.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))); }
    if (st.includes('state-mash')) { for (let k = 0; k < 6; k++) await p.$eval('.tap-pad', (e) => e.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))); }
  }
  if (!shotGo && await host.$('.qd-standoff.go')) { await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/20-host-qd-go.png' }); shotGo = true; }
  if (!shotMash && await host.$('.qd-race')) { await sleep(1500); await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/21-host-qd-mash.png' }); await phones[1].screenshot({ path: (process.env.SHOTS || '/tmp') + '/22-phone-qd-mash.png' }); shotMash = true; }
  if (!shotResult && await host.$('.qd-results')) { await sleep(800); await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/23-host-qd-result.png' }); shotResult = true; }
  await sleep(40);
}
await host.waitForSelector('.results', { timeout: 10000 });
await sleep(1500);
await host.screenshot({ path: (process.env.SHOTS || '/tmp') + '/24-host-results.png' });
await phones[0].screenshot({ path: (process.env.SHOTS || '/tmp') + '/25-phone-results.png' });
const finalScores = await host.$$eval('.strip-player', (els) => els.map((e) => e.textContent));
log('final', finalScores);
log('errors', errors.length ? errors : 'none');
await browser.close();
