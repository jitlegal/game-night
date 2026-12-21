# Game Night

Couch party games in the browser. Open the **Host** on a TV or laptop, scan the QR code with your phone, and play. Phones connect **directly to the TV over WebRTC**. There is no game server: the whole app is static files.

![Lobby with QR code](docs/screenshots/lobby.png)

**Games included** (the TV remembers which questions and prompts it has used, so you won't see repeats until a game's pool runs out)

**Game roulette and auto-host (on by default):** like a party board game, the night runs itself. Shortly after people join, a roulette reel of games spins on the TV and lands on the next one (weighted toward games the room has played least, never the one just played, in a random mode), then it starts after a 10-second countdown. After each game's podium it spins again. The VIP's phone (or the TV) can **Start now**, ask for **something else**, or say **I'll pick**, which pauses the auto-host until the next game is played. With the auto-host off, the 🎰 **Surprise me** button in the lobby (or *Spin the wheel* on the VIP's phone) spins on demand.

**Medals:** every game hands out gold, silver and bronze to the top three scores (ties share). The *Tonight so far* table ranks by golds, then silvers, then bronzes, then points.

**Teams:** turn on 👥 **Teams** in the lobby (or *Play in teams* on the VIP's phone) with 4+ players to play any game in two balanced teams, the 🚀 Red Rockets and the 🦈 Blue Sharks. Everyone still plays as usual; team scores add up (scaled when the teams are uneven), the winning team takes gold and the other silver. Teams stay together between games; 🔀 Shuffle mixes them up. Secret Spy is always solo.

Games with more than one mode show a mode picker when you tap them on the TV (or a second menu on the VIP's phone). **Play again** keeps the same mode.

| Game | Players | What happens |
| --- | --- | --- |
| 🤥 **Fake Facts** | 2–10 | A true fact with a blank. Everyone writes a believable lie, then tries to spot the truth. 3 rounds; the last one is worth double. |
| ⚡ **Fast Fingers** | 1–10 | Five different reflex rounds: Quick Draw (tap on DRAW!, beware fake-outs), Button Mash (rocket race), Quick Math (fastest right answer), Stop the Clock (tap at 10.00 s after the stopwatch vanishes) and Odd One Out (spot the tile with the different emoji, double points). Modes: Classic mix, Brain sprint (math and odd one out), Pure reflex (draw, clock, mash). |
| 🎨 **Doodle Dupes** | 2–10 | Everyone secretly draws a silly prompt on their phone. For each drawing, the others invent fake titles and everyone votes for the real one. On phones the pad opens full screen, and you can pinch to zoom in 4× for detail. Modes: Classic (90 s), Speed sketch (30 s). |
| 🃏 **Punchline Cards** | 3–10 | A fill-in-the-blank prompt card on the TV; everyone plays the funniest answer card from a hand of 7, and a rotating judge picks the winner. Family-friendly deck (101 prompts, 272 answers). Second mode: Room votes (no judge, 500 per vote). |
| 🕵️ **Secret Spy** | 3–10 | Everyone's phone shows the same secret word except the spy's, who only sees the category. Everyone types a one-word clue, then votes on who the spy is. A caught spy can still steal the round by guessing the word. 24 categories, 384 words. Second mode: Decoy word (the spy gets a different word and isn't told). |
| 👉 **Most Likely To** | 3–10 | "Who is most likely to survive a zombie apocalypse?" Everyone votes for someone in the room; voting with the majority scores. 5 rounds. Second mode: Would you rather (78 pairs). |
| 📊 **Poll Position** | 3–10 | A yes/no question about the room. Answer secretly, then guess how many said yes. Modes: Secret ballot, Open book (shows who said what). |
| 🔣 **Emoji Decode** | 1–10 | The TV shows a row of emoji (🦁👑); type what it means. Close spelling counts, wrong guesses are free, and a hint appears halfway. Modes: Mixed bag, Movie night, Say what? (sayings). 109 puzzles. |
| 🎯 **Closest Guess** | 1–10 | Estimation trivia ("How many keys on a piano?"). Type a number; the closest guesses score, and an exact answer earns a bonus. 5 rounds. Modes: Classic, Time travel (years only), Quick fire (8 rounds, 15 s). |
| 🗣️ **Word Rush** | 4–10 | Team game. One teammate's phone shows a word; they describe it out loud without saying it (or its three off-limits words) while their team shouts guesses, tapping Got it or Skip. The other team sees the card and can buzz a slip-up. 45-second turns, describers rotate. Modes: Off-limits words, Free talk (no off-limits words, good with kids). |
| 🧠 **Trivia Dash** | 1–10 | 8 quick multiple-choice questions from a 131-question bank. Right answers score 500, plus up to 500 more for speed. Modes: Classic, Lightning (12 questions, 8 s), Survival (one wrong answer and you're out). |
| 🔠 **Backronyms** | 3–10 | The TV shows a theme and letters ("A breakfast cereal: B · F · T"). Everyone writes a phrase with those first letters, then votes for the best one. Modes: Classic (3–4 letters), Big words (4–5 letters). |

**Answer time:** if the timers feel rushed, pick **Short, Normal, Long (×1.5), Extra long (×2) or No rush (×3)** under **House rules** at the bottom of the lobby (click to cycle). It stretches every phase where players type, draw, pick or vote (for example, Fake Facts gives 60 s to write a lie on Normal and 90 s on Long). Reveals and Fast Fingers' reflex rounds keep their pace. The TV remembers the choice. Rounds still end early once everyone has answered.

| Fake Facts reveal | Doodle Dupes live previews | Phone controller |
| --- | --- | --- |
| ![](docs/screenshots/fake-facts-reveal.png) | ![](docs/screenshots/doodle-live-previews.png) | ![](docs/screenshots/phone-draw.png) |

---

## Quick start

No install and no build step are needed. Serve the folder with any static file server:

```bash
cd game-night
npx serve .            # or: python3 -m http.server 8080
```

1. Open `http://localhost:3000/host/` (or whatever port your server uses) on the big screen and click **Start a room**.
2. Scan the QR code with a phone, or open `/join/` and type the 4-letter code.
3. The first player to join is the **VIP 👑** and can start games from their phone. The host screen can start them too.

> Phones on your Wi-Fi can reach a laptop dev server at `http://<laptop-ip>:<port>/join/`. Some phone features, such as keeping the screen awake, only work over **HTTPS**. Deploy (below) for the full experience.

### Try it alone

| URL | What it does |
| --- | --- |
| `/host/?bots=3` | Adds 3 simulated players that play every game, so you can watch a full game solo. |
| `/host/?transport=local` | Same-browser mode with no network. Open `/join/?transport=local` in other tabs of the **same browser** to play. |

---

## Deploy (free)

The whole folder is the site. Nothing to build.

- **GitHub Pages:** push this folder to a repository, then go to *Settings → Pages → Deploy from a branch → `main` / root*. Your games are then at `https://<you>.github.io/<repo>/`. A project subpath works, because every path is relative.
- **Cloudflare Pages / Netlify:** create a project from the repo, leave the build command empty, and set the output directory to `/`. Or drag and drop the folder in the Netlify dashboard.
- **Vercel:** `vercel deploy` from this folder, with no framework preset.

`404.html` sends stray `/join` or `/host` links to the right page on hosts that don't add trailing slashes.

---

## Announcer

A game-show announcer on the TV welcomes players by name, reads out each question (and Trivia's answer options), calls out who fooled whom, and crowns the winner. It also narrates while people play: "Ten seconds left!", "Just waiting on Ana!", "Everyone's in!", and who took the lead after a round. Live narration comes from `GameModule.pending()` (who still has to act) and is rate-limited so a busy room hears a call-out every few seconds at most. What the announcer says also shows as a caption at the bottom of the TV (toggle in Settings). Open **⚙ Settings** on the Host and pick a voice:

- **Natural voice (free, the default):** an open-source neural voice that runs inside the TV's browser in a Web Worker. No account, key or server. Two engines:
  - **Piper** (default, `js/core/piper-worker.js`): [rhasspy/piper](https://github.com/rhasspy/piper) voices (~60 MB, from Hugging Face `rhasspy/piper-voices`), with espeak-ng (`vendor/phonemizer`) and onnxruntime-web (`vendor/onnxruntime`) vendored. Built for real time on small CPUs: it makes speech about 8× faster than real time even on a slow machine, so the announcer keeps up without a GPU. Eight voices.
  - **Kokoro** (`js/core/kokoro-worker.js`, `vendor/kokoro`): [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M), a little richer but several times slower; on CPU-only laptops it falls behind. Optional WebGPU mode.
  The voice downloads once and the browser keeps it. Until it is ready, or if it hits an error, the built-in voice fills in. To keep up during play, the Host page turns on cross-origin isolation with a small service worker (`coi-sw.js`, Chrome/Edge/Firefox; add `?coi=0` to turn it off) so the voice can use several CPU threads; each game hands the announcer its upcoming questions so they are generated before they're needed; and a line that can't be ready within a few seconds is skipped rather than played late. Settings shows the measured speed.
- **ElevenLabs voice:** paste an [ElevenLabs](https://elevenlabs.io) API key (Developers → API keys; a key restricted to *Text to Speech* is enough) and, optionally, any voice ID from your Voices page. The default is the premade voice "George" on the low-latency `eleven_flash_v2_5` model. Press **▶ Test voice** to check it.
- **Built-in voice:** the browser's own speech voice. Quality depends on the device and often sounds robotic.
- **Off.**

How ElevenLabs works and what it costs:

- The TV's browser calls `POST https://api.elevenlabs.io/v1/text-to-speech/<voice>` directly. There is still no server. The key is stored only in that browser's `localStorage` and is never sent to phones or committed anywhere.
- Every clip is cached in the browser (Cache Storage), so repeated lines ("Pens down!", the game intros) only cost credits once. A typical game uses roughly 1,000–2,000 characters of new lines.
- If ElevenLabs fails (bad key, out of credits, offline), that line falls back to the built-in voice and the settings panel shows why. The 🔊 button mutes sounds and the announcer together.
- Because the key lives in the browser, use a key you can revoke, and host on a domain you control if you share the Host page widely. Any page on the same origin (for GitHub Pages, every project under `<user>.github.io`) can read that origin's `localStorage`.

Games add lines with `this.say('text')` (from `GameModule`) or `ctx.announce('text')`. Lines queue so they never talk over each other, and a line that waits more than 6 seconds is skipped because the moment has passed.

---

## How it works

```
Phone (controller) ──WebRTC data channel──► Host (TV)  ◄── the only source of truth
        │                                        │
        └──────── PeerJS broker: handshake only ─┘
```

- **Signaling:** the Host claims the PeerJS ID `gamenight-v1-<ROOM>` on the free [PeerJS cloud broker](https://peerjs.com/server/cloud). Phones use the broker once, to find the Host, then disconnect from it. All gameplay flows peer to peer.
- **Authoritative Host:** phones send intents (`PLAYER_ACTION`). The Host validates every input, runs the game, and sends each phone **only its own view** as a small JSON diff (`HOST_STATE_SYNC`).
- **Dumb controllers:** phones render generic widgets (`wait`, `text`, `choices`, `draw`, `tap`, `results`) from view descriptors. Adding a game needs **no phone code**.
- **Resilience:** a ping/pong heartbeat runs every 2 s and a player who goes quiet for 7 s is marked dropped. Session tokens live in `localStorage`, so a phone that locks, backgrounds or refreshes rejoins automatically with its score. If the Host reloads, it reclaims the same room code.
- **Fair reflexes:** phones keep an NTP-style clock offset to the Host. Fast Fingers taps carry a Host-clock timestamp, which the Host clamps to the player's measured latency, so a phone can't pre-date a tap.

The full design is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). The detailed spec is the linked "Game Night technical spec" doc.

---

## When phones can't connect (strict NAT and firewalls)

Most home Wi-Fi works out of the box. Hotel, office, school and guest networks often block device-to-device traffic. Phones then show *"Found the room, but couldn't connect to the TV"* with tips. Fixes, easiest first:

1. Put the phone on the **same Wi-Fi** as the TV, or turn Wi-Fi off and use **mobile data**.
2. Add a **TURN relay**. Only the Host needs it; phones need nothing. Traffic stays end-to-end encrypted (DTLS).
   - Cloudflare's TURN service includes 1,000 GB/month free. Create a TURN key in the Cloudflare dashboard (*Realtime → TURN*), then mint short-lived credentials:
     ```bash
     curl https://rtc.live.cloudflare.com/v1/turn/keys/$TURN_KEY_ID/credentials/generate-ice-servers \
       --header "Authorization: Bearer $TURN_KEY_API_TOKEN" \
       --header "Content-Type: application/json" --data '{"ttl": 86400}'
     ```
   - On the Host, open **⚙ Connection settings**, paste the **entire JSON response** into the URL box, click Save, and reload the Host page. Players keep their seats.
   - Credentials expire (24 hours with the TTL above, 48 hours at most). Repeat this before game night. **Never put the API token in the site**: it would be public.
   - Alternatively, run your own [coturn](https://github.com/coturn/coturn) and enter its URL, username and password, or hard-code it in `CONFIG.TURN_SERVERS` in `js/config.js`.
3. **Self-host the broker** if the public one is down: run a PeerServer (`npx peer --port 9000`) and open the Host with `?peerHost=your.host&peerPort=9000&peerSecure=1`. The QR code carries these settings to phones automatically. Or set `CONFIG.PEER_SERVER` permanently.

Change `CONFIG.PEER_PREFIX` in `js/config.js` for your own deployment, so your room IDs never collide with other copies of this project on the shared broker.

---

## Add a game

1. Create `js/games/my-game/index.js`:

```js
import { h } from '../../core/vdom.js';
import { GameModule } from '../../engine/game-module.js';

export default class MyGame extends GameModule {
  static meta = { id: 'mygame', category: 'create', title: 'My Game', tagline: 'One line pitch', icon: '🎲', minPlayers: 2, maxPlayers: 10 };

  onStart() { this.taps = new Map(); this.setPhase('play', 20000, () => this.ctx.end()); }

  onPlayerInput(playerId, action) {
    if (action.type !== 'choose' || action.id !== 'pick') return { ok: false, error: 'Not now' };
    this.taps.set(playerId, action.choice);
    this.ctx.addPoints(playerId, 100);
    return { ok: true };
  }

  getHostView() { return h('div.phase-title', h('h1', `${this.taps.size} answers`)); }

  getControllerView(playerId) {
    if (this.taps.has(playerId)) return { type: 'wait', emoji: '✅', title: 'Got it!' };
    return { type: 'choices', id: 'pick', prompt: 'Cats or dogs?', deadline: this.deadline,
      options: [{ id: 'cats', label: '🐱 Cats' }, { id: 'dogs', label: '🐶 Dogs' }] };
  }
}
```

2. Register it in `js/games/index.js`. That's it: the lobby card, VIP picker, scoring and podium come from the shell. `category` picks the lobby shelf (`quick`, `create` or `social`, see `js/games/categories.js`).

The `ctx` API: `players()`, `activePlayers()`, `player(id)`, `addPoints(id, n)`, `gameScores()`, `setTimeout(fn, ms)`, `clearTimers()`, `now()`, `rtt(id)`, `update(urgent?)`, `sfx(name)`, `announce(text)` and `end()`. Widget descriptor fields are documented in `js/controller/widgets.js`.

---

## Project layout

```
index.html            landing page + role router (phones see Join first, big screens see Host)
host/index.html       big screen
join/index.html       phone controller
404.html              fallback redirect for /join and /host
css/                  base, host (16:9 stage), controller (portrait)
vendor/               PeerJS 1.5.5 and qrcode-generator 1.4.4 (MIT), vendored so game night never depends on a CDN
js/config.js          broker, ICE/TURN, timings, URL overrides
js/core/              vdom, utilities, Web Audio sfx, announcer (ElevenLabs + browser voice), wake lock + haptics, stroke codec, QR
js/net/               protocol (types, diff/patch), transports, HostServer, ControllerClient
js/engine/            GameEngine shell + GameModule interface
js/ui/components.js   shared Host-side view pieces (avatars, timers, leaderboards, drawings)
js/host/main.js       Host app
js/controller/        phone app, widgets, draw pad
js/games/             fake-facts, trivia-dash, fast-fingers, doodle-dupes, backronyms, punchline-cards, most-likely, closest-guess, shared/ (bluff, pool)
js/dev/bots.js        simulated players
tests/                node:test unit + whole-game simulation tests
```

## Tests

```bash
npm test      # node --test, no dependencies. Unit tests plus full simulated games of all three titles.
```

The simulations run the real Host, engine and games against bot phones over an in-memory network. They check full playthroughs, token reconnects, heartbeat drops, clock sync, rate limiting and the anti-cheat clamps.

## Browser support

Recent Chrome, Edge, Firefox and Safari, on iOS 15+ and Android. `navigator.vibrate` isn't available on iOS, so haptics silently do nothing there. The screen wake lock needs HTTPS.

## License

MIT for this code. Vendored libraries keep their own MIT licenses (`vendor/`).
