// On-device speaker recognition ("who spoke when").
// Each stretch of speech gets a voiceprint (MFCC timbre statistics + voice pitch); voiceprints are
// clustered so every turn is labelled Speaker 1, 2, 3… No audio leaves the computer.
import { idle } from './ui.js';

const SR = 16000, FL = 400, HOP = 160, NFFT = 512, NMEL = 26, NCEP = 13;

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2, tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

const mel = (f) => 2595 * Math.log10(1 + f / 700), imel = (m) => 700 * (10 ** (m / 2595) - 1);
const BANKS = (() => {
  const lo = mel(80), hi = mel(7600), pts = Array.from({ length: NMEL + 2 }, (_, i) => Math.floor(((NFFT + 1) * imel(lo + ((hi - lo) * i) / (NMEL + 1))) / SR));
  return Array.from({ length: NMEL }, (_, m) => ({ a: pts[m], b: pts[m + 1], c: pts[m + 2] }));
})();
const HAMM = Float32Array.from({ length: FL }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FL - 1)));

// Voiceprint for one stretch of 16 kHz audio, or null if there is too little voiced speech.
function voiceprint(pcm, t0, t1) {
  const s0 = Math.max(0, Math.floor(t0 * SR)), s1 = Math.min(pcm.length - FL, Math.floor(t1 * SR));
  const frames = [];
  const re = new Float32Array(NFFT), im = new Float32Array(NFFT);
  for (let o = s0; o < s1; o += HOP) {
    let e = 0; for (let i = 0; i < FL; i++) e += pcm[o + i] * pcm[o + i];
    frames.push({ o, e: e / FL });
  }
  if (frames.length < 25) return null;
  // keep the louder 60% of frames (actual speech, not breaths/pauses)
  const es = frames.map((f) => f.e).sort((a, b) => a - b), gate = es[Math.floor(es.length * 0.4)];
  const keep = frames.filter((f) => f.e >= gate && f.e > 1e-7);
  if (keep.length < 15) return null;
  const sum = new Float64Array(NCEP), sq = new Float64Array(NCEP), pitches = [];
  for (const [k, f] of keep.entries()) {
    re.fill(0); im.fill(0);
    for (let i = 0; i < FL; i++) re[i] = (pcm[f.o + i] - 0.97 * (pcm[f.o + i - 1] || 0)) * HAMM[i];
    fft(re, im);
    const logm = new Float32Array(NMEL);
    for (let m = 0; m < NMEL; m++) {
      const { a, b, c } = BANKS[m]; let s = 0;
      for (let j = a; j < c; j++) { const w = j < b ? (j - a) / Math.max(1, b - a) : (c - j) / Math.max(1, c - b); s += w * (re[j] * re[j] + im[j] * im[j]); }
      logm[m] = Math.log(s + 1e-10);
    }
    for (let n = 1; n < NCEP; n++) {
      let s = 0; for (let m = 0; m < NMEL; m++) s += logm[m] * Math.cos((Math.PI * n * (m + 0.5)) / NMEL);
      sum[n] += s; sq[n] += s * s;
    }
    // pitch on every 3rd kept frame (autocorrelation, 70–400 Hz)
    if (k % 3 === 0) {
      let e0 = 0, best = 0, bl = 0;
      for (let i = 0; i < FL; i++) e0 += pcm[f.o + i] ** 2;
      for (let lag = 40; lag <= 228; lag += 1) {
        let r = 0; for (let i = 0; i + lag < FL; i += 2) r += pcm[f.o + i] * pcm[f.o + i + lag];
        r = (2 * r) / (e0 * (FL - lag) / FL + 1e-9);
        if (r > best) { best = r; bl = lag; }
      }
      if (best > 0.5) pitches.push(SR / bl);
    }
  }
  const n = keep.length, v = [];
  for (let c = 1; c < NCEP; c++) { const m = sum[c] / n; v.push(m, Math.sqrt(Math.max(0, sq[c] / n - m * m))); }
  pitches.sort((a, b) => a - b);
  const f0 = pitches.length >= 4 ? Math.log2(pitches[Math.floor(pitches.length / 2)]) : null;
  return { v, f0, w: n };
}

// Agglomerative (average-linkage) clustering with automatic speaker count via silhouette.
function cluster(X, maxK = 6) {
  const n = X.length;
  if (n < 3) return { labels: X.map(() => 0), k: 1, quality: 0 };
  const d = (a, b) => { let s = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; } return 1 - s / Math.sqrt(na * nb + 1e-12); };
  const D = Array.from({ length: n }, () => new Float32Array(n));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) D[i][j] = D[j][i] = d(X[i], X[j]);
  let clusters = X.map((_, i) => [i]);
  const cut = {};
  const link = (A, B) => { let s = 0; for (const a of A) for (const b of B) s += D[a][b]; return s / (A.length * B.length); };
  while (clusters.length > 1) {
    if (clusters.length <= maxK) cut[clusters.length] = clusters.map((c) => [...c]);
    let bi = 0, bj = 1, bd = Infinity;
    for (let i = 0; i < clusters.length; i++) for (let j = i + 1; j < clusters.length; j++) { const v = link(clusters[i], clusters[j]); if (v < bd) { bd = v; bi = i; bj = j; } }
    clusters[bi] = clusters[bi].concat(clusters[bj]); clusters.splice(bj, 1);
  }
  let best = { k: 1, s: 0, groups: [X.map((_, i) => i)] };
  for (let k = 2; k <= maxK; k++) {
    const groups = cut[k]; if (!groups) continue;
    // every speaker must account for a real share of the talking (no clusters of stray pieces)
    if (groups.some((g) => g.length < Math.max(2, Math.ceil(n * 0.1)))) continue;
    const lab = new Int32Array(n); groups.forEach((g, gi) => g.forEach((i) => (lab[i] = gi)));
    let S = 0;
    for (let i = 0; i < n; i++) {
      const own = groups[lab[i]]; if (own.length < 2) continue;
      let a = 0; for (const j of own) if (j !== i) a += D[i][j]; a /= own.length - 1;
      let b = Infinity; groups.forEach((g, gi) => { if (gi === lab[i]) return; let s = 0; for (const j of g) s += D[i][j]; b = Math.min(b, s / g.length); });
      S += (b - a) / Math.max(a, b);
    }
    S /= n;
    // prefer fewer speakers unless clearly better
    if (S > best.s + (k > 2 ? 0.08 : 0)) best = { k, s: S, groups };
  }
  if (best.s < 0.2) best = { k: 1, s: best.s, groups: [X.map((_, i) => i)] };
  const labels = new Array(n).fill(0);
  // number speakers by first appearance
  const order = best.groups.map((g) => Math.min(...g)).map((m, gi) => [m, gi]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  best.groups.forEach((g, gi) => g.forEach((i) => (labels[i] = order.indexOf(gi))));
  return { labels, k: best.k, quality: best.s };
}

// Per-frame features (10 ms hop) over the speech regions only: 12 MFCCs, energy and voice pitch.
async function frameFeatures(pcm, regions, onP) {
  const T = Math.floor((pcm.length - FL) / HOP) + 1;
  const mf = new Float32Array(Math.max(0, T) * 12), e = new Float32Array(Math.max(0, T)), f0 = new Float32Array(Math.max(0, T)), on = new Uint8Array(Math.max(0, T));
  const re = new Float32Array(NFFT), im = new Float32Array(NFFT), logm = new Float32Array(NMEL);
  const total = regions.reduce((a, r) => a + r[1] - r[0], 0) || 1; let done = 0;
  for (const [t0, t1] of regions) {
    const a = Math.max(0, Math.floor((t0 * SR) / HOP)), b = Math.min(T, Math.ceil((t1 * SR) / HOP));
    for (let k = a; k < b; k++) {
      const o = k * HOP; let en = 0;
      for (let i = 0; i < FL; i++) en += pcm[o + i] * pcm[o + i];
      e[k] = en / FL; on[k] = 1;
      re.fill(0); im.fill(0);
      for (let i = 0; i < FL; i++) re[i] = (pcm[o + i] - 0.97 * (pcm[o + i - 1] || 0)) * HAMM[i];
      fft(re, im);
      for (let m = 0; m < NMEL; m++) {
        const { a: ba, b: bb, c: bc } = BANKS[m]; let sm = 0;
        for (let j = ba; j < bc; j++) { const w = j < bb ? (j - ba) / Math.max(1, bb - ba) : (bc - j) / Math.max(1, bc - bb); sm += w * (re[j] * re[j] + im[j] * im[j]); }
        logm[m] = Math.log(sm + 1e-10);
      }
      for (let n = 1; n < NCEP; n++) { let sm = 0; for (let m = 0; m < NMEL; m++) sm += logm[m] * Math.cos((Math.PI * n * (m + 0.5)) / NMEL); mf[k * 12 + n - 1] = sm; }
      // pitch on every 2nd frame (autocorrelation, 70–400 Hz), copied to the next
      if (k % 2 === 0 && e[k] > 1e-6) {
        let best = 0, bl = 0;
        for (let lag = 40; lag <= 228; lag++) {
          let r = 0; for (let i = 0; i + lag < FL; i += 2) r += pcm[o + i] * pcm[o + i + lag];
          r = (2 * r) / (en * (FL - lag) / FL + 1e-9);
          if (r > best) { best = r; bl = lag; }
        }
        if (best > 0.55) f0[k] = Math.log2(SR / bl);
      } else if (k % 2) f0[k] = f0[k - 1];
    }
    done += t1 - t0; onP?.(done / total); await idle();
  }
  return { T, mf, e, f0, on };
}

// Voiceprint of frames [a, b): mean + spread of MFCCs over the louder frames, median pitch.
function windowPrint(F, a, b, gate) {
  const sum = new Float64Array(12), sq = new Float64Array(12), ps = []; let n = 0;
  for (let k = a; k < b; k++) {
    if (!F.on[k] || F.e[k] < gate) continue;
    for (let j = 0; j < 12; j++) { const x = F.mf[k * 12 + j]; sum[j] += x; sq[j] += x * x; }
    if (F.f0[k]) ps.push(F.f0[k]); n++;
  }
  if (n < 15) return null;
  const v = []; for (let j = 0; j < 12; j++) { const m = sum[j] / n; v.push(m, Math.sqrt(Math.max(0, sq[j] / n - m * m))); }
  ps.sort((x, y) => x - y);
  return { v, f0: ps.length >= 4 ? ps[Math.floor(ps.length / 2)] : null, w: n };
}

// Who spoke when. 1) speech is cut into overlapping 1 s windows, each gets a voiceprint;
// 2) voiceprints are clustered (speaker count chosen automatically); 3) every 10 ms frame is
// re-labelled against per-speaker voice models with a smoothing pass, so turn changes land on the
// exact frame — even mid-sentence or with no pause; 4) each word takes its frames' majority speaker.
const GAIN_MIN = 0;
export async function diarize(tr, pcm16k, onP) {
  if (!tr?.words?.length || !pcm16k) return tr;
  const words = tr.words;
  // speech regions from the word timings (merged across short gaps)
  const regions = [];
  for (const w of words) {
    const a = Math.max(0, w.t0 - 0.08), b = w.t1 + 0.08, last = regions.at(-1);
    if (last && a - last[1] < 0.3) last[1] = Math.max(last[1], b); else regions.push([a, b]);
  }
  const F = await frameFeatures(pcm16k, regions, (p) => onP?.(p * 0.55));
  const es = []; for (let k = 0; k < F.T; k += 3) if (F.on[k]) es.push(F.e[k]);
  es.sort((a, b) => a - b);
  const gate = Math.max(1e-7, es[Math.floor(es.length * 0.35)] || 0);
  // 1 s windows, 0.5 s hop
  const WIN = 100, STEP = 50, wins = [];
  for (const [t0, t1] of regions) {
    const a = Math.floor((t0 * SR) / HOP), b = Math.min(F.T, Math.ceil((t1 * SR) / HOP));
    if (b - a < 30) continue;
    if (b - a <= WIN * 1.3) { const vp = windowPrint(F, a, b, gate); if (vp) wins.push({ a, b, vp }); continue; }
    for (let s = a; s < b - 30; s += STEP) { const vp = windowPrint(F, s, Math.min(b, s + WIN), gate); if (vp) wins.push({ a: s, b: Math.min(b, s + WIN), vp }); }
  }
  onP?.(0.6);
  const one = () => { tr.speakers = 1; words.forEach((w) => (w.sp = 0)); tr.segments.forEach((s) => (s.speaker = 0)); return tr; };
  if (wins.length < 4) return one();
  const MAXN = 500;
  const sample = wins.length > MAXN ? wins.filter((_, i) => i % Math.ceil(wins.length / MAXN) === 0) : wins;
  const dim = 25;
  const f0s = wins.map((p) => p.vp.f0).filter((x) => x != null).sort((a, b) => a - b), f0m = f0s.length ? f0s[Math.floor(f0s.length / 2)] : 7;
  const raw = (p) => [...p.vp.v, p.vp.f0 ?? f0m];
  const mu = new Float64Array(dim), sd = new Float64Array(dim);
  for (const p of wins) raw(p).forEach((x, i) => (mu[i] += x / wins.length));
  for (const p of wins) raw(p).forEach((x, i) => (sd[i] += (x - mu[i]) ** 2 / wins.length));
  const feat = (p) => raw(p).map((x, i) => ((x - mu[i]) / (Math.sqrt(sd[i]) + 1e-6)) * (i === dim - 1 ? 3 : 1));
  const X = sample.map(feat);
  let { labels, k, quality } = cluster(X);
  // guard against splitting one voice: clusters must differ clearly in pitch or in timbre
  if (k > 1) {
    const groups = Array.from({ length: k }, (_, g) => sample.filter((_, i) => labels[i] === g));
    const gf0 = groups.map((g) => { const v = g.map((p) => p.vp.f0).filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; });
    const ms = groups.map((g) => { const m = new Float64Array(dim - 1); g.forEach((p) => feat(p).slice(0, dim - 1).forEach((x, j) => (m[j] += x / g.length))); return m; });
    let within = 0, wn = 0; groups.forEach((g, gi) => g.forEach((p) => { const f = feat(p); let d = 0; for (let j = 0; j < dim - 1; j++) d += (f[j] - ms[gi][j]) ** 2; within += Math.sqrt(d); wn++; }));
    within /= wn || 1;
    let minPitch = Infinity, minTimbre = Infinity;
    for (let a = 0; a < k; a++) for (let b = a + 1; b < k; b++) {
      minPitch = gf0[a] != null && gf0[b] != null ? Math.min(minPitch, Math.abs(gf0[a] - gf0[b]) * 12) : 0;
      let d = 0; for (let j = 0; j < dim - 1; j++) d += (ms[a][j] - ms[b][j]) ** 2; minTimbre = Math.min(minTimbre, Math.sqrt(d) / (within || 1));
    }
    tr.diarStats = { k, quality: +quality.toFixed(3), pitchSemis: +minPitch.toFixed(2), timbre: +minTimbre.toFixed(2) };
    const distinct = minTimbre >= 1.5 || (minPitch >= 2.5 && minTimbre >= 0.9) || (quality >= 0.5 && minPitch >= 1.5);
    tr.diarStats.distinct = distinct;
  }
  if (k === 1) return one();
  // window labels → frame labels (first guess)
  const cents = Array.from({ length: k }, () => new Float64Array(dim)), cnt = new Array(k).fill(0);
  X.forEach((x, i) => { cnt[labels[i]]++; x.forEach((v, j) => (cents[labels[i]][j] += v)); });
  cents.forEach((c, ci) => c.forEach((_, j) => (c[j] /= cnt[ci] || 1)));
  const nearest = (x) => { let bi = 0, bd = Infinity; cents.forEach((c, ci) => { let s = 0; for (let j = 0; j < dim; j++) s += (x[j] - c[j]) ** 2; if (s < bd) { bd = s; bi = ci; } }); return bi; };
  const sIdx = new Map(sample.map((p, i) => [p, labels[i]]));
  for (const p of wins) p.sp = sIdx.has(p) ? sIdx.get(p) : nearest(feat(p));
  let lab = new Int8Array(F.T).fill(-1);
  { const votes = new Float32Array(F.T * k); for (const p of wins) for (let f = p.a; f < p.b; f++) votes[f * k + p.sp] += 1; for (let f = 0; f < F.T; f++) { if (!F.on[f]) continue; let bi = -1, bv = 0; for (let c = 0; c < k; c++) if (votes[f * k + c] > bv) { bv = votes[f * k + c]; bi = c; } lab[f] = bi; } }
  onP?.(0.7);
  // re-segmentation: per-speaker diagonal Gaussian voice models + Viterbi over frames
  const voiced = (f) => F.on[f] && F.e[f] >= gate;
  for (let it = 0; it < 3; it++) {
    const M = Array.from({ length: k }, () => ({ s: new Float64Array(13), q: new Float64Array(13), n: 0, pn: 0 }));
    for (let f = 0; f < F.T; f++) {
      if (lab[f] < 0 || !voiced(f)) continue; const m = M[lab[f]]; m.n++;
      for (let j = 0; j < 12; j++) { const x = F.mf[f * 12 + j]; m.s[j] += x; m.q[j] += x * x; }
      if (F.f0[f]) { m.s[12] += F.f0[f]; m.q[12] += F.f0[f] ** 2; m.pn++; }
    }
    if (M.some((m) => m.n < 50)) break;
    const G = M.map((m) => {
      const mean = new Float64Array(13), iv = new Float64Array(13); let c = 0;
      for (let j = 0; j < 13; j++) { const n = j < 12 ? m.n : Math.max(1, m.pn); mean[j] = m.s[j] / n; const v = Math.max(j < 12 ? 0.05 : 0.002, m.q[j] / n - mean[j] ** 2); iv[j] = 1 / v; if (j < 12) c += Math.log(v); }
      return { mean, iv, c, pc: Math.log(1 / iv[12]) };
    });
    const ll = (f, g) => {
      const G1 = G[g]; let s = G1.c;
      for (let j = 0; j < 12; j++) { const d = F.mf[f * 12 + j] - G1.mean[j]; s += d * d * G1.iv[j]; }
      let out = -0.5 * s;
      if (F.f0[f]) { const d = F.f0[f] - G1.mean[12]; out += -0.5 * 3 * (d * d * G1.iv[12] + G1.pc); }
      return out;
    };
    // Viterbi on loud frames; switching costs less after a pause
    const idx = []; for (let f = 0; f < F.T; f++) if (voiced(f)) idx.push(f);
    if (!idx.length) break;
    const PEN = 60, n = idx.length;
    const back = new Int8Array(n * k); let prev = new Float64Array(k), cur = new Float64Array(k);
    for (let c = 0; c < k; c++) prev[c] = ll(idx[0], c);
    for (let i = 1; i < n; i++) {
      const gap = idx[i] - idx[i - 1], pen = gap > 25 ? PEN * 0.35 : PEN;
      let bp = 0; for (let c = 1; c < k; c++) if (prev[c] > prev[bp]) bp = c;
      for (let c = 0; c < k; c++) {
        const stay = prev[c], sw = prev[bp] - pen;
        if (stay >= sw || bp === c) { cur[c] = stay; back[i * k + c] = c; } else { cur[c] = sw; back[i * k + c] = bp; }
        cur[c] += ll(idx[i], c);
      }
      [prev, cur] = [cur, prev];
    }
    let st = 0; for (let c = 1; c < k; c++) if (prev[c] > prev[st]) st = c;
    const nl = new Int8Array(F.T).fill(-1);
    for (let i = n - 1; i >= 0; i--) { nl[idx[i]] = st; st = back[i * k + st]; }
    // quiet frames take the label of the nearest loud frame
    let last = -1; for (let f = 0; f < F.T; f++) { if (nl[f] >= 0) last = nl[f]; else if (F.on[f] && last >= 0) nl[f] = last; }
    let changed = 0; for (let f = 0; f < F.T; f++) if (nl[f] !== lab[f]) changed++;
    lab = nl; await idle();
    if (changed < 20) break;
  }
  onP?.(0.95);
  // second opinion on the speaker count: how much better the frames fit as k voices than as one
  // (per-frame log-variance gain over MFCCs + pitch, and how long the turns are)
  {
    const all = { s: new Float64Array(13), q: new Float64Array(13), n: 0, pn: 0 }, per = Array.from({ length: k }, () => ({ s: new Float64Array(13), q: new Float64Array(13), n: 0, pn: 0 }));
    for (let f = 0; f < F.T; f++) {
      if (lab[f] < 0 || !voiced(f)) continue;
      for (const m of [all, per[lab[f]]]) { m.n++; for (let j = 0; j < 12; j++) { const x = F.mf[f * 12 + j]; m.s[j] += x; m.q[j] += x * x; } if (F.f0[f]) { m.s[12] += F.f0[f]; m.q[12] += F.f0[f] ** 2; m.pn++; } }
    }
    const lv = (m, j) => { const n = j < 12 ? m.n : Math.max(1, m.pn), mu2 = m.s[j] / n; return Math.log(Math.max(1e-4, m.q[j] / n - mu2 * mu2)); };
    let gain = 0; for (let j = 0; j < 13; j++) { let w = 0; per.forEach((m) => (w += (m.n / (all.n || 1)) * lv(m, j))); gain += (lv(all, j) - w) * (j === 12 ? 2 : 1); }
    gain *= 0.5;
    let runs = 0, frames = 0, prevL = -1; for (let f = 0; f < F.T; f++) { if (lab[f] < 0) continue; frames++; if (lab[f] !== prevL) runs++; prevL = lab[f]; }
    const avgTurn = frames / Math.max(1, runs) / 100;
    Object.assign(tr.diarStats, { gain: +gain.toFixed(3), avgTurn: +avgTurn.toFixed(2) });
    // similar voices: keep the split only if turns are long and change where people actually hand over
    // (a pause, end of a sentence or caption line) — a single voice split in two changes mid-sentence
    let changes = 0, atBreak = 0;
    const segOf = (w) => tr.segments.findIndex((sg) => w.t0 >= sg.t0 - 0.05 && w.t1 <= sg.t1 + 0.05);
    const wl = words.map((w) => { const a = Math.max(0, Math.floor((w.t0 * SR) / HOP)), b = Math.min(F.T, Math.ceil((w.t1 * SR) / HOP)); const c = new Array(k).fill(0); for (let f = a; f < b; f++) if (lab[f] >= 0) c[lab[f]]++; return c.indexOf(Math.max(...c)); });
    for (let i = 1; i < words.length; i++) {
      if (wl[i] === wl[i - 1]) continue; changes++;
      if (words[i].t0 - words[i - 1].t1 > 0.2 || /[.?!,…]$/.test(words[i - 1].w) || segOf(words[i]) !== segOf(words[i - 1])) atBreak++;
    }
    const brk = changes ? atBreak / changes : 1;
    Object.assign(tr.diarStats, { atBreak: +brk.toFixed(2) });
    if (!tr.diarStats.distinct && !(avgTurn >= 2 && brk >= 0.75 && gain >= GAIN_MIN)) return one();
  }
  // speakers that ended up with almost no speech are merged away
  const share = new Array(k).fill(0); for (let f = 0; f < F.T; f++) if (lab[f] >= 0) share[lab[f]]++;
  const tot = share.reduce((a, b) => a + b, 0) || 1;
  // words: majority speaker of their frames
  for (const w of words) {
    const a = Math.max(0, Math.floor((w.t0 * SR) / HOP)), b = Math.min(F.T, Math.ceil((w.t1 * SR) / HOP));
    const c = new Array(k).fill(0); for (let f = a; f < b; f++) if (lab[f] >= 0) c[lab[f]]++;
    let bi = -1, bv = 0; c.forEach((v, i) => { if (v > bv) { bv = v; bi = i; } });
    if (bi < 0) { for (let d = 1; d < 300 && bi < 0; d++) { if (lab[a - d] >= 0) bi = lab[a - d]; else if (lab[b + d] >= 0) bi = lab[b + d]; } }
    w.sp = bi < 0 ? 0 : bi;
  }
  // renumber: by first appearance, dropping speakers under 3% of the talking
  const keep = share.map((v) => v / tot >= 0.03);
  if (keep.filter(Boolean).length < 2) return one();
  const order = []; for (const w of words) if (keep[w.sp] && !order.includes(w.sp)) order.push(w.sp);
  words.forEach((w, i) => { if (!keep[w.sp]) w.sp = words[i - 1]?.sp ?? order[0]; });
  words.forEach((w) => (w.sp = order.indexOf(w.sp)));
  // rebuild segments so none spans two speakers
  const segs = [];
  for (const s of tr.segments) {
    const ws = words.filter((w) => w.t0 >= s.t0 - 0.05 && w.t1 <= s.t1 + 0.05);
    if (!ws.length) { segs.push({ ...s, speaker: s.speaker ?? 0 }); continue; }
    let run = null;
    for (const w of ws) {
      if (!run || run.speaker !== w.sp) { if (run) segs.push(run); run = { t0: w.t0, t1: w.t1, text: '', speaker: w.sp }; }
      run.text += (run.text ? ' ' : '') + w.w; run.t1 = w.t1;
    }
    if (run) segs.push(run);
  }
  tr.segments = segs;
  tr.speakers = order.length;
  return tr;
}

export const SPEAKER_COLORS = ['#FFFFFF', '#FFE14D', '#7DF9FF', '#FF8AC8', '#8CFF8A', '#FFB067'];
