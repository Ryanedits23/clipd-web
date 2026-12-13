// Main-thread side of the media worker: preview proxies and a memory-bounded thumbnail cache.
import { get, put, del, blobURL, saveProject } from './store.js';

let worker = null, seq = 0;
const waits = new Map();
function W() {
  if (worker) return worker;
  worker = new Worker(new URL('./media.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data: m }) => { const w = waits.get(m.id); if (w) w(m); };
  worker.onerror = (e) => { for (const w of waits.values()) w({ type: 'error', error: e.message || 'Media worker failed' }); };
  return worker;
}

/* ---------------- preview proxies ---------------- */
// Heavier than 1080p, or a very high bitrate: preview from a proxy automatically.
export const wantsProxy = (p) => (p.height || 0) > 1100 || (p.width || 0) > 1940 || (p.bitrate || 0) > 20e6;
const building = new Map(); // project id → { p, listeners, promise, id }

export function proxyState(p) {
  if (building.has(p.id)) return { state: 'building', p: building.get(p.id).p };
  return p.proxy?.key ? { state: 'ready' } : { state: 'none' };
}
export async function proxyURL(p) { return p.proxy?.key ? blobURL(p.proxy.key) : null; }

export function buildProxy(p, onProgress) {
  const b0 = building.get(p.id);
  if (b0) { if (onProgress) b0.listeners.add(onProgress); return b0.promise; }
  const id = ++seq, b = { p: 0, listeners: new Set(onProgress ? [onProgress] : []), id };
  building.set(p.id, b);
  b.promise = (async () => {
    const file = await get('blobs', p.mediaKey);
    if (!file) throw new Error('Source video missing');
    const t0 = performance.now();
    const res = await new Promise((resolve, reject) => {
      waits.set(id, (m) => {
        if (m.type === 'progress') { b.p = m.p; b.listeners.forEach((f) => f(m.p)); }
        else if (m.type === 'done') { waits.delete(id); resolve(m); }
        else if (m.type === 'error') { waits.delete(id); reject(new Error(m.error)); }
      });
      W().postMessage({ type: 'proxy', id, file, height: Math.min(540, p.height || 540) });
    });
    const key = 'px_' + p.mediaKey;
    await put('blobs', key, new Blob([res.buf], { type: 'video/mp4' }));
    p.proxy = { key, codec: res.codec, hw: res.hw, at: Date.now(), ms: Math.round(performance.now() - t0), bytes: res.buf.byteLength };
    await saveProject(p);
    return p.proxy;
  })().finally(() => building.delete(p.id));
  return b.promise;
}
export function cancelProxy(p) { const b = building.get(p.id); if (b) W().postMessage({ type: 'cancel', id: b.id }); }
export async function dropProxy(p) { if (p.proxy?.key) await del('blobs', p.proxy.key); delete p.proxy; await saveProject(p); }

/* ---------------- thumbnails ---------------- */
// LRU of decoded thumbnails, capped by memory (default 48 MB). Requests for times already cached
// return at once; the rest are decoded in the worker, newest request first.
const BUDGET = 48e6;
const cache = new Map(); let bytes = 0;
const tkey = (k, t) => `${k}|${t.toFixed(2)}`;
export function thumbAt(k, t) { const key = tkey(k, t), v = cache.get(key); if (v) { cache.delete(key); cache.set(key, v); } return v || null; }
function keep(k, t, bmp) {
  const key = tkey(k, t); if (cache.has(key)) { bmp.close(); return; }
  cache.set(key, bmp); bytes += bmp.width * bmp.height * 4;
  for (const [ok, ov] of cache) { if (bytes <= BUDGET) break; cache.delete(ok); bytes -= ov.width * ov.height * 4; ov.close(); }
}
export const thumbStats = () => ({ n: cache.size, mb: +(bytes / 1e6).toFixed(1) });
const files = new Map();
let thumbId = 0;
// times: source seconds (rounded to the grid the caller uses); onReady fires as batches arrive
export async function requestThumbs(srcKey, times, w, h, onReady) {
  const need = times.filter((t) => !cache.has(tkey(srcKey, t)));
  if (!need.length) return;
  let file = files.get(srcKey);
  if (!file) { file = await get('blobs', srcKey); if (!file) return; files.set(srcKey, file); }
  const id = 'th' + ++thumbId;
  // a newer request supersedes the previous one (stale scroll positions are dropped)
  for (const k of [...waits.keys()]) if (String(k).startsWith('th')) waits.delete(k);
  waits.set(id, (m) => {
    if (m.type === 'thumbs') { for (const it of m.items) keep(srcKey, it.t, it.bmp); onReady?.(); }
    else if (m.type === 'thumbsDone' || m.type === 'error') waits.delete(id);
  });
  W().postMessage({ type: 'thumbs', id, file, times: need, w, h });
}
