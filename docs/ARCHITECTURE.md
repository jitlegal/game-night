# Game Night architecture

This is a condensed version of the technical spec. The Host (TV) is an authoritative game server that runs in a browser tab. Phones are thin controllers that render JSON view descriptors. Both sides talk over WebRTC data channels, and a free signaling broker is used only for the handshake.

## 1. Signaling and NAT fallback

- **Library:** PeerJS 1.5.5 (vendored). The Host claims the peer ID `CONFIG.PEER_PREFIX + ROOM`. A taken code fails fast with `unavailable-id`, and the Host rolls a new one. A wrong code fails fast on the phone with `peer-unavailable`.
- **Why not Trystero:** it is mesh-first (10 players means 45 connections) and has no atomic ID claim. A star topology suits a Host-authoritative game.
- **Channel:** `reliable: true`, `serialization: 'json'`. Every message stays under 60 KB, so nothing depends on PeerJS chunking.
- **Broker use:** phones call `peer.disconnect()` 3 s after the channel opens. The Host keeps its broker socket so new players can join, and reconnects with backoff if the socket drops. Its banner says "new players can't join"; existing players are unaffected.
- **Fallback ladder:**
  1. STUN (Google and Cloudflare).
  2. Phone-side diagnostics, by failure code: `SIGNALING_FAILED`, `ROOM_NOT_FOUND`, `P2P_FAILED`.
  3. An optional TURN relay entered on the Host only (settings panel, stored in `localStorage`). One relay candidate is enough.
  4. A self-hosted PeerServer via `?peerHost=` (forwarded to phones in the QR URL).
  5. `?transport=local` (BroadcastChannel) for development.
- **Rejected:** relaying gameplay over public MQTT or Nostr. It would violate "signaling only".

## 2. Protocol (`js/net/protocol.js`)

| `t` | Direction | Payload |
| --- | --- | --- |
| `HELLO` | phone → host | `v, token?, name, avatar, color` |
| `WELCOME` | host → phone | `you, token, room, hostTime, rejoin` |
| `REJECT` | host → phone | `reason: full / version / bad-name / kicked, message` |
| `LOBBY_UPDATE` | host → all | `players[], vip, phase, game, room` (sent only when changed) |
| `HOST_STATE_SYNC` | host → phone | `rev` + either `full` or `base, ops` |
| `PLAYER_ACTION` | phone → host | `s?` (sequence number; omitted for high-rate inputs), `a` (action) |
| `ACK` | host → phone | `s, ok, e?` |
| `PING` / `PONG` | both | `id, ht` (Host time), `rtt` (last measured) |
| `RESYNC` | phone → host | none: the `rev` didn't match, so the Host sends a full view |
| `BYE` / `KICK` | both | leave / removed |

The diff is per key for objects, with arrays replaced whole. Ops are `[path, value]` (set) and `[path]` (delete). The Host keeps a JSON clone of the last view it sent to each phone. Prototype-polluting paths are ignored by `applyPatch`.

**Host validation rules:**

- The player ID comes from the connection, never the payload.
- Each connection gets a token bucket of 30 messages a second, with a burst of 60.
- Names are cleaned to 12 characters. Avatar and color come from allow-lists.
- Modules return `{ok:false, error}`, which the phone shows as a toast.

All text reaches the DOM as text nodes, never through `innerHTML`.

## 3. Resilience

- **Token:** a random 128-bit value from `WELCOME`, stored at `localStorage['gn-session:ROOM']` (per tab in local mode). A `HELLO` with a known token reclaims the same record (ID, score, submissions), and the newest connection wins.
- **Heartbeat:** the Host pings every 2 s. A player silent for 7 s is marked disconnected and skipped by "everyone done?" checks. On the phone, 7 s of silence triggers a reconnect.
- **Wake-up:** `visibilitychange` (visible) or `online` makes the phone reconnect at once if it looks dead.
- **Backoff:** 0.5, 1, 2, 4, then 8 s. After 4 minutes of failures the phone shows "The host has left".
- **Host reload:** the room and player records are saved to `sessionStorage`. On reload the Host re-claims the same ID (up to 6 tries, 2.5 s apart) and players reclaim their seats.
- **Clock:** `hostNow = local + median(ht + rtt/2 − local)` over the last 9 pings. Deadlines in views are Host times.

## 4. Engine and `GameModule`

`GameEngine` owns `lobby → game → results`, the VIP (earliest-joined connected player), session scores, and a render/sync loop batched to at most one flush every 33 ms (`update(true)` flushes immediately). Each flush:

1. Broadcasts the lobby if it changed.
2. Diffs each phone's descriptor against what that phone last received.
3. Patches the Host DOM through a small virtual DOM.

```js
class MyGame {
  static meta = { id, category, title, tagline, icon, minPlayers, maxPlayers };
  constructor(ctx) {}
  onStart() {}
  onPlayerInput(playerId, action) {}   // -> {ok} | {ok:false, error}
  getHostView() {}                     // -> vnode
  getControllerView(playerId) {}       // -> descriptor
  onPlayerJoin / onPlayerDrop / onPlayerRejoin / dispose   // optional
}
```

`ctx`: `players, activePlayers, player, isConnected, rtt, addPoints, gameScore, gameScores, now, scale, setTimeout, clearTimeout, clearTimers, update, sfx, announce, end`. `announce(text)` queues a spoken line on the Host (ElevenLabs or the browser voice, see `js/core/announcer.js`).

**Phone widgets:**

| Widget | Sends |
| --- | --- |
| `wait` | nothing |
| `text` | `submit` (with "Lie for me" suggestions) |
| `choices` | `choose` |
| `draw` | `stroke`, `undo`, `drawing` |
| `tap` | `tap` in quick-draw mode, `mash` in mash mode |
| `results` | `choose` |

## 5. Games

- **Fake Facts:**
  - Phases: intro 3.5 s → write 60 s → vote 30 s → reveal 4 s per card → scores 6 s. 3 rounds; round 3 is ×2.
  - Scoring: truth +1000, and +500 per player fooled.
  - Rules: lies matching the truth (after normalizing, or one typo away) are refused. Identical lies merge, crediting every author. Decoys fill the lineup to 4 options.
- **Fast Fingers:**
  - Five rounds: draw, mash, draw with fake-outs, mash, draw with fake-outs at ×2.
  - Placement points: 1000 / 700 / 500 / 350, then 250 for taking part. Ties share a place. A false start costs 100.
  - Tap timing: `t` is clamped to `[arrival − rtt/2 − 120 ms, arrival]`.
  - Mash counts are cumulative, capped at 18 taps a second + 3, and accepted until 400 ms after the end.
- **Doodle Dupes:**
  - Draw for 90 s, with live stroke previews on the TV. Then per drawing: caption 45 s → vote 25 s → reveal → scores.
  - Scoring: truth +1000, +500 per player fooled, and the artist gets +500 per player who found the real title.
  - Phones auto-submit at the deadline. After a 1.5 s grace period the Host falls back to the previews.
  - Codec: 1000×1000 grid → Ramer-Douglas-Peucker (ε 1.5) → varint/zigzag deltas → base64url.
  - Decoder limits: 600 strokes, 30k points, 200k characters.

- **Majority Rules:** a poll with 4 options. Answer 20 s → bar reveal → scores. Everyone who picked a top option (ties count) gets 1000; the last of 5 rounds is ×2. Uses the `choices` widget only.
- **Closest Guess:** a numeric question. Guess 30 s (the `text` widget with `numeric: true`, accepting inputs like "1,234", "3k" or "1.2 million") → number-line reveal → scores. Ranked by relative error (absolute error for years), with ties sharing a place: 1000 / 700 / 500 / 350, then 150, plus a 500 bonus for an exact answer. The last of 5 rounds is ×2.

## 6. Directory structure

See the README's "Project layout" section.
