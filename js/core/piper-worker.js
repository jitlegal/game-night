/**
 * Runs a Piper neural voice (rhasspy/piper, VITS) inside the TV's browser in a Web Worker.
 * Piper is built for real-time speech on small CPUs (it runs on a Raspberry Pi), so it keeps up
 * with the game on laptops without a GPU. Kokoro sounds a little richer but is several times slower.
 *
 * Pieces, all vendored except the voice itself:
 *  - vendor/phonemizer: espeak-ng compiled to WebAssembly (text -> IPA phonemes), Apache-2.0
 *  - vendor/onnxruntime: onnxruntime-web 1.22 (runs the voice model), MIT
 *  - the voice: rhasspy/piper-voices on Hugging Face (~60 MB, MIT/CC voices), downloaded once and
 *    kept in Cache Storage.
 *
 * Messages in:  { type: 'load', voice } | { type: 'say', id, text, speed }
 * Messages out: { type: 'progress', pct } | { type: 'ready', ms, device: 'cpu', threads } | { type: 'error', error }
 *               { type: 'audio', id, wav, rate } (16-bit WAV ArrayBuffer) | { type: 'audio', id, error }
 */
import * as ort from '../../vendor/onnxruntime/ort.wasm.min.mjs';
import { phonemize } from '../../vendor/phonemizer/phonemizer.js';

const VOICE_BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/main';
const CACHE = 'gn-piper-voices-v1';
const threads = self.crossOriginIsolated ? Math.min(4, Math.ceil((navigator.hardwareConcurrency || 2) / 2)) : 1;
ort.env.wasm.wasmPaths = new URL('../../vendor/onnxruntime/', import.meta.url).href;
ort.env.wasm.numThreads = threads;

let loading = null;
let voice = null; // { session, config }

/** "en_US-lessac-medium" -> en/en_US/lessac/medium/en_US-lessac-medium.onnx */
export function voiceUrl(id) {
  const [locale, name, quality] = id.split('-');
  return `${VOICE_BASE}/${locale.split('_')[0]}/${locale}/${name}/${quality}/${id}.onnx`;
}

async function cachedFetch(url, onProgress) {
  const cache = await caches.open(CACHE).catch(() => null);
  const hit = cache && (await cache.match(url).catch(() => null));
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Voice download failed (${res.status})`);
  const total = Number(res.headers.get('Content-Length')) || 0;
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (total && onProgress) onProgress(Math.floor((got / total) * 100));
  }
  const bytes = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  if (cache) cache.put(url, new Response(bytes.slice())).catch(() => {});
  return bytes;
}

function load(id) {
  if (loading) return loading;
  const t0 = performance.now();
  let last = -1;
  loading = (async () => {
    const url = voiceUrl(id);
    const config = JSON.parse(new TextDecoder().decode(await cachedFetch(`${url}.json`)));
    const model = await cachedFetch(url, (pct) => { if (pct !== last) { last = pct; postMessage({ type: 'progress', pct }); } });
    const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    voice = { session, config };
    await speak('Ready.', 1); // warm up, so the first real line is quick
    postMessage({ type: 'ready', ms: Math.round(performance.now() - t0), device: 'cpu', threads });
  })().catch((err) => {
    loading = null;
    postMessage({ type: 'error', error: String(err?.message || err) });
    throw err;
  });
  return loading;
}

// Punctuation Piper's voices know; espeak drops it, so it is put back between phonemized chunks.
const PUNCT = /(\s*[;:,.!?¡¿—…"«»“”()]+\s*)+/g;

/** Text -> Piper phoneme ids: ^ _ (phoneme _)* $ , using the voice's own phoneme_id_map. */
export async function phonemeIds(text, map, lang = 'en-us') {
  const parts = [];
  let i = 0;
  for (const m of text.matchAll(PUNCT)) {
    if (m.index > i) parts.push({ t: text.slice(i, m.index) });
    parts.push({ p: m[0] });
    i = m.index + m[0].length;
  }
  if (i < text.length) parts.push({ t: text.slice(i) });
  let ipa = '';
  for (const part of parts) {
    if (part.p) ipa += part.p.replace(/\s+/g, ' ').replace(/[—…«»“”"]/g, (c) => ({ '—': ',', '…': '.', '«': '"', '»': '"', '“': '"', '”': '"' }[c] || c));
    else ipa += (await phonemize(part.t, lang)).join(' ');
  }
  const id = (c) => map[c]?.[0];
  const ids = [id('^'), id('_')];
  for (const c of ipa.normalize('NFD')) {
    const v = map[c];
    if (!v) continue;
    ids.push(...v, id('_'));
  }
  ids.push(id('$'));
  return ids.filter((x) => x !== undefined);
}

async function speak(text, speed) {
  const { session, config } = voice;
  const ids = await phonemeIds(text, config.phoneme_id_map, config.espeak?.voice || 'en-us');
  const inf = config.inference || {};
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale ?? 0.667, (inf.length_scale ?? 1) / (speed || 1), inf.noise_w ?? 0.8]), [3]),
  };
  if ((config.num_speakers || 1) > 1) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
  const out = await session.run(feeds);
  return { samples: out.output.data, rate: config.audio?.sample_rate || 22050 };
}

/** Float samples -> 16-bit mono WAV. */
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
  if (data.type === 'load') { load(data.voice || 'en_US-lessac-medium').catch(() => {}); return; }
  if (data.type !== 'say') return;
  try {
    await loading;
    const { samples, rate } = await speak(data.text, data.speed);
    const wav = wav16(samples, rate);
    postMessage({ type: 'audio', id: data.id, wav, rate }, [wav]);
  } catch (err) {
    postMessage({ type: 'audio', id: data.id, error: String(err?.message || err) });
  }
};
