// Analytics Screenshot Reviewer: pure logic (no DOM). Records come from screenshots the user pastes, read by
// Claude vision when a key is set, or typed by hand; every value is reviewed before saving.
// Rules: platforms never mix; unclear or missing values stay marked (never guessed); public numbers never
// stand in for private ones; a handful of posts is never treated as proof.

export const PLATFORMS = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram', other: 'Other' }; // Other: Facebook, Snapchat, X, Kick…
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
  other: [
    ['views', 'Views'], ['reach', 'Reach'], ['impressions', 'Impressions'], ['avgWatchTime', 'Average watch time (s)'], ['watchedFull', 'Completion rate', 'pct'],
    ['likes', 'Likes / reactions'], ['comments', 'Comments'], ['shares', 'Shares'], ['saves', 'Saves'], ['follows', 'Follows'],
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
  // "8.1s", "1m 5s", "2min", "1h 4m" → seconds
  m = s.toLowerCase().match(/^(?:(\d+(?:\.\d+)?)h(?:ours?|rs?)?)?(?:(\d+(?:\.\d+)?)m(?:in(?:utes?|s)?)?)?(?:(\d+(?:\.\d+)?)s(?:ec(?:onds?|s)?)?)?$/);
  if (m && (m[1] || m[2] || m[3])) return Math.round(((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 10) / 10;
  m = s.replace(/,/g, '').match(/^(\d+(?:\.\d+)?)([KkMmBb]?)%?$/);
  if (!m) return null;
  return +m[1] * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase()] || 1);
}

// Normalises an extraction (from Claude or blank for manual entry) into a reviewable record.
// Every metric the platform has is listed: read values are 'ok', unreadable ones 'unclear', absent ones 'missing'.
export function toRecord(x = {}, { blurry = false, source = 'manual' } = {}) {
  const platform = PLATFORMS[x.platform] ? x.platform : x.platform ? 'other' : 'youtube';
  if (platform === 'other' && x.platform && x.platform !== 'other' && !x.platformName) x.platformName = String(x.platform).replace(/^./, (c) => c.toUpperCase());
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
    channel: x.channel || '', post: x.post || '', dateRange: x.dateRange || '',
    metrics, retention: retention?.length >= 3 ? retention : null,
    // everything else printed on the screenshot (traffic sources, audience, comparisons…), kept as read
    extra: (Array.isArray(x.extra) ? x.extra : []).filter((e) => e && e.label && e.raw != null).slice(0, 60)
      .map((e) => ({ label: String(e.label).slice(0, 80), raw: String(e.raw).slice(0, 40), value: blurry || e.unclear ? null : parseNumber(e.raw), group: e.group ? String(e.group).slice(0, 40) : '' })),
    platformName: x.platformName || '', videoLength: parseNumber(x.videoLength) || null, postedAt: x.postedAt || '',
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

/* ---------- full read-out: what works, what to fix, what to do on the next video ---------- */
// Every point is tied to a number on the screenshot. Your own past posts are the yardstick when there are 3+;
// otherwise a few rough guides are used and labelled as such (they are rules of thumb, not platform data).
const GUIDE = { stayed: 70, apv: 70, completion: 30, skip: 50, sharePerK: 5, savePerK: 5, commentPerK: 3, likePct: 4, followPerK: 2, feed: 50 };
const pct1 = (x) => `${Math.round(x * 10) / 10}%`;
const perK = (n, v) => (v ? (n / v) * 1000 : null);
const TRAFFIC_FEED = /for you|shorts feed|browse features|explore|reels( tab)?|suggested|feed|recommended|home/i;
export function improve(rec, history = []) {
  const v = (k) => (rec.metrics[k]?.status === 'ok' ? rec.metrics[k].value : null);
  const same = history.filter((h) => h.platform === rec.platform && h.kind !== 'overview' && h.id !== rec.id);
  const mine = (fn) => { const a = same.map(fn).filter((x) => x != null && Number.isFinite(x)); return a.length >= 3 ? { med: median(a), n: a.length } : null; };
  const vOf = (h, k) => (h.metrics?.[k]?.status === 'ok' ? h.metrics[k].value : null);
  const views = v('views') ?? v('reach');
  const out = { working: [], fix: [], next: [], missing: [], numbers: [] };
  const judge = (area, val, own, guide, lowIsBad, txt) => {
    const ref = own ? { x: own.med, how: `your median ${own.n} posts: ${typeof txt.fmt === 'function' ? txt.fmt(own.med) : Math.round(own.med)}` } : { x: guide, how: `rough guide ${typeof txt.fmt === 'function' ? txt.fmt(guide) : guide}` };
    const good = lowIsBad ? val >= ref.x : val <= ref.x;
    const ev = `${txt.label} ${typeof txt.fmt === 'function' ? txt.fmt(val) : val} (${ref.how})`;
    out.numbers.push({ area, label: txt.label, value: typeof txt.fmt === 'function' ? txt.fmt(val) : String(val), ref: ref.how, good });
    if (good) out.working.push({ area, text: txt.good, evidence: ev });
    else out.fix.push({ area, title: txt.bad, evidence: ev, how: txt.how, prio: txt.prio });
  };
  // 1 · the hook (first 1–3 seconds)
  const st = v('stayedToWatch');
  if (st != null) judge('Hook', st, mine((h) => vOf(h, 'stayedToWatch')), Math.max(GUIDE.stayed, 0), true, { label: 'Stayed to watch', fmt: pct1, prio: 1,
    good: 'Your opening stops the scroll — most viewers stay past the first seconds.',
    bad: `${pct1(100 - st)} swipe away in the first seconds — the hook is the biggest lever.`,
    how: ['Open on the most surprising frame or the payoff itself — no intro, no “so…”.', 'Put a 3–6 word text hook on screen in the first second that creates a question.', 'Start mid-sentence or mid-action; cut the first 0.5–1 s of dead air.', 'Make the first frame readable at a glance: one face, big expression, high contrast.'] });
  const skip = v('skipRate');
  if (skip != null) judge('Hook', skip, mine((h) => vOf(h, 'skipRate')), GUIDE.skip, false, { label: 'Skip rate', fmt: pct1, prio: 1,
    good: 'Skip rate is low — the first frame and hook are working.',
    bad: `${pct1(skip)} skip the Reel — the first frame/hook isn’t stopping the scroll.`,
    how: ['Lead with the payoff or the reaction, then rewind to the setup.', 'Bold on-screen hook text in the first second.', 'Remove logos, intros and slow pans from the start.'] });
  const d = earlyDrop(rec.retention);
  if (d && d.drop >= 25 && d.at <= 3) out.fix.push({ area: 'Hook', prio: 1, title: `Retention falls ${Math.round(d.drop)} points in the first ${d.at.toFixed(1)} s.`, evidence: `Retention ${Math.round(d.from)}% → ${Math.round(d.to)}% at ${d.at.toFixed(1)} s`, how: ['Change only the first 2 seconds: new first frame + hook text, same clip.'] });
  // 2 · hold (watch time / completion)
  const apv = v('avgPctViewed');
  const len = rec.videoLength;
  const awt = v('avgViewDuration') ?? v('avgWatchTime');
  const held = apv ?? (awt != null && len ? Math.min(150, (awt / len) * 100) : null);
  if (held != null) judge('Watch time', Math.round(held * 10) / 10, mine((h) => vOf(h, 'avgPctViewed') ?? ((vOf(h, 'avgViewDuration') ?? vOf(h, 'avgWatchTime')) != null && h.videoLength ? ((vOf(h, 'avgViewDuration') ?? vOf(h, 'avgWatchTime')) / h.videoLength) * 100 : null)), GUIDE.apv, true, { label: apv != null ? 'Average % viewed' : 'Watched on average', fmt: pct1, prio: 2,
    good: held >= 100 ? 'People watch it more than once — rewatches are a strong signal. Keep the loop.' : 'Viewers stay for most of the video.',
    bad: 'Viewers leave before the end — the middle is too slow or the payoff comes too late.',
    how: ['Cut the setup: get to the turn/payoff in under 5–7 s.', 'Remove pauses, “um”s and repeated lines (jump cuts every 1–3 s).', 'Add captions and a visual change (zoom, angle, b-roll) every few seconds.', 'Shorten: if the average is 12 s, a 15–20 s cut usually holds better than 40 s.'] });
  else if (awt != null) out.numbers.push({ area: 'Watch time', label: 'Average watch time', value: `${awt}s`, ref: len ? '' : 'add the video length to judge it', good: null });
  const full = v('watchedFull');
  if (full != null) judge('Ending', full, mine((h) => vOf(h, 'watchedFull')), GUIDE.completion, true, { label: 'Watched full video', fmt: pct1, prio: 3,
    good: 'A large share watch to the end — the ending and pacing work.',
    bad: 'Few people reach the end.',
    how: ['End right on the payoff/reaction — cut everything after it.', 'Make the last frame flow into the first so the video loops.', 'Tease the ending early (“wait for it”, a question on screen) so viewers stay.'] });
  // 3 · shareability and engagement per 1,000 views
  if (views) {
    const rate = (k, label, guide, txt, prio) => { const n = v(k); if (n == null) return; const r = perK(n, views); judge('Engagement', Math.round(r * 10) / 10, mine((h) => { const hv = vOf(h, 'views') ?? vOf(h, 'reach'); const x = vOf(h, k); return hv && x != null ? perK(x, hv) : null; }), guide, true, { label: `${label} per 1,000 views`, fmt: (x) => (Math.round(x * 10) / 10).toString(), prio, ...txt }); };
    rate('shares', 'Shares', GUIDE.sharePerK, { good: 'People share it — sharing is what pushes a video to new viewers.', bad: 'Low shares — it isn’t something people send to a friend yet.', how: ['Pick moments people would tag a friend in: relatable, shocking, funny, or useful.', 'Make the point land without context so it works when forwarded.', 'Say or show “send this to…” only when it fits naturally.'] }, 3);
    rate('saves', 'Saves', GUIDE.savePerK, { good: 'People save it to come back to — a strong quality signal.', bad: 'Few saves — nothing to come back to.', how: ['Add value people want to keep: steps, a list, a tip, a quote.', 'Put the key takeaway as on-screen text.'] }, 4);
    rate('comments', 'Comments', GUIDE.commentPerK, { good: 'It sparks conversation.', bad: 'Few comments — nothing invites a reply.', how: ['End on an open question or a debatable take.', 'Pin a comment that asks viewers to pick a side.'] }, 4);
    const likes = v('likes');
    if (likes != null) judge('Engagement', Math.round((likes / views) * 1000) / 10, mine((h) => { const hv = vOf(h, 'views') ?? vOf(h, 'reach'); const x = vOf(h, 'likes'); return hv && x != null ? (x / hv) * 100 : null; }), GUIDE.likePct, true, { label: 'Like rate', fmt: pct1, prio: 5,
      good: 'Viewers like what they see.', bad: 'Low like rate — the payoff isn’t landing strongly.', how: ['Make the payoff bigger and clearer: punch-in zoom, sound effect, caption on the key line.'] });
    const fol = v('subscribers') ?? v('newFollowers') ?? v('follows');
    if (fol != null) judge('Growth', Math.round(perK(fol, views) * 10) / 10, mine((h) => { const hv = vOf(h, 'views') ?? vOf(h, 'reach'); const x = vOf(h, 'subscribers') ?? vOf(h, 'newFollowers') ?? vOf(h, 'follows'); return hv && x != null ? perK(x, hv) : null; }), GUIDE.followPerK, true, { label: 'Follows per 1,000 views', fmt: (x) => (Math.round(x * 10) / 10).toString(), prio: 5,
      good: 'Viewers follow after watching — they want more of this.', bad: 'Views aren’t turning into followers.', how: ['Post this kind of clip as a series (Part 1/2/3) so there’s a reason to follow.', 'Keep one recognisable style: same caption look, same hook format.'] });
  }
  // 4 · distribution: how much came from the feed (algorithm) vs elsewhere
  const traffic = (rec.extra || []).filter((e) => e.value != null && (/traffic|source/i.test(e.group) || TRAFFIC_FEED.test(e.label) || /search|profile|following|external|sound|hashtag|channel pages|direct/i.test(e.label)) && /%/.test(e.raw));
  if (traffic.length >= 2) {
    const feed = traffic.filter((e) => TRAFFIC_FEED.test(e.label)).reduce((a, e) => a + e.value, 0);
    judge('Distribution', Math.round(feed * 10) / 10, null, GUIDE.feed, true, { label: 'Views from the feed', fmt: pct1, prio: 2,
      good: 'The platform is pushing it to new viewers through the feed.', bad: 'Most views didn’t come from the feed — the algorithm isn’t testing it widely yet.',
      how: ['The feed rewards the first seconds and watch time: fix the hook and length first.', 'Post when your audience is online (check the “When your viewers are on” card).'] });
  }
  const nonFol = (rec.extra || []).find((e) => /non-?followers|not following|new viewers/i.test(e.label) && e.value != null);
  if (nonFol) out.numbers.push({ area: 'Audience', label: nonFol.label, value: nonFol.raw, ref: '', good: nonFol.value >= 50 });
  // what's missing for a fuller read
  if (st == null && skip == null && !rec.retention && rec.platform !== 'other') out.missing.push(rec.platform === 'youtube' ? 'The “Viewed vs swiped away” card (Stayed to watch)' : 'The retention / watch-time chart');
  if (held == null) out.missing.push(apv == null && awt != null ? 'The video length (type it in) so watch time can be judged' : 'Average watch time or average % viewed');
  if (v('shares') == null && views) out.missing.push('Shares (from the engagement section)');
  if (!traffic.length) out.missing.push('Traffic sources (where views came from)');
  // order: hook → distribution → watch time → ending → engagement → growth
  out.fix.sort((a, b) => a.prio - b.prio);
  const top = out.fix[0];
  out.headline = top ? `Biggest fix: ${top.title}` : out.working.length ? 'Nothing below your yardstick — repeat this format and test one change at a time.' : 'Not enough numbers on this screenshot to judge it yet.';
  // next-video checklist: the first concrete step of each fix, then keep what works
  out.next = [...new Set(out.fix.slice(0, 4).map((f) => f.how[0]))];
  if (out.working.some((w) => w.area === 'Hook')) out.next.push('Keep this hook style — it works for you.');
  if (out.working.some((w) => w.area === 'Watch time')) out.next.push('Keep this length and pacing.');
  out.next.push('Change one thing per video so you can tell what made the difference.');
  out.basis = same.length >= 3 ? `Compared with your ${same.length} other ${PLATFORMS[rec.platform]} posts where available` : 'Few of your own posts logged yet — rough guides are used; they’re rules of thumb, not guarantees';
  return out;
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
