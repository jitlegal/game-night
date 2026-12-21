/**
 * Game-show announcer for the Host screen.
 *  - 'elevenlabs': ElevenLabs text-to-speech, called straight from the TV's browser with the
 *    host's own API key (kept in this browser's localStorage, never in the site or sent to phones).
 *    Clips are cached (memory + Cache Storage) so repeated lines cost no credits.
 *  - 'kokoro' (default): the free Kokoro-82M neural voice, run inside the TV's browser by a Web
 *    Worker (js/core/kokoro-worker.js). The model downloads once (~90 MB) and is then cached.
 *    Until it is ready, lines use the built-in voice.
 *  - 'browser': the free built-in speechSynthesis voice.
 *  - 'off'.
 * If ElevenLabs fails (bad key, quota, offline), the line falls back to the browser voice.
 */
const SETTINGS_KEY = 'gn-announcer';
const CACHE_NAME = 'gn-announcer-v1';
export const DEFAULT_VOICE = 'JBFqnCBsd6RMkjVDRZzb'; // ElevenLabs premade voice "George"
export const DEFAULT_MODEL = 'eleven_flash_v2_5';    // low-latency model
const STALE_MS = 6000;   // drop queued lines that are too old to still make sense
const MAX_QUEUE = 3;
const SETTINGS_VERSION = 2; // v2: the natural Kokoro voice became the default

/** Kokoro voices worth offering, best first. */
export const KOKORO_VOICES = [
  ['af_heart', 'Heart (US, warm)'], ['af_bella', 'Bella (US, bright)'], ['am_michael', 'Michael (US)'],
  ['am_fenrir', 'Fenrir (US, deep)'], ['am_puck', 'Puck (US, playful)'], ['bf_emma', 'Emma (UK)'],
  ['bm_george', 'George (UK)'], ['bm_fable', 'Fable (UK)'],
];
const DEFAULTS = { mode: 'kokoro', apiKey: '', voiceId: DEFAULT_VOICE, model: DEFAULT_MODEL, kokoroVoice: 'af_heart', v: SETTINGS_VERSION };

export function loadAnnouncerSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (s && typeof s === 'object') {
      // Older saves defaulted to the robotic built-in voice; move them to the natural one once.
      if (s.v !== SETTINGS_VERSION && s.mode === 'browser') s.mode = 'kokoro';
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
    this.charsUsed = 0;            // ElevenLabs characters requested this session
    this.lastError = null;
    this.audio = typeof Audio !== 'undefined' ? new Audio() : null;
    // Kokoro worker state: idle | loading | ready | error
    this.kokoro = { state: 'idle', pct: 0, error: null, worker: null, pending: new Map(), seq: 0, listeners: new Set() };
  }

  configure(settings) {
    this.settings = { ...this.settings, ...settings };
    saveAnnouncerSettings(this.settings);
    if (this.settings.mode === 'kokoro') this.warmup();
  }

  /** Starts loading the Kokoro voice in the background (no-op if already loading or loaded). */
  warmup() {
    const k = this.kokoro;
    if (k.worker || typeof Worker === 'undefined') return;
    try {
      k.worker = new Worker(new URL('./kokoro-worker.js', import.meta.url), { type: 'module' });
    } catch (err) { k.state = 'error'; k.error = err.message; this._emit(); return; }
    k.state = 'loading';
    k.worker.onmessage = ({ data }) => {
      if (data.type === 'progress') { k.pct = data.pct; this._emit(); }
      else if (data.type === 'ready') { k.state = 'ready'; k.pct = 100; this._emit(); }
      else if (data.type === 'error') { k.state = 'error'; k.error = data.error; k.worker?.terminate(); k.worker = null; this._emit(); }
      else if (data.type === 'audio') {
        const p = k.pending.get(data.id);
        k.pending.delete(data.id);
        if (!p) return;
        if (data.error) p.reject(new Error(data.error));
        else p.resolve(new Blob([data.wav], { type: 'audio/wav' }));
      }
    };
    k.worker.onerror = (e) => { k.state = 'error'; k.error = e.message || 'Voice worker failed'; k.worker = null; this._emit(); };
    k.worker.postMessage({ type: 'load' });
    this._emit();
  }

  /** Subscribe to Kokoro load progress (for the settings panel). Returns an unsubscribe function. */
  onStatus(fn) { this.kokoro.listeners.add(fn); return () => this.kokoro.listeners.delete(fn); }
  _emit() { for (const fn of this.kokoro.listeners) { try { fn(this.kokoro); } catch { /* ignore */ } } }

  /** Splits a line into sentences so the first one can play while the next is still generating. */
  _sentences(text) { return text.split(/(?<=[.!?])\s+(?=\S)/).map((t) => t.trim()).filter(Boolean); }

  _kokoroClip(text) {
    const voice = this.settings.kokoroVoice || 'af_heart';
    const key = `https://gn-announcer.local/kokoro/${voice}/${encodeURIComponent(text)}`;
    if (this.mem.has(key)) return this.mem.get(key);
    const k = this.kokoro;
    const pending = (async () => {
      const cache = typeof caches !== 'undefined' ? await caches.open(CACHE_NAME).catch(() => null) : null;
      const hit = cache && (await cache.match(key).catch(() => null));
      let blob;
      if (hit) blob = await hit.blob();
      else {
        if (!k.worker) throw new Error('Kokoro voice is not loaded');
        const id = ++k.seq;
        blob = await new Promise((resolve, reject) => {
          k.pending.set(id, { resolve, reject });
          k.worker.postMessage({ type: 'say', id, text, voice, speed: 1.05 });
        });
        if (cache) cache.put(key, new Response(blob.slice(0), { headers: { 'Content-Type': 'audio/wav' } })).catch(() => {});
      }
      return URL.createObjectURL(blob);
    })();
    this.mem.set(key, pending);
    pending.catch(() => this.mem.delete(key));
    return pending;
  }

  async _playKokoro(text) {
    const clips = this._sentences(text).map((t) => this._kokoroClip(t));
    clips.forEach((c) => c.catch(() => {}));
    for (const c of clips) await this._playUrl(c);
  }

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
    if (this.kokoroReady) this._sentences(this.queue.at(-1).text).forEach((t) => this._kokoroClip(t).catch(() => {}));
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
        try { await this._playKokoro(item.text); } catch (err) { this.lastError = err.message; await this._speakBrowser(item.text); }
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
