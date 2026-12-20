/** Synthesized sound effects (Web Audio). No audio files to download. */
const MUTE_KEY = 'gn-muted';

class Sfx {
  constructor() {
    this.ctx = null;
    try { this.muted = localStorage.getItem(MUTE_KEY) === '1'; } catch { this.muted = false; }
  }

  /** Must run inside a user gesture (browsers block audio until then). */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.35;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  setMuted(m) {
    this.muted = m;
    try { localStorage.setItem(MUTE_KEY, m ? '1' : '0'); } catch { /* ignore */ }
  }

  tone(freq, dur, { type = 'sine', vol = 0.5, at = 0, slide = null } = {}) {
    const c = this.ctx, t = c.currentTime + at;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  noise(dur, { vol = 0.6, at = 0, filter = 1200 } = {}) {
    const c = this.ctx, t = c.currentTime + at;
    const buf = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 2;
    const src = c.createBufferSource();
    src.buffer = buf;
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = filter;
    const g = c.createGain();
    g.gain.value = vol;
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
  }

  play(name) {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const T = (f, d, o) => this.tone(f, d, o);
    switch (name) {
      case 'join': T(660, 0.12, { type: 'triangle' }); T(990, 0.16, { type: 'triangle', at: 0.09 }); break;
      case 'drop': T(330, 0.2, { type: 'triangle', slide: 200, vol: 0.3 }); break;
      case 'submit': T(880, 0.08, { type: 'square', vol: 0.15 }); T(1320, 0.1, { type: 'square', vol: 0.12, at: 0.06 }); break;
      case 'tick': T(1200, 0.05, { type: 'square', vol: 0.2 }); break;
      case 'go': this.noise(0.35, { vol: 0.9, filter: 2500 }); T(90, 0.3, { type: 'sine', vol: 0.8, slide: 40 }); break;
      case 'false': T(140, 0.45, { type: 'sawtooth', vol: 0.35 }); T(147, 0.45, { type: 'sawtooth', vol: 0.3 }); break;
      case 'reveal': [523, 659, 784, 1047].forEach((f, i) => T(f, 0.25, { type: 'triangle', at: i * 0.08 })); break;
      case 'boo': T(392, 0.25, { type: 'sawtooth', vol: 0.25, slide: 300 }); T(294, 0.45, { type: 'sawtooth', vol: 0.25, at: 0.22, slide: 180 }); break;
      case 'start': T(220, 0.5, { type: 'sawtooth', vol: 0.18, slide: 880 }); this.noise(0.4, { vol: 0.2, filter: 4000 }); break;
      case 'win': [523, 659, 784, 659, 1047].forEach((f, i) => T(f, i === 4 ? 0.6 : 0.16, { type: 'triangle', at: i * 0.14, vol: 0.45 })); break;
      default: break;
    }
  }
}

export const sfx = new Sfx();
