// Background media work, kept off the UI thread: preview proxies and timeline thumbnails.
// Decoding/encoding uses WebCodecs (hardware first, software fallback).
import { Input, Output, Conversion, BlobSource, BufferTarget, Mp4OutputFormat, ALL_FORMATS, CanvasSink, canEncodeVideo } from '../vendor/mediabunny.min.mjs';

let thumbSrc = null; // { file, sink, input }
const jobs = new Map();

self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'proxy') await proxy(m);
    else if (m.type === 'cancel') { await jobs.get(m.id)?.cancel(); jobs.delete(m.id); }
    else if (m.type === 'thumbs') await thumbs(m);
  } catch (e) { self.postMessage({ type: 'error', id: m.id, error: String(e?.message || e) }); }
};

// Preview proxy: same timestamps as the source (so cuts, frame steps and A/V sync line up), lower
// resolution and a short keyframe interval so scrubbing lands on a frame quickly. Audio is copied.
async function proxy({ id, file, height = 540 }) {
  const codec = (await canEncodeVideo('avc')) ? 'avc' : (await canEncodeVideo('vp9')) ? 'vp9' : null;
  if (!codec) throw new Error('This computer cannot encode preview files');
  const run = async (hw) => {
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    const conv = await Conversion.init({ input, output, video: { height, codec, bitrate: height >= 720 ? 4e6 : 2.2e6, keyFrameInterval: 0.5, forceTranscode: true, hardwareAcceleration: hw }, audio: {} });
    if (!conv.isValid) throw new Error('Unsupported source for a preview file');
    jobs.set(id, conv);
    let last = 0;
    conv.onProgress = (p) => { const n = performance.now(); if (n - last > 250) { last = n; self.postMessage({ type: 'progress', id, p }); } };
    await conv.execute(); jobs.delete(id);
    return target.buffer;
  };
  let buf, hw = 'prefer-hardware';
  try { buf = await run(hw); } catch (e) { if (/cancel/i.test(String(e))) throw e; hw = 'prefer-software'; buf = await run(hw); }
  self.postMessage({ type: 'done', id, buf, codec, hw }, [buf]);
}

// Thumbnails at the requested source times. A newer request replaces any queued older one, so
// scrolling the timeline never builds a backlog.
let thumbQ = null, thumbBusy = false;
async function thumbs(m) {
  thumbQ = m; if (thumbBusy) return;
  thumbBusy = true;
  try {
    while (thumbQ) {
      const { id, file, times, w, h } = thumbQ; thumbQ = null;
      if (!thumbSrc || thumbSrc.file !== file || thumbSrc.w !== w) {
        const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
        const track = await input.getPrimaryVideoTrack();
        thumbSrc = { file, w, input, sink: new CanvasSink(track, { width: w, height: h, fit: 'cover', poolSize: 0 }) };
      }
      const out = [], send = () => { const items = out.splice(0); self.postMessage({ type: 'thumbs', id, items }, items.map((x) => x.bmp)); };
      let i = 0;
      for await (const r of thumbSrc.sink.canvasesAtTimestamps(times)) {
        const t = times[i++];
        if (thumbQ) break; // superseded
        if (!r) continue;
        out.push({ t, bmp: await createImageBitmap(r.canvas) });
        if (out.length >= 6) send();
      }
      if (out.length) send();
      self.postMessage({ type: 'thumbsDone', id });
    }
  } finally { thumbBusy = false; }
}
