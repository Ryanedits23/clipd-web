// Active-speaker camera: finds faces and lip movement in each clip (on-device, bundled model),
// works out which face is talking, and builds a camera path that keeps that person centred and
// cuts to the other person when the speaker changes.
import { idle, clamp } from './ui.js';
import { openVideo, closeVideo, sampleFrames } from './frames.js';

let apiP = null, backend = '';
export const faceBackend = () => backend;
let exprOk = false;
async function faceApi() {
  apiP ||= (async () => {
    const api = await import('../vendor/faceapi/face-api.esm.js');
    // GPU (WebGL) first, then WebAssembly SIMD (bundled), then plain JS
    const dir = new URL('../vendor/faceapi/', import.meta.url).href;
    (api.tf.setWasmPaths || api.setWasmPaths)?.(dir);
    // threaded WebAssembly can't start its helper threads from a file:// page: stay single-threaded
    try { api.tf.env().set('WASM_HAS_MULTITHREAD_SUPPORT', false); } catch { /* older builds */ }
    let ok = false;
    for (const b of ['webgl', 'wasm', 'cpu']) {
      try { if (await api.tf.setBackend(b)) { await api.tf.ready(); ok = true; break; } } catch { /* try next backend */ }
    }
    if (!ok) throw new Error('no compute backend');
    backend = api.tf.getBackend();
    const uri = new URL('../vendor/faceapi/', import.meta.url).href;
    await api.nets.tinyFaceDetector.loadFromUri(uri);
    await api.nets.faceLandmark68TinyNet.loadFromUri(uri);
    // facial expressions (surprise, laughing, anger…) — optional: tracking works without them
    try { await api.nets.faceExpressionNet.loadFromUri(uri); exprOk = true; } catch { exprOk = false; }
    return api;
  })();
  return apiP;
}

const FPS = 4;            // analysis frames per second (the camera path is smoothed between them)
const d2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Faces + lip opening for every frame of [t0, t1].
async function scanRange(api, v, cv, t0, t1, onFrame) {
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const opts = new api.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.3 });
  const big = new api.TinyFaceDetectorOptions({ inputSize: 512, scoreThreshold: 0.25 });
  const lum = document.createElement('canvas'); lum.width = 32; lum.height = 18; const lx = lum.getContext('2d', { willReadFrequently: true });
  const frames = [];
  let gain = 1, missed = 0, k = 0;
  await sampleFrames(v, t0, t1, 1 / FPS, async (t) => {
    // dark footage (night, dim rooms): brighten before detecting, or faces are missed and the crop guesses
    lx.drawImage(v, 0, 0, 32, 18);
    const px = lx.getImageData(0, 0, 32, 18).data; let L = 0;
    for (let i = 0; i < px.length; i += 4) L += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    L /= px.length / 4;
    gain = L < 95 ? Math.min(3, 110 / Math.max(L, 18)) : 1;
    ctx.filter = gain > 1.05 ? `brightness(${gain.toFixed(2)}) contrast(1.15)` : 'none';
    ctx.drawImage(v, 0, 0, cv.width, cv.height);
    ctx.filter = 'none';
    let faces = [];
    try {
      // expressions on every second frame: enough to catch a reaction, half the cost
      let q = api.detectAllFaces(cv, opts).withFaceLandmarks(true);
      if (exprOk && k++ % 2 === 0) q = q.withFaceExpressions();
      let res = await q;
      // nothing found: a closer look at a higher resolution (small or partly lit faces), on every
      // fourth empty frame only: shots with nobody in them would otherwise double the work
      if (!res.length && missed++ % 4 === 0) res = await api.detectAllFaces(cv, big).withFaceLandmarks(true);
      if (res.length) missed = 0;
      faces = res.map((f) => {
        const b = f.detection.box, p = f.landmarks.positions;
        const open = d2(p[62], p[66]) / Math.max(1, b.height), wide = d2(p[60], p[64]) / Math.max(1, b.width);
        const ex = f.expressions;
        return { x: (b.x + b.width / 2) / cv.width, y: (b.y + b.height / 2) / cv.height, s: b.width / cv.width, h: b.height / cv.height, m: open, w: wide, sc: f.detection.score,
          ...(ex ? { ex: { s: ex.surprised || 0, h: ex.happy || 0, a: (ex.angry || 0) + (ex.disgusted || 0), f: (ex.fearful || 0) + (ex.sad || 0), n: ex.neutral || 0 } } : {}) };
      }).filter((f) => f.s > 0.03);
    } catch { /* frame failed: treat as no faces */ }
    frames.push({ t, faces });
    onFrame?.();
  });
  return frames;
}

// Links detections into tracks (one per person) by position and size.
function link(frames) {
  const tracks = []; let next = 0;
  for (const fr of frames) {
    const used = new Set();
    for (const f of fr.faces.sort((a, b) => b.s - a.s)) {
      let best = null, bd = Infinity;
      for (const tk of tracks) {
        if (used.has(tk.id) || fr.t - tk.lastT > 2.5) continue;
        const L = tk.last, dist = d2(L, f) / Math.max(L.s, f.s), sr = Math.max(L.s, f.s) / Math.min(L.s, f.s);
        if (dist < 1.6 && sr < 1.6 && dist < bd) { bd = dist; best = tk; }
      }
      if (!best) { best = { id: next++, pts: [], last: f, lastT: fr.t }; tracks.push(best); }
      used.add(best.id); best.pts.push({ t: fr.t, ...f }); best.last = f; best.lastT = fr.t; f.track = best.id;
    }
  }
  // lip activity: how much the mouth opening changes from frame to frame, smoothed over ~0.5 s
  for (const tk of tracks) {
    tk.pts.forEach((p, i) => { const q = tk.pts[i - 1]; p.act = q && p.t - q.t < 0.4 ? Math.abs(p.m - q.m) + 0.5 * Math.abs(p.w - q.w) : 0; });
    tk.pts.forEach((p, i) => { let s = 0, n = 0; for (let j = Math.max(0, i - 2); j <= Math.min(tk.pts.length - 1, i + 2); j++) { s += tk.pts[j].act; n++; } p.lip = s / n; });
  }
  return tracks.filter((tk) => tk.pts.length >= Math.max(3, frames.length * 0.12));
}

const at = (tk, t) => { let best = null, bd = 0.35; for (const p of tk.pts) { const d = Math.abs(p.t - t); if (d < bd) { bd = d; best = p; } } return best; };

// Which speaker label (from voice recognition) is talking at t, or null for silence.
function voiceAt(tr, D, t) {
  if (tr?.words?.length) {
    const w = tr.words.find((x) => t >= x.t0 - 0.15 && t <= x.t1 + 0.15);
    if (w) return w.sp ?? 0;
  }
  return D?.active?.[Math.floor(t * 20)] ? -1 : null;
}

// Camera keyframes [{src, x, y, cut}] that keep the active speaker centred.
function cameraPath(frames, tracks, tr, D) {
  if (!tracks.length) return [];
  // voice label → face track: the face whose lips move most while that voice talks
  const voices = new Set(); frames.forEach((f) => { const v = voiceAt(tr, D, f.t); if (v != null && v >= 0) voices.add(v); });
  const score = new Map();
  for (const f of frames) {
    const v = voiceAt(tr, D, f.t);
    for (const tk of tracks) {
      const p = at(tk, f.t); if (!p) continue;
      const k = `${v}|${tk.id}`; const o = score.get(k) || [0, 0];
      o[0] += p.lip; o[1]++; score.set(k, o);
    }
  }
  const lipWhile = (v, id) => { const o = score.get(`${v}|${id}`); return o ? o[0] / o[1] : 0; };
  const lipSilent = (id) => lipWhile(null, id);
  const map = new Map();
  if (voices.size > 1 && tracks.length > 1) {
    const pairs = [];
    for (const v of voices) for (const tk of tracks) pairs.push([lipWhile(v, tk.id) - lipSilent(tk.id), v, tk.id]);
    pairs.sort((a, b) => b[0] - a[0]);
    const usedT = new Set();
    for (const [s, v, id] of pairs) if (!map.has(v) && !usedT.has(id) && s > 0) { map.set(v, id); usedT.add(id); }
  }
  // speech bursts (from the audio): each burst goes to the face whose lips move most during it
  const runs = [];
  if (D?.active && frames.length) {
    const a0 = Math.floor(frames[0].t * 20), a1 = Math.ceil(frames.at(-1).t * 20);
    let st = -1, gap = 0;
    for (let k = a0; k <= a1 + 1; k++) {
      const on = k <= a1 && D.active[k];
      if (on) { if (st < 0) st = k; gap = 0; } else if (st >= 0 && ++gap > 6) { runs.push([st / 20, (k - gap + 1) / 20]); st = -1; gap = 0; }
    }
    if (st >= 0) runs.push([st / 20, a1 / 20]);
    // lip score for a burst: spread of mouth opening (talking mouths open and close a lot) + movement
    const lipScore = (tk, r) => {
      const ps = tk.pts.filter((p) => p.t >= r[0] - 0.1 && p.t <= r[1] + 0.1); if (ps.length < 3) return 0;
      const m = ps.reduce((x, p) => x + p.m, 0) / ps.length, sd = Math.sqrt(ps.reduce((x, p) => x + (p.m - m) ** 2, 0) / ps.length);
      return sd + 0.5 * ps.reduce((x, p) => x + Math.abs(p.act), 0) / ps.length;
    };
    for (const r of runs) {
      const sc = tracks.map((tk) => [tk.id, lipScore(tk, r)]).sort((x, y) => y[1] - x[1]);
      const [best, bs] = sc[0] || [null, 0], second = sc[1]?.[1] ?? 0;
      r.push(best != null && bs > second * 1.2 + 0.002 ? best : null, +bs.toFixed(4), +second.toFixed(4));
    }
  }
  const runAt = (t) => runs.find((r) => t >= r[0] - 0.12 && t <= r[1]);
  // per frame: the face that should be on screen
  const pick = [];
  let cur = null, since = -1e9;
  const biggest = (t) => tracks.map((tk) => [tk, at(tk, t)]).filter((x) => x[1]).sort((a, b) => b[1].s - a[1].s)[0]?.[0] ?? null;
  for (const f of frames) {
    const v = voiceAt(tr, D, f.t);
    let want = null;
    if (v != null && v >= 0 && map.has(v) && at(tracks.find((tk) => tk.id === map.get(v)), f.t)) want = map.get(v);
    else {
      // no voice match: the face that moves its lips during this burst of speech
      const r = runAt(f.t);
      if (r?.[2] != null && at(tracks.find((tk) => tk.id === r[2]), f.t)) want = r[2];
    }
    if (want == null && cur == null) want = runs.find((r) => r[2] != null)?.[2] ?? null;
    if (want == null) want = cur != null && at(tracks.find((tk) => tk.id === cur), f.t) ? cur : biggest(f.t)?.id ?? null;
    // hold each shot at least 1.2 s so the camera never flickers between people
    if (want !== cur && (cur == null || f.t - since >= 1.2 || !at(tracks.find((tk) => tk.id === cur), f.t))) { cur = want; since = f.t; }
    pick.push([f.t, cur]);
  }
  // smooth follow within a shot (dead-zone + easing), hard cut between people
  const out = []; let cx = null, cy = null, last = null;
  for (const [t, id] of pick) {
    if (id == null) continue;
    const p = at(tracks.find((tk) => tk.id === id), t); if (!p) continue;
    const ty = clamp(p.y + p.h * 0.18, 0, 1); // a little headroom: eyes sit above centre
    if (id !== last) { cx = p.x; cy = ty; out.push({ src: +t.toFixed(2), x: +cx.toFixed(4), y: +cy.toFixed(4), cut: last != null, id }); last = id; continue; }
    const nx = Math.abs(p.x - cx) > p.s * 0.08 ? cx + (p.x - cx) * 0.45 : cx, ny = Math.abs(ty - cy) > p.h * 0.1 ? cy + (ty - cy) * 0.35 : cy;
    if (Math.abs(nx - cx) > 0.002 || Math.abs(ny - cy) > 0.002) { cx = nx; cy = ny; out.push({ src: +t.toFixed(2), x: +cx.toFixed(4), y: +cy.toFixed(4), id }); }
  }
  return out;
}

// Lip reading for "who said this word": when two or more faces are on screen, each word goes to the
// face whose mouth is moving while it is spoken (smoothed so labels don't flicker). With voice labels
// present, lips correct the words the voice model got wrong; with one voice model (similar voices),
// lips alone split the talking between the people on screen (left person first).
function fuseLips(tr, c, tracks, frames) {
  const ppl = tracks.filter((tk) => tk.pts.length >= frames.length * 0.35);
  if (ppl.length < 2 || !tr?.words?.length) return 0;
  const ws = tr.words.filter((w) => w.t0 >= c.start - 0.5 && w.t1 <= c.end + 0.5);
  if (ws.length < 6) return 0;
  // lip score of a track around time t: spread of mouth opening + frame-to-frame movement over ±0.35 s
  const score = (tk, t) => {
    const ps = tk.pts.filter((p) => Math.abs(p.t - t) <= 0.35); if (ps.length < 2) return 0;
    const m = ps.reduce((a, p) => a + p.m, 0) / ps.length, sd = Math.sqrt(ps.reduce((a, p) => a + (p.m - m) ** 2, 0) / ps.length);
    return sd + 0.5 * ps.reduce((a, p) => a + p.act, 0) / ps.length;
  };
  const R = ws.map((w) => ppl.map((tk) => score(tk, (w.t0 + w.t1) / 2)));
  // each face's resting jitter (detector noise, head motion) is its own baseline
  const base = ppl.map((_, j) => { const v = R.map((r) => r[j]).sort((a, b) => a - b); return v[Math.floor(v.length * 0.2)]; });
  const E = R.map((r) => r.map((x, j) => Math.max(0, x - base[j])));
  // smoothing over words (Viterbi): switching person costs, lip evidence pays
  const n = ws.length, K = ppl.length, back = new Int8Array(n * K);
  const em = (i, j) => { const tot = E[i].reduce((a, b) => a + b, 0) + 1e-4; return Math.log(E[i][j] / tot + 0.02); };
  let prev = Array.from({ length: K }, (_, j) => em(0, j));
  for (let i = 1; i < n; i++) {
    const pause = ws[i].t0 - ws[i - 1].t1 > 0.25, pen = pause ? 0.6 : 1.6, cur = [];
    for (let j = 0; j < K; j++) {
      let bj = j, bv = prev[j];
      for (let q = 0; q < K; q++) if (q !== j && prev[q] - pen > bv) { bv = prev[q] - pen; bj = q; }
      cur.push(bv + em(i, j)); back[i * K + j] = bj;
    }
    prev = cur;
  }
  const lip = new Array(n); let st = prev.indexOf(Math.max(...prev));
  for (let i = n - 1; i >= 0; i--) { lip[i] = st; st = back[i * K + st]; }
  // is the lip evidence clear enough to use?
  const decisive = E.map((e) => { const s = [...e].sort((a, b) => b - a); return s[0] > 0.002 && s[0] > 2 * s[1]; });
  const dShare = decisive.filter(Boolean).length / n;
  const wins = new Array(K).fill(0); lip.forEach((j) => wins[j]++);
  const multiVoice = (tr.speakers || 1) > 1;
  if (dShare < (multiVoice ? 0.5 : 0.7) || wins.filter((x) => x >= n * (multiVoice ? 0.12 : 0.2)).length < 2) return 0;
  let changed = 0;
  if (multiVoice) {
    // map each face to the voice it most often agrees with; only overrule the voice on decisive words
    const vote = Array.from({ length: K }, () => new Map());
    ws.forEach((w, i) => { if (decisive[i]) vote[lip[i]].set(w.sp, (vote[lip[i]].get(w.sp) || 0) + 1); });
    const map = vote.map((m) => [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]);
    const agree = ws.filter((w, i) => decisive[i] && map[lip[i]] === w.sp).length / Math.max(1, ws.filter((_, i) => decisive[i]).length);
    if (new Set(map.filter((x) => x != null)).size < 2 || agree < 0.6) return 0;
    // overrule the voice only where the lips disagree for 3+ decisive words in a row (not single boundary words)
    for (let i = 0; i < n;) {
      const want = map[lip[i]];
      if (!decisive[i] || want == null || want === ws[i].sp) { i++; continue; }
      let j = i; while (j < n && decisive[j] && map[lip[j]] === want && ws[j].sp !== want) j++;
      if (j - i >= 3) for (let q = i; q < j; q++) { ws[q].sp = want; changed++; }
      i = Math.max(j, i + 1);
    }
  } else {
    // one voice model: speakers come from the faces, numbered left to right
    const order = ppl.map((tk, j) => [tk.pts.reduce((a, p) => a + p.x, 0) / tk.pts.length, j]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    ws.forEach((w, i) => { const sp = order.indexOf(lip[i]); if (w.sp !== sp) changed++; w.sp = sp; });
    tr.speakers = Math.max(tr.speakers || 1, new Set(ws.map((w) => w.sp)).size);
    tr.speakerSource = 'faces';
  }
  if (changed) {
    // keep segments in step with the corrected words
    const segs = [];
    for (const sg of tr.segments) {
      const sw = tr.words.filter((w) => w.t0 >= sg.t0 - 0.05 && w.t1 <= sg.t1 + 0.05);
      if (!sw.length) { segs.push(sg); continue; }
      let run = null;
      for (const w of sw) { if (!run || run.speaker !== (w.sp ?? 0)) { if (run) segs.push(run); run = { t0: w.t0, t1: w.t1, text: '', speaker: w.sp ?? 0 }; } run.text += (run.text ? ' ' : '') + w.w; run.t1 = w.t1; }
      if (run) segs.push(run);
    }
    tr.segments = segs;
  }
  return changed;
}

// Tracks every clip; returns Map(clipId → { path, people }). Clips without faces are left out.
export async function trackSpeakers(url, clips, { tr, D, fuse = true, signal, lanes = 2 }, onP, onLog) {
  let api;
  try { api = await faceApi(); } catch (e) { onLog?.(`Face tracking unavailable: ${e.message}`); return new Map(); }
  const total = clips.reduce((a, c) => a + (c.end - c.start + 1) * FPS, 0) || 1;
  let n = 0;
  const out = new Map();
  // two players side by side: one decodes the next frames while the detector works on the other's
  const queue = [...clips].sort((a, b) => a.start - b.start);
  const lane = async () => {
    const v = await openVideo(url);
    const cv = document.createElement('canvas'); cv.width = 640; cv.height = Math.round((640 * v.videoHeight) / v.videoWidth);
    try {
      for (let c; (c = queue.shift());) {
        const frames = await scanRange(api, v, cv, c.start - 0.5, c.end + 0.5, () => { if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError'); n++; if (n % 12 === 0) onP?.(n / total); });
        const tracks = link(frames);
        if (fuse) { const ch = fuseLips(tr, c, tracks, frames); if (ch) onLog?.(`Lip reading corrected the speaker on ${ch} word${ch > 1 ? 's' : ''} in “${c.title || 'clip'}”`); }
        const path = cameraPath(frames, tracks, tr, D);
        const med = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
        const people = tracks.filter((tk) => tk.pts.length >= frames.length * 0.35).sort((a, b) => b.pts.length - a.pts.length)
          .map((tk) => ({ x: +med(tk.pts.map((p) => p.x)).toFixed(3), y: +med(tk.pts.map((p) => p.y + p.h * 0.18)).toFixed(3), s: +med(tk.pts.map((p) => p.s)).toFixed(3) }));
        // the strongest facial reaction in the clip (90th percentile, so one odd frame doesn't count)
        const ex = frames.flatMap((fr) => fr.faces.filter((f) => f.ex).map((f) => f.ex));
        const p90 = (a) => { if (a.length < 4) return 0; const s = [...a].sort((x, y) => x - y); return +s[Math.floor(s.length * 0.9)].toFixed(3); };
        const expr = ex.length >= 4 ? { surprise: p90(ex.map((e) => e.s)), happy: p90(ex.map((e) => e.h)), anger: p90(ex.map((e) => e.a)), fear: p90(ex.map((e) => e.f)), react: p90(ex.map((e) => 1 - e.n)), n: ex.length } : null;
        if (path.length || expr) out.set(c.id, { path, people, expr });
        await idle();
      }
    } finally { closeVideo(v); }
  };
  await Promise.all(Array.from({ length: Math.min(lanes, queue.length) }, lane));
  return out;
}
