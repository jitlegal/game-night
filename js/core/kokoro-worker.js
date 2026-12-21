/**
 * Runs the Kokoro-82M neural voice inside the TV's browser (Web Worker, so the game never stutters).
 * The library is vendored (vendor/kokoro/kokoro.web.js, Apache-2.0). The ~90 MB voice model comes
 * from Hugging Face the first time and is then kept in the browser's cache, so later loads are fast
 * and nothing is ever sent anywhere: no account, no key, no server.
 *
 * Messages in:  { type: 'load' } | { type: 'say', id, text, voice, speed }
 * Messages out: { type: 'progress', pct } | { type: 'ready', ms } | { type: 'error', error }
 *               { type: 'audio', id, wav } (WAV ArrayBuffer) | { type: 'audio', id, error }
 */
import { KokoroTTS } from '../../vendor/kokoro/kokoro.web.js';

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
let loading = null;
let chain = Promise.resolve(); // one generation at a time: the model can't run two at once

function load() {
  if (loading) return loading;
  const t0 = performance.now();
  let lastPct = -1;
  loading = KokoroTTS.from_pretrained(MODEL, {
    dtype: 'q8', // 8-bit model: ~90 MB, quick on a laptop CPU
    device: 'wasm',
    progress_callback: (p) => {
      if (p.status !== 'progress' || !String(p.file).endsWith('.onnx')) return;
      const pct = Math.floor(p.progress || 0);
      if (pct !== lastPct) { lastPct = pct; postMessage({ type: 'progress', pct }); }
    },
  }).then((tts) => {
    postMessage({ type: 'ready', ms: Math.round(performance.now() - t0) });
    return tts;
  }, (err) => {
    loading = null;
    postMessage({ type: 'error', error: String(err?.message || err) });
    throw err;
  });
  return loading;
}

self.onmessage = async ({ data }) => {
  if (data.type === 'load') { load().catch(() => {}); return; }
  if (data.type !== 'say') return;
  chain = chain.then(async () => {
    try {
      const tts = await load();
      const audio = await tts.generate(data.text, { voice: data.voice || 'af_heart', speed: data.speed || 1 });
      const wav = audio.toWav();
      postMessage({ type: 'audio', id: data.id, wav }, [wav]);
    } catch (err) {
      postMessage({ type: 'audio', id: data.id, error: String(err?.message || err) });
    }
  });
};
