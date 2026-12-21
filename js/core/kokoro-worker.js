/**
 * Runs the Kokoro-82M neural voice inside the TV's browser (Web Worker, so the game never stutters).
 * The library is vendored (vendor/kokoro/kokoro.web.js, Apache-2.0). The voice model comes from
 * Hugging Face the first time and is then kept in the browser's cache, so later loads are fast and
 * nothing is ever sent anywhere: no account, no key, no server.
 *
 * Engines:
 *  - cpu (default): the 8-bit model (~90 MB) on WebAssembly. Uses several threads when the page is
 *    cross-origin isolated (see coi-sw.js), otherwise one.
 *  - gpu: the full model (~330 MB) on WebGPU. Much faster on most laptops; falls back to cpu if
 *    the browser has no usable GPU.
 *
 * Messages in:  { type: 'load', device } | { type: 'say', id, text, voice, speed }
 * Messages out: { type: 'progress', pct } | { type: 'ready', ms, device, threads } | { type: 'error', error }
 *               { type: 'audio', id, wav } (16-bit WAV ArrayBuffer) | { type: 'audio', id, error }
 */
import { KokoroTTS } from '../../vendor/kokoro/kokoro.web.js';

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
let loading = null;

function progress() {
  let lastPct = -1;
  return (p) => {
    if (p.status !== 'progress' || !String(p.file).endsWith('.onnx')) return;
    const pct = Math.floor(p.progress || 0);
    if (pct !== lastPct) { lastPct = pct; postMessage({ type: 'progress', pct }); }
  };
}

async function hasGpu() {
  try { return !!(self.navigator?.gpu && await navigator.gpu.requestAdapter()); } catch { return false; }
}

function load(device) {
  if (loading) return loading;
  const t0 = performance.now();
  const threads = self.crossOriginIsolated ? Math.min(4, Math.ceil((navigator.hardwareConcurrency || 2) / 2)) : 1; // onnxruntime's own choice
  loading = (async () => {
    if (device === 'gpu' && await hasGpu()) {
      try {
        const tts = await KokoroTTS.from_pretrained(MODEL, { dtype: 'fp32', device: 'webgpu', progress_callback: progress() });
        await tts.generate('Ready.', { voice: 'af_heart' }); // compile the GPU kernels now, not on the first real line
        return { tts, device: 'gpu' };
      } catch (err) { console.warn('Kokoro on WebGPU failed, using the CPU instead:', err); }
    }
    const tts = await KokoroTTS.from_pretrained(MODEL, { dtype: 'q8', device: 'wasm', progress_callback: progress() });
    return { tts, device: 'cpu' };
  })().then(({ tts, device: used }) => {
    postMessage({ type: 'ready', ms: Math.round(performance.now() - t0), device: used, threads: used === 'cpu' ? threads : 0 });
    return tts;
  }, (err) => {
    loading = null;
    postMessage({ type: 'error', error: String(err?.message || err) });
    throw err;
  });
  return loading;
}

/** Float samples -> 16-bit mono WAV (half the size of the library's 32-bit WAV, same sound). */
function wav16(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) { const x = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
  return buf;
}

self.onmessage = async ({ data }) => {
  if (data.type === 'load') {
    load(data.device).catch(() => {});
    return;
  }
  if (data.type !== 'say') return;
  try {
    const tts = await load();
    const audio = await tts.generate(data.text, { voice: data.voice || 'af_heart', speed: data.speed || 1 });
    const wav = wav16(audio.audio, audio.sampling_rate);
    postMessage({ type: 'audio', id: data.id, wav }, [wav]);
  } catch (err) {
    postMessage({ type: 'audio', id: data.id, error: String(err?.message || err) });
  }
};
