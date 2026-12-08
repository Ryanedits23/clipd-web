/* global AudioEncoder, AudioData */
// Real media analysis: audio features, laughter likelihood, silence, scene cuts,
// motion/face tracking, optional transcription and optional LLM humour understanding.
import { netFetch } from './store.js';
import { idle, clamp, fmtTime } from './ui.js';
import { openVideo, closeVideo, seek, sampleFrames } from './frames.js';
export { diarize } from './speakers.js';
import { activePerf, weightsWith, perfBoost, perfReason } from './learn.js';
// what your channel's views taught clipd (learn.js), set for the analysis that's running; null = off or not enough posts
let PERF = null;

export const FR = 20; // audio feature frames per second

/* ---------------- Audio ---------------- */
export async function decodeAudio(blob, onP) {
  onP?.(0.02, 'Reading media');
  const buf = await blob.arrayBuffer();
  onP?.(0.25, 'Decoding audio');
  const ctx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 1, 44100);
  const audio = await ctx.decodeAudioData(buf);
  return audio;
}

export function monoOf(audio) {
  const n = audio.length, out = new Float32Array(n), ch = audio.numberOfChannels;
  for (let c = 0; c < ch; c++) { const d = audio.getChannelData(c); for (let i = 0; i < n; i++) out[i] += d[i] / ch; }
  return out;
}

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

// Per-frame loudness, zero-crossings, spectral centroid/flatness/flux and voice pitch.
export async function audioFeatures(mono, sr, onP) {
  const hop = Math.round(sr / FR), n = Math.floor(mono.length / hop);
  const rms = new Float32Array(n), zcr = new Float32Array(n), cent = new Float32Array(n), flat = new Float32Array(n), flux = new Float32Array(n), pitch = new Float32Array(n);
  const N = sr >= 32000 ? 512 : 256, re = new Float32Array(N), im = new Float32Array(N), win = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
  const prev = new Float32Array(N / 2), kMax = Math.min(N / 2 - 1, Math.floor(8000 / (sr / N)));
  const dec = Math.max(1, Math.round(sr / 8000)), sr8 = sr / dec, PW = Math.min(384, Math.floor(hop / dec)), pb = new Float32Array(PW);
  const lagMin = Math.floor(sr8 / 420), lagMax = Math.min(PW - 40, Math.ceil(sr8 / 70));
  for (let f = 0; f < n; f++) {
    let s = 0, z = 0; const o = f * hop;
    for (let i = 0; i < hop; i++) { const v = mono[o + i]; s += v * v; if (i && (v >= 0) !== (mono[o + i - 1] >= 0)) z++; }
    rms[f] = 20 * Math.log10(Math.sqrt(s / hop) + 1e-6);
    zcr[f] = z / hop;
    const c = o + (hop >> 1) - N / 2;
    for (let i = 0; i < N; i++) { re[i] = (mono[c + i] || 0) * win[i]; im[i] = 0; }
    fft(re, im);
    let sum = 0, wsum = 0, lsum = 0, fl = 0;
    for (let k = 1; k <= kMax; k++) {
      const m = Math.hypot(re[k], im[k]); sum += m; wsum += m * k; lsum += Math.log(m + 1e-9);
      const d = m - prev[k]; if (d > 0) fl += d; prev[k] = m;
    }
    cent[f] = sum > 1e-6 ? (wsum / sum) * (sr / N) : 0;
    flat[f] = sum > 1e-6 ? Math.exp(lsum / kMax) / (sum / kMax) : 0;
    flux[f] = sum > 1e-6 ? fl / sum : 0;
    // voice pitch: normalised autocorrelation on an ~8 kHz copy
    if (rms[f] > -45 && PW > 120) {
      let mu = 0;
      for (let i = 0; i < PW; i++) { let a2 = 0; for (let j = 0; j < dec; j++) a2 += mono[o + i * dec + j] || 0; pb[i] = a2 / dec; mu += pb[i]; }
      mu /= PW; let e0 = 0; for (let i = 0; i < PW; i++) { pb[i] -= mu; e0 += pb[i] * pb[i]; }
      let best = 0, bl = 0;
      if (e0 > 1e-7) for (let lag = lagMin; lag <= lagMax; lag++) {
        let r = 0; for (let i = 0; i + lag < PW; i++) r += pb[i] * pb[i + lag];
        r = (r / e0) * (PW / (PW - lag));
        if (r > best) { best = r; bl = lag; }
      }
      if (best > 0.55 && bl) pitch[f] = sr8 / bl;
    }
    if (f % 4000 === 0) { onP?.(f / n); await idle(); }
  }
  return { rms, zcr, cent, flat, flux, pitch, n, rate: FR };
}

// Fallback when the file is too large to decode in memory: sample loudness via a playing element at 4x.
export async function audioFeaturesRealtime(url, duration, onP) {
  const v = document.createElement('video');
  v.src = url; v.muted = false; v.volume = 1; v.playbackRate = 4; v.crossOrigin = 'anonymous';
  const ctx = new AudioContext(); const src = ctx.createMediaElementSource(v);
  const an = ctx.createAnalyser(); an.fftSize = 2048; src.connect(an); // not connected to destination: silent
  const n = Math.floor(duration * FR), rms = new Float32Array(n).fill(-90), zcr = new Float32Array(n);
  const tmp = new Float32Array(an.fftSize);
  await v.play();
  await new Promise((res) => {
    const tick = () => {
      an.getFloatTimeDomainData(tmp);
      let s = 0, z = 0; for (let i = 0; i < tmp.length; i++) { s += tmp[i] * tmp[i]; if (i && (tmp[i] >= 0) !== (tmp[i - 1] >= 0)) z++; }
      const f = Math.floor(v.currentTime * FR);
      if (f < n) { rms[f] = 20 * Math.log10(Math.sqrt(s / tmp.length) + 1e-6); zcr[f] = z / tmp.length; }
      onP?.(v.currentTime / duration);
      if (v.ended || v.currentTime >= duration - 0.05) return res();
      requestAnimationFrame(tick);
    };
    v.onended = res; tick();
  });
  ctx.close();
  // fill gaps by carrying forward
  for (let i = 1; i < n; i++) if (rms[i] === -90) { rms[i] = rms[i - 1]; zcr[i] = zcr[i - 1]; }
  return { rms, zcr, n, rate: FR };
}

function percentile(arr, p) {
  const s = Float32Array.from(arr).sort(); return s[Math.floor(clamp(p, 0, 1) * (s.length - 1))] ?? 0;
}

export function deriveAudio(af) {
  const { rms, zcr, n } = af;
  const floor = percentile(rms, 0.1), loudRef = percentile(rms, 0.9);
  // robust to digital silence: never more than 30 dB below the loud reference
  const thr = Math.max(floor + Math.max(6, (loudRef - floor) * 0.25), loudRef - 30);
  const active = new Uint8Array(n);
  for (let i = 0; i < n; i++) active[i] = rms[i] > thr ? 1 : 0;
  // silences >= 0.5s
  const silences = [];
  for (let i = 0, s = -1; i <= n; i++) {
    if (i < n && !active[i]) { if (s < 0) s = i; }
    else if (s >= 0) { if (i - s >= FR * 0.5) silences.push([s / FR, i / FR]); s = -1; }
  }
  // laughter likelihood: syllabic periodicity (3-7 Hz) of the energy envelope + breathiness + level
  const laugh = new Float32Array(n), W = FR; // 1s window
  const lin = Float32Array.from(rms, (d) => Math.pow(10, d / 20));
  const zMed = percentile(zcr, 0.5) || 0.05;
  for (let i = 0; i + W < n; i += 2) {
    let m = 0; for (let k = 0; k < W; k++) m += lin[i + k]; m /= W;
    let v0 = 0; for (let k = 0; k < W; k++) { const d = lin[i + k] - m; v0 += d * d; }
    if (v0 < 1e-9) continue;
    let best = 0;
    for (let lag = 3; lag <= 6; lag++) {
      let c = 0; for (let k = 0; k + lag < W; k++) c += (lin[i + k] - m) * (lin[i + k + lag] - m);
      best = Math.max(best, c / v0);
    }
    let zm = 0; for (let k = 0; k < W; k++) zm += zcr[i + k]; zm /= W;
    const level = clamp((20 * Math.log10(m + 1e-6) - thr) / 18, 0, 1);
    // laughter is aspirated/breathy: require clearly higher zero-crossing rate than typical speech
    const breath = clamp((zm / zMed - 1.25) / 1.5, 0, 1);
    const val = clamp(best * 1.4, 0, 1) * level * breath;
    laugh[i + W / 2] = val; laugh[i + W / 2 + 1] = val;
  }
  // crowd noise (applause / cheering): sustained, loud, noise-like broadband sound
  const crowd = new Float32Array(n), excite = new Float32Array(n), punch = new Float32Array(n), syl = new Uint8Array(n);
  if (af.flat) {
    const actFlat = []; for (let i = 0; i < n; i += 3) if (active[i]) actFlat.push(af.flat[i]);
    const fMed = percentile(actFlat.length ? actFlat : af.flat, 0.5) || 0.05;
    for (let i = 0; i + W < n; i += 2) {
      let fm = 0, lm = 0; for (let k = 0; k < W; k++) { fm += af.flat[i + k]; lm += rms[i + k]; } fm /= W; lm /= W;
      const v = clamp((fm / fMed - 1.7) / 2, 0, 1) * clamp((lm - thr) / 14, 0, 1) * (1 - 0.6 * laugh[i + W / 2]);
      crowd[i + W / 2] = v; crowd[i + W / 2 + 1] = v;
    }
  }
  // vocal excitement: raised pitch, pitch movement and loudness vs this speaker's norm
  const voiced = []; if (af.pitch) for (let i = 0; i < n; i++) if (af.pitch[i] > 0) voiced.push(af.pitch[i]);
  const pMed = voiced.length > 50 ? percentile(voiced, 0.5) : 0;
  const actL = []; for (let i = 0; i < n; i += 2) if (active[i]) actL.push(rms[i]);
  const lMed = actL.length ? percentile(actL, 0.5) : thr;
  for (let i = 0; i < n; i += 2) {
    let ls = 0, lc = 0, ps = 0, ps2 = 0, pc = 0, pe = 0, pv = 0;
    for (let k = Math.max(0, i - FR); k < Math.min(n, i + FR); k++) {
      if (active[k]) { ls += rms[k]; lc++; }
      const f0 = af.pitch ? af.pitch[k] : 0;
      if (f0 > 0 && pMed) { const st = 12 * Math.log2(f0 / pMed); ps += st; ps2 += st * st; pc++; }
    }
    const loudZ = lc ? clamp((ls / lc - lMed) / 9, 0, 1) : 0;
    if (pc > 6) { const m = ps / pc; pe = clamp((m - 1) / 4, 0, 1); pv = clamp((Math.sqrt(Math.max(0, ps2 / pc - m * m)) - 2) / 4, 0, 1); }
    const v = pMed ? 0.4 * loudZ + 0.35 * pe + 0.25 * pv : loudZ;
    excite[i] = v; if (i + 1 < n) excite[i + 1] = v;
  }
  // dramatic / comic timing: a loud onset right after a pause
  for (const [, e] of silences) {
    const i = Math.floor(e * FR); if (i >= n) continue;
    let after = -120; for (let k = i; k < Math.min(n, i + FR); k++) after = Math.max(after, rms[k]);
    let before = 0, bc = 0; for (let k = Math.max(0, i - FR * 6); k < i - FR; k++) { before += rms[k]; bc++; }
    before = bc ? before / bc : thr;
    const v = clamp((after - Math.max(before, thr)) / 10 + 0.3, 0, 1);
    for (let k = i; k < Math.min(n, i + FR); k++) punch[k] = Math.max(punch[k], v);
  }
  // syllable nuclei (speech rate): prominent loudness peaks in active speech
  for (let i = 2; i < n - 2; i++) if (active[i] && rms[i] > rms[i - 1] && rms[i] >= rms[i + 1] && rms[i] - Math.min(rms[i - 2], rms[i + 2]) > 3) syl[i] = 1;
  return { floor, thr, active, silences, laugh, crowd, excite, punch, syl, pitchMed: pMed };
}

/* ---------------- Visual ---------------- */
// Playback tops out at 16x, so the video is read in several slices at once, each by its own player.
export async function visualScan(url, duration, onP, signal, { lanes = 4 } = {}) {
  const step = Math.max(0.5, duration / 900);
  const fd = 'FaceDetector' in window ? new window.FaceDetector({ fastMode: true, maxDetectedFaces: 4 }) : null;
  const n = Math.max(1, Math.min(lanes, Math.floor(duration / 45)));
  const got = new Array(n).fill(0);
  let vw = 0, vh = 0;
  const part = async (k) => {
    const s0 = 0.05 + (duration * k) / n, s1 = k === n - 1 ? duration : 0.05 + (duration * (k + 1)) / n;
    const v = await openVideo(url);
    vw = v.videoWidth; vh = v.videoHeight;
    const W = 96, H = 54, c = new OffscreenCanvas(W, H), x = c.getContext('2d', { willReadFrequently: true });
    const fc = new OffscreenCanvas(320, 180), fx = fc.getContext('2d');
    const samples = []; let prev = null;
    try {
      // each slice starts one step early so its first kept frame is compared with the one before it
      await sampleFrames(v, k ? s0 - step : s0, s1, step, (t) => {
        if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
        x.drawImage(v, 0, 0, W, H);
        if (fd) fx.drawImage(v, 0, 0, 320, 180);
        const d = x.getImageData(0, 0, W, H).data;
        const lum = new Float32Array(W * H);
        for (let i = 0; i < W * H; i++) lum[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
        let diff = 0, mx = 0, my = 0, mw = 0;
        if (prev) for (let i = 0; i < lum.length; i++) {
          const dd = Math.abs(lum[i] - prev[i]); diff += dd;
          if (dd > 18) { mx += (i % W) * dd; my += Math.floor(i / W) * dd; mw += dd; }
        }
        diff = prev ? diff / lum.length / 255 : 0;
        prev = lum;
        if (k && t < s0 - step * 0.3) return;
        const smp = { t, diff, motion: mw / (W * H * 255), cx: mw ? mx / mw / W : 0.5, cy: mw ? my / mw / H : 0.5, faces: [] };
        samples.push(smp);
        got[k] = (t - s0) / (s1 - s0); onP?.(Math.min(1, got.reduce((a2, b2) => a2 + b2, 0) / n));
        if (fd) return fd.detect(fc).then((fs) => { smp.faces = fs.map((f) => ({ x: (f.boundingBox.x + f.boundingBox.width / 2) / 320, y: (f.boundingBox.y + f.boundingBox.height / 2) / 180, s: f.boundingBox.width / 320 })); }, () => { /* detector unavailable for this frame */ });
      });
    } finally { closeVideo(v); }
    return samples;
  };
  const samples = (await Promise.all(Array.from({ length: n }, (_, k) => part(k)))).flat().sort((a, b) => a.t - b.t);
  const diffs = samples.map((s) => s.diff), mean = diffs.reduce((a, b) => a + b, 0) / (diffs.length || 1);
  const sd = Math.sqrt(diffs.reduce((a, b) => a + (b - mean) ** 2, 0) / (diffs.length || 1));
  const cuts = samples.filter((s) => s.diff > Math.max(0.12, mean + 2.5 * sd)).map((s) => s.t);
  return { samples, cuts, step, faceDetection: !!fd, width: vw, height: vh };
}

// One thumbnail, or several (pass an array of times) from a single opened video.
export async function grabThumb(url, t, w = 480) {
  const v = await openVideo(url);
  try {
    const h = Math.round(w * (v.videoHeight / v.videoWidth || 9 / 16));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const shot = async (x) => { await seek(v, Math.max(0, Math.min(x, (v.duration || x) - 0.05))); c.getContext('2d').drawImage(v, 0, 0, w, h); return c.toDataURL('image/jpeg', 0.78); };
    if (!Array.isArray(t)) return await shot(t);
    const out = []; for (const x of t) out.push(await shot(x)); return out;
  } finally { closeVideo(v); }
}

/* ---------------- Transcript ---------------- */
function encodeWav(samples, sr) {
  const b = new ArrayBuffer(44 + samples.length * 2), d = new DataView(b);
  const w = (o, s) => [...s].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); d.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, sr, true);
  d.setUint32(28, sr * 2, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); w(36, 'data'); d.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) d.setInt16(44 + i * 2, clamp(samples[i], -1, 1) * 0x7fff, true);
  return new Blob([b], { type: 'audio/wav' });
}

export async function resample16k(audio) {
  const len = Math.ceil(audio.duration * 16000);
  const oc = new OfflineAudioContext(1, len, 16000);
  const src = oc.createBufferSource(); src.buffer = audio; src.connect(oc.destination); src.start();
  return (await oc.startRendering()).getChannelData(0);
}

// Cloud speech-to-text. Groq runs Whisper Large v3 Turbo far faster than real time, so a 20-minute video
// comes back in seconds; OpenAI and any OpenAI-compatible endpoint work the same way.
export const STT = {
  groq: { name: 'Groq', endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions', model: 'whisper-large-v3-turbo', keyField: 'groqKey' },
  openai: { name: 'OpenAI', endpoint: 'https://api.openai.com/v1/audio/transcriptions', model: 'whisper-1', keyField: 'transcriptionKey' },
};
export function sttProvider(s) {
  if (s.transcriptionProvider) return s.transcriptionProvider;
  if (!s.transcriptionKey) return 'local';
  return !s.transcriptionEndpoint || /(^|\.)openai\.com$/.test(new URL(s.transcriptionEndpoint).host) ? 'openai' : 'custom';
}
export function sttConfig(s) {
  const p = sttProvider(s);
  if (STT[p]) return s[STT[p].keyField] ? { ...STT[p], key: s[STT[p].keyField] } : null;
  if (p === 'custom' && s.transcriptionKey && s.transcriptionEndpoint) return { name: 'your provider', endpoint: s.transcriptionEndpoint, model: s.transcriptionModel || 'whisper-1', key: s.transcriptionKey };
  return null;
}

// Ogg/Opus: speech at 32 kb/s is ~16x smaller than WAV, so the upload takes a second instead of most of a minute.
const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let r = i << 24; for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1; t[i] = r >>> 0; } return t; })();
function oggPage(packets, granule, seq, flags) {
  const lace = []; for (const p of packets) { let n = p.length; while (n >= 255) { lace.push(255); n -= 255; } lace.push(n); }
  const len = packets.reduce((a, p) => a + p.length, 0), b = new Uint8Array(27 + lace.length + len), d = new DataView(b.buffer);
  b.set([79, 103, 103, 83], 0); b[5] = flags;
  d.setUint32(6, granule % 2 ** 32, true); d.setUint32(10, Math.floor(granule / 2 ** 32), true);
  d.setUint32(14, 0x636c6970, true); d.setUint32(18, seq, true); b[26] = lace.length; b.set(lace, 27);
  let o = 27 + lace.length; for (const p of packets) { b.set(p, o); o += p.length; }
  let c = 0; for (let i = 0; i < b.length; i++) c = ((c << 8) ^ CRC[((c >>> 24) ^ b[i]) & 255]) >>> 0;
  d.setUint32(22, c, true);
  return b;
}
let opusOk;
async function encodeOpus(pcm, sr = 16000) {
  const cfg = { codec: 'opus', sampleRate: sr, numberOfChannels: 1, bitrate: 32000 };
  if (opusOk === undefined) opusOk = typeof AudioEncoder !== 'undefined' && !!(await AudioEncoder.isConfigSupported(cfg).catch(() => null))?.supported;
  if (!opusOk) return null;
  const pk = []; let err = null;
  const enc = new AudioEncoder({ output: (c) => { const b = new Uint8Array(c.byteLength); c.copyTo(b); pk.push([b, c.duration]); }, error: (e) => (err = e) });
  enc.configure(cfg);
  for (let i = 0; i < pcm.length; i += sr) {
    const n = Math.min(sr, pcm.length - i);
    const ad = new AudioData({ format: 'f32', sampleRate: sr, numberOfFrames: n, numberOfChannels: 1, timestamp: Math.round((i / sr) * 1e6), data: pcm.slice(i, i + n) });
    enc.encode(ad); ad.close();
  }
  await enc.flush(); enc.close();
  if (err || !pk.length) return null;
  const PRE = 312, head = new Uint8Array(19), hd = new DataView(head.buffer);
  head.set([...'OpusHead'].map((c) => c.charCodeAt(0))); head[8] = 1; head[9] = 1; hd.setUint16(10, PRE, true); hd.setUint32(12, sr, true);
  const vendor = [...'clipd'].map((c) => c.charCodeAt(0)), tags = new Uint8Array(8 + 4 + vendor.length + 4);
  tags.set([...'OpusTags'].map((c) => c.charCodeAt(0))); new DataView(tags.buffer).setUint32(8, vendor.length, true); tags.set(vendor, 12);
  const pages = [oggPage([head], 0, 0, 2), oggPage([tags], 0, 1, 0)];
  let g = PRE, seq = 2, cur = [], segs = 0;
  pk.forEach(([b, dur], i) => {
    const s = Math.floor(b.length / 255) + 1;
    if (segs + s > 255) { pages.push(oggPage(cur, g, seq++, 0)); cur = []; segs = 0; }
    cur.push(b); segs += s; g += Math.round(((dur || 20000) * 48) / 1000);
    if (i === pk.length - 1) pages.push(oggPage(cur, g, seq++, 4));
  });
  return new Blob(pages, { type: 'audio/ogg' });
}

const pause = (ms, signal) => new Promise((res, rej) => { const t = setTimeout(res, ms); signal?.addEventListener('abort', () => { clearTimeout(t); rej(new DOMException('Stopped', 'AbortError')); }, { once: true }); });
// Sends the audio in pieces cut at pauses, several at once, and stitches the results back in order.
export async function transcribe(pcm16k, settings, onP, D, { signal, onLog } = {}) {
  const cfg = sttConfig(settings);
  if (!cfg) throw new Error('Add a speech-to-text key in Settings');
  const SR = 16000, dur = pcm16k.length / SR;
  // ~5-minute pieces (longer for very long videos, so a free plan's per-minute request limit isn't hit)
  const blocks = speechBlocks(pcm16k.length, D, Math.max(300, Math.ceil(dur / 16)));
  const res = new Array(blocks.length), done = new Array(blocks.length).fill(0);
  let lastNote = 0;
  const one = async (k) => {
    const [a, b] = blocks[k], part = pcm16k.subarray(a, b);
    const ogg = await encodeOpus(part).catch(() => null);
    const file = ogg ? new File([ogg], `part${k}.ogg`, { type: 'audio/ogg' }) : new File([encodeWav(part, SR)], `part${k}.wav`, { type: 'audio/wav' });
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      const fd = new FormData();
      fd.append('file', file);
      fd.append('model', cfg.model);
      fd.append('response_format', 'verbose_json');
      if (settings.speechLanguage && settings.speechLanguage !== 'auto') fd.append('language', settings.speechLanguage);
      fd.append('timestamp_granularities[]', 'word');
      fd.append('timestamp_granularities[]', 'segment');
      let r, err;
      try { r = await netFetch(cfg.endpoint, { method: 'POST', headers: { Authorization: `Bearer ${cfg.key}` }, body: fd }); } catch (e) { err = e; }
      if (r?.ok) { res[k] = await r.json(); done[k] = 1; onP?.(done.reduce((x, y) => x + y, 0) / blocks.length); return; }
      const body = r ? (await r.text()).slice(0, 300) : '';
      if (r && [400, 401, 403, 404, 413, 415].includes(r.status)) {
        let msg = body; try { msg = JSON.parse(body).error?.message || body; } catch { /* plain text */ }
        throw new Error(`${cfg.name} speech-to-text: ${r.status === 401 ? 'the API key was rejected' : msg.slice(0, 160)}`);
      }
      if (attempt >= 5) throw new Error(`${cfg.name} speech-to-text failed${r ? ` (${r.status})` : `: ${err?.message || 'network error'}`}`);
      // rate limited or a hiccup: wait as long as the provider asks (or back off), then try again
      const m = /try again in (?:(\d+)m)?([\d.]+)s/i.exec(body);
      const wait = m ? ((+m[1] || 0) * 60 + +m[2]) * 1000 + 250 : 1500 * 2 ** attempt;
      if (Date.now() - lastNote > 5000) { lastNote = Date.now(); onLog?.(r?.status === 429 ? `${cfg.name} asked to slow down — continuing in ${Math.ceil(wait / 1000)} s` : `Retrying a part of the transcript (${r ? r.status : 'network'})`); }
      await pause(wait, signal);
    }
  };
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, blocks.length) }, async () => { while (next < blocks.length) await one(next++); }));
  const words = [], segments = [];
  let language = null;
  res.forEach((j, k) => {
    const off = blocks[k][0] / SR;
    language ||= j.language;
    (j.words || []).forEach((w) => { const t = (w.word || '').trim(); if (t) words.push({ t0: w.start + off, t1: Math.max(w.end, w.start + 0.06) + off, w: t }); });
    (j.segments || []).forEach((s) => { const t = (s.text || '').trim(); if (t) segments.push({ t0: s.start + off, t1: s.end + off, text: t, speaker: s.speaker ?? null }); });
  });
  if (!words.length && !segments.length && (res[0]?.text || '').trim()) segments.push({ t0: 0, t1: dur, text: res.map((j) => j.text || '').join(' ').trim(), speaker: null });
  const segs = cleanSegments(segments, D);
  return { words: words.length ? words : alignWords(segs, D), segments: words.length ? segmentsFromWords(words) : segs, language, source: 'api', wordLevel: !!words.length };
}

// Cleans 16 kHz audio for speech recognition: removes rumble below ~80 Hz and evens out the level.
export function prepSpeech(pcm) {
  const out = new Float32Array(pcm.length), a = Math.exp((-2 * Math.PI * 80) / 16000);
  let px = 0, py = 0;
  for (let i = 0; i < pcm.length; i++) { const y = a * (py + pcm[i] - px); px = pcm[i]; py = y; out[i] = y; }
  // gain from the loud end of speech (99.5th percentile of |x| on a sample), capped at +20 dB
  const sm = []; for (let i = 0; i < out.length; i += 97) sm.push(Math.abs(out[i]));
  sm.sort((x, y) => x - y);
  const pk = sm[Math.floor(sm.length * 0.995)] || 1, g = Math.min(10, 0.7 / Math.max(pk, 1e-4));
  if (Math.abs(g - 1) > 0.05) for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, out[i] * g));
  return out;
}

// Splits audio into blocks of at most ~4 min, cutting in the middle of pauses so no word is split.
// Splits [s0, s1] (16 kHz samples) into windows Whisper reads in one pass: up to 29.5 s, cut in the
// middle of a pause and as long as possible (every window costs a full 30 s of work, however short).
// Stretches with no pause get one window read with overlap ([a, b, true]); silent windows are skipped.
function windows(s0, s1, D) {
  // short pauses are cut in the middle; long silences at both edges, so the silence itself is skipped
  const SR = 16000, out = [], cuts = (D?.silences || []).flatMap(([a, b]) => (b - a > 2 ? [a + 0.3, b - 0.3] : [(a + b) / 2])).map((t) => Math.round(t * SR)).filter((x) => x > s0 && x < s1);
  let p = s0;
  while (s1 - p > 29.5 * SR) {
    const c = cuts.filter((x) => x > p + 8 * SR && x <= p + 29.5 * SR).pop();
    if (c) { out.push([p, c]); p = c; continue; }
    const far = cuts.find((x) => x > p + 29.5 * SR) ?? s1;
    out.push([p, far, true]); p = far;
  }
  if (s1 > p) out.push([p, s1]);
  return out.filter(([a, b]) => !D?.active || speechShare(D, a / SR, b / SR) >= 0.03);
}
function speechBlocks(len, D, maxS = 240) {
  const MAX = maxS * 16000, blocks = [];
  const minS = Math.min(60, maxS / 2);
  const cuts = (D?.silences || []).map(([a, b]) => Math.round(((a + b) / 2) * 16000));
  let s = 0;
  while (len - s > MAX) {
    const lim = s + MAX, c = cuts.filter((x) => x > s + minS * 16000 && x < lim).pop() ?? lim;
    blocks.push([s, c]); s = c;
  }
  blocks.push([s, len]);
  return blocks;
}

const HALLU = /^(thanks? (you )?for watching|thank you\.?|subtitles? by|transcribed by|please subscribe|like and subscribe|you|bye\.?|\.+|music|♪+)[.!]*$/i;
const speechShare = (D, t0, t1) => { if (!D) return 1; let a = 0, n = 0; for (let k = Math.floor(t0 * FR); k < Math.ceil(t1 * FR); k++) { a += D.active[k] || 0; n++; } return n ? a / n : 0; };
// Removes typical Whisper hallucinations: loops of the same line, stock phrases over silence, stuttered n-grams.
function cleanSegments(segs, D) {
  const out = [];
  for (const s of segs) {
    let t = s.text.replace(/\s+/g, ' ').trim();
    t = t.replace(/\b((?:\S+\s+){0,3}\S+)(?:\s+\1\b){2,}/gi, '$1'); // "the the the" / repeated short phrases
    if (!t || /^[[(].*[\])]$/.test(t) && !/laugh/i.test(t)) continue;
    if (HALLU.test(t) && speechShare(D, s.t0, s.t1) < 0.35) continue;
    const prev = out.at(-1), prev2 = out.at(-2);
    if (prev && prev.text === t && prev2?.text === t) continue;
    if (speechShare(D, s.t0, s.t1) < 0.04 && s.t1 - s.t0 > 2) continue;
    out.push({ ...s, text: t });
  }
  return out;
}

// Groups timed words into caption-friendly segments (sentence ends, pauses, length).
function segmentsFromWords(words) {
  const segs = []; let cur = null;
  for (const w of words) {
    if (cur && (w.t0 - cur.t1 > 0.6 || /[.?!]$/.test(cur.text) || cur.n >= 18 || w.t1 - cur.t0 > 8)) { segs.push(cur); cur = null; }
    if (!cur) cur = { t0: w.t0, t1: w.t1, text: '', n: 0, speaker: null };
    cur.text += (cur.text ? ' ' : '') + w.w; cur.t1 = w.t1; cur.n++;
  }
  if (cur) segs.push(cur);
  return segs.map(({ n, ...s }) => s);
}

// Places words inside each line where the voice actually is: words are spread over the line's
// speech frames (pauses skipped) in proportion to their length, instead of evenly over the line.
export function alignWords(segments, D) {
  const words = [];
  const weight = (w) => Math.max(1, w.replace(/[^\p{L}\p{N}]/gu, '').length) + 1.5;
  for (const s of segments) {
    const ws = s.text.split(/\s+/).filter(Boolean); if (!ws.length) continue;
    const f0 = Math.floor(s.t0 * FR), f1 = Math.max(f0 + 1, Math.ceil(s.t1 * FR));
    const act = []; if (D) for (let k = f0; k < f1; k++) if (D.active[k]) act.push(k);
    const W = ws.map(weight), tot = W.reduce((a, b) => a + b, 0);
    if (act.length < (f1 - f0) * 0.25 || act.length < ws.length) {
      let c = 0; ws.forEach((w, i) => { const a = s.t0 + (c / tot) * (s.t1 - s.t0); c += W[i]; words.push({ t0: a, t1: s.t0 + (c / tot) * (s.t1 - s.t0), w, sp: s.speaker ?? undefined }); });
      continue;
    }
    // speech-time axis → real time
    const at = (x) => { const i = Math.min(act.length - 1, Math.floor(x * act.length)); return Math.max(s.t0, Math.min(s.t1, (act[i] + (x * act.length - i)) / FR)); };
    let c = 0;
    ws.forEach((w, i) => { const a = at(c / tot); c += W[i]; const b = at(Math.min(0.9999, c / tot)); words.push({ t0: a, t1: Math.max(a + 0.08, b), w, sp: s.speaker ?? undefined }); });
  }
  return words;
}

export const ASR_MODELS = {
  fast: [['onnx-community/whisper-base_timestamped', true], ['onnx-community/whisper-base', false]],
  accurate: [['onnx-community/whisper-small_timestamped', true], ['onnx-community/whisper-small', false], ['onnx-community/whisper-base_timestamped', true], ['onnx-community/whisper-base', false]],
  best: [['onnx-community/whisper-large-v3-turbo_timestamped', true], ['onnx-community/whisper-large-v3-turbo', false], ['onnx-community/whisper-small_timestamped', true], ['onnx-community/whisper-small', false]],
};

export function transcribeLocal(pcm16k, D, { quality = 'accurate', language = 'auto', resume = null, onBlock, signal, test } = {}, onP, onLog) {
  if (quality === 'best' && !navigator.gpu) quality = 'accurate';
  const models = ASR_MODELS[quality] || ASR_MODELS.accurate;
  // blocks of about two minutes, split at pauses, shared out between workers as each one frees up
  // (a transcript saved before this change used four-minute blocks: keep those so it resumes)
  const old = resume && speechBlocks(pcm16k.length, D, 240).length === resume.n;
  const blocks = speechBlocks(pcm16k.length, D, old ? 240 : 120);
  // CPU: several workers side by side beat one worker with every core (Whisper's decoding is sequential)
  const cores = navigator.hardwareConcurrency || 4;
  const maxW = Math.min(blocks.length, cores >= 12 ? 3 : cores >= 6 ? 2 : 1);
  const threads = Math.max(1, Math.floor((cores - 1) / maxW));
  // one copy of the audio, shared by every worker
  let pcm = pcm16k;
  if (maxW > 1 && typeof SharedArrayBuffer !== 'undefined') { pcm = new Float32Array(new SharedArrayBuffer(pcm16k.byteLength)); pcm.set(pcm16k); }
  return new Promise((resolve, reject) => {
    const workers = [], files = {}, results = new Map();
    let part = resume ? structuredClone(resume) : null, finished = false, gpu = false;
    if (part && (part.n !== blocks.length)) part = null;
    if (part) { onLog?.(`Resuming transcription: ${Object.keys(part.blocks).length} of ${part.n} parts already done`); for (const [k, b] of Object.entries(part.blocks)) results.set(+k, { ...b, wordLevel: part.wordLevel }); }
    const todo = blocks.map((b, i) => i).filter((i) => !results.has(i));
    const total = blocks.reduce((a, b) => a + (b[1] - b[0]), 0) || 1;
    const doneLen = () => [...results.keys()].reduce((a, i) => a + blocks[i][1] - blocks[i][0], 0);
    // A helper that crashes is replaced (the model is cached, so that takes seconds); one that goes quiet
    // for far too long is treated as crashed. A part that fails twice is skipped rather than stopping everything.
    // helpers are replaced as often as needed (never giving up while parts remain); after any failure
    // one fewer runs at a time, in case memory was the cause
    let respawns = blocks.length * 2 + 4, anyReady = false, noGpu = false, live = maxW;
    // seconds of work per second of audio on this computer, learnt as windows finish
    let rate = 0;
    const learn = (w) => { if (w.pieceAt && w.pieceSec > 3) { const r = (Date.now() - w.pieceAt) / 1000 / w.pieceSec; rate = rate ? rate * 0.7 + r * 0.3 : r; } };
    const partial = new Map(); // block → share of it already transcribed
    const share = () => doneLen() + [...partial].reduce((a, [i, f]) => a + (results.has(i) ? 0 : f * (blocks[i][1] - blocks[i][0])), 0);
    const fails = new Map();
    const end = (err, val) => { if (finished) return; finished = true; clearInterval(dog); workers.forEach((w) => w.terminate()); err ? reject(err) : resolve(val); };
    const dog = setInterval(() => {
      const now = Date.now();
      for (const w of [...workers]) {
        const sec = w.pieceSec || 30;
        const limit = test?.limit && w.busy ? test.limit
          : w.busy ? (rate ? Math.max(60, sec * rate * 8 + 20) : Math.max(180, sec * 8)) * 1000
          : w.ready ? Infinity : 8 * 60 * 1000;
        if (now - w.seen > limit) drop(w, w.busy ? 'a part stopped responding' : 'the speech model took too long to start', w.cur);
      }
    }, test?.limit ? 200 : 10000);
    if (signal?.aborted) return end(new DOMException('Cancelled', 'AbortError'));
    signal?.addEventListener('abort', () => end(new DOMException('Cancelled', 'AbortError')), { once: true });
    const next = (w) => {
      if (finished) return;
      w.ready = true;
      const i = todo.shift();
      if (i != null) { w.busy = true; w.cur = i; w.seen = Date.now(); return w.postMessage({ type: 'job', i, pieces: windows(blocks[i][0], blocks[i][1], D) }); }
      w.busy = false; w.cur = null;
      if (results.size === blocks.length) finish();
    };
    // a worker that fails hands its block back to the others; with none left, transcription fails
    const drop = (w, msg, i) => {
      if (finished || !workers.includes(w)) return;
      w.terminate(); workers.splice(workers.indexOf(w), 1);
      if (!w.ready || w.gpu) noGpu = true;
      live = Math.max(1, live - 1);
      onLog?.(`A speech helper stopped (${String(msg).slice(0, 80)}) — ${respawns > 0 ? 'restarting it' : 'continuing with the others'}`);
      if (i != null && !results.has(i)) {
        const f = (fails.get(i) || 0) + 1; fails.set(i, f);
        if (f >= 2) {
          // this part keeps failing: leave it without words instead of holding up the whole video
          results.set(i, { words: [], segments: [], wordLevel: null, skipped: true });
          onLog?.(`Skipped ${fmtTime(blocks[i][0] / 16000)}–${fmtTime(blocks[i][1] / 16000)} of the transcript after it failed twice`);
        } else todo.unshift(i);
      }
      if (respawns > 0 && (todo.length || !workers.length) && workers.length < live) { respawns--; spawn(!anyReady); }
      else if (!workers.length) return end(new Error(msg));
      workers.filter((x) => x.ready && !x.busy).forEach(next);
      if (results.size === blocks.length) finish();
    };
    const spawn = (first) => {
      const w = new Worker(new URL('./asr-worker.js', import.meta.url), { type: 'module' });
      workers.push(w); w.seen = Date.now();
      w.onmessage = ({ data: m }) => {
        if (finished) return;
        w.seen = Date.now();
        if (m.type === 'download') {
          files[m.file] = [m.loaded, m.total]; const v = Object.values(files), f = v.reduce((a, b) => a + b[0], 0) / v.reduce((a, b) => a + b[1], 0);
          onP?.(0.3 * f, f > 0.995 ? 'Loading the speech model' : 'Downloading speech model (first time only)');
        } else if (m.type === 'piece') {
          if (m.done) learn(w);
          w.pieceAt = Date.now(); w.pieceSec = m.sec;
          partial.set(m.i, m.done / m.total);
          const n = workers.filter((x) => x.busy).length;
          onP?.(0.3 + 0.7 * Math.min(1, share() / total), `Transcribing on this computer${n > 1 ? ` · ${n} at once` : ''}`);
        }
        else if (m.type === 'log') { if (first) onLog?.(m.msg); }
        else if (m.type === 'ready') {
          anyReady = true; w.gpu = m.gpu;
          if (first) {
            gpu = m.gpu;
            onP?.(0.3 + 0.7 * doneLen() / total, m.words ? 'Transcribing with word-level timing' : 'Transcribing on this computer');
            // the graphics card is busy with one; on the CPU the others join in (the model is cached by now)
            if (!gpu) for (let k = 1; k < maxW && todo.length > 1; k++) spawn(false);
          }
          next(w);
        } else if (m.type === 'block') {
          learn(w); w.pieceAt = 0;
          results.set(m.i, { words: m.words, segments: m.segments, wordLevel: m.wordLevel });
          // progress saved after every block, so a restart continues from here
          if (!part || part.n !== blocks.length || part.wordLevel !== m.wordLevel) part = { n: blocks.length, wordLevel: m.wordLevel, blocks: {} };
          part.blocks[m.i] = { words: m.words, segments: m.segments };
          onBlock?.(part);
          const n = workers.filter((x) => x.busy).length;
          onP?.(0.3 + 0.7 * Math.min(1, doneLen() / total), `Transcribing on this computer${n > 1 ? ` · ${n} at once` : ''}`);
          next(w);
        } else if (m.type === 'error') drop(w, m.msg, m.i);
      };
      w.onerror = (e) => drop(w, e.message || 'Speech model failed to start', w.cur);
      w.postMessage({ type: 'init', gpu: !noGpu, pcm, models, language, threads: maxW === 1 ? Math.max(1, Math.min(8, cores - 1)) : threads, test });
    };
    const finish = () => {
      if (finished || workers.some((x) => x.busy) || results.size < blocks.length) return;
      const ordered = blocks.map((b, i) => results.get(i)).filter(Boolean);
      const real = ordered.filter((r) => !r.skipped);
      if (!real.length) return end(new Error('no part of the speech could be transcribed'));
      const mixed = real.some((r) => r.wordLevel) && real.some((r) => !r.wordLevel);
      let words, segments;
      if (real.length && real.every((r) => r.wordLevel) && real.some((r) => r.words.length)) {
        // drop hallucinated loops/stock phrases at line level, then keep the words of surviving lines
        words = ordered.flatMap((r) => r.words).map((x) => ({ ...x, w: x.w.trim() })).filter((x) => x.w);
        const kept = cleanSegments(segmentsFromWords(words), D);
        const keep = new Set(); kept.forEach((s) => words.forEach((x, i) => { if (x.t0 >= s.t0 - 0.01 && x.t1 <= s.t1 + 0.01) keep.add(i); }));
        words = words.filter((_, i) => keep.has(i));
        // Whisper word ends drift into following pauses; trim to the end of speech
        words.forEach((x, i) => { const nx = words[i + 1]; if (nx && x.t1 > nx.t0) x.t1 = nx.t0; });
        segments = segmentsFromWords(words);
        return end(null, { words, segments, language: language !== 'auto' ? language : null, source: 'local', wordLevel: true });
      }
      // phrase timing (or a mix, when one part fell back): lines, with words spread over each line
      segments = cleanSegments(ordered.flatMap((r) => (r.wordLevel ? segmentsFromWords(r.words) : r.segments)), D);
      words = alignWords(segments, D);
      if (mixed) onLog?.('Some parts have phrase timing only');
      end(null, { words, segments, language: language !== 'auto' ? language : null, source: 'local', wordLevel: false });
    };
    if (!todo.length) { onP?.(1, 'Restored from the last saved point'); return finish(); }
    spawn(true);
  });
}

export function parseSubtitles(text, D) {
  const segs = [];
  const toS = (ts) => { const m = ts.trim().replace(',', '.').split(':').map(Number); return m.length === 3 ? m[0] * 3600 + m[1] * 60 + m[2] : m[0] * 60 + m[1]; };
  for (const block of text.replace(/\r/g, '').split(/\n\n+/)) {
    const line = block.split('\n').findIndex((l) => l.includes('-->'));
    if (line < 0) continue;
    const ls = block.split('\n'), [a, b] = ls[line].split('-->');
    let txt = ls.slice(line + 1).join(' ').replace(/<[^>]+>/g, '').trim();
    // "- Name: text" or "NAME: text" speaker labels
    let speaker = null;
    const lab = txt.match(/^-?\s*([A-Z][\w .'-]{0,24}):\s+(.*)$/);
    if (lab && !/^(https?|note)$/i.test(lab[1])) { speaker = lab[1].trim(); txt = lab[2]; }
    if (txt) segs.push({ t0: toS(a), t1: toS(b.split(' ').filter(Boolean)[0]), text: txt, speaker });
  }
  // named speakers from the file → numbered speakers
  const names = [...new Set(segs.map((s) => s.speaker).filter(Boolean))];
  if (names.length) segs.forEach((s) => (s.speaker = s.speaker ? names.indexOf(s.speaker) : null));
  const tr = { words: alignWords(segs, D), segments: segs, language: null, source: 'file' };
  if (names.length > 1) { tr.speakers = names.length; tr.speakerNames = names; tr.words.forEach((w) => (w.sp ??= 0)); }
  return tr;
}

/* ---------------- Moment detection ---------------- */
// Eight kinds of "best moment". Each has its own evidence curve; clips compete across kinds.
export const TYPES = {
  funny: { label: 'Funny', w: 1, floor: 0.3 },
  hype: { label: 'Hype', w: 0.97, floor: 0.35 },
  hottake: { label: 'Hot take', w: 0.95, floor: 0.22 },
  insight: { label: 'Insight', w: 0.94, floor: 0.22 },
  story: { label: 'Story', w: 0.92, floor: 0.22 },
  emotional: { label: 'Emotional', w: 0.92, floor: 0.22 },
  reaction: { label: 'Reaction', w: 0.88, floor: 0.35 },
  action: { label: 'Action', w: 0.85, floor: 0.35 },
};

// Language cues (only when a transcript exists)
const LEX = {
  humor: /\b(haha+|hehe+|lol|lmao|\[(laugh(ter|s|ing)?|chuckles?)\]|joke|kidding|bruh|wait what|no way|i can'?t|why would|literally dying|screaming|funny|hilarious|ridiculous)\b/gi,
  shock: /\b(no way|oh no|oh my god|omg|holy|wtf|what the|are you (kidding|serious)|that'?s insane|unbelievable|insane|crazy|shocking|can'?t believe)\b/gi,
  relate: /\b(when you|every time|we all|you know when|me when|nobody|everyone|all of us|be honest|admit it)\b/gi,
  hook: /\b(here'?s (why|how|what|the thing)|the (secret|truth|reason|problem|trick|key) (is|to|why)|nobody (tells|talks|knows)|stop (doing|saying)|the (biggest|worst|best|number one|only)|did you know|let me (tell|show)|watch (this|what)|what happened|i (never|finally) |this (changed|is why|is how)|you won'?t believe|the moment)\b/gi,
  insight: /\b(the key (is|to)|what i (learned|realized|found)|the lesson|if you want|you (need|have|got) to|the (best|only|real) way|most people|the reason (is|why)|it'?s not about|the difference|here'?s what|step (one|two|three|\d)|mistake|rule|strategy|framework|principle|truth is|the thing is)\b/gi,
  story: /\b(so (then|i|we)|and then|suddenly|turns out|next thing|one (day|time)|i remember|that'?s when|out of nowhere|years ago|back (when|then)|long story|the craziest|guess what)\b/gi,
  emotion: /\b(love|hate|cry|cried|crying|tears|scared|afraid|proud|grateful|heart|miss(ed)? (you|him|her|them)|never forget|hurt|broken|pain|passed away|dream|thank you|sorry|meant everything)\b/gi,
  hot: /\b(honestly|unpopular|controvers\w*|overrated|underrated|i don'?t care|wrong|lie|lying|scam|hot take|disagree|nobody wants|let'?s be real|the problem with|fake)\b/gi,
  advice: /\b(you (should|shouldn'?t|need to|have to|must|want to|can)|don'?t (ever )?(buy|sell|spend|borrow|invest|put|take|sign|wait)|never (buy|sell|spend|borrow|invest|put|take|sign)|always (pay|save|invest|check|keep|have)|start (by|with)|the first thing|here'?s (how|what you|the plan)|if you (have|earn|make|want|are|'?re)|instead of|what i would do|my advice|the (best|smartest|simplest) (way|thing|move)|pay (off|yourself)|set up|automate|step (one|two|three|\d))\b/gi,
  money: /\b(money|invest\w*|stocks?|shares?|etfs?|index funds?|portfolio|dividends?|compound(ing| interest)?|interest rates?|inflation|savings?|save|budget\w*|debt|credit (card|score)|loans?|mortgage|rent|tax(es)?|retire\w*|pension|401k|ira|tfsa|emergency fund|net worth|income|salary|cash ?flow|assets?|liabilit\w+|real estate|property|crypto|bitcoin|returns?|profit|revenue|wealth\w*|rich|broke|fees?|expenses?)\b/gi,
  promo: /\b(link in (my )?bio|use (my )?code|sign up|giveaway|sponsored|sponsor|discord|my course|join my|dm me|limited (time|spots)|buy now)\b/gi,
  number: /(\$\s?\d|\b\d[\d,.]*\s?(k|m|million|billion|percent|%|dollars|years|times|x)\b)/gi,
};
const LEXK = Object.keys(LEX);
const tIdx = new WeakMap();
function textIndex(tr) {
  if (!tr?.segments?.length) return null;
  if (tIdx.has(tr)) return tIdx.get(tr);
  const segs = tr.segments.map((sg) => {
    const t = (sg.text || '').trim(), f = {};
    for (const k of LEXK) f[k] = (t.match(LEX[k]) || []).length;
    f.q = (t.match(/[?!]/g) || []).length;
    const nw = t.split(/\s+/).filter(Boolean).length;
    const strong = f.hook + f.insight + f.hot + f.emotion + f.shock + f.humor;
    const quote = clamp((nw >= 5 && nw <= 20 ? 0.5 : nw < 5 ? 0.15 : 0.25) + 0.25 * Math.min(1, strong) + (/[.!?]$/.test(t) ? 0.1 : 0) + (/\byou\b/i.test(t) ? 0.1 : 0), 0, 1);
    return { t0: sg.t0, t1: sg.t1, text: t, nw, f, quote };
  });
  tIdx.set(tr, segs); return segs;
}
function textCue(tr, t0, t1) {
  const z = { q: 0, quote: 0, words: 0, text: '', best: null };
  for (const k of LEXK) z[k] = 0;
  const ix = textIndex(tr);
  if (!ix) return z;
  const segs = ix.filter((s) => s.t1 > t0 && s.t0 < t1);
  for (const s of segs) {
    for (const k in s.f) z[k] += s.f[k];
    z.words += s.nw;
    if (s.quote > z.quote) { z.quote = s.quote; z.best = s; }
  }
  const dens = Math.max(1, (t1 - t0) / 8); // cues per ~8 s
  for (const k of LEXK) z[k] = clamp(z[k] / dens, 0, 1);
  z.q = clamp(z.q / 3, 0, 1); z.text = segs.map((s) => s.text).join(' ');
  return z;
}

const mean = (a, i0, i1) => { i0 = Math.max(0, Math.floor(i0)); i1 = Math.min(a.length, Math.floor(i1)); let s = 0; for (let i = i0; i < i1; i++) s += a[i]; return i1 > i0 ? s / (i1 - i0) : 0; };
const max = (a, i0, i1) => { i0 = Math.max(0, Math.floor(i0)); i1 = Math.min(a.length, Math.floor(i1)); let m = 0; for (let i = i0; i < i1; i++) if (a[i] > m) m = a[i]; return m; };
const smooth = (a, r) => { const o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = mean(a, i - r, i + r + 1); return o; };

// Evidence channels and per-type curves at 2 bins/second.
export function signalCurves(A, D, V, tr, duration, genre = null) {
  const B = 2, nb = Math.max(1, Math.ceil(duration * B));
  const span = Math.max(1, D.thr - D.floor + 12);
  const C = {}; for (const k of ['laugh', 'crowd', 'excite', 'loud', 'onset', 'punch', 'motion', 'cuts', 'face', 'rate', 'storyPre', 'q', ...LEXK]) C[k] = new Float32Array(nb);
  const vs = V?.samples || [], cuts = V?.cuts || [];
  let vi = 0, ci = 0;
  let sylTot = 0, actTot = 0;
  if (D.syl) for (let i = 0; i < D.syl.length; i++) { sylTot += D.syl[i]; actTot += D.active[i]; }
  const baseRate = actTot > FR * 10 ? sylTot / (actTot / FR) : 0;
  const hasT = !!textIndex(tr);
  for (let b = 0; b < nb; b++) {
    const t = b / B, f0 = Math.floor(t * FR), f1 = f0 + FR / B;
    C.laugh[b] = max(D.laugh, f0 - FR, f1 + FR);
    C.crowd[b] = D.crowd ? max(D.crowd, f0 - FR, f1 + FR) : 0;
    C.excite[b] = D.excite ? mean(D.excite, f0 - FR / 2, f1 + FR / 2) : 0;
    C.loud[b] = clamp((mean(A.rms, f0, f1) - D.thr) / span, 0, 1);
    C.onset[b] = clamp((max(A.rms, f0, f1) - mean(A.rms, f0 - FR * 4, f0 - FR)) / 15, 0, 1);
    C.punch[b] = D.punch ? max(D.punch, f0 - FR / 2, f1) : 0;
    if (baseRate) {
      let sy = 0, ac = 0;
      for (let i = Math.max(0, f0 - FR * 2); i < Math.min(D.syl.length, f1 + FR * 2); i++) { sy += D.syl[i]; ac += D.active[i]; }
      C.rate[b] = ac > FR ? clamp((sy / (ac / FR) / baseRate - 1.1) / 0.5, 0, 1) : 0;
    }
    while (vi < vs.length && vs[vi].t < t - 1.5) vi++;
    let mo = 0, fs = 0;
    for (let j = vi; j < vs.length && vs[j].t <= t + 1.5; j++) { mo = Math.max(mo, vs[j].motion); for (const fc of vs[j].faces || []) fs = Math.max(fs, fc.s); }
    C.motion[b] = clamp(mo * 12, 0, 1); C.face[b] = clamp((fs - 0.08) / 0.25, 0, 1);
    while (ci < cuts.length && cuts[ci] < t - 4) ci++;
    let nc = 0; for (let j = ci; j < cuts.length && cuts[j] <= t + 4; j++) nc++;
    C.cuts[b] = clamp(nc / 4, 0, 1);
    if (hasT) { const cue = textCue(tr, t - 3, t + 3); for (const k of LEXK) C[k][b] = cue[k]; C.q[b] = cue.q; }
  }
  if (hasT) for (let b = 0; b < nb; b++) C.storyPre[b] = max(C.story, b - 50, b + 1);

  const T = {}; for (const k in TYPES) T[k] = new Float32Array(nb);
  for (let b = 0; b < nb; b++) {
    const reactive = Math.max(C.onset[b], C.laugh[b], C.shock[b], C.excite[b]);
    T.funny[b] = 0.45 * C.laugh[b] + 0.2 * C.humor[b] + 0.15 * C.punch[b] * C.onset[b] + 0.1 * C.onset[b] + 0.1 * C.shock[b];
    T.hype[b] = 0.3 * C.excite[b] + 0.25 * C.crowd[b] + 0.15 * C.loud[b] + 0.15 * C.rate[b] + 0.15 * Math.max(C.motion[b], C.cuts[b]);
    T.reaction[b] = 0.35 * C.onset[b] + 0.25 * C.punch[b] + 0.2 * C.face[b] + 0.2 * C.excite[b];
    T.action[b] = V ? 0.4 * C.motion[b] + 0.3 * C.cuts[b] + 0.3 * C.loud[b] : 0;
    if (hasT) {
      T.hottake[b] = 0.5 * C.hot[b] + 0.25 * C.shock[b] + 0.25 * C.excite[b];
      T.insight[b] = genre === 'finance'
        // value: concrete advice about money, backed by numbers — sales pitches count against it
        ? Math.max(0, 0.25 * C.insight[b] + 0.3 * C.advice[b] + 0.2 * Math.min(2, C.money[b]) + 0.1 * C.hook[b] + 0.15 * C.number[b] - 0.4 * C.promo[b])
        : 0.55 * C.insight[b] + 0.3 * C.hook[b] + 0.15 * C.number[b];
      T.story[b] = C.storyPre[b] * (0.35 + 0.65 * reactive);
      T.emotional[b] = 0.5 * C.emotion[b] + 0.25 * C.excite[b] + 0.25 * C.face[b];
    }
  }
  const overall = new Float32Array(nb), typeAt = new Array(nb).fill('funny'), R = {};
  for (const k in T) {
    const sm = smooth(T[k], 2);
    R[k] = Float32Array.from(sm, (v) => clamp(v / (TYPES[k].floor * 2.5), 0, 1)); // absolute strength
    const p98 = percentile(sm, 0.98);
    const norm = Math.max(p98, TYPES[k].floor);
    for (let b = 0; b < nb; b++) {
      sm[b] = clamp(sm[b] / norm, 0, 1) * clamp(sm[b] / TYPES[k].floor * 1.2, 0, 1); // needs real evidence, not just relative rank
      const v = sm[b] * TYPES[k].w;
      if (v > overall[b]) { overall[b] = v; typeAt[b] = k; }
    }
    T[k] = sm;
  }
  return { rate: B, C, T, R, overall, typeAt, hasT, genre };
}
export function interestCurve(A, D, V, tr, duration) { const S = signalCurves(A, D, V, tr, duration); return { curve: S.overall, rate: S.rate }; }

// Natural cut points: sentence starts/ends, pauses and scene changes.
function boundaries(D, V, tr, duration) {
  const starts = [0], ends = [duration];
  const ix = textIndex(tr);
  if (ix) ix.forEach((s, i) => {
    const prev = ix[i - 1];
    if (!prev || /[.!?…]$/.test(prev.text) || s.t0 - prev.t1 > 0.35) starts.push(Math.max(0, s.t0 - 0.12));
    const next = ix[i + 1];
    if (!next || /[.!?…]$/.test(s.text) || next.t0 - s.t1 > 0.35) ends.push(Math.min(duration, s.t1 + 0.3));
  });
  for (const [a, b] of D.silences) { starts.push(Math.max(0, b - 0.12)); ends.push(Math.min(duration, a + 0.3)); }
  if (!ix) (V?.cuts || []).forEach((t) => { starts.push(t); ends.push(t); });
  const u = (a) => [...new Set(a.map((x) => Math.round(x * 10) / 10))].sort((x, y) => x - y);
  return { starts: u(starts), ends: u(ends), clean: !!ix || D.silences.length > 3, ix };
}
// Story arc of a window [s, e] with its payoff at `peak`, from the transcript (0..1 each):
//  intro  — opens on the start of a sentence that stands on its own (not "and…/but…/because…"), a question or hook line scores higher
//  middle — the payoff lands after a real build-up (not in the first seconds, not cut right at the end)
//  ending — finishes on the end of a sentence, with a beat after the payoff, not on a dangling "and/so…"
const CONNECT = /^(and|but|so|because|cause|or|which|that|then|also|plus|like|um|uh|anyway|well)\b/i;
const DANGLE = /\b(and|but|so|because|the|a|to|of|or|with|that|if|like|um|uh)[,.]?$/i;
function storyArc(s, e, peak, ix) {
  const dur = e - s, r = (peak - s) / Math.max(1, dur);
  const middle = r < 0.2 ? r / 0.2 * 0.5 : r <= 0.88 ? 1 : clamp(1 - (r - 0.88) / 0.12, 0, 1) * 0.6;
  if (!ix) return { intro: 0.5, middle, ending: clamp((e - peak) / 2, 0, 1) * 0.7, score: 0.5 * 0.35 + middle * 0.3 + 0.35 * clamp((e - peak) / 2, 0, 1) * 0.7 };
  const first = ix.find((x) => x.t1 > s + 0.1), last = [...ix].reverse().find((x) => x.t0 < e - 0.1);
  let intro = 0.5, ending = 0.4;
  if (first) {
    const startsClean = Math.abs(first.t0 - s) < 0.6 || first.t0 > s;
    const t = first.text;
    intro = startsClean ? 0.75 : 0.25;
    if (CONNECT.test(t)) intro -= 0.45;
    if (/\?/.test(t) || first.f.hook > 0 || first.f.shock > 0 || /\b(you|i|this|here'?s|imagine|never|nobody|everyone)\b/i.test(t.split(/\s+/).slice(0, 5).join(' '))) intro += 0.25;
    intro = clamp(intro, 0, 1);
  }
  if (last) {
    const endsClean = e >= last.t1 - 0.15;
    ending = endsClean && /[.!?…]$/.test(last.text) ? 1 : endsClean ? 0.7 : 0.2;
    if (DANGLE.test(last.text) && endsClean) ending -= 0.4;
    ending = clamp(ending * (0.6 + 0.4 * clamp((e - peak) / 1.5, 0, 1)), 0, 1);
  }
  return { intro, middle, ending, score: 0.35 * intro + 0.3 * middle + 0.35 * ending };
}

// Clip length ranges chosen before processing (seconds): hard limits and the comfortable middle
// Every clip is 20–50 seconds; the choices only move where in that range clips land
export const CLIP_MIN = 8, CLIP_MAX = 90;
export const LENGTHS = {
  auto: { label: 'Auto · 8–90s', min: 8, max: 90, lo: 12, hi: 45 },
  short: { label: 'Short · 20–30s', min: 20, max: 30, lo: 21, hi: 27 },
  medium: { label: 'Medium · 25–40s', min: 25, max: 40, lo: 27, hi: 36 },
  long: { label: 'Long · 35–50s', min: 35, max: 50, lo: 37, hi: 48 },
  xl: { label: 'Extended · 45–90s', min: 45, max: 90, lo: 50, hi: 75 },
};
// Auto length: each kind of moment gets the range it needs — a quick joke stays short, a story keeps its build-up.
// The window search prefers the low end of the range (the shortest clip that keeps the payoff and the meaning).
const TYPE_LEN = {
  funny: { min: 8, max: 35, lo: 10, hi: 22 }, reaction: { min: 8, max: 30, lo: 10, hi: 20 }, action: { min: 8, max: 40, lo: 12, hi: 26 },
  hype: { min: 10, max: 40, lo: 14, hi: 28 }, hottake: { min: 15, max: 60, lo: 20, hi: 40 }, insight: { min: 15, max: 60, lo: 22, hi: 45 },
  story: { min: 20, max: 90, lo: 30, hi: 60 }, emotional: { min: 20, max: 90, lo: 28, hi: 55 },
};
const lenFor = (type, L) => (L === LENGTHS.auto ? { ...(TYPE_LEN[type] || TYPE_LEN.funny), auto: true } : L);

// ---------- Content category: the detection strategy follows what kind of video this is ----------
export const GENRES = {
  gaming: { label: 'Gaming / livestream', types: { funny: 1.1, action: 1.2, reaction: 1.15, hype: 1.1, insight: 0.7, hottake: 0.85, story: 0.9, emotional: 0.9 },
    w: { hook: 20, entertainment: 20, retention: 15, emotion: 10, payoff: 10, share: 5, unexpected: 10, context: 2, visual: 8 } },
  podcast: { label: 'Podcast / interview', types: { hottake: 1.15, insight: 1.05, story: 1.1, funny: 1.05, emotional: 1.05, action: 0.6, hype: 0.85, reaction: 0.95 },
    w: { hook: 20, entertainment: 15, retention: 15, emotion: 10, payoff: 15, share: 12, unexpected: 5, context: 8, visual: 0 } },
  entertainment: { label: 'Entertainment / vlog', types: { funny: 1.1, reaction: 1.1, action: 1.05, emotional: 1.05, story: 1, hype: 1, insight: 0.85, hottake: 0.95 },
    w: { hook: 20, entertainment: 20, retention: 15, emotion: 10, payoff: 10, share: 10, unexpected: 5, context: 2, visual: 8 } },
  finance: { label: 'Finance value', types: { insight: 1.4, hottake: 1.05, story: 0.95, emotional: 0.75, funny: 0.55, action: 0.4, hype: 0.55, reaction: 0.55 },
    w: { hook: 15, entertainment: 4, retention: 12, emotion: 3, payoff: 12, share: 14, unexpected: 4, context: 14, visual: 0, value: 30 } },
  education: { label: 'Education / business', types: { insight: 1.2, hottake: 1.1, story: 1.05, funny: 0.9, emotional: 0.95, action: 0.6, hype: 0.8, reaction: 0.8 },
    w: { hook: 20, entertainment: 10, retention: 15, emotion: 5, payoff: 15, share: 15, unexpected: 8, context: 12, visual: 0 } },
};
const DEFAULT_W = { hook: 20, entertainment: 20, retention: 15, emotion: 10, payoff: 10, share: 10, unexpected: 5, context: 5, visual: 5 };
const GENRE_LEX = {
  gaming: /\b(game|gaming|play(ing|ed)?|level|boss|kill(ed|s)?|died|dead|respawn|spawn|loot|enemy|enemies|clutch|gg|chat|stream(ing)?|subs?|donat\w*|round|match|ranked|lobby|squad|teammates?|aim|headshot|fortnite|minecraft|valorant|warzone|controller|lag)\b/gi,
  podcast: /\b(podcast|episode|guest|welcome (back )?to|on the show|thanks for (having|coming)|interview|listeners?|my next guest)\b/gi,
  finance: /\b(invest\w*|stocks?|etfs?|index funds?|portfolio|dividends?|compound interest|interest rates?|inflation|savings|budget\w*|debt|credit (card|score)|mortgage|tax(es)?|retire\w*|pension|401k|tfsa|emergency fund|net worth|cash ?flow|real estate|crypto|bitcoin|wealth|financial|finance|passive income)\b/gi,
  education: /\b(business|money|revenue|profit|customers?|market(ing)?|sales|invest(ing|ment)?|strategy|learn(ing)?|lesson|step \w+|tips?|mistakes?|framework|data|percent|income|startup|product|brand|growth|skill|career|study|science|research)\b/gi,
  entertainment: /\b(vlog|prank|challenge|today we|look at this|guys|subscribe|crazy|trip|surprise|reaction|unboxing|transformation)\b/gi,
};
// Cheap and explainable: what the speech says, how many people talk, and how busy the picture is
export function detectGenre({ A, D, V, tr, duration }) {
  const text = (tr?.segments || []).map((s) => s.text).join(' ');
  const nw = text.split(/\s+/).filter(Boolean).length || 1;
  const lex = Object.fromEntries(Object.entries(GENRE_LEX).map(([k, rx]) => [k, ((text.match(rx) || []).length / nw) * 1000]));
  const speech = D?.active?.length ? D.active.reduce((a, b) => a + b, 0) / D.active.length : 0.5;
  const motion = V?.samples?.length ? V.samples.reduce((a, s) => a + s.motion, 0) / V.samples.length : 0;
  const cutsPerMin = V ? (V.cuts.length / Math.max(1, duration)) * 60 : 0;
  const speakers = tr?.speakers || new Set((tr?.segments || []).map((s) => s.speaker).filter((x) => x != null)).size || 1;
  const sc = {
    gaming: lex.gaming * 1.4 + (motion > 0.012 ? 6 : motion > 0.006 ? 3 : 0) + (speech < 0.6 ? 2 : 0),
    podcast: lex.podcast * 3 + (speakers >= 2 ? 6 : 0) + (speech > 0.7 ? 3 : 0) + (motion < 0.005 ? 3 : 0) + (cutsPerMin < 2 ? 2 : 0),
    finance: lex.finance * 1.5 + (speakers <= 2 ? 1 : 0) + (speech > 0.7 ? 1 : 0),
    education: lex.education * 1.2 + (speakers <= 1 ? 2 : 0) + (speech > 0.7 ? 2 : 0) + (motion < 0.006 ? 1 : 0),
    entertainment: lex.entertainment * 1.5 + (cutsPerMin > 4 ? 5 : cutsPerMin > 2 ? 2 : 0) + (motion > 0.008 ? 2 : 0),
  };
  const ranked = Object.entries(sc).sort((a, b) => b[1] - a[1]);
  const [id, v] = ranked[0], gap = v - ranked[1][1];
  return { id, label: GENRES[id].label, confidence: Math.round(clamp(0.45 + gap / 20, 0.45, 0.95) * 100), scores: Object.fromEntries(ranked.map(([k, x]) => [k, +x.toFixed(1)])) };
}

function bestWindow(c, S, D, bd, duration, L = LENGTHS.auto) {
  const { overall, T, rate: B } = S, cur = T[c.type];
  const back = Math.max(45, L.max - 10), fwd = Math.max(16, L.max * 0.35);
  let sC = bd.starts.filter((t) => t >= c.peak - back && t <= c.peak - 3).slice(-16);
  // the clip ends on its payoff: a short beat after the funny part / reaction / catch, not a long tail
  let eC = bd.ends.filter((t) => t >= c.peak + 1.2 && t <= c.peak + Math.min(fwd, 6)).slice(0, 12);
  if (sC.length < 3) sC = [...sC, ...[8, 14, 22, L.lo, L.hi * 0.8].map((d) => Math.max(0, c.peak - d))];
  if (eC.length < 2) eC = [...eC, ...[2, 3.5, 5].map((d) => Math.min(duration, c.peak + d))];
  let best = null, short = null;
  for (const s of sC) for (const e of eC) {
    const dur = e - s;
    if (dur < L.min || dur > L.max) continue;
    const b0 = s * B, b1 = e * B;
    const pk = max(cur, b0, b1), dens = mean(overall, b0, b1);
    const hook = 0.6 * clamp(mean(overall, b0, b0 + 3 * B) / Math.max(0.2, pk), 0, 1) + 0.4 * mean(D.active, s * FR, (s + 3) * FR);
    const dead = 1 - mean(D.active, s * FR, e * FR);
    const lenPen = dur < L.lo ? ((L.lo - dur) / L.lo) * 0.25 : dur > L.hi ? ((dur - L.hi) / 25) * 0.3 : 0;
    const ctx = clamp((c.peak - s) / 6, 0, 1), tail = clamp((e - c.peak) / 2.5, 0, 1);
    // every clip is a small story: a clear intro, a build-up to the payoff, and a real ending
    const arc = storyArc(s, e, c.peak, bd.ix);
    const obj = 0.24 * pk + 0.2 * dens + 0.16 * hook + 0.06 * ctx + 0.04 * tail + 0.08 * (1 - dead) + 0.3 * arc.score - lenPen - (L.auto ? (dur / L.max) * 0.06 : 0);
    if (!best || obj > best.obj) best = { start: s, end: e, obj, arc };
    if (dur <= 24 && (!short || obj > short.obj)) short = { start: s, end: e, obj, arc };
  }
  if (!best) { const want = clamp((L.lo + L.hi) / 2, 18, L.max), s0 = Math.max(0, c.peak - want * 0.7); best = { start: s0, end: Math.min(duration, s0 + want), obj: 0 }; }
  return (L === LENGTHS.auto || L.auto) && short && (short.end - short.start) < (best.end - best.start) - 4 ? [best, short] : [best];
}

const semis = (D, A, f0, f1) => {
  if (!D.pitchMed || !A.pitch) return 0;
  let m = 0; for (let i = Math.max(0, f0); i < Math.min(A.pitch.length, f1); i++) if (A.pitch[i] > 0) m = Math.max(m, 12 * Math.log2(A.pitch[i] / D.pitchMed));
  return m;
};
const quoteOf = (seg, n = 12) => { const w = seg.text.replace(/["“”]/g, '').split(/\s+/); return `“${w.slice(0, n).join(' ')}${w.length > n ? '…' : ''}”`; };

export function scoreClip(c, A, D, V, tr, S) {
  S = S || signalCurves(A, D, V, tr, Math.max(c.end + 1, A.n / FR));
  const B = S.rate, b0 = c.start * B, b1 = c.end * B;
  const f0 = Math.floor(c.start * FR), f1 = Math.floor(c.end * FR), fp = Math.floor(c.peak * FR);
  const dur = c.end - c.start;
  const type = c.type || S.typeAt[Math.floor(c.peak * B)] || 'funny';
  const laugh = max(D.laugh, fp - FR * 2, fp + FR * 3);
  const span = Math.max(1, D.thr - D.floor + 12);
  const peakLoud = clamp((max(A.rms, fp - FR, fp + FR * 2) - D.thr) / span, 0, 1);
  const lift = clamp((max(A.rms, fp - FR, fp + FR * 2) - mean(A.rms, f0, fp - FR)) / 15, 0, 1);
  const silFrac = 1 - mean(D.active, f0, f1);
  const hookAct = mean(D.active, f0, f0 + FR * 3), hookLoud = clamp((mean(A.rms, f0, f0 + FR * 3) - D.thr) / span, 0, 1);
  const cue = textCue(tr, c.start, c.end), hookCue = textCue(tr, c.start, c.start + 4);
  const cuts = V ? V.cuts.filter((t) => t > c.start && t < c.end).length : 0;
  const peakPos = (c.peak - c.start) / dur;
  const hasT = S.hasT;
  const typePk = max(S.T[type], b0, b1), allPk = max(S.overall, b0, b1);
  const excite = max(S.C.excite, b0, b1), crowd = max(S.C.crowd, b0, b1);
  const wps = cue.words / Math.max(1, dur);

  const s = {
    payoff: 100 * clamp(0.4 * typePk + 0.45 * max(S.R[type], b0, b1) + 0.15 * allPk, 0, 1),
    comedy: 100 * clamp(0.55 * laugh + 0.25 * cue.humor + 0.2 * lift, 0, 1),
    hook: 100 * clamp(0.35 * hookAct + 0.2 * hookLoud + 0.25 * Math.max(hookCue.hook, hookCue.q, hookCue.shock, hookCue.humor, hookCue.hot) + 0.2 * clamp(mean(S.overall, b0, b0 + 3 * B) / 0.5, 0, 1), 0, 1),
    retention: 100 * clamp((1 - silFrac * 1.6) * (dur <= 40 ? 1 : 1 - (dur - 40) / 60) * (0.72 + 0.14 * Math.min(1, cuts / 3) + 0.14 * clamp(hasT ? wps / 3 : mean(S.C.rate, b0, b1) + 0.5, 0, 1)), 0, 1),
    emotion: 100 * clamp(0.35 * peakLoud + 0.25 * lift + 0.25 * excite + 0.15 * Math.max(cue.emotion, crowd), 0, 1),
    relate: hasT ? 100 * clamp(0.35 + 0.45 * cue.relate + 0.2 * (/\byou\b/i.test(cue.text) ? 1 : 0), 0, 1) : 50,
    context: 100 * clamp(0.5 + 0.5 * Math.min(1, (c.peak - c.start) / 10), 0, 1),
    replay: 100 * clamp(0.5 * (dur <= 25 ? 1 : 25 / dur) + 0.5 * peakPos, 0, 1),
  };
  // structure: does the clip start and end on whole sentences, and is it a back-and-forth between people?
  let cleanIn = 0.5, cleanOut = 0.5, turns = 0;
  if (tr?.words?.length) {
    const ws = tr.words, i0 = ws.findIndex((w) => w.t1 > c.start + 0.05);
    let i1 = -1; for (let i = ws.length - 1; i >= 0; i--) if (ws[i].t0 < c.end - 0.05) { i1 = i; break; }
    if (i0 >= 0) { const prev = ws[i0 - 1]; cleanIn = !prev || /[.!?…]["”']?$/.test(prev.w) || ws[i0].t0 - prev.t1 > 0.45 ? 1 : 0; }
    if (i1 >= 0) { const nx = ws[i1 + 1]; cleanOut = /[.!?…]["”']?$/.test(ws[i1].w) || !nx || nx.t0 - ws[i1].t1 > 0.45 ? 1 : 0; }
    let lastSp = null; for (let i = Math.max(0, i0); i >= 0 && i <= i1; i++) { const sp = ws[i].sp; if (sp != null && lastSp != null && sp !== lastSp) turns++; if (sp != null) lastSp = sp; }
  } else if (tr?.segments?.length) {
    const sg = tr.segments.filter((x) => x.t1 > c.start && x.t0 < c.end);
    for (let i = 1; i < sg.length; i++) if (sg[i].speaker != null && sg[i].speaker !== sg[i - 1].speaker) turns++;
  }
  const banter = clamp(turns / 4, 0, 1);
  s.context = clamp(s.context * 0.7 + 30 * (0.6 * cleanIn + 0.4 * cleanOut), 0, 100);
  s.retention = clamp(s.retention * 0.85 + 15 * banter, 0, 100);
  s.share = clamp(0.4 * s.payoff + 0.3 * s.emotion + 0.15 * s.relate + 0.15 * (hasT ? 100 * cue.quote : 50), 0, 100);
  // entertainment: is it actually fun or gripping to watch (not just loud)
  s.entertainment = clamp(0.45 * Math.max(s.payoff, s.comedy) + 0.2 * s.emotion + 100 * (0.2 * banter + 0.15 * Math.max(excite, cue.humor > 0 ? 0.6 : 0, cue.story > 0 ? 0.5 : 0)), 0, 100);
  // unexpectedness: a sudden jump in loudness or pitch, a shocked line, a sharp visual change
  const stJ = semis(D, A, fp - FR * 3, fp + FR * 3), cutPk = max(S.C.cuts, b0, b1), moPk = max(S.C.motion, b0, b1);
  s.unexpected = 100 * clamp(0.35 * lift + 0.3 * clamp(Math.max(cue.shock, hookCue.shock), 0, 1) + 0.2 * clamp(stJ / 6, 0, 1) + 0.15 * Math.max(cutPk, moPk * 0.8), 0, 1);
  // visual engagement: movement, cuts and a visible person (neutral when there was no picture analysis)
  s.visual = V ? 100 * clamp(0.45 * mean(S.C.motion, b0, b1) * 1.6 + 0.3 * Math.min(1, cuts / Math.max(1, dur / 8)) + 0.25 * mean(S.C.face, b0, b1) * 1.4, 0, 1) : 50;
  if (c.llm) {
    if (typeof c.llm.payoff !== 'number' && typeof c.llm.comedy === 'number') c.llm.payoff = c.llm.comedy;
    for (const k of Object.keys(s)) if (typeof c.llm[k] === 'number') s[k] = 0.65 * clamp(c.llm[k], 0, 100) + 0.35 * s[k];
  }
  // value (finance): how much usable advice the clip gives — actionable lines, money specifics, numbers,
  // a complete thought that ends cleanly; vague hype and sales pitches lower it
  if (S.genre === 'finance') {
    // cue values are densities (0–1, per ~8 s of the clip)
    let v = 0.32 * cue.advice + 0.25 * cue.money + 0.13 * Math.max(cue.number, cue.insight) + 0.1 * cue.hook + 0.1 * cleanOut + 0.1 * cleanIn;
    if (!hasT) v = 0.35;
    v -= 0.25 * clamp(cue.promo, 0, 2);
    s.value = 100 * clamp(v, 0, 1);
  }
  // viral potential: weighted by the kind of video (see GENRES)
  const W = weightsWith(GENRES[S.genre]?.w || DEFAULT_W, PERF), wsum = Object.values(W).reduce((a, b) => a + b, 0);
  s.total = Object.entries(W).reduce((a, [k, w]) => a + (s[k] ?? 50) * w, 0) / wsum;
  // confidence: how many independent signals agree (and whether the transcript and Claude back it up)
  const agree = [laugh > 0.35, lift > 0.3, cue.humor + cue.shock + cue.hot + cue.emotion + cue.insight > 0, crowd > 0.4, excite > 0.4, stJ > 2, cutPk > 0.4 || moPk > 0.5].filter(Boolean).length;
  s.confidence = 100 * clamp(0.3 + 0.08 * agree + (hasT ? 0.12 : 0) + (c.llm ? 0.2 : 0), 0, 0.97);
  if (c.llm && typeof c.llm.confidence === 'number') s.confidence = 0.6 * clamp(c.llm.confidence, 0, 100) + 0.4 * s.confidence;
  for (const k in s) s[k] = Math.round(s[k]);

  const reasons = [];
  if (c.llm?.reason) reasons.push(c.llm.reason);
  const st = semis(D, A, fp - FR * 3, fp + FR * 3);
  const best = cue.best && cue.best.quote > 0.55 ? cue.best : null;
  if (type === 'funny' || laugh > 0.35) { if (laugh > 0.35) reasons.push(`Laughter detected around ${fmtTime(c.peak)} (confidence ${Math.round(laugh * 100)}%).`); if (cue.humor > 0) reasons.push('Dialogue has joke, reaction or disbelief language.'); }
  if (type === 'hype' || crowd > 0.4) { if (crowd > 0.4) reasons.push('Crowd noise — applause or cheering — peaks inside the clip.'); if (st > 2) reasons.push(`Voice pitch jumps ${Math.round(st)} semitones above the speaker’s normal — genuine excitement.`); else if (excite > 0.5) reasons.push('Voice gets louder and more animated than the rest of the video.'); }
  if (type === 'insight' && best) reasons.push(`Clear, quotable takeaway: ${quoteOf(best)}`);
  if (S.genre === 'finance' && hasT) {
    if (s.value >= 60) reasons.push(`High value: ${[cue.advice && 'actionable advice', cue.money && 'specific money topics', cue.number && 'real numbers'].filter(Boolean).join(', ')}${cleanOut ? ', and it ends on a complete point' : ''}.`);
    if (cue.promo) reasons.push('Contains a sales pitch or promo line — value lowered.');
  }
  if (type === 'story') reasons.push(`A story is set up and pays off at ${fmtTime(c.peak)} — the clip keeps the setup so it makes sense on its own.`);
  if (type === 'hottake') reasons.push(`Strong opinion${best ? `: ${quoteOf(best, 10)}` : ''} — hot takes drive comments and shares.`);
  if (type === 'emotional') reasons.push(`Emotional language${st > 1.5 ? ' with a rising, strained voice' : ''}${max(S.C.face, b0, b1) > 0.4 ? ' on a close-up face' : ''}.`);
  if (type === 'reaction') reasons.push(`A pause, then a sudden ${Math.round(lift * 15)} dB reaction — strong payoff timing.`);
  if (type === 'action') reasons.push(`Fast motion${cuts ? ` and ${cuts} scene change${cuts > 1 ? 's' : ''}` : ''} with loud audio — a visual highlight.`);
  if (lift > 0.4 && type !== 'reaction') reasons.push(`Energy rises ${Math.round(lift * 15)} dB from the buildup into the payoff.`);
  if (hookAct > 0.7) reasons.push(hookCue.hook > 0 ? 'Opens on a hook line — viewers know why to keep watching.' : 'Starts mid-speech with no dead air in the first 3 seconds.');
  else reasons.push('Opening is quiet; a tighter start may improve the hook.');
  if (turns >= 2) reasons.push(`Back-and-forth between ${turns >= 4 ? 'people — quick banter' : 'two people'} (${turns} speaker changes) keeps attention.`);
  if (hasT && !cleanIn) reasons.push('Starts mid-sentence; trimming to the sentence start may read better.');
  if (silFrac > 0.2) reasons.push(`${Math.round(silFrac * 100)}% silence — auto-edit removes the dead gaps.`);
  if (!hasT) reasons.push('No transcript: judged from sound, voice and picture only. Add captions for insight, story and hot-take detection.');
  return { type, scores: s, reasons, laugh, lift, silFrac, cue, crowd, turns };
}

function categorize(m) {
  if (m.llm?.category) return m.llm.category;
  switch (m.type) {
    case 'funny': return m.laugh > 0.5 ? 'Group laughter' : m.cue.humor > 0 ? 'Joke & punchline' : 'Funny moment';
    case 'hype': return m.crowd > 0.4 ? 'Crowd reaction' : 'Hype moment';
    case 'insight': return m.cue.quote > 0.7 ? 'Quotable insight' : 'Key insight';
    case 'story': return 'Story payoff';
    case 'hottake': return m.cue.shock > 0 ? 'Shocking statement' : 'Hot take';
    case 'emotional': return 'Emotional moment';
    case 'reaction': return 'Big reaction';
    case 'action': return 'Action highlight';
    default: return 'Highlight';
  }
}
export function typeFromCategory(cat = '') {
  if (/laugh|joke|funny|sarcas|awkward|meme|comedy|embarrass|misunderstand|fail/i.test(cat)) return 'funny';
  if (/hype|crowd|rage|chaotic|achievement|win|clutch/i.test(cat)) return 'hype';
  if (/insight|advice|lesson|tip|quot|educat/i.test(cat)) return 'insight';
  if (/story|twist/i.test(cat)) return 'story';
  if (/hot take|opinion|shock|controvers|argument/i.test(cat)) return 'hottake';
  if (/emotion|wholesome|sad|heart/i.test(cat)) return 'emotional';
  if (/action|gameplay|stunt/i.test(cat)) return 'action';
  return 'reaction';
}

function titleFor(m, tr, used = new Set()) {
  if (m.llm?.title) return m.llm.title;
  const ix = textIndex(tr);
  if (ix) {
    const spoken = ['insight', 'hottake', 'story', 'emotional'].includes(m.type);
    const near = ix.filter((s) => s.t1 > m.start && s.t0 < m.end && s.nw >= 3 && !used.has(s));
    const fk = { insight: 'insight', hottake: 'hot', story: 'story', emotional: 'emotion' }[m.type], rank = (x) => x.quote + (fk && x.f[fk] ? 0.4 : 0);
    const s = spoken ? near.sort((a, b) => rank(b) - rank(a))[0] : near.sort((a, b) => Math.abs((a.t0 + a.t1) / 2 - m.peak) - Math.abs((b.t0 + b.t1) / 2 - m.peak))[0];
    if (s) { used.add(s); return quoteOf(s, 8); }
  }
  return `${categorize(m)} at ${fmtTime(m.peak)}`;
}

// Question → answer clips: open on a question (the hook) and end as the answer finishes (the payoff).
const LEAD = /^(so|and|but|okay|ok|like|um+|uh+|well|now|alright|right),?$/i;
const endsSentence = (w) => /[.!?…]["”']?$/.test(w);
// Finance value: windows built from whole sentences around a complete piece of advice.
// Each run of sentences is scored on actionable advice, money specifics and numbers (sales pitches count
// against it); the window opens on the sentence that sets the point up and ends after the takeaway.
function adviceMoments(tr, duration, L) {
  const segs = textIndex(tr); if (!segs?.length) return [];
  const sv = (g) => 3 * g.f.advice + 2 * g.f.insight + 1.2 * Math.min(3, g.f.money) + 1.5 * Math.min(2, g.f.number) + g.f.hook - 5 * g.f.promo;
  const cands = [];
  for (let i = 0; i < segs.length; i++) {
    if (sv(segs[i]) <= 0) continue; // opens on something that already carries value
    let best = null, sum = 0, words = 0, top = segs[i];
    for (let j = i; j < segs.length; j++) {
      const g = segs[j];
      if (j > i && g.t0 - segs[j - 1].t1 > 2.5) break; // a long pause ends the thought
      const d = g.t1 - segs[i].t0; if (d > L.max) break;
      sum += sv(g); words += g.nw; if (sv(g) > sv(top)) top = g;
      if (d < L.min) continue;
      // value density, with a gentle preference for a full explanation over a single line
      const v = (sum / Math.sqrt(Math.max(20, words))) * (d >= L.lo && d <= L.hi ? 1.1 : 1);
      if (!best || v > best.v) best = { v, start: Math.max(0, segs[i].t0 - 0.15), end: Math.min(duration, g.t1 + 0.35), peak: (top.t0 + top.t1) / 2 };
    }
    if (best && best.v > 1.2) cands.push(best);
  }
  cands.sort((a, b) => b.v - a.v);
  const out = [];
  for (const c of cands) { if (out.some((o) => Math.min(o.end, c.end) - Math.max(o.start, c.start) > 0)) continue; out.push(c); if (out.length >= 40) break; }
  return out.map((c) => ({ start: c.start, end: c.end, peak: c.peak, type: 'insight', shape: 'emotion', complete: true, advice: true }));
}

function qaMoments(tr, S, duration, L) {
  const ws = tr?.words;
  if (!ws?.length || !ws.some((w) => /\?["”']?$/.test(w.w))) return [];
  const out = [], B = S.rate;
  for (let j = 0; j < ws.length; j++) {
    if (!/\?["”']?$/.test(ws[j].w)) continue;
    let k = j; while (k > 0 && !endsSentence(ws[k - 1].w) && ws[k].t0 - ws[k - 1].t1 < 1.2 && j - k < 40) k--;
    while (k < j && LEAD.test(ws[k].w.replace(/[,.]$/, ''))) k++;
    if (j - k + 1 < 3) continue; // "Why?" on its own is not a hook
    const asker = ws[j].sp, qStart = Math.max(0, ws[k].t0 - 0.1);
    // walk the answer sentence by sentence until it is clearly over
    let end = null, payoff = null, sentStart = j + 1, aStart = ws[j + 1]?.t0, words = 0, complete = false;
    for (let i = j + 1; i < ws.length; i++) {
      const w = ws[i], gap = w.t0 - ws[i - 1].t1;
      const answered = end != null && end - aStart >= 3 && words >= 6 && end - qStart >= L.min - 0.35;
      // over: a long pause, the person who asked speaks again, or the next question starts
      const nextQ = i === sentStart && /\?/.test(ws.slice(i, i + 40).find((x) => endsSentence(x.w))?.w || '');
      if (answered && (gap > 2.2 || nextQ || (asker != null && w.sp === asker && ws[i - 1].sp !== asker))) { complete = true; break; }
      if (w.t1 - qStart > L.max) break;
      words++;
      if (endsSentence(w.w) && !/\?/.test(w.w)) { end = w.t1; payoff = ws[sentStart].t0; sentStart = i + 1; }
      else if (endsSentence(w.w)) sentStart = i + 1;
      if (i === ws.length - 1) complete = end != null;
    }
    if (end == null || end - aStart < 2.5 || words < 6 || end + 0.35 - qStart < L.min) continue;
    const e = Math.min(duration, end + 0.35), peak = clamp(Math.max(payoff, end - 2.5), qStart + 2, e - 0.3);
    // the kind of answer (funny, story, insight…) from the evidence curves over it
    let type = 'insight', bv = -1;
    for (const [t, cur] of Object.entries(S.T)) { const v = max(cur, aStart * B, e * B) * (TYPES[t]?.w || 1); if (v > bv) { bv = v; type = t; } }
    const question = ws.slice(k, j + 1).map((w) => w.w).join(' ').replace(/^\W+/, '');
    out.push({ type, start: qStart, end: e, peak, shape: 'qa', question, complete });
  }
  return out;
}

// "only the parts about pricing" → the words that matter (pricing); a moment matches when it says one of them
const FOCUS_SKIP = new Set('only just the a an and or of to in on about parts part bits bit moments moment clips clip where when they he she it talk talks talking says say said discuss discusses discussing any all with for from that this those these mentions mentioned'.split(' '));
export const focusTerms = (f) => String(f || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !FOCUS_SKIP.has(w));
const saysFocus = (tr, c, terms) => (tr?.words || []).some((w) => w.t0 >= c.start - 0.1 && w.t1 <= c.end + 0.1 && terms.some((t) => { const x = String(w.w).toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); return x.startsWith(t.slice(0, Math.max(4, t.length - 2))); }));
// Second pass on the selected clips only: facial reactions found while tracking faces adjust the scores
export function applyExpressions(c, expr, genre) {
  if (!expr) return false;
  const s = c.scores, lift = (k, v) => { s[k] = Math.round(clamp(s[k] + v, 0, 100)); };
  const strong = Math.max(expr.surprise, expr.happy, expr.anger, expr.fear);
  lift('emotion', 18 * clamp(expr.react - 0.25, 0, 0.75));
  lift('unexpected', 22 * clamp(expr.surprise - 0.2, 0, 0.8));
  lift('entertainment', 12 * clamp(expr.happy - 0.3, 0, 0.7));
  lift('visual', 8 * clamp(strong - 0.3, 0, 0.7));
  const W = weightsWith(GENRES[genre]?.w || DEFAULT_W, PERF), wsum = Object.values(W).reduce((a, b) => a + b, 0);
  s.total = Math.round(Object.entries(W).reduce((a, [k, w]) => a + (s[k] ?? 50) * w, 0) / wsum);
  const what = expr.surprise >= 0.5 ? 'a surprised face' : expr.happy >= 0.6 ? 'someone laughing or smiling' : expr.anger >= 0.5 ? 'an angry reaction' : expr.fear >= 0.5 ? 'a shocked or upset face' : null;
  if (what) c.reasons = [...(c.reasons || []), `Facial reaction: ${what} on camera.`];
  return true;
}
// Feedback: clips you keep (export, post) versus skip shift the ranking of each kind of moment, ±10 points at most
export function prefBoost(prefs, type) {
  const p = prefs?.types?.[type]; if (!p) return 0;
  const n = (p.a || 0) + (p.r || 0); if (n < 3) return 0;
  return 10 * ((p.a || 0) - (p.r || 0)) / (n + 4);
}
export function detectMoments({ A, D, V, tr, duration, llmMoments = [], max: maxN, length = 'auto', focus = '', genre = null, prefs = null }) {
  // Auto: no set number — every moment that clears the quality bar (see below)
  const auto = !maxN; maxN = maxN || Infinity;
  const L = LENGTHS[length] || LENGTHS.auto;
  PERF = activePerf(prefs);
  const G = genre || detectGenre({ A, D, V, tr, duration });
  const S = signalCurves(A, D, V, tr, duration, G.id), B = S.rate; S.genre = G.id;
  const gT = GENRES[G.id]?.types || {};
  const bd = boundaries(D, V, tr, duration);
  const cands = [];
  for (const [type, cur] of Object.entries(S.T)) {
    const pk = [];
    for (let i = 2; i < cur.length - 2; i++) if (cur[i] >= 0.4 && cur[i] >= cur[i - 1] && cur[i] >= cur[i + 1] && cur[i] >= cur[i - 2] && cur[i] >= cur[i + 2]) pk.push({ t: i / B, v: cur[i] });
    pk.sort((a, b) => b.v - a.v);
    const ch = [];
    for (const p of pk) { if (!ch.some((c) => Math.abs(c.t - p.t) < 15)) ch.push(p); if (ch.length >= maxN) break; }
    for (const p of ch) cands.push({ type, peak: p.t });
  }
  // Nothing passed the evidence bar (very flat audio): fall back to the strongest overall peaks
  if (!cands.length) {
    const idx = Array.from(S.overall.keys()).sort((a, b) => S.overall[b] - S.overall[a]);
    for (const i of idx) { const t = i / B; if (t > 6 && !cands.some((c) => Math.abs(c.peak - t) < 20)) cands.push({ type: S.typeAt[i], peak: t }); if (cands.length >= Math.min(5, maxN)) break; }
  }
  const wins = cands.flatMap((c) => bestWindow(c, S, D, bd, duration, lenFor(c.type, L)).map((w) => ({ ...c, ...w, shape: 'emotion' })));
  wins.push(...qaMoments(tr, S, duration, L === LENGTHS.auto ? { min: 10, max: 60, lo: 15, hi: 40 } : L));
  if (G.id === 'finance') wins.push(...adviceMoments(tr, duration, L === LENGTHS.auto ? { min: 12, max: 75, lo: 20, hi: 50 } : L));
  for (const m of llmMoments) {
    // timestamps are checked against the real video: nothing outside it, nothing invented
    if (!(m.start >= 0 && m.start < duration)) continue;
    const start = clamp(m.start, 0, duration), end = clamp(m.end, start + 3, Math.min(duration, start + L.max));
    if (end - start < L.min) continue;
    const shape = m.shape === 'qa' || /question|q&a|answer/i.test(m.category || '') ? 'qa' : 'emotion';
    wins.push({ start, end, peak: clamp(m.peak ?? (start + end) / 2, start, end), type: typeFromCategory(m.category), llm: m, shape, question: m.question, complete: true });
  }
  let scored = wins.map((c) => ({ ...c, ...scoreClip(c, A, D, V, tr, S) }));
  // Focus note: keep only moments that talk about it (when the video has any)
  const terms = focusTerms(focus);
  if (terms.length && tr?.words?.length) { const on = scored.filter((c) => saysFocus(tr, c, terms)); if (on.length) scored = on; }
  // Greedy pick: best score first, no overlaps, gentle push for variety across moment kinds
  // insight clips normally need a Q&A shape; in finance mode advice is the whole point
  const fits = (c) => G.id === 'finance' || c.shape === 'qa' || c.type !== 'insight';
  const strict = scored.filter((c) => fits(c) && c.scores.total >= 25).length >= 3;
  const out = [], seen = {};
  while (out.length < maxN) {
    let bi = -1, bv = -Infinity;
    scored.forEach((c, i) => {
      if (c.used || (strict && !fits(c))) return;
      const v = c.scores.total - 4 * (seen[c.type] || 0) + (c.llm ? 3 : 0) + (c.advice ? 6 : 0) + (G.id === 'finance' ? 0.4 * ((c.scores.value ?? 50) - 50) : 0) + (c.shape === 'qa' ? (c.complete ? 6 : 1) : 0) + 25 * ((gT[c.type] || 1) - 1) + prefBoost(prefs, c.type) + perfBoost(PERF, c);
      if (v > bv) { bv = v; bi = i; }
    });
    if (bi < 0) break;
    const c = scored[bi]; c.used = true;
    const overlap = out.some((o) => { const i = Math.max(0, Math.min(o.end, c.end) - Math.max(o.start, c.start)); return i / Math.min(o.end - o.start, c.end - c.start) > 0.3; });
    const Lc = c.shape === 'qa' || c.llm || c.advice ? L : lenFor(c.type, L);
    if (overlap || c.scores.total < 25 || c.end - c.start < Lc.min - 0.01 || c.end - c.start > (L === LENGTHS.auto ? 90 : Lc.max) + 0.01) continue;
    // the same conversation found twice (different start, same words): keep the stronger one
    const words = clipWords(tr, c);
    if (words.size >= 6 && out.some((o) => jaccard(o.words, words) >= 0.45)) continue;
    c.words = words;
    out.push(c); seen[c.type] = (seen[c.type] || 0) + 1;
  }
  // Auto keeps every clip that clears the viral bar: a solid score, and at least 55% as strong as the video's best moment.
  // A video with 40 great moments gets 40 clips; a flat one gets only its few best (always at least 3 when it has them).
  // Quality over quantity: Auto keeps every clip scoring 60+ (60–69 average, 70+ promising, 80+ strong, 90+ exceptional).
  // A video with no 60+ moment still gets its 3 strongest, marked as below the usual bar.
  if (auto && out.length > 3) {
    // finance value: a clip also has to actually teach something
    const keep = out.filter((c) => c.scores.total >= 60 && (G.id !== 'finance' || (c.scores.value ?? 50) >= 45));
    out.splice(0, out.length, ...(keep.length >= 3 || (G.id === 'finance' && keep.length) ? keep : out.sort((a, b) => b.scores.total - a.scores.total).slice(0, 3)));
  }
  for (const m of out) tidyBounds(m, tr, duration, L === LENGTHS.auto ? 90 : (lenFor(m.type, L).max || 90));
  const usedT = new Set();
  return out.map(({ used, obj, words, ...m }) => {
    // story structure: intro (hook) → middle (build-up) → ending (payoff), kept with the clip
    const a = m.arc || storyArc(m.start, m.end, m.peak, bd.ix);
    const story = { intro: [m.start, m.start + Math.min(3, (m.peak - m.start) * 0.5)], payoff: m.peak, end: m.end, score: Math.round(a.score * 100) };
    const reasons = (m.reasons || []).filter((r) => !(m.tidied && /mid-sentence/.test(r)));
    if (m.tidied) reasons.push('Edges tidied: opens on the start of a sentence and ends on a complete one.');
    if (m.shape === 'qa') reasons.unshift(`Opens on a question${m.question ? ` — “${m.question.slice(0, 70)}${m.question.length > 70 ? '…' : ''}”` : ''} — and ends ${m.complete ? 'as the answer finishes' : 'on the last full sentence of the answer'}.`);
    else if (a.score >= 0.7) reasons.push('Opens on a hook and ends right after the payoff.');
    if (m.scores.total < 60) reasons.push('Below the usual 60 bar — kept because it is one of this video’s strongest moments.');
    const pb = prefBoost(prefs, m.type);
    if (Math.abs(pb) >= 2) reasons.push(pb > 0 ? `Ranked higher: you usually keep ${TYPES[m.type]?.label.toLowerCase() || m.type} clips.` : `Ranked lower: you often skip ${TYPES[m.type]?.label.toLowerCase() || m.type} clips.`);
    const pr = perfReason(PERF, m); if (pr) reasons.push(pr);
    const hookAt = +(m.llm?.hook_t ?? m.start).toFixed(2), payoffAt = +(m.llm?.payoff_t ?? m.peak).toFixed(2);
    const dup = [...(words || [])].sort().slice(0, 4).join('-');
    return { ...m, arc: undefined, story, reasons, category: categorize(m), title: titleFor(m, tr, usedT), hookAt: clamp(hookAt, m.start, m.end), payoffAt: clamp(payoffAt, m.start, m.end), dupKey: dup ? `${m.type}:${dup}` : `${m.type}:${Math.round(m.start)}`, genre: G.id };
  });
}

// Final tidy-up of a clip's edges from the word timings: open on the start of a sentence (not mid-thought),
// finish the sentence that's being said at the end, and cut dead air before the first / after the last word
// on spoken clips. Moves are small (a few seconds) and never push a clip past its length limit.
const SENT_END = /[.!?…]["”']?$/;
export function tidyBounds(m, tr, duration, maxLen = 90) {
  const ws = tr?.words; if (!ws?.length) return m;
  const isStart = (i) => i === 0 || SENT_END.test(ws[i - 1].w) || ws[i].t0 - ws[i - 1].t1 >= 0.45;
  const isEnd = (i) => i === ws.length - 1 || SENT_END.test(ws[i].w) || ws[i + 1].t0 - ws[i].t1 >= 0.45;
  let i0 = ws.findIndex((w) => w.t1 > m.start + 0.05);
  let i1 = -1; for (let i = ws.length - 1; i >= 0; i--) if (ws[i].t0 < m.end - 0.05) { i1 = i; break; }
  if (i0 < 0 || i1 < i0) return m;
  const before = [m.start, m.end];
  // start: back to the sentence start (up to 4 s), otherwise forward to the next one (up to 2.5 s)
  if (!isStart(i0) || ws[i0].t0 < m.start - 0.05) {
    let j = i0; while (j > 0 && !isStart(j) && ws[i0].t0 - ws[j - 1].t0 <= 4) j--;
    if (isStart(j) && m.end - (ws[j].t0 - 0.12) <= maxLen) i0 = j;
    else { let k = i0; while (k < i1 && !isStart(k) && ws[k].t0 - ws[i0].t0 <= 2.5) k++; if (isStart(k) && k < i1) i0 = k; }
    m.start = Math.max(0, ws[i0].t0 - 0.12);
  } else if (ws[i0].t0 - m.start > 0.6) m.start = Math.max(0, ws[i0].t0 - 0.15); // dead air before the first word
  // end: finish the sentence being said (up to 4 s more)
  if (!isEnd(i1)) {
    let j = i1; while (j < ws.length - 1 && !isEnd(j) && ws[j + 1].t1 - ws[i1].t1 <= 4) j++;
    if (isEnd(j) && ws[j].t1 + 0.3 - m.start <= maxLen) { i1 = j; m.end = Math.min(duration, ws[j].t1 + 0.3); }
  }
  // spoken clips end with the last word; funny / reaction / hype keep their tail for the laugh or reaction
  if (['insight', 'story', 'hottake', 'emotional'].includes(m.type) && m.end - ws[i1].t1 > 0.8) m.end = Math.min(duration, ws[i1].t1 + 0.4);
  if (m.peak != null) m.peak = clamp(m.peak, m.start, m.end);
  if (Math.abs(before[0] - m.start) > 0.05 || Math.abs(before[1] - m.end) > 0.05) m.tidied = true;
  return m;
}

// content words spoken inside a clip (for duplicate detection)
const STOP = new Set('the a an and or but so to of in on at for with is it its it’s that this was were be been are am i you he she we they me my your our their them his her not no yes do did does have has had just like really very what when where who why how there here then than if as by from up out about all can get got go going know think yeah okay oh um uh well right'.split(' '));
function clipWords(tr, c) {
  const s = new Set();
  for (const w of tr?.words || []) { if (w.t1 < c.start || w.t0 > c.end) continue; const x = String(w.w).toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); if (x.length > 2 && !STOP.has(x)) s.add(x); }
  return s;
}
const jaccard = (a, b) => { if (!a?.size || !b?.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / (a.size + b.size - n); };

/* ---------------- LLM moment understanding (optional) ---------------- */
const GENRE_BRIEF = {
  gaming: 'funny interactions, unexpected deaths, clutch plays, rage reactions, glitches, impressive plays, unexpected encounters, chaos, comedic failures, streamer reactions',
  podcast: 'surprising revelations, controversial opinions, powerful statements, heated debates, funny conversations, emotional stories, valuable advice, unexpected answers, relatable experiences',
  entertainment: 'unexpected situations, pranks, funny reactions, awkward moments, dramatic events, transformations, emotional interactions, visually satisfying moments',
  education: 'counterintuitive advice, valuable insights, common misconceptions, powerful explanations, practical strategies, surprising facts, strong storytelling',
  finance: 'the most valuable moments: someone giving specific, actionable money advice or genuinely useful information (investing, saving, budgeting, debt, tax, income, business, wealth-building), explained clearly enough to act on — rules of thumb, step-by-step plans, common money mistakes and how to avoid them, numbers and examples, counterintuitive truths. Each clip must contain the complete piece of advice: start where the point is set up, end after the takeaway is fully stated. Skip vague motivation, hype, small talk, sales pitches, course or sponsor plugs, and anything that only makes sense with earlier context. Do not add or change any advice — only select what was said. Score each moment also on "value" (0-100: how useful and actionable the information is to a viewer)',
};
// What this creator's own channel shows (learn.js), told to Claude as a preference, never as a rule
function channelBrief(settings) {
  const P = activePerf(settings?.prefs); if (!P) return '';
  const lines = P.insights.filter((i) => i.tone !== 'idea').map((i) => i.text.replace(/ — .*$/, ''));
  return lines.length ? `On this creator's channel (${P.n} posted clips, real view counts): ${lines.join('; ')}. When two moments are otherwise equal, prefer what has worked for them.\n` : '';
}
export async function llmMoments({ tr, D, V, duration, title, settings, focus = '', length = 'auto', genre = null }) {
  const lines = tr.segments.map((s) => `[${s.t0.toFixed(1)}-${s.t1.toFixed(1)}]${s.speaker ? ` (${s.speaker})` : ''} ${s.text}`);
  let transcript = lines.join('\n');
  if (transcript.length > 300000) transcript = transcript.slice(0, 300000);
  const events = [];
  for (let i = 0; i < D.laugh.length; i += FR) if (D.laugh[i] > 0.45) events.push(`laughter≈${(i / FR).toFixed(0)}s`);
  (V?.cuts || []).slice(0, 300).forEach((t) => events.push(`cut@${t.toFixed(0)}s`));
  const prompt = `You are an expert short-form video editor who understands what makes clips perform on TikTok, Reels and Shorts: humour, hooks, storytelling, emotion, insight, controversy and hype.
Video: "${title}" (${Math.round(duration)}s).
Acoustic/visual events detected locally: ${events.slice(0, 400).join(', ') || 'none'}.
Timestamped transcript:
${transcript}

${genre ? `This looks like a ${GENRES[genre]?.label || genre} video: prioritise ${GENRE_BRIEF[genre] || 'the most entertaining moments'}.\n` : ''}${channelBrief(settings)}Quality over quantity: only moments a viewer who has never seen this creator would still enjoy. Humour can exist without laughter (sarcasm, irony, awkward silences, unexpected answers, contradictions) and laughter alone does not make a moment funny. Every clip is a small story: hook → build-up → payoff (→ reaction). Never cut before the punchline or the reaction, never drop the context that makes it land, and use the shortest length that keeps all of that (about 8–15s quick jokes, 15–30s reactions, 30–60s stories and conversations, up to 90s only when the context needs it). Start on the strongest natural opening — no greetings, pauses or slow intros — without changing what was meant. Do not invent dialogue or events: every timestamp must come from the transcript.
Find the BEST standalone moments. Every clip must have one of exactly two shapes:
1. "qa" — it opens on a question (anyone asks it) and ends right as the answer finishes. The end of the answer is the payoff. Never cut the answer short and never run past it.
2. "emotion" — it opens on a hook line and ends 1–4 seconds after an emotional payoff: the funny part or punchline, a big reaction, a shocking line, the catch or twist, a hype moment.
Every clip is edited as question → answer: the hook is ALWAYS a question about what this specific clip is about, and the clip's payoff is the answer to it.
Each clip must make sense on its own and be ${(LENGTHS[length] || LENGTHS.auto).min}–${(LENGTHS[length] || LENGTHS.auto).max}s.${focus ? ` ONLY pick moments about: ${String(focus).slice(0, 200)}.` : ''} No overlapping clips. Vary the kinds when the video allows.
Return ONLY JSON: {"moments":[{"start":s,"end":s,"peak":s,"shape":"qa or emotion","question":"for qa: the question as asked","hook":"text shown over the first 3 seconds: ALWAYS a question ending in "?", max 9 words, specific to this clip's subject (names, things, numbers it mentions) and answered by its payoff without giving it away — for qa the question as asked, shortened; for emotion e.g. ‘Why did he quit his dream job?’ — never generic like ‘Wait for the end’","title":"short hooky title (max 8 words)","category":"one of: Joke & punchline, Funny moment, Group laughter, Sarcasm, Awkward moment, Key insight, Quotable insight, Story payoff, Plot twist, Emotional moment, Hot take, Shocking statement, Argument, Big reaction, Hype moment, Crowd reaction, Impressive achievement, Action highlight, Relatable moment, Meme moment","reason":"one sentence on why it works","payoff":0-100,"comedy":0-100,"hook":0-100,"retention":0-100,"emotion":0-100,"share":0-100,"relate":0-100,"context":0-100,"replay":0-100,"entertainment":0-100,"unexpected":0-100,"visual":0-100,"confidence":0-100,"hook_t":s,"payoff_t":s}]} with every moment that is genuinely worth posting — roughly a 60+ out of 100 — and no weak filler (no fixed number, up to 40), sorted best first. "payoff" is how strong the moment's main appeal is (whatever kind it is); "hook_t" is when the opening hook is said and "payoff_t" when the punchline, reveal or reaction lands (both inside the clip); "context" is whether it makes sense to someone who has not seen the video; "confidence" is how sure you are. Before answering, check each clip once more: it makes sense on its own, opens strongly, delivers its payoff, has no dead space, and is not a duplicate of another clip. Scores are honest estimates, not predictions of views.`;
  const r = await netFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': settings.claudeKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: settings.claudeModel || 'claude-opus-5-5', max_tokens: 12000, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!r.ok) throw new Error(`Claude request failed (${r.status}): ${(await r.text()).slice(0, 160)}`);
  const j = await r.json();
  const txt = j.content?.map((c) => c.text || '').join('') || '';
  const m = txt.match(/\{[\s\S]*\}/);
  if (!m) return [];
  const parsed = JSON.parse(m[0]);
  return (parsed.moments || []).filter((x) => isFinite(x.start) && isFinite(x.end) && x.end > x.start);
}
