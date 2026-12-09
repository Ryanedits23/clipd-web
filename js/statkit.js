// Shared chart pieces and post-level analytics for the Channel page (YouTube, TikTok, Instagram).
// Every figure is computed from the account's own posts; nothing is estimated from outside data.
import { h, fmtDur } from './ui.js';

const nf = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
export const num = (n) => (n == null || Number.isNaN(+n) ? '—' : nf.format(+n));
export const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export const cap = (x) => String(x || '').toLowerCase().replace(/_/g, ' ').replace(/^\w/, (m) => m.toUpperCase());
export const region = (() => { try { const dn = new Intl.DisplayNames(['en'], { type: 'region' }); return (c) => (c === 'ZZ' ? 'Unknown' : dn.of(c) || c); } catch { return (c) => c; } })();

// Line chart with a hover readout. pts: [{ label, v }]
let gid = 0;
export function chart(pts, fmt = num, aria = 'Chart') {
  const W = 640, H = 140, max = Math.max(1, ...pts.map((p) => p.v)), min = Math.min(0, ...pts.map((p) => p.v)), span = max - min || 1, g = `ytg${++gid}`;
  const xy = pts.map((p, i) => [(i / Math.max(1, pts.length - 1)) * W, H - 8 - ((p.v - min) / span) * (H - 20)]);
  const line = xy.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
  const tip = h('div', { class: 'yt-tip', hidden: true }), dot = h('i', { class: 'yt-dot', hidden: true });
  const el = h('div', { class: 'yt-chart', html: `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${aria}"><defs><linearGradient id="${g}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8B6CFF" stop-opacity=".3"/><stop offset="1" stop-color="#8B6CFF" stop-opacity="0"/></linearGradient></defs><path d="${line}L${W},${H}L0,${H}Z" fill="url(#${g})"/><path d="${line}" fill="none" stroke="#8B6CFF" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>` });
  el.append(dot, tip);
  el.onpointermove = (e) => {
    const r = el.getBoundingClientRect(), i = Math.max(0, Math.min(pts.length - 1, Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1))));
    const p = pts[i]; if (!p) return;
    const x = (xy[i][0] / W) * r.width, y = (xy[i][1] / H) * r.height;
    tip.hidden = dot.hidden = false; tip.replaceChildren(h('b', {}, fmt(p.v)), h('span', {}, p.label));
    tip.style.transform = `translate(${Math.min(Math.max(x - 60, 0), r.width - 120)}px, ${Math.max(0, y - 52)}px)`; dot.style.transform = `translate(${x - 4}px, ${y - 4}px)`;
  };
  el.onpointerleave = () => { tip.hidden = dot.hidden = true; };
  return el;
}
// Column per item (views of each post, oldest to newest)
export function bars(items, onPick, unit = 'views') {
  const max = Math.max(1, ...items.map((x) => x.v));
  return h('div', { class: 'yt-cols', role: 'list' }, ...items.map((x) => h('button', { class: `yt-col${x.alt ? ' alt' : ''}`, role: 'listitem', title: `${x.label}: ${num(x.v)} ${unit}`, onclick: () => onPick?.(x.ref) }, h('i', { style: `--h:${Math.max(2, (x.v / max) * 100).toFixed(1)}%` }))));
}
// Horizontal share bars: each row's share of the total
export const share = (list, key, label, val = 'views') => {
  const tot = list.reduce((a, r) => a + (r[val] || 0), 0) || 1;
  return h('div', { class: 'yt-bars' }, ...list.map((r) => h('div', { class: 'yt-bar' }, h('span', { title: label(r[key]) }, label(r[key])), h('i', { style: `--w:${(((r[val] || 0) / tot) * 100).toFixed(1)}%` }), h('b', {}, `${Math.round(((r[val] || 0) / tot) * 100)}%`))));
};
// Ranked bars with their own value (not a share): rows [{ label, v, sub }]
export const ranked = (list, fmt = num) => {
  const max = Math.max(1, ...list.map((r) => r.v));
  return h('div', { class: 'yt-bars' }, ...list.map((r) => h('div', { class: 'yt-bar', title: r.sub || '' }, h('span', { title: r.label }, r.label), h('i', { style: `--w:${((r.v / max) * 100).toFixed(1)}%` }), h('b', {}, fmt(r.v)))));
};
export const card = (title, sub, ...body) => h('section', { class: 'yt-card' }, h('h3', {}, title), sub ? h('p', { class: 'muted small' }, sub) : null, ...body);
// A grid of labelled figures; rows with no value are left out
export const figures = (rows) => {
  const r = rows.filter((x) => x && x[1] != null && x[1] !== '—');
  return r.length ? h('div', { class: 'yt-figs' }, ...r.map(([l, v, s]) => h('div', {}, h('span', { class: 'lbl' }, l), h('strong', {}, v), s ? h('em', {}, s) : null))) : null;
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const tags = (t) => [...new Set((String(t || '').match(/#[\p{L}\p{N}_]+/gu) || []).map((x) => x.toLowerCase()))];
const LEN = [[0, 15, 'Under 15 s'], [15, 30, '15–30 s'], [30, 60, '30–60 s'], [60, 180, '1–3 min'], [180, 600, '3–10 min'], [600, 1200, '10–20 min'], [1200, Infinity, '20 min +']];

// Post-level breakdowns from a list of posts: { views, likes, comments, shares, published (ms), dur (s), title }
// key: the number to compare posts by ('views', or 'likes' when views aren't shared)
export function postBreakdowns(V, key = 'views') {
  const P = V.filter((v) => v[key] != null && v.published && Date.now() - v.published > 2 * 864e5); // posts still picking up views are left out
  if (P.length < 4) return [];
  const out = [], typ = median(P.map((v) => v[key]));
  const group = (fn) => { const m = new Map(); for (const v of P) { const k = fn(v); if (k == null) continue; (m.get(k) || m.set(k, []).get(k)).push(v[key]); } return m; };
  const note = (m) => `median ${key} per post`;
  // weekday and hour posted (local time)
  const wd = group((v) => new Date(v.published).getDay());
  if (wd.size >= 3) out.push(card('Best day to post', `${note()} by the day you posted · ${P.length} posts`, ranked(DAYS.map((d, i) => ({ label: d, v: wd.has(i) ? median(wd.get(i)) : 0, sub: `${wd.get(i)?.length || 0} posts` })))));
  const hr = group((v) => Math.floor(new Date(v.published).getHours() / 3));
  if (hr.size >= 3) out.push(card('Best time to post', `${note()} by the time you posted (your time zone)`, ranked([...Array(8)].map((_, i) => ({ label: `${String(i * 3).padStart(2, '0')}:00–${String(i * 3 + 3).padStart(2, '0')}:00`, v: hr.has(i) ? median(hr.get(i)) : 0, sub: `${hr.get(i)?.length || 0} posts` })))));
  // length
  const ln = group((v) => (v.dur ? LEN.findIndex(([a, b]) => v.dur >= a && v.dur < b) : null));
  if (ln.size >= 2) out.push(card('Best length', `${note()} by video length`, ranked([...ln.keys()].sort((a, b) => a - b).map((i) => ({ label: LEN[i][2], v: median(ln.get(i)), sub: `${ln.get(i).length} posts` })))));
  // hashtags used on 2+ posts
  const ht = new Map();
  for (const v of P) for (const t of tags(`${v.title || ''} ${v.desc || ''}`)) (ht.get(t) || ht.set(t, []).get(t)).push(v[key]);
  const top = [...ht].filter(([, a]) => a.length >= 2).map(([t, a]) => ({ label: t, v: median(a), sub: `${a.length} posts` })).sort((a, b) => b.v - a.v).slice(0, 10);
  if (top.length) out.push(card('Hashtags that work', `${note()} for each hashtag you used on 2 or more posts · your typical is ${num(typ)}`, ranked(top)));
  // spread: how often a post breaks out
  const hits = P.filter((v) => v[key] >= typ * 2).length, flops = P.filter((v) => v[key] < typ / 2).length;
  const sorted = [...P].sort((a, b) => b[key] - a[key]), total = P.reduce((a, v) => a + v[key], 0) || 1, top10 = sorted.slice(0, Math.max(1, Math.round(P.length / 10))).reduce((a, v) => a + v[key], 0);
  out.push(card('How your posts spread', `${P.length} posts compared`, figures([
    ['Breakouts', `${Math.round((hits / P.length) * 100)}%`, `${hits} posts got 2× your typical or more`],
    ['Under half typical', `${Math.round((flops / P.length) * 100)}%`, `${flops} posts`],
    ['Top 10% of posts', `${Math.round((top10 / total) * 100)}%`, `of all ${key}`],
    ['Best post', num(sorted[0][key]), `${(sorted[0][key] / (typ || 1)).toFixed(1)}× typical`],
    ['Lowest post', num(sorted.at(-1)[key])],
    ['Average', num(total / P.length), `median ${num(typ)}`],
  ])));
  return out;
}
// Posting rhythm: weekly post counts for the last 12 weeks
export function cadence(V) {
  const t = V.map((v) => v.published).filter(Boolean);
  if (t.length < 3) return null;
  const wk = 7 * 864e5, now = Date.now(), counts = [...Array(12)].map((_, i) => t.filter((x) => x > now - (12 - i) * wk && x <= now - (11 - i) * wk).length);
  const gaps = [...t].sort((a, b) => b - a).slice(0, 30).map((x, i, a) => (i ? (a[i - 1] - x) / 864e5 : null)).filter((x) => x != null);
  return card('Posting rhythm', `Posts per week, last 12 weeks · ${median(gaps) < 1 ? `${(1 / Math.max(median(gaps), 0.05)).toFixed(1)} a day` : `every ${Math.round(median(gaps))} days`} typically · longest gap ${Math.round(Math.max(0, ...gaps))} days`,
    chart(counts.map((v, i) => ({ v, label: `Week of ${new Date(now - (12 - i) * wk).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` })), (x) => `${x} posts`, 'Posts per week'));
}
export { fmtDur };
