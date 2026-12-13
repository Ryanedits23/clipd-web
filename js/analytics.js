// Analytics Screenshot Reviewer: pure logic (no DOM). Records come from screenshots the user pastes, read by
// Claude vision when a key is set, or typed by hand; every value is reviewed before saving.
// Rules: platforms never mix; unclear or missing values stay marked (never guessed); public numbers never
// stand in for private ones; a handful of posts is never treated as proof.

export const PLATFORMS = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram' };
export const KINDS = { post: 'Post metrics', retention: 'Retention chart', overview: 'Channel / account overview' };

// Metrics each platform shows. `pct` values are 0–100.
export const METRICS = {
  youtube: [
    ['views', 'Views'], ['engagedViews', 'Engaged views'], ['stayedToWatch', 'Stayed to watch', 'pct'], ['avgPctViewed', 'Average percentage viewed', 'pct'],
    ['avgViewDuration', 'Average view duration (s)'], ['likes', 'Likes'], ['comments', 'Comments'], ['shares', 'Shares'], ['subscribers', 'Subscribers gained'],
  ],
  tiktok: [
    ['views', 'Video views'], ['avgWatchTime', 'Average watch time (s)'], ['watchedFull', 'Watched full video', 'pct'], ['likes', 'Likes'], ['comments', 'Comments'],
    ['shares', 'Shares'], ['saves', 'Saves'], ['newFollowers', 'New followers'],
  ],
  instagram: [
    ['views', 'Views'], ['reach', 'Accounts reached'], ['skipRate', 'Skip rate', 'pct'], ['avgWatchTime', 'Average watch time (s)'], ['likes', 'Likes'],
    ['comments', 'Comments'], ['shares', 'Shares'], ['saves', 'Saves'], ['follows', 'Follows'],
  ],
};
export const metricLabel = (platform, key) => METRICS[platform]?.find((m) => m[0] === key)?.[1] || key;
const isPct = (platform, key) => METRICS[platform]?.find((m) => m[0] === key)?.[2] === 'pct';

// "80% Stayed to watch" is the user's own hook target to test, not a universal benchmark
export const HOOK_TARGET = 80;

/* ---------- parsing what a screenshot shows ---------- */
// "12.4K" → 12400, "1,203" → 1203, "64.2%" → 64.2, "0:17" → 17, "1:02" → 62. Anything else → null.
export function parseNumber(raw) {
  if (raw == null) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const s = String(raw).trim().replace(/[ \s]/g, '');
  if (!s || /^[-–—?]+$/.test(s)) return null;
  let m = s.match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
  if (m) return m[3] != null ? +m[1] * 3600 + +m[2] * 60 + +m[3] : +m[1] * 60 + +m[2];
  m = s.replace(/,/g, '').match(/^(\d+(?:\.\d+)?)([KkMmBb]?)%?$/);
  if (!m) return null;
  return +m[1] * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase()] || 1);
}

// Normalises an extraction (from Claude or blank for manual entry) into a reviewable record.
// Every metric the platform has is listed: read values are 'ok', unreadable ones 'unclear', absent ones 'missing'.
export function toRecord(x = {}, { blurry = false, source = 'manual' } = {}) {
  const platform = PLATFORMS[x.platform] ? x.platform : 'youtube';
  const metrics = {};
  for (const [key] of METRICS[platform]) {
    const m = x.metrics?.[key];
    const value = m && !m.unclear ? parseNumber(m.value ?? m.raw) : null;
    const status = !m ? 'missing' : m.unclear || value == null ? 'unclear' : blurry ? 'unclear' : 'ok';
    metrics[key] = { value: status === 'ok' ? value : null, read: m?.raw ?? (m?.value != null ? String(m.value) : null), status, source };
    if (status === 'ok' && isPct(platform, key) && (value < 0 || value > 100)) Object.assign(metrics[key], { value: null, status: 'unclear' });
  }
  const retention = Array.isArray(x.retention) && !blurry
    ? x.retention.map((p) => ({ t: +p.t, pct: +p.pct })).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.pct) && p.pct >= 0 && p.pct <= 200).sort((a, b) => a.t - b.t)
    : null;
  return {
    platform, kind: KINDS[x.kind] ? x.kind : 'post',
    channel: x.channel || '', post: x.post || '', dateRange: x.dateRange || '', postedAt: x.postedAt || '',
    metrics, retention: retention?.length >= 3 ? retention : null,
    blurry, notes: x.notes || '', source,
  };
}

// The user corrects a value during review: the corrected number is kept, with what was read alongside it
export function correct(rec, key, raw) {
  const m = rec.metrics[key]; if (!m) return rec;
  const v = parseNumber(raw);
  if (raw === '' || raw == null) Object.assign(m, { value: null, status: 'missing', source: 'manual' });
  else if (v == null) Object.assign(m, { value: null, status: 'unclear' });
  else Object.assign(m, { value: v, status: 'ok', source: m.read != null && parseNumber(m.read) !== v ? 'corrected' : m.source === 'extracted' ? 'extracted' : 'manual' });
  return rec;
}
export const unresolved = (rec) => Object.entries(rec.metrics).filter(([, m]) => m.status === 'unclear').map(([k]) => k);

/* ---------- blur check (Laplacian variance on a grey image) ---------- */
// grey: Float32Array of w×h luminance 0–255. Text screenshots are sharp: low variance means the numbers can't be trusted.
export function sharpness(grey, w, h) {
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, l = 4 * grey[i] - grey[i - 1] - grey[i + 1] - grey[i - w] - grey[i + w];
    sum += l; sum2 += l * l; n++;
  }
  return n ? sum2 / n - (sum / n) ** 2 : 0;
}
export const BLUR_LIMIT = 120;

/* ---------- diagnosis: one finding and one test, tied to a visible number ---------- */
const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const val = (rec, k) => (rec.metrics[k]?.status === 'ok' ? rec.metrics[k].value : null);
export function earlyDrop(ret) {
  // largest fall inside the first 30% of the video, measured from the first point
  if (!ret?.length) return null;
  const end = ret.at(-1).t, early = ret.filter((p) => p.t <= end * 0.3);
  if (early.length < 2) return null;
  const low = early.reduce((a, b) => (b.pct < a.pct ? b : a));
  return { from: early[0].pct, to: low.pct, at: low.t, drop: early[0].pct - low.pct };
}

export function diagnose(rec, history = []) {
  const same = history.filter((h) => h.platform === rec.platform && h.kind !== 'overview' && h.id !== rec.id);
  const L = (k) => metricLabel(rec.platform, k);
  if (rec.kind === 'overview') {
    return { finding: 'This is an overview, so it can’t say why one Short did well or badly.', evidence: null,
      test: `Add the post-level screenshot for one Short (${rec.platform === 'youtube' ? 'Content → the Short → Analytics → “Viewed vs swiped away” and the retention chart' : 'the post’s own analytics page'}).`, needs: 'post' };
  }
  if (rec.platform === 'youtube') {
    const st = val(rec, 'stayedToWatch'), apv = val(rec, 'avgPctViewed');
    if (st == null) return { finding: `${L('stayedToWatch')} is ${rec.metrics.stayedToWatch?.status === 'unclear' ? 'unclear in this screenshot' : 'not in this screenshot'}, so the opening can’t be judged.`, evidence: null, test: 'Add the “Viewed vs swiped away” card from this Short’s analytics. It isn’t available through the YouTube Analytics API.', needs: 'stayedToWatch' };
    if (st < HOOK_TARGET) return { finding: `${100 - st}% swiped away before watching: the first frame and hook are the weak point.`, evidence: `${L('stayedToWatch')} ${st}% (your hook target: ${HOOK_TARGET}%)`,
      test: 'Re-cut the same clip to open on the payoff frame or the reaction, with a different first-second hook. Change nothing else, so the opening is the only difference.', metric: 'stayedToWatch' };
    const d = earlyDrop(rec.retention);
    if (d && d.drop >= 15) return { finding: `Good opener, then viewers leave early: retention falls from ${Math.round(d.from)}% to ${Math.round(d.to)}% by ${d.at.toFixed(1)} s.`, evidence: `${L('stayedToWatch')} ${st}% · retention ${Math.round(d.from)}% → ${Math.round(d.to)}% at ${d.at.toFixed(1)} s`,
      test: `Check the setup length: cut what plays before ${d.at.toFixed(1)} s down so the turn arrives sooner. Keep the same opening frame and hook.`, metric: 'avgPctViewed' };
    if (apv != null) {
      const own = same.map((h) => val(h, 'avgPctViewed')).filter((v) => v != null);
      if (own.length >= 3) {
        const md = median(own);
        if (apv < md - 5) return { finding: 'The opener held people, but they left sooner than on your other posts.', evidence: `${L('stayedToWatch')} ${st}% · ${L('avgPctViewed')} ${apv}% vs your median ${Math.round(md)}% (${own.length} posts)`,
          test: 'Add this Short’s retention chart to see where the drop is, then shorten the setup before that point.', metric: 'avgPctViewed', needs: rec.retention ? null : 'retention' };
        return { finding: 'The opener held people and they watched as long as on your other posts.', evidence: `${L('stayedToWatch')} ${st}% · ${L('avgPctViewed')} ${apv}% vs your median ${Math.round(md)}% (${own.length} posts)`,
          test: 'Keep this opening style and test the ending: end on the reaction instead of after it, to see if more people rewatch.', metric: 'avgPctViewed' };
      }
      return { finding: 'The opener met your hook target. There aren’t enough of your own posts yet to say if the watch time is good or bad for you.', evidence: `${L('stayedToWatch')} ${st}% · ${L('avgPctViewed')} ${apv}% · ${own.length} other post${own.length === 1 ? '' : 's'} logged`,
        test: 'Add this Short’s retention chart. An early drop there is the next thing to fix.', metric: 'avgPctViewed', needs: rec.retention ? null : 'retention' };
    }
    return { finding: 'The opener met your hook target.', evidence: `${L('stayedToWatch')} ${st}%`, test: `Add ${L('avgPctViewed')} or the retention chart to see what happens after the opening.`, needs: 'retention' };
  }
  // TikTok / Instagram: no "stayed to watch"; judge from retention, else ask for it
  const d = earlyDrop(rec.retention);
  if (d) {
    if (d.drop >= 30 && d.at <= 3) return { finding: `Most of the loss is in the first seconds: ${Math.round(d.from)}% → ${Math.round(d.to)}% by ${d.at.toFixed(1)} s.`, evidence: `Retention ${Math.round(d.from)}% → ${Math.round(d.to)}% at ${d.at.toFixed(1)} s`,
      test: 'Test a new first frame and hook on the same clip. Open on the payoff or the reaction.', metric: rec.platform === 'instagram' ? 'skipRate' : 'avgWatchTime' };
    if (d.drop >= 15) return { finding: `Viewers stay through the opening, then leave around ${d.at.toFixed(1)} s.`, evidence: `Retention ${Math.round(d.from)}% → ${Math.round(d.to)}% at ${d.at.toFixed(1)} s`,
      test: `Shorten the setup before ${d.at.toFixed(1)} s and keep the same opening.`, metric: 'avgWatchTime' };
  }
  if (rec.platform === 'instagram' && val(rec, 'skipRate') != null) {
    const own = same.map((h) => val(h, 'skipRate')).filter((v) => v != null);
    return { finding: own.length >= 3 ? `Skip rate is ${val(rec, 'skipRate')}%, against a median of ${Math.round(median(own))}% on your other Reels.` : `Skip rate is ${val(rec, 'skipRate')}%. Log a few more Reels before judging it.`,
      evidence: `${L('skipRate')} ${val(rec, 'skipRate')}%`, test: 'Test one new first-second hook on the same clip, then compare skip rate.', metric: 'skipRate', needs: rec.retention ? null : 'retention' };
  }
  return { finding: 'This screenshot has no retention data, so it can’t show where viewers leave.', evidence: null, test: 'Add the post’s retention chart (the “watched” curve) as a screenshot.', needs: 'retention' };
}

/* ---------- experiments: clip, hook, change, metric; 24h / 7d / 30d snapshots ---------- */
export const WINDOWS = ['24h', '7d', '30d'];
// Compares experiments only when platform, metric and snapshot window match. With fewer than 5 posts
// on either side, it reports the numbers but makes no claim.
export function compare(exps, { platform, metric, window = '7d', change }) {
  const pool = exps.filter((e) => e.platform === platform && e.metric === metric && e.snapshots?.[window] != null);
  const a = pool.filter((e) => e.change === change), b = pool.filter((e) => e.change !== change);
  if (!a.length || !b.length) return { ok: false, text: `Nothing comparable yet: needs ${platform} posts measured on the same metric at ${window}, with and without “${change}”.` };
  const ma = median(a.map((e) => e.snapshots[window])), mb = median(b.map((e) => e.snapshots[window]));
  const enough = a.length >= 5 && b.length >= 5;
  return { ok: true, enough, a: { n: a.length, median: ma }, b: { n: b.length, median: mb },
    text: `${change}: median ${round(ma)} (${a.length} post${a.length === 1 ? '' : 's'}) vs ${round(mb)} without (${b.length}) at ${window}.${enough ? '' : ' Too few posts to call it. Treat this as a lead, not proof.'}` };
}
const round = (v) => (Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : Math.round(v * 10) / 10);

export function nextTest(records, exps) {
  const latest = [...records].filter((r) => r.kind !== 'overview').sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))[0];
  if (!latest) return { text: 'Add a post-level screenshot to get a first test.', from: null };
  const d = diagnose(latest, records);
  const tried = exps.filter((e) => e.platform === latest.platform && e.metric === d.metric);
  return { text: d.test, why: d.evidence, from: latest.id, alreadyTesting: tried.filter((e) => !e.snapshots?.['7d']).length };
}
