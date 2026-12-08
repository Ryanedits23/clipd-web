// On-device speech recognition with Whisper (transformers.js). The model downloads once, then works offline.
// Several of these workers can run side by side: each loads the model once, then transcribes the blocks
// of audio it is handed (already split at pauses) with overlapping 30 s windows and, where the model
// supports it, per-word timestamps (cross-attention alignment).
import { pipeline, env } from '../vendor/transformers.bundle.js';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;

let asr = null, wordTs = false, gpuUsed = false, pcm = null, opts = null, cur = null;
const progress = (p) => { if (p.status === 'progress' && p.total) postMessage({ type: 'download', file: p.file, loaded: p.loaded, total: p.total }); };
const timeout = (p, ms, what) => Promise.race([p, new Promise((_, j) => setTimeout(() => j(new Error(`${what} took too long`)), ms))]);
async function make(model, gpu) {
  if (gpu) return timeout(pipeline('automatic-speech-recognition', model, { device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, progress_callback: progress }), 90000, 'graphics card start');
  return pipeline('automatic-speech-recognition', model, { device: 'wasm', dtype: 'q8', progress_callback: progress });
}
async function load(models, allowGpu) {
  for (const [model, words] of models) {
    for (const gpu of allowGpu && navigator.gpu ? [true, false] : [false]) {
      try { const p = await make(model, gpu); postMessage({ type: 'log', msg: `Speech model: ${model.split('/').pop()} on ${gpu ? 'GPU' : 'CPU'}` }); return [p, words, gpu]; }
      catch (e) { postMessage({ type: 'log', msg: `${model.split('/').pop()} ${gpu ? 'GPU' : 'CPU'} unavailable: ${String(e?.message || e).slice(0, 80)}` }); }
    }
  }
  throw new Error('No speech model could be loaded (needs internet the first time)');
}

// One block = a few windows of up to 30 s cut at pauses: each is transcribed once, with no overlap.
// A stretch with no pause to cut at is read the classic way, in overlapping 30 s windows.
let faults = null; // test only: parts that crash or hang
async function job({ i, pieces }) {
  cur = i;
  if (faults?.crash?.includes(i)) throw new Error(`test crash on part ${i}`);
  if (faults?.hang?.includes(i)) return;
  const words = [], segments = [];
  let n = 0;
  for (const [a, b, long] of pieces) {
    postMessage({ type: 'piece', i, done: n++, total: pieces.length, sec: (b - a) / 16000 });
    const part = pcm.subarray(a, b), off = a / 16000;
    if (part.length < 4800) continue;
    const o = long ? { ...opts, chunk_length_s: 30, stride_length_s: 5 } : opts;
    let out;
    try { out = await asr(part, o); }
    catch (e) { if (opts.return_timestamps !== 'word') throw e; wordTs = false; opts.return_timestamps = true; out = await asr(part, { ...o, return_timestamps: true }); postMessage({ type: 'log', msg: 'Word timing unavailable, using phrase timing' }); }
    const chunks = out.chunks?.length ? out.chunks : [{ timestamp: [0, part.length / 16000], text: out.text }];
    for (const c of chunks) {
      const text = (c.text || '').trim(); if (!text) continue;
      const t0 = (c.timestamp?.[0] ?? 0) + off, t1 = (c.timestamp?.[1] ?? t0 - off + 0.3) + off;
      if (opts.return_timestamps === 'word') words.push({ t0, t1: Math.max(t1, t0 + 0.06), w: text });
      else segments.push({ t0, t1: Math.max(t1, t0 + 0.3), text });
    }
  }
  postMessage({ type: 'block', i, wordLevel: opts.return_timestamps === 'word', words, segments });
}

onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      env.backends.onnx.wasm.numThreads = Math.max(1, data.threads || 1);
      if (data.test) { asr = async (a) => (await new Promise((r) => setTimeout(r, 150)), { chunks: [{ timestamp: [0, a.length / 16000], text: ` test ${a.length}` }] }); wordTs = data.test === 'words' || data.test.mode === 'words'; faults = typeof data.test === 'object' ? data.test : null; }
      else [asr, wordTs, gpuUsed] = await load(data.models, data.gpu !== false);
      pcm = data.pcm;
      opts = { return_timestamps: wordTs ? 'word' : true, ...(data.language && data.language !== 'auto' ? { language: data.language, task: 'transcribe' } : {}) };
      postMessage({ type: 'ready', words: wordTs, gpu: gpuUsed });
    } else if (data.type === 'job') await job(data);
  } catch (e) { postMessage({ type: 'error', msg: String(e?.message || e), i: cur }); }
};
