/**
 * Game-show announcer for the Host screen.
 *  - 'elevenlabs': ElevenLabs text-to-speech, called straight from the TV's browser with the
 *    host's own API key (kept in this browser's localStorage, never in the site or sent to phones).
 *    Clips are cached (memory + Cache Storage) so repeated lines cost no credits.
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

export function loadAnnouncerSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (s && typeof s === 'object') return { mode: 'browser', apiKey: '', voiceId: DEFAULT_VOICE, model: DEFAULT_MODEL, ...s };
  } catch { /* ignore */ }
  return { mode: 'browser', apiKey: '', voiceId: DEFAULT_VOICE, model: DEFAULT_MODEL };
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
  }

  configure(settings) {
    this.settings = { ...this.settings, ...settings };
    saveAnnouncerSettings(this.settings);
  }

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
