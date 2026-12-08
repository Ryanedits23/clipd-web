// Learns from your own channel: which clips actually got views, and feeds that back into how new clips are picked.
// Only real numbers: posts made from clipd clips, with views from YouTube (Sync on Earn / Channel), at least 2 days old.
// Small, explainable nudges that grow with the number of posts. Estimates, not guarantees.
import { TYPES } from './analysis.js';

export const MIN_POSTS = 5;              // below this there's nothing honest to say
const FULL = 20;                         // posts for half strength (confidence = n / (n + FULL))
const MIN_AGE = 2 * 864e5;               // Shorts views settle after a couple of days
const SIGNALS = { hook: 'strong hooks', entertainment: 'entertainment', retention: 'holding attention', emotion: 'emotion', payoff: 'a clear payoff', share: 'shareable moments', unexpected: 'surprises', context: 'context', visual: 'visual action', value: 'useful advice' };
const LENS = [[0, 20, 'under 20s'], [20, 35, '20–35s'], [35, 60, '35–60s'], [60, 1e9, 'over 60s']];

const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0; };
const ranks = (a) => { const o = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]), r = []; o.forEach(([, i], k) => { r[i] = k; }); return r; };
function spearman(x, y) {
  const n = x.length; if (n < 4) return 0;
  const rx = ranks(x), ry = ranks(y), mx = (n - 1) / 2;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { const a = rx[i] - mx, b = ry[i] - mx; num += a * b; dx += a * a; dy += b * b; }
  return dx && dy ? num / Math.sqrt(dx * dy) : 0;
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const x = (r) => `${r >= 10 ? Math.round(r) : r.toFixed(1)}×`;
const label = (t) => TYPES[t]?.label || t;

// posts (from Earn) + clips (from your projects) → what's working
export function learnFrom(posts, clips, now = Date.now()) {
  const byId = new Map(clips.map((c) => [c.id, c]));
  const rows = [];
  for (const p of posts || []) {
    const c = byId.get(p.clipId); if (!c || typeof p.views !== 'number') continue;
    const at = p.publishedAt || Date.parse(p.date || '') || 0;
    if (!at || now - at < MIN_AGE) continue;
    rows.push({ c, p, views: p.views, len: Math.max(0, (c.end || 0) - (c.start || 0)) });
  }
  const n = rows.length, out = { at: now, n, ready: n >= MIN_POSTS, types: {}, w: {}, len: null, insights: [], top: [] };
  if (!out.ready) return out;
  const conf = n / (n + FULL), med = Math.max(1, median(rows.map((r) => r.views)));
  out.conf = +conf.toFixed(2); out.median = med;
  // kinds of moment: typical views of the kind vs your typical views
  const byType = {};
  for (const r of rows) if (r.c.type) (byType[r.c.type] ||= []).push(r.views);
  for (const [t, v] of Object.entries(byType)) {
    if (v.length < 2) continue;
    const ratio = Math.max(1, median(v)) / med;
    out.types[t] = { n: v.length, ratio: +ratio.toFixed(2), boost: +clamp(10 * Math.log2(ratio) * conf * Math.min(1, v.length / 3), -10, 10).toFixed(1) };
  }
  // the parts of the score: which ones line up with views on your channel
  const lv = rows.map((r) => Math.log1p(r.views));
  const cors = [];
  for (const k of Object.keys(SIGNALS)) {
    const have = rows.map((r, i) => [r.c.scores?.[k], lv[i]]).filter(([s]) => typeof s === 'number');
    if (have.length < 6) continue;
    const rho = spearman(have.map((a) => a[0]), have.map((a) => a[1]));
    out.w[k] = +clamp(1 + 0.9 * rho * conf, 0.6, 1.5).toFixed(2);
    cors.push([k, rho, have.length]);
  }
  // length
  const lb = LENS.map(([a, b, name]) => { const v = rows.filter((r) => r.len >= a && r.len < b).map((r) => r.views); return { a, b, name, n: v.length, ratio: v.length ? Math.max(1, median(v)) / med : 0 }; });
  const best = lb.filter((l) => l.n >= 3).sort((p, q) => q.ratio - p.ratio)[0];
  if (best && best.ratio >= 1.25) out.len = { min: best.a, max: best.b, name: best.name, n: best.n, ratio: +best.ratio.toFixed(2), boost: +clamp(6 * conf * 2, 0, 6).toFixed(1) };
  // what to tell you, with the numbers behind it
  const ts = Object.entries(out.types).sort((a, b) => b[1].ratio - a[1].ratio);
  const [hi] = ts, lo = ts.at(-1);
  if (hi && hi[1].ratio >= 1.25) out.insights.push({ tone: 'good', text: `${label(hi[0])} clips get ${x(hi[1].ratio)} your usual views (${hi[1].n} posts) — clipd now ranks them higher.` });
  if (lo && lo !== hi && lo[1].ratio <= 0.8) out.insights.push({ tone: 'bad', text: `${label(lo[0])} clips get ${x(lo[1].ratio)} your usual views (${lo[1].n} posts) — ranked a little lower.` });
  if (out.len) out.insights.push({ tone: 'good', text: `Clips ${out.len.name} do best: ${x(out.len.ratio)} your usual views (${out.len.n} posts).` });
  const strong = cors.filter(([, r]) => r >= 0.3).sort((a, b) => b[1] - a[1])[0];
  if (strong) out.insights.push({ tone: 'good', text: `Your best performers score high on ${SIGNALS[strong[0]]} — it now counts for more in the score.` });
  const weak = cors.filter(([, r]) => r <= -0.3).sort((a, b) => a[1] - b[1])[0];
  if (weak) out.insights.push({ tone: 'bad', text: `${SIGNALS[weak[0]][0].toUpperCase()}${SIGNALS[weak[0]].slice(1)} hasn't brought views on your channel — it counts for less now.` });
  if (!out.insights.length) out.insights.push({ tone: 'idea', text: 'No clear pattern yet — your clips perform about the same whatever their kind or length.' });
  out.top = [...rows].sort((a, b) => b.views - a.views).slice(0, 3).map((r) => ({ title: r.p.ytTitle || r.c.title || 'Clip', views: r.views, type: r.c.type, url: r.p.url }));
  return out;
}

// Recompute from what's stored and save it with your settings, where clip analysis picks it up
// (state / setSettings come from store.js; passed in so clip analysis can use this file without the store)
export async function updateLearning(posts, { state, setSettings }) {
  if (!state.settings) return null;
  const clips = (state.projects || []).flatMap((p) => p.clips || []);
  const m = learnFrom(posts, clips);
  const P = (state.settings.prefs ||= { types: {}, seen: {} });
  const old = P.perf;
  P.perf = m;
  if (JSON.stringify({ ...old, at: 0 }) !== JSON.stringify({ ...m, at: 0 })) await setSettings(state.settings);
  return m;
}
export async function setLearningOn(on, { state, setSettings }) {
  const P = (state.settings.prefs ||= { types: {}, seen: {} });
  P.perfOff = !on; await setSettings(state.settings);
}

// Used by analysis: the learned nudges, or null when off / not enough data
export function activePerf(prefs) { return prefs && !prefs.perfOff && prefs.perf?.ready ? prefs.perf : null; }
export function weightsWith(W, perf) {
  if (!perf?.w) return W;
  return Object.fromEntries(Object.entries(W).map(([k, w]) => [k, w * (perf.w[k] ?? 1)]));
}
export function perfBoost(perf, c) {
  if (!perf) return 0;
  let b = perf.types?.[c.type]?.boost || 0;
  const L = perf.len, len = (c.end || 0) - (c.start || 0);
  if (L && len >= L.min && len < L.max) b += L.boost;
  return b;
}
export function perfReason(perf, c) {
  if (!perf) return null;
  const t = perf.types?.[c.type];
  if (t && Math.abs(t.boost) >= 2) return t.boost > 0 ? `Ranked higher: ${label(c.type).toLowerCase()} clips get ${x(t.ratio)} your usual views on your channel.` : `Ranked lower: ${label(c.type).toLowerCase()} clips get ${x(t.ratio)} your usual views on your channel.`;
  const L = perf.len, len = (c.end || 0) - (c.start || 0);
  if (L && len >= L.min && len < L.max) return `Ranked higher: clips ${L.name} do best on your channel (${x(L.ratio)} your usual views).`;
  return null;
}
