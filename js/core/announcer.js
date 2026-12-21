/**
 * Game-show announcer for the Host screen.
 *  - 'elevenlabs': ElevenLabs text-to-speech, called straight from the TV's browser with the
 *    host's own API key (kept in this browser's localStorage, never in the site or sent to phones).
 *    Clips are cached (memory + Cache Storage) so repeated lines cost no credits.
 *  - 'kokoro' (default, shown as "Natural voice"): a free neural voice run inside the TV's browser
 *    by a Web Worker. Two engines (settings.naturalEngine):
 *      'piper' (default): js/core/piper-worker.js. Fast enough for real time on any laptop CPU.
 *      'kokoro': js/core/kokoro-worker.js. A little richer, several times slower; best with a GPU.
 *    The model downloads once and is then cached. Until it is ready, lines use the built-in voice.
 *  - 'browser': the free built-in speechSynthesis voice.
 *  - 'off'.
 * If ElevenLabs fails (bad key, quota, offline), the line falls back to the browser voice.
 */
const SETTINGS_KEY = 'gn-announcer';
const CACHE_NAME = 'gn-announcer-v1';
export const DEFAULT_VOICE = 'JBFqnCBsd6RMkjVDRZzb'; // ElevenLabs premade voice "George"
export const DEFAULT_MODEL = 'eleven_flash_v2_5';    // low-latency model
const STALE_MS = 6000;   // drop queued lines that are too old to still make sense
const MAX_QUEUE = 2;
const LIVE_STALE_MS = 5000;  // a live line still waiting to be generated after this is dropped
const PLAY_STALE_MS = 7000;  // a generated sentence that would start this late is skipped
/** Short lines most games use; generated once when the voice loads, then cached. */
const COMMON_LINES = [
  ...Array.from({ length: 8 }, (_, i) => `Round ${i + 1}.`), 'Final round, double points!', 'Last question, double points!',
  'Pens down! Now find the truth.', 'Time to vote.', 'What does this mean?', 'Vote for your favorite card!', 'Judge, pick your favorite.',
  // Live narration during answer phases (see GameModule.setPhase / narrateProgress).
  'Ten seconds left!', 'Ten seconds!', 'Thirty seconds to go.', "Everyone's in!", "That's everybody!", 'All in. Nice!', 'Everybody locked in!',
]; 
const SETTINGS_VERSION = 3; // v2: the natural Kokoro voice became the default. v3: Piper became the default engine.

/** Piper voices (rhasspy/piper-voices), medium quality: natural and fast on a CPU. */
export const PIPER_VOICES = [
  ['en_US-lessac-medium', 'Lessac (US, clear)'], ['en_US-ryan-medium', 'Ryan (US, male)'], ['en_US-amy-medium', 'Amy (US)'],
  ['en_US-hfc_female-medium', 'Hannah (US)'], ['en_US-hfc_male-medium', 'Harry (US, male)'], ['en_US-joe-medium', 'Joe (US, male)'],
  ['en_GB-alan-medium', 'Alan (UK, male)'], ['en_GB-cori-medium', 'Cori (UK)'],
];

/** Kokoro voices worth offering, best first. */
export const KOKORO_VOICES = [
  ['af_heart', 'Heart (US, warm)'], ['af_bella', 'Bella (US, bright)'], ['am_michael', 'Michael (US)'],
  ['am_fenrir', 'Fenrir (US, deep)'], ['am_puck', 'Puck (US, playful)'], ['bf_emma', 'Emma (UK)'],
  ['bm_george', 'George (UK)'], ['bm_fable', 'Fable (UK)'],
];
const DEFAULTS = { mode: 'kokoro', apiKey: '', voiceId: DEFAULT_VOICE, model: DEFAULT_MODEL, kokoroVoice: 'af_heart', naturalEngine: 'piper', piperVoice: 'en_US-lessac-medium', v: SETTINGS_VERSION };

export function loadAnnouncerSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (s && typeof s === 'object') {
      // Older saves defaulted to the robotic built-in voice; move them to the natural one once.
      if ((s.v || 1) < 2 && s.mode === 'browser') s.mode = 'kokoro';
      // Kokoro lagged on CPU-only laptops; move everyone to the faster Piper engine once.
      if ((s.v || 1) < 3) { s.naturalEngine = 'piper'; s.kokoroDevice = 'cpu'; }
      return { ...DEFAULTS, ...s, v: SETTINGS_VERSION };
    }
  } catch { /* ignore */ }
  return { ...DEFAULTS };
}

export function saveAnnouncerSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

/** Drops emoji and odd symbols (voices read them out as "robot face") and trims to a sane length. */
export function speakable(text) {
  return String(text).replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\uFE0F\u200D]/gu, '').replace(/\s+/g, ' ').replace(/\s+([!?.,])/g, '$1').trim().slice(0, 300);
}

class Announcer {
  constructor() {
    this.settings = loadAnnouncerSettings();
    this.queue = [];
    this.playing = false;
    this.muted = false;
    this.mem = new Map();          // cache key -> object URL
    this.charsUsed = 0;
    this.stored = 0;            // ElevenLabs characters requested this session
    this.lastError = null;
    this.audio = typeof Audio !== 'undefined' ? new Audio() : null;
    // Kokoro worker state: idle | loading | ready | error. Jobs run one at a time, live lines first.
    this.kokoro = { state: 'idle', pct: 0, error: null, worker: null, jobs: [], busy: null, seq: 0, listeners: new Set(), device: 'cpu' };
  }

  configure(settings) {
    const sig = (x) => (x.naturalEngine === 'kokoro' ? `kokoro|${x.kokoroDevice === 'gpu' ? 'gpu' : 'cpu'}` : `piper|${x.piperVoice || 'en_US-lessac-medium'}`);
    const before = sig(this.settings);
    this.settings = { ...this.settings, ...settings };
    saveAnnouncerSettings(this.settings);
    if (before !== sig(this.settings) && this.kokoro.worker) this._resetKokoro();
    if (this.settings.mode === 'kokoro') this.warmup();
  }

  _resetKokoro() {
    const k = this.kokoro;
    k.worker?.terminate();
    for (const j of k.jobs) j.reject(new Error('voice restarted'));
    k.busy?.reject(new Error('voice restarted'));
    Object.assign(k, { state: 'idle', pct: 0, error: null, worker: null, jobs: [], busy: null });
  }

  /** Starts loading the Kokoro voice in the background (no-op if already loading or loaded). */
  warmup() {
    const k = this.kokoro;
    if (k.worker || typeof Worker === 'undefined') return;
    try {
      k.engine = this.engine;
      k.worker = k.engine === 'piper'
        ? new Worker(new URL('./piper-worker.js', import.meta.url), { type: 'module' })
        : new Worker(new URL('./kokoro-worker.js', import.meta.url), { type: 'module' });
    } catch (err) { k.state = 'error'; k.error = err.message; this._emit(); return; }
    k.state = 'loading';
    k.worker.onmessage = ({ data }) => {
      if (data.type === 'progress') { k.pct = data.pct; this._emit(); }
      else if (data.type === 'ready') { k.state = 'ready'; k.pct = 100; k.device = data.device; k.threads = data.threads; this._emit(); this.prefetch(COMMON_LINES, { urgent: false }); this._pump(); }
      else if (data.type === 'error') { k.state = 'error'; k.error = data.error; k.worker?.terminate(); k.worker = null; this._emit(); }
      else if (data.type === 'audio') {
        const job = k.busy;
        k.busy = null;
        if (job && job.id === data.id) {
          if (!data.error) {
            // speed = seconds of speech made per second of work (above 1 keeps up with the game)
            const audioSec = (data.wav.byteLength - 44) / 2 / (data.rate || 24000);
            const s = audioSec / Math.max(0.05, (Date.now() - job.sentAt) / 1000);
            k.speed = k.speed ? k.speed * 0.7 + s * 0.3 : s;
            this._emit();
          }
          if (data.error) job.reject(new Error(data.error));
          else job.resolve(new Blob([data.wav], { type: 'audio/wav' }));
        }
        this._pump();
      }
    };
    k.worker.onerror = (e) => { k.state = 'error'; k.error = e.message || 'Voice worker failed'; k.worker = null; this._emit(); };
    k.worker.postMessage({ type: 'load', device: this.settings.kokoroDevice === 'gpu' ? 'gpu' : 'cpu', voice: this.settings.piperVoice || 'en_US-lessac-medium' });
    this._emit();
  }

  /** Subscribe to Kokoro load progress (for the settings panel). Returns an unsubscribe function. */
  onStatus(fn) { this.kokoro.listeners.add(fn); return () => this.kokoro.listeners.delete(fn); }
  _emit() { for (const fn of this.kokoro.listeners) { try { fn(this.kokoro); } catch { /* ignore */ } } }

  /** Splits a line into sentences so the first one can play while the next is still generating. */
  _sentences(text) { return text.split(/(?<=[.!?])\s+(?=\S)/).map((t) => t.trim()).filter(Boolean); }

  /**
   * Generates lines ahead of time (e.g. the next round's question) so they play with no delay.
   * Prefetch jobs only run when no live line is waiting. Clips are kept in memory and Cache Storage.
   */
  prefetch(texts, { urgent = true } = {}) {
    if (this.settings.mode !== 'kokoro' || this.muted) return;
    // Urgent batches (the game in progress) jump ahead of older prefetches (e.g. intros for games not picked).
    this._prefetchRank = (this._prefetchRank || 0) + 1;
    const rank = urgent ? this._prefetchRank : -this._prefetchRank;
    for (const t of [].concat(texts || [])) for (const s of this._sentences(speakable(t))) this._kokoroClip(s, { live: false, rank }).catch(() => {});
  }

  /** Sends the next job to the worker: the oldest live line first, then prefetches. Drops live lines that went stale. */
  _pump() {
    const k = this.kokoro;
    if (k.busy || !k.worker || k.state !== 'ready') return;
    const now = Date.now();
    k.jobs = k.jobs.filter((j) => {
      if (j.live && now - j.at > LIVE_STALE_MS) { j.reject(new Error('stale')); return false; }
      return true;
    });
    let i = k.jobs.findIndex((j) => j.live);
    if (i < 0) { // no live line waiting: the newest urgent batch first, in its own order
      const top = Math.max(...k.jobs.map((j) => j.rank ?? 0));
      i = k.jobs.findIndex((j) => (j.rank ?? 0) === top);
    }
    const job = k.jobs.splice(i, 1)[0];
    if (!job) return;
    job.id = ++k.seq;
    job.sentAt = Date.now();
    k.busy = job;
    k.worker.postMessage({ type: 'say', id: job.id, text: job.text, voice: job.voice, speed: 1.08 });
  }

  _kokoroClip(text, { live = true, rank = 0 } = {}) {
    const voice = this.engine === 'piper' ? (this.settings.piperVoice || 'en_US-lessac-medium') : (this.settings.kokoroVoice || 'af_heart');
    const key = `https://gn-announcer.local/kokoro2/${voice}/${encodeURIComponent(text)}`;
    const k = this.kokoro;
    if (this.mem.has(key)) {
      if (live) { const j = k.jobs.find((x) => x.key === key); if (j && !j.live) { j.live = true; j.at = Date.now(); this._pump(); } }
      return this.mem.get(key);
    }
    const pending = (async () => {
      const cache = typeof caches !== 'undefined' ? await caches.open(CACHE_NAME).catch(() => null) : null;
      const hit = cache && (await cache.match(key).catch(() => null));
      let blob;
      if (hit) blob = await hit.blob();
      else {
        if (!k.worker) throw new Error('Kokoro voice is not loaded');
        blob = await new Promise((resolve, reject) => {
          k.jobs.push({ key, text, voice, live, rank, at: Date.now(), resolve, reject });
          this._pump();
        });
        if (cache) this._store(cache, key, blob);
      }
      return URL.createObjectURL(blob);
    })();
    this.mem.set(key, pending);
    pending.catch(() => this.mem.delete(key));
    return pending;
  }

  /** Keeps the clip cache from growing forever: about the newest 600 clips survive. */
  async _store(cache, key, blob) {
    try {
      await cache.put(key, new Response(blob.slice(0), { headers: { 'Content-Type': 'audio/wav' } }));
      if (++this.stored % 50 !== 0) return;
      const keys = await cache.keys();
      for (const r of keys.slice(0, Math.max(0, keys.length - 600))) await cache.delete(r);
    } catch { /* ignore */ }
  }

  async _playKokoro(text, at = Date.now()) {
    const clips = this._sentences(text).map((t) => this._kokoroClip(t));
    clips.forEach((c) => c.catch(() => {}));
    for (const c of clips) {
      const url = await c;
      if (Date.now() - at > PLAY_STALE_MS) return; // too late to still make sense; skip the rest
      await this._playUrl(url);
    }
  }

  /** Which natural-voice engine is selected: 'piper' or 'kokoro'. */
  get engine() { return this.settings.naturalEngine === 'kokoro' ? 'kokoro' : 'piper'; }

  get kokoroReady() { return this.settings.mode === 'kokoro' && this.kokoro.state === 'ready'; }

  setMuted(m) {
    this.muted = m;
    if (m) this.stop();
  }

  stop() {
    this.queue = [];
    try { this.audio?.pause(); } catch { /* ignore */ }
    try { speechSynthesis?.cancel(); } catch { /* ignore */ }
    this.playing = false;
  }

  /** Queue a line. Fire-and-forget; never throws. */
  say(text) {
    if (!text || this.muted || this.settings.mode === 'off') return;
    text = speakable(text);
    if (!text) return;
    this.queue.push({ text, at: Date.now() });
    while (this.queue.length > MAX_QUEUE) this.queue.shift();
    if (this.settings.mode === 'elevenlabs') this._fetchClip(this.queue.at(-1).text).catch(() => {}); // prefetch
    if (this.kokoroReady) { const it = this.queue.at(-1); this._sentences(it.text).forEach((t) => this._kokoroClip(t).catch(() => {})); }
    if (this.settings.mode === 'kokoro') this.warmup();
    this._next();
  }

  async _next() {
    if (this.playing) return;
    let item;
    while ((item = this.queue.shift()) && Date.now() - item.at > STALE_MS) { /* skip stale */ }
    if (!item) return;
    this.playing = true;
    try {
      if (this.settings.mode === 'elevenlabs' && this.settings.apiKey) {
        try {
          await this._playUrl(await this._fetchClip(item.text));
        } catch (err) {
          this.lastError = err.message;
          await this._speakBrowser(item.text);
        }
      } else if (this.kokoroReady) {
        try { await this._playKokoro(item.text, item.at); } catch (err) {
          // A natural-voice failure should never leave the room in silence: say it with the built-in voice.
          if (err.message !== 'stale') { this.lastError = err.message; if (Date.now() - item.at < STALE_MS) await this._speakBrowser(item.text); }
        }
      } else {
        await this._speakBrowser(item.text);
      }
    } finally {
      this.playing = false;
      this._next();
    }
  }

  _key(text) {
    const { voiceId, model } = this.settings;
    return `https://gn-announcer.local/${encodeURIComponent(voiceId)}/${encodeURIComponent(model)}/${encodeURIComponent(text)}`;
  }

  async _fetchClip(text) {
    const key = this._key(text);
    if (this.mem.has(key)) return this.mem.get(key);
    const pending = (async () => {
      let blob = null;
      const cache = typeof caches !== 'undefined' ? await caches.open(CACHE_NAME).catch(() => null) : null;
      const hit = cache && (await cache.match(key).catch(() => null));
      if (hit) blob = await hit.blob();
      else {
        const { apiKey, voiceId, model } = this.settings;
        const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
          method: 'POST',
          headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
          body: JSON.stringify({ text, model_id: model, voice_settings: { stability: 0.4, similarity_boost: 0.8, style: 0.35 } }),
        });
        if (!res.ok) {
          let detail = '';
          try { detail = (await res.json())?.detail?.message || ''; } catch { /* ignore */ }
          throw new Error(`ElevenLabs ${res.status}${detail ? `: ${detail}` : ''}`);
        }
        blob = await res.blob();
        this.charsUsed += text.length;
        if (cache) cache.put(key, new Response(blob.slice(0), { headers: { 'Content-Type': 'audio/mpeg' } })).catch(() => {});
      }
      return URL.createObjectURL(blob);
    })();
    this.mem.set(key, pending);
    try { return await pending; } catch (err) { this.mem.delete(key); throw err; }
  }

  _playUrl(urlPromiseOrUrl) {
    return Promise.resolve(urlPromiseOrUrl).then((url) => new Promise((resolve, reject) => {
      const a = this.audio;
      a.onended = () => resolve();
      a.onerror = () => reject(new Error('audio playback failed'));
      a.src = url;
      a.play().catch(reject);
    }));
  }

  /** Built-in voices, most natural-sounding first. */
  browserVoices() {
    if (typeof speechSynthesis === 'undefined') return [];
    const score = (v) => {
      let n = 0;
      if (/^en/i.test(v.lang)) n += 100;
      if (/en[-_](US|GB|AU|CA|IE)/i.test(v.lang)) n += 10;
      if (/natural|neural|online|premium|enhanced|wavenet|studio/i.test(v.name)) n += 60;
      if (/google (us|uk) english/i.test(v.name)) n += 40;
      if (/samantha|daniel|karen|moira|serena|ava|allison|evan|zoe|aria|jenny|guy/i.test(v.name)) n += 30;
      if (/compact|espeak|robot|novelty|whisper|zarvox|trinoids|albert|bad news|bells|boing|bubbles|cellos|jester|organ|superstar/i.test(v.name)) n -= 80;
      if (!v.localService) n += 5; // cloud voices tend to sound better
      return n;
    };
    return speechSynthesis.getVoices().filter((v) => /^en/i.test(v.lang)).sort((a, b) => score(b) - score(a));
  }

  _speakBrowser(text) {
    return new Promise((resolve) => {
      if (typeof speechSynthesis === 'undefined') { resolve(); return; }
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1;
      u.pitch = 1;
      const voices = this.browserVoices();
      u.voice = voices.find((v) => v.name === this.settings.browserVoice) || voices[0] || null;
      if (u.voice) u.lang = u.voice.lang;
      const done = () => resolve();
      u.onend = done;
      u.onerror = done;
      setTimeout(done, 15000); // never wedge the queue
      speechSynthesis.speak(u);
    });
  }

  /** Speaks a test line now and reports whether ElevenLabs worked. */
  async test(text = 'Welcome to Game Night! Grab your phones and join the room.') {
    this.stop();
    if (this.settings.mode === 'kokoro') {
      if (!this.kokoroReady) { this.warmup(); await this._speakBrowser(text); return { ok: true, via: 'browser', note: 'The natural voice is still loading, so this used the built-in voice.' }; }
      try { await this._playKokoro(text); return { ok: true, via: 'kokoro' }; } catch (err) { this.lastError = err.message; return { ok: false, error: err.message }; }
    }
    if (this.settings.mode !== 'elevenlabs') { await this._speakBrowser(text); return { ok: true, via: 'browser' }; }
    try {
      await this._playUrl(this._fetchClip(text));
      return { ok: true, via: 'elevenlabs' };
    } catch (err) {
      this.lastError = err.message;
      return { ok: false, error: err.message };
    }
  }
}

export const announcer = new Announcer();
if (typeof speechSynthesis !== 'undefined') { speechSynthesis.getVoices(); speechSynthesis.addEventListener?.('voiceschanged', () => speechSynthesis.getVoices()); }
