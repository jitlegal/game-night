/**
 * Simulated players for solo testing (?bots=N on the Host page) and for Node simulation tests.
 * A bot is a real ControllerClient over an in-memory transport plus a tiny brain that reads view
 * descriptors and acts like a (mediocre) human. Proves the descriptor protocol needs no game code.
 */
import { ControllerClient } from '../net/client.js';
import { AVATARS, COLORS, pick, randInt } from '../core/util.js';
import { GRID, encodeDrawing, encodeStroke } from '../core/strokes.js';
import { PUZZLES } from '../games/emoji-decode/puzzles.js';

const BOT_NAMES = ['Robo Rita', 'Beep Bob', 'Chip', 'Gizmo', 'Sprocket', 'Widget', 'Pixel', 'Bolt', 'Cog'];
const BOT_CLUES = ['fun', 'big', 'loud', 'round', 'tasty', 'fast', 'shiny', 'outside', 'classic', 'wild', 'colorful', 'tiny'];
const BOT_LIES = ['a rubber duck', 'seventeen', 'cheese', 'a tiny hat', 'Belgium', 'bananas', 'a lighthouse', 'spaghetti', 'the moon'];

class MemoryStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}

function scribble() {
  const strokes = [];
  for (let s = 0; s < randInt(3, 7); s++) {
    let x = randInt(150, 850), y = randInt(150, 850);
    const pts = [x, y];
    for (let i = 0; i < randInt(4, 12); i++) {
      x = Math.max(0, Math.min(GRID, x + randInt(-120, 120)));
      y = Math.max(0, Math.min(GRID, y + randInt(-120, 120)));
      pts.push(x, y);
    }
    strokes.push({ c: randInt(0, 9), w: randInt(0, 2), pts });
  }
  return strokes;
}

export class Bot {
  constructor({ hub, room, index = 0, speed = 1, autoVip = false, falseStartRate = 0.05 }) {
    this.speed = speed;
    this.autoVip = autoVip;
    this.falseStartRate = falseStartRate;
    this.client = new ControllerClient({
      transport: hub.clientTransport(), room, storage: new MemoryStorage(), watchVisibility: false,
      profile: { name: `${BOT_NAMES[index % BOT_NAMES.length]} 🤖`.slice(0, 12), avatar: AVATARS[(index * 5 + 3) % AVATARS.length], color: COLORS[(index * 3 + 1) % COLORS.length] },
    });
    this.done = new Set();
    this.timers = new Set();
    this.idle = false; // idle bots stay connected but never answer (tests drive their input)
    this.client.on('view', (v) => {
      // a new game reuses input ids (round 1, 2, ...): forget what was answered in the last one
      if (v && v.run !== this.run) { this.run = v.run; this.done.clear(); }
      if (!this.idle) this.think(v);
    });
  }

  start() { this.client.start(); return this; }
  stop() { for (const t of this.timers) clearTimeout(t); this.client.stop(); }

  later(ms, fn) {
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms * this.speed);
    this.timers.add(t);
  }

  once(key, ms, fn) {
    if (this.done.has(key)) return;
    this.done.add(key);
    this.later(ms, fn);
  }

  think(v) {
    if (!v) return;
    const c = this.client;
    switch (v.type) {
      case 'text':
        this.once(`text:${v.id}`, randInt(1500, 5000), () => c.send({ type: 'submit', id: v.id, text: v.emoji ? emojiGuess(v.emoji) : v.letters ? backronym(v.letters) : v.oneWord ? pick(BOT_CLUES) : v.numeric ? String(randInt(1, 2500)) : Math.random() < 0.5 && v.suggestions?.length ? pick(v.suggestions) : pick(BOT_LIES) }));
        break;
      case 'choices': {
        if (v.id.startsWith('shell:') && !this.autoVip) break;
        if (v.id.startsWith('wr-b-')) { if (Math.random() < 0.05) this.once(`buzz:${v.id}`, randInt(1500, 4000), () => c.send({ type: 'choose', id: v.id, choice: 'buzz' })); break; }
        if (v.id.startsWith('wr-c-')) { this.once(`card:${v.id}`, randInt(2500, 7000), () => c.send({ type: 'choose', id: v.id, choice: Math.random() < 0.7 ? 'got' : 'skip' })); break; }
        const opts = v.options.filter((o) => !o.disabled);
        if (opts.length) this.once(`choose:${v.id}`, randInt(1000, 4000), () => c.send({ type: 'choose', id: v.id, choice: pick(opts).id }));
        break;
      }
      case 'results':
        if (v.actions && this.autoVip) this.once(`after:${JSON.stringify(v.top)}`, 1500, () => c.send({ type: 'choose', id: v.actions.id, choice: 'lobby' }));
        break;
      case 'draw': {
        this.once(`draw:${v.id}`, randInt(2000, 6000), async () => {
          const strokes = scribble();
          strokes.forEach((s, i) => c.send({ type: 'stroke', id: v.id, i, s: encodeStroke(s) }, { quiet: true }));
          await c.send({ type: 'drawing', id: v.id, d: encodeDrawing(strokes) });
        });
        break;
      }
      case 'tap':
        if (v.mode === 'clock') {
          if (v.state === 'go') this.once(`clock:${v.id}`, randInt(8500, 11500), () => c.send({ type: 'tap', id: v.id, t: c.hostNow() }));
        } else if (v.mode === 'draw') {
          if (v.state === 'steady' && Math.random() < this.falseStartRate) this.once(`fs:${v.id}`, 300, () => c.send({ type: 'tap', id: v.id, t: c.hostNow() }));
          if (v.state === 'go') this.once(`tap:${v.id}`, randInt(180, 600), () => c.send({ type: 'tap', id: v.id, t: c.hostNow() }));
        } else if (v.state === 'mash' && !this.done.has(`mash:${v.id}`)) {
          this.done.add(`mash:${v.id}`);
          let n = 0;
          const rate = randInt(6, 12);
          const tick = () => {
            if (c.view?.id !== v.id || c.view?.state !== 'mash') { c.send({ type: 'mash', id: v.id, n }, { quiet: true }); return; }
            n += Math.round(rate / 10 + Math.random());
            c.send({ type: 'mash', id: v.id, n }, { quiet: true });
            this.later(100, tick);
          };
          tick();
        }
        break;
      default:
        break;
    }
  }
}

export function spawnBots(hub, room, count, opts = {}) {
  return Array.from({ length: count }, (_, i) => new Bot({ hub, room, index: i, ...opts }).start());
}

const BOT_WORDS = {
  A: ['Angry', 'Awesome', 'Apple'], B: ['Bouncy', 'Banana', 'Brave'], C: ['Crazy', 'Cheese', 'Cosmic'], D: ['Dancing', 'Donut', 'Dizzy'],
  E: ['Epic', 'Eggs', 'Electric'], F: ['Fluffy', 'Frog', 'Funky'], G: ['Giant', 'Goat', 'Glittery'], H: ['Happy', 'Hamster', 'Hungry'],
  I: ['Icy', 'Igloo', 'Itchy'], J: ['Jolly', 'Jelly', 'Jumping'], K: ['Kooky', 'Kitten', 'Krazy'], L: ['Lazy', 'Llama', 'Loud'],
  M: ['Magic', 'Muffin', 'Mighty'], N: ['Noisy', 'Noodle', 'Nifty'], O: ['Odd', 'Otter', 'Orange'], P: ['Purple', 'Pickle', 'Party'],
  R: ['Rocket', 'Radish', 'Royal'], S: ['Silly', 'Sock', 'Sparkly'], T: ['Tiny', 'Taco', 'Turbo'], V: ['Very', 'Volcano', 'Vivid'],
  W: ['Wobbly', 'Waffle', 'Wild'], Y: ['Yummy', 'Yak', 'Yellow'], U: ['Ultra', 'Unicorn', 'Upside'], Q: ['Quick'], X: ['Xtra'], Z: ['Zany', 'Zebra'],
};
/** Bots know the emoji puzzle bank and get about half of them right. */
function emojiGuess(e) { const p = PUZZLES.find((x) => x.e === e); return p && Math.random() < 0.5 ? p.a : pick(BOT_LIES); }
function backronym(letters) { return letters.map((l) => pick(BOT_WORDS[l] || [`${l}ooper`])).join(' '); }
