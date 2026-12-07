// Sound effects for edits. Built-in sounds are synthesised here with simple signal processing
// (filtered noise sweeps, decaying sine waves) — no samples, no AI. Your own SFX library is preferred
// when it has a matching sound (named whoosh, impact, pop…).
import { state } from './store.js';
import { uid } from './ui.js';
import { srcToTl, timelineDur } from './autoedit.js';

const SR = 48000;
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;

// State-variable band-pass whose centre frequency can change every sample.
function bandNoise(n, freqAt, q = 2.2, env = () => 1) {
  const out = new Float32Array(n); let lo = 0, bp = 0;
  for (let i = 0; i < n; i++) {
    const f = 2 * Math.sin(Math.PI * Math.min(freqAt(i / n), SR / 6) / SR);
    const hp = rnd() - lo - bp / q; bp += f * hp; lo += f * bp;
    out[i] = bp * env(i / n);
  }
  return out;
}
const norm = (x, peak = 0.9) => { let m = 0; for (const v of x) m = Math.max(m, Math.abs(v)); if (m) for (let i = 0; i < x.length; i++) x[i] *= peak / m; return x; };
const fadeOut = (x, ms = 8) => { const k = Math.floor((SR * ms) / 1000); for (let i = 0; i < k; i++) x[x.length - 1 - i] *= i / k; return x; };

const SYNTH = {
  whoosh: () => { seed = 7; const d = 0.55, n = SR * d; return norm(bandNoise(n, (p) => 250 + 2600 * Math.sin(Math.PI * p) ** 1.5, 1.6, (p) => Math.sin(Math.PI * Math.min(1, p * 1.15)) ** 2)); },
  swish: () => { seed = 11; const n = SR * 0.28; return norm(bandNoise(n, (p) => 900 + 5200 * p, 1.4, (p) => Math.sin(Math.PI * p) ** 2.5), 0.75); },
  riser: () => {
    seed = 3; const d = 1.4, n = SR * d, x = bandNoise(n, (p) => 300 + 4200 * p * p, 3, (p) => p ** 2.2);
    let ph = 0; for (let i = 0; i < n; i++) { const p = i / n; ph += (2 * Math.PI * (180 + 900 * p * p)) / SR; x[i] = x[i] * 0.6 + Math.sin(ph) * 0.25 * p ** 2; }
    return fadeOut(norm(x, 0.8), 15);
  },
  impact: () => {
    seed = 5; const d = 1.1, n = SR * d, x = new Float32Array(n); let ph = 0;
    for (let i = 0; i < n; i++) { const t = i / SR; ph += (2 * Math.PI * (48 + 90 * Math.exp(-t * 18))) / SR; x[i] = Math.sin(ph) * Math.exp(-t * 3.6); }
    const click = bandNoise(Math.floor(SR * 0.08), () => 1800, 0.8, (p) => (1 - p) ** 3);
    for (let i = 0; i < click.length; i++) x[i] += click[i] * 0.5;
    return fadeOut(norm(x, 0.95), 30);
  },
  pop: () => { const n = Math.floor(SR * 0.11), x = new Float32Array(n); let ph = 0; for (let i = 0; i < n; i++) { const t = i / SR; ph += (2 * Math.PI * (380 + 900 * Math.exp(-t * 60))) / SR; x[i] = Math.sin(ph) * Math.exp(-t * 38); } return fadeOut(norm(x, 0.8)); },
  ding: () => { const d = 1.2, n = SR * d, x = new Float32Array(n); const P = [[1, 1, 2.2], [2.76, 0.5, 3.5], [5.4, 0.25, 6], [8.93, 0.12, 9]]; for (let i = 0; i < n; i++) { const t = i / SR; let s = 0; for (const [m, a, k] of P) s += a * Math.sin(2 * Math.PI * 1318 * m * t) * Math.exp(-t * k); x[i] = s * Math.min(1, t * 400); } return fadeOut(norm(x, 0.6), 30); },
  scratch: () => { seed = 13; const d = 0.42, n = SR * d; return fadeOut(norm(bandNoise(n, (p) => 700 + 1500 * Math.abs(Math.sin(p * Math.PI * 3.2)), 5, (p) => (Math.sin(p * Math.PI * 3.2) ** 2) * 0.4 + 0.6 * (1 - p)), 0.75)); },
};
export const BUILTIN = {
  whoosh: 'Whoosh', swish: 'Swish', riser: 'Riser', impact: 'Impact', pop: 'Pop', ding: 'Ding', scratch: 'Record scratch',
};
const LEN = { whoosh: 0.55, swish: 0.28, riser: 1.4, impact: 1.1, pop: 0.11, ding: 1.2, scratch: 0.42 };

const cache = new Map();
export function synthBuffer(ac, name) {
  if (!SYNTH[name]) return null;
  if (!cache.has(name)) cache.set(name, SYNTH[name]());
  const data = cache.get(name), b = ac.createBuffer(1, data.length, SR);
  b.copyToChannel(data, 0);
  return b;
}
export const isBuiltin = (key) => typeof key === 'string' && key.startsWith('sfx:');

// The user's own sounds by kind, matched from file names / folders
const KIND_RE = {
  whoosh: /whoosh|woosh|swoosh|transition|swipe/i, swish: /swish|swipe|whip/i, riser: /riser|rise|build ?up|uplift/i,
  impact: /impact|boom|hit|bass ?drop|slam|thud/i, pop: /\bpop|bubble|click|blip/i, ding: /ding|bell|chime/i, scratch: /scratch|rewind/i,
};
function libraryFor(kind) {
  return (state.music || []).filter((t) => t.kind === 'sfx' && KIND_RE[kind].test(`${t.folder || ''} ${t.name || ''} ${t.path || ''}`));
}
function sound(kind, i) {
  const own = libraryFor(kind);
  if (own.length) { const t = own[i % own.length]; return { key: t.blobKey, trackId: t.id, name: t.name, dur: t.duration }; }
  return { key: 'sfx:' + kind, name: BUILTIN[kind], dur: LEN[kind] };
}

// How busy the sound design is per editing style (minimum seconds between effects)
const GAP = { natural: 4, viral: 1.6, energy: 1.1, meme: 1 };
const VOL = { whoosh: 0.32, swish: 0.28, riser: 0.3, impact: 0.5, pop: 0.3, ding: 0.28, scratch: 0.45 };

// Places effects where the reference edits use them: an impact on each punchline punch-in, a swish on
// zoom cuts, a pop on "*LAUGHS*"-style tags and the hardest emphasised words; for rankings a whoosh into
// every entry, a pop as each list line fills in, and a riser into #1.
export function autoSfx(edit, { style = 'viral', force = false } = {}) {
  if (!force && state.settings?.autoSfx === false) return [];
  const T = timelineDur(edit), cand = [];
  const add = (t, kind, pri) => { if (t >= 0 && t < T - 0.05) cand.push({ t, kind, pri }); };
  const rank = edit.overlays?.find((o) => o.type === 'ranking');
  if (rank) {
    rank.marks.forEach((m, i) => {
      if (m.at > 0.3) add(m.at - 0.18, 'whoosh', 5);
      add(m.at + 0.05, 'pop', 4);
      if (i === rank.marks.length - 1 && m.at > 2) add(m.at - 1.35, 'riser', 6);
    });
  }
  // whip and zoom transitions get a swish on the cut
  if (edit.transition === 'whip' || edit.transition === 'zoom') { let acc = 0; edit.segments.forEach((sg, i) => { if (i) add(acc - 0.08, 'swish', 2); acc += sg.freeze ?? (sg.src1 - sg.src0) / sg.speed; }); }
  const punches = edit.zooms.filter((z) => z.kind === 'punch').sort((a, b) => b.zoom - a.zoom);
  punches.forEach((z, i) => add(z.t, i === 0 || rank ? 'impact' : 'swish', i === 0 ? 7 : 3));
  if (style !== 'natural') edit.zooms.filter((z) => z.kind === 'cut').forEach((z) => add(z.t - 0.06, 'swish', 2));
  for (const it of edit.captions?.items || []) {
    const tl = srcToTl(edit, it.s0); if (tl == null) continue;
    if (it.tag) add(tl, 'pop', 5);
    else if (style === 'energy' || style === 'meme') { const w = it.words.find((x) => x.em && /!$/.test(x.w)); if (w) { const t = srcToTl(edit, w.s0); if (t != null) add(t, 'pop', 1); } }
  }
  // keep the strongest, spaced out, so dialogue stays clear
  const gap = GAP[style] ?? 1.6, picked = [];
  for (const c of cand.sort((a, b) => b.pri - a.pri || a.t - b.t)) {
    const need = (k) => (k === 'riser' || c.kind === 'riser' ? 0.15 : gap);
    if (picked.every((p) => Math.abs(p.t - c.t) >= need(p.kind) || (c.kind === 'riser' && p.t > c.t))) picked.push(c);
  }
  const n = {};
  return picked.sort((a, b) => a.t - b.t).map((c) => ({ id: uid(), ...sound(c.kind, (n[c.kind] = (n[c.kind] || 0) + 1) - 1), t: +c.t.toFixed(3), volume: VOL[c.kind], auto: true }));
}
