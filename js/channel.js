// Channel: connect your own YouTube channel (read-only) and review real stats + growth ideas.
// Every number and suggestion comes from the channel's own data; nothing is estimated from outside sources.
import { h, icon, toast, fmtDur, ago, modal } from './ui.js';
import { get, put, del } from './store.js';
import { socialPage, PLATFORM_LABEL } from './social.js';
import { chart, bars, share, ranked, card, figures, region, cap, postBreakdowns, cadence } from './statkit.js';

const yt = () => window.__ytMock || window.native?.yt; // __ytMock: UI tests only
const DATA = 'https://www.googleapis.com/youtube/v3/';
const ANA = 'https://youtubeanalytics.googleapis.com/v2/reports?';
const CACHE = 'yt_cache', HANDLE = 'yt_handle', LIST = 'yt_channels', ACTIVE = 'yt_active';
// Any number of channels: public ones by @handle, plus (optionally) one signed-in Google channel with private analytics.
const keyOf = (h) => String(h || '').trim().toLowerCase();
const cacheKey = (id) => `${CACHE}:${id}`;
async function channels() {
  let list = await get('kv', LIST).catch(() => null);
  if (!list) { // move a single channel from older versions into the list
    const old = await get('kv', HANDLE).catch(() => null);
    list = old ? [{ id: keyOf(old), handle: old }] : [];
    if (old) { const c = await get('kv', CACHE).catch(() => null); if (c) await put('kv', cacheKey(keyOf(old)), c); await put('kv', LIST, list); }
  }
  // every channel signed in with Google comes first; a channel added by @handle that is also signed in shows once
  const st = await yt().status().catch(() => ({}));
  const g = st.connected ? (st.accounts?.length ? st.accounts : [{ ch: null }]).map((a) => ({ id: a.ch ? `g:${a.ch}` : 'google', oauth: true, ch: a.ch, title: a.title, thumb: a.thumb, canUpload: a.canUpload ?? st.canUpload })) : [];
  return [...g, ...list.filter((a) => !g.some((x) => x.ch && x.ch === a.cid))];
}
// every channel you added on the Channel page (for the Post button's channel picker)
export const channelList = () => channels();
async function saveList(list) { await put('kv', LIST, list.filter((a) => !a.oauth)); }
const isShort = (v) => v.short ?? v.dur <= 60;
const day = (d) => d.toISOString().slice(0, 10);
const nf = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const num = (n) => (n == null || Number.isNaN(+n) ? '—' : nf.format(+n));
const pct = (n) => `${n > 0 ? '+' : ''}${Math.round(n)}%`;
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
// ISO 8601 duration → seconds
const isoSec = (d) => { const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(d || '') || []; return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0); };

let curCh = null; // the signed-in channel the page is showing
let ytTab = 'overview'; // Channel page section, kept across refreshes
async function api(url, ch = curCh) {
  const r = await yt().api(url, ch || undefined);
  if (!r.ok) throw new Error(r.error || 'YouTube request failed');
  return r.data;
}
const TOTALS = 'views,redViews,estimatedMinutesWatched,estimatedRedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost,likes,dislikes,comments,shares,videosAddedToPlaylists,videosRemovedFromPlaylists';
const rows = (rep) => (rep?.rows || []).map((r) => Object.fromEntries(rep.columnHeaders.map((c, i) => [c.name, r[i]])));

// Pulls everything the page needs in a few calls (≈ 10 quota units of the 10,000 daily free quota).
export async function loadChannel(acct) {
  if (!acct?.oauth) {
    if (!acct?.handle) throw new Error('Not connected');
    const r = await yt().public(acct.handle);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  }
  curCh = acct.ch || null;
  const ch = (await api(DATA + 'channels?part=snippet,statistics,contentDetails&mine=true')).items?.[0];
  if (!ch) throw new Error('This Google account has no YouTube channel');
  const uploads = ch.contentDetails?.relatedPlaylists?.uploads;
  // the latest 100 uploads (two pages)
  const ids = [];
  for (let page = '', n = 0; uploads && n < 2; n++) {
    const r = await api(`${DATA}playlistItems?part=contentDetails&maxResults=50&playlistId=${uploads}${page ? `&pageToken=${page}` : ''}`);
    ids.push(...r.items.map((i) => i.contentDetails.videoId));
    if (!(page = r.nextPageToken)) break;
  }
  const vids = [];
  for (let i = 0; i < ids.length; i += 50) vids.push(...(await api(`${DATA}videos?part=snippet,statistics,contentDetails&id=${ids.slice(i, i + 50).join(',')}`)).items);
  const now = new Date(), end = day(now), d = (n) => day(new Date(now - n * 864e5));
  const q = (o) => api(ANA + new URLSearchParams({ ids: 'channel==MINE', endDate: end, ...o }));
  // each report on its own: one that isn't available (new channel, too few viewers) leaves the rest
  const safe = (p) => p.catch((e) => ({ error: e.message }));
  const [daily, perVideo, traffic, demo, geo, device, subStatus, ctype, totals, prevTotals, engaged, thumbs, cards, endscreen, playback, os, sharing, searches, external, subGeo, live, playlists] = await Promise.all([
    safe(q({ startDate: d(365), metrics: 'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost,likes,dislikes,comments,shares,videosAddedToPlaylists', dimensions: 'day', sort: 'day' })),
    safe(q({ startDate: d(365), metrics: 'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost,likes,dislikes,comments,shares,videosAddedToPlaylists', dimensions: 'video', sort: '-views', maxResults: '200' })),
    safe(q({ startDate: d(28), metrics: 'views,estimatedMinutesWatched', dimensions: 'insightTrafficSourceType', sort: '-views' })),
    safe(q({ startDate: d(90), metrics: 'viewerPercentage', dimensions: 'ageGroup,gender', sort: 'gender,ageGroup' })),
    safe(q({ startDate: d(28), metrics: 'views,estimatedMinutesWatched,averageViewDuration', dimensions: 'country', sort: '-views', maxResults: '25' })),
    safe(q({ startDate: d(28), metrics: 'views,estimatedMinutesWatched', dimensions: 'deviceType', sort: '-views' })),
    safe(q({ startDate: d(28), metrics: 'views,estimatedMinutesWatched,averageViewDuration', dimensions: 'subscribedStatus' })),
    safe(q({ startDate: d(28), metrics: 'views,estimatedMinutesWatched,subscribersGained', dimensions: 'creatorContentType', sort: '-views' })),
    // 28-day totals and the 28 days before, for every core metric YouTube Analytics reports
    safe(q({ startDate: d(28), metrics: TOTALS })), safe(q({ startDate: d(56), endDate: d(29), metrics: TOTALS })),
    // newer or optional metrics, each on its own so one YouTube doesn't offer for a channel leaves the rest
    safe(q({ startDate: d(28), metrics: 'engagedViews' })),
    safe(q({ startDate: d(28), metrics: 'videoThumbnailImpressions,videoThumbnailImpressionsClickRate' })),
    safe(q({ startDate: d(28), metrics: 'cardImpressions,cardClicks,cardClickRate,cardTeaserImpressions,cardTeaserClicks,cardTeaserClickRate' })),
    safe(q({ startDate: d(28), metrics: 'annotationImpressions,annotationClickableImpressions,annotationClicks,annotationClickThroughRate' })),
    safe(q({ startDate: d(28), metrics: 'views,estimatedMinutesWatched', dimensions: 'insightPlaybackLocationType', sort: '-views' })),
    safe(q({ startDate: d(28), metrics: 'views,estimatedMinutesWatched', dimensions: 'operatingSystem', sort: '-views', maxResults: '10' })),
    safe(q({ startDate: d(28), metrics: 'shares', dimensions: 'sharingService', sort: '-shares', maxResults: '10' })),
    safe(q({ startDate: d(28), metrics: 'views', dimensions: 'insightTrafficSourceDetail', filters: 'insightTrafficSourceType==YT_SEARCH', sort: '-views', maxResults: '20' })),
    safe(q({ startDate: d(28), metrics: 'views', dimensions: 'insightTrafficSourceDetail', filters: 'insightTrafficSourceType==EXT_URL', sort: '-views', maxResults: '10' })),
    safe(q({ startDate: d(90), metrics: 'subscribersGained,subscribersLost', dimensions: 'country', sort: '-subscribersGained', maxResults: '10' })),
    safe(q({ startDate: d(28), metrics: 'views,estimatedMinutesWatched', dimensions: 'liveOrOnDemand' })),
    safe(q({ startDate: d(28), metrics: 'videosAddedToPlaylists,videosRemovedFromPlaylists,playlistViews,playlistStarts,playlistEstimatedMinutesWatched' })),
  ]);
  const ok = (r) => (r.error ? null : rows(r));
  const one = (r) => ok(r)?.[0] || null;
  return {
    at: Date.now(),
    channel: { id: ch.id, title: ch.snippet.title, thumb: ch.snippet.thumbnails?.default?.url, subs: +ch.statistics.subscriberCount, hiddenSubs: ch.statistics.hiddenSubscriberCount, views: +ch.statistics.viewCount, videos: +ch.statistics.videoCount, handle: ch.snippet.customUrl || null, since: ch.snippet.publishedAt },
    videos: vids.map((v) => ({ id: v.id, title: v.snippet.title, desc: v.snippet.description || '', at: v.snippet.publishedAt, thumb: v.snippet.thumbnails?.medium?.url || v.snippet.thumbnails?.default?.url, dur: isoSec(v.contentDetails.duration), views: +v.statistics.viewCount || 0, likes: +v.statistics.likeCount || 0, comments: +v.statistics.commentCount || 0, tags: (v.snippet.tags || []).slice(0, 12) })),
    daily: ok(daily), perVideo: ok(perVideo), traffic: ok(traffic), demo: ok(demo), geo: ok(geo), device: ok(device), subStatus: ok(subStatus), ctype: ok(ctype),
    totals: one(totals), prevTotals: one(prevTotals), extra: { ...one(engaged), ...one(thumbs), ...one(cards), ...one(endscreen), ...one(playlists) },
    playback: ok(playback), os: ok(os), sharing: ok(sharing), searches: ok(searches), external: ok(external), subGeo: ok(subGeo), live: ok(live),
    analyticsError: daily.error || null,
  };
}

// Uploads only, for matching posts to campaigns: every connected channel, newest first (signed in: the latest 100
// with descriptions; by @handle: the latest 15 from the public feed). Cheap: no analytics reports.
export async function channelUploads() {
  const out = [], errs = [];
  const list = await channels();
  for (const acct of list) {
    try {
      if (!acct.oauth) { const r = await yt().public(acct.handle); if (r.ok) out.push(...r.data.videos.map((v) => ({ ...v, channel: r.data.channel.title, chKey: acct.id }))); continue; }
      const A = (u) => api(u, acct.ch);
      const ch = (await A(DATA + 'channels?part=snippet,contentDetails&mine=true')).items?.[0], uploads = ch?.contentDetails?.relatedPlaylists?.uploads;
      if (!uploads) continue;
      const ids = [];
      for (let page = '', n = 0; n < 2; n++) { const r = await A(`${DATA}playlistItems?part=contentDetails&maxResults=50&playlistId=${uploads}${page ? `&pageToken=${page}` : ''}`); ids.push(...r.items.map((i) => i.contentDetails.videoId)); if (!(page = r.nextPageToken)) break; }
      for (let i = 0; i < ids.length; i += 50) out.push(...(await A(`${DATA}videos?part=snippet,statistics,contentDetails&id=${ids.slice(i, i + 50).join(',')}`)).items.map((v) => ({ id: v.id, title: v.snippet.title, desc: v.snippet.description || '', tags: v.snippet.tags || [], at: v.snippet.publishedAt, dur: isoSec(v.contentDetails.duration), views: +v.statistics.viewCount || 0, channel: ch.snippet.title, chKey: acct.id })));
    } catch (e) { errs.push(`${acct.title || acct.handle || 'A channel'}: ${e.message}`); } // one channel failing leaves the others
  }
  // every channel failed (e.g. the Google sign-in expired): say so instead of quietly finding nothing
  if (errs.length && errs.length === list.length) throw new Error(errs[0]);
  const seen = new Set(); return out.filter((v) => v.id && !seen.has(v.id) && seen.add(v.id));
}

// One video in depth (signed-in channels): audience retention, where its views came from,
// what people searched to find it, and its daily views. Loaded when the video is opened.
export async function loadVideo(v) {
  const end = day(new Date()), start = day(new Date(Math.min(Date.now() - 864e5, +new Date(v.at))));
  const q = (o) => api(ANA + new URLSearchParams({ ids: 'channel==MINE', endDate: end, startDate: start, filters: `video==${v.id}`, ...o })).then(rows, () => null);
  const [retention, traffic, search, daily] = await Promise.all([
    q({ metrics: 'audienceWatchRatio,relativeRetentionPerformance', dimensions: 'elapsedVideoTimeRatio' }),
    q({ metrics: 'views,estimatedMinutesWatched', dimensions: 'insightTrafficSourceType', sort: '-views' }),
    q({ metrics: 'views', dimensions: 'insightTrafficSourceDetail', filters: `video==${v.id};insightTrafficSourceType==YT_SEARCH`, sort: '-views', maxResults: '10' }),
    q({ metrics: 'views,estimatedMinutesWatched,subscribersGained', dimensions: 'day', sort: 'day', startDate: day(new Date(Math.max(+new Date(v.at), Date.now() - 90 * 864e5))) }),
  ]);
  return { retention, traffic, search, daily };
}

// Growth ideas: each one is an observation from the channel's own numbers, with the evidence shown.
export function insights(d) {
  const out = [], V = d.videos.filter((v) => Date.now() - new Date(v.at) > 2 * 864e5); // ignore videos still picking up views
  const pv = new Map((d.perVideo || []).map((r) => [r.video, r]));
  const add = (title, body, tone = 'idea') => out.push({ title, body, tone });
  if (!V.length) { add('Post your first videos', 'There’s nothing to compare yet. Once a few videos are up, this page shows what works best on your channel.'); return out; }
  const med = median(V.map((v) => v.views));
  // Shorts vs long-form
  const sh = V.filter(isShort), lg = V.filter((v) => !isShort(v));
  if (sh.length >= 3 && lg.length >= 3) {
    const ms = median(sh.map((v) => v.views)), ml = median(lg.map((v) => v.views)), [hi, lo, hn, ln] = ms >= ml ? [ms, ml, 'Shorts', 'long videos'] : [ml, ms, 'Long videos', 'Shorts'];
    if (hi > lo * 1.3) add(`${hn} are working better`, `Your ${hn.toLowerCase()} get a typical ${num(hi)} views vs ${num(lo)} for ${ln} (median of your last ${V.length} uploads). Lean into the format that’s growing you, and use the other to feed it.`, 'up');
  } else if (lg.length >= 3 && !sh.length) add('Try Shorts from your long videos', `You haven’t posted Shorts recently. Cutting your best moments into Shorts is a low-effort way to reach new viewers — clipd can make them from your uploads.`);
  // What the top videos share
  const top = [...V].sort((a, b) => b.views - a.views).slice(0, 3);
  if (V.length >= 6 && top[0].views > med * 2) {
    const ratio = top[0].views / Math.max(1, med);
    add('Repeat what your best videos do', `“${top[0].title}” got ${ratio >= 10 ? Math.round(ratio) : ratio.toFixed(1)}× your typical views. Your top 3 are ${top.map((v) => `“${v.title}”`).join(', ')}. Make follow-ups on the same topics and title them the same way.`, 'up');
  }
  // Title patterns (only when both groups have enough videos to compare)
  const pattern = (re, label, tip) => {
    const a = V.filter((v) => re.test(v.title)), b = V.filter((v) => !re.test(v.title));
    if (a.length < 3 || b.length < 3) return;
    const ma = median(a.map((v) => v.views)), mb = median(b.map((v) => v.views));
    if (ma > mb * 1.4) add(`Titles with ${label} do better`, `${a.length} of your videos have ${label} in the title and get a typical ${num(ma)} views, vs ${num(mb)} without. ${tip}`, 'up');
  };
  pattern(/\$|\d/, 'numbers or money', 'Put a concrete number or amount in titles where it’s true to the video.');
  pattern(/\?/, 'a question', 'Frame more titles as the question the video answers.');
  // Retention: lowest average % viewed
  const ret = V.map((v) => ({ v, r: pv.get(v.id) })).filter((x) => x.r && x.r.views >= 50);
  if (ret.length >= 4) {
    const avg = ret.reduce((a, x) => a + x.r.averageViewPercentage, 0) / ret.length;
    const weak = [...ret].sort((a, b) => a.r.averageViewPercentage - b.r.averageViewPercentage).slice(0, 2);
    add('Tighten the first seconds', `On average people watch ${Math.round(avg)}% of your videos. The lowest are ${weak.map((x) => `“${x.v.title}” (${Math.round(x.r.averageViewPercentage)}%)`).join(' and ')}. Start on the strongest line and cut the intro — clipd’s hooks do this for Shorts.`);
    const conv = ret.filter((x) => x.r.views >= 200).map((x) => ({ ...x, k: (x.r.subscribersGained / x.r.views) * 1000 })).sort((a, b) => b.k - a.k);
    if (conv.length >= 4 && conv[0].k > 0) add('These videos win subscribers', `“${conv[0].v.title}” brought ${conv[0].k.toFixed(1)} subscribers per 1,000 views — your best. Point viewers of other videos to it (end screen, pinned comment).`, 'up');
  }
  // Upload rhythm
  const dates = d.videos.map((v) => +new Date(v.at)).sort((a, b) => b - a);
  if (dates.length >= 4) {
    const gaps = dates.slice(0, 10).slice(1).map((t, i) => (dates[i] - t) / 864e5), g = median(gaps), since = (Date.now() - dates[0]) / 864e5;
    if (since > Math.max(7, g * 2)) add('You’re overdue for an upload', `You usually post every ${Math.round(g)} days, but it’s been ${Math.round(since)}. Gaps like this usually slow down how often YouTube recommends you.`, 'warn');
    else add('Keep your rhythm', `You post about every ${Math.max(1, Math.round(g))} day${Math.round(g) === 1 ? '' : 's'}. Keeping that steady matters more than posting more.`);
  }
  // Best day of the week to publish (from your own results)
  const byDay = {};
  for (const v of V) (byDay[new Date(v.at).getDay()] ||= []).push(v.views);
  const days = Object.entries(byDay).filter(([, a]) => a.length >= 2).map(([k, a]) => [+k, median(a)]).sort((a, b) => b[1] - a[1]);
  if (days.length >= 3 && days[0][1] > days[days.length - 1][1] * 1.5) add(`${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][days[0][0]]} uploads do best`, `Videos you published on that day get a typical ${num(days[0][1])} views. It’s a small sample, so treat it as a hint to test, not a rule.`);
  // Engagement
  const eng = V.filter((v) => v.views >= 100).map((v) => ({ v, e: (v.likes + v.comments) / v.views }));
  if (eng.length >= 4) { const best = eng.sort((a, b) => b.e - a.e)[0]; add('Ask for comments where people care', `“${best.v.title}” had the most likes and comments per view (${(best.e * 100).toFixed(1)}%). Ask a direct question in videos on that topic to keep the conversation going.`); }
  // Momentum
  if (d.daily?.length >= 40) {
    const cur = d.daily.slice(-28), prev = d.daily.slice(-56, -28), s = (a, k) => a.reduce((x, r) => x + (r[k] || 0), 0);
    const cv = s(cur, 'views'), pv2 = s(prev, 'views');
    if (pv2 > 0) { const ch = (cv / pv2 - 1) * 100; if (Math.abs(ch) >= 15) add(ch > 0 ? 'Views are climbing' : 'Views dipped this month', ch > 0 ? `${pct(ch)} views vs the previous 28 days. Post again while YouTube is pushing your channel.` : `${pct(ch)} views vs the previous 28 days. Look at which of your recent uploads underperformed and go back to your strongest topics.`, ch > 0 ? 'up' : 'warn'); }
  }
  return out;
}

const SETUP = [
  ['Create a Google Cloud project', 'It’s free. Any name works, e.g. “clipd”.', 'https://console.cloud.google.com/projectcreate'],
  ['Turn on the two YouTube APIs', 'Enable “YouTube Data API v3” and “YouTube Analytics API” in that project.', 'https://console.cloud.google.com/apis/library/youtube.googleapis.com'],
  ['Set up the consent screen', 'Choose External, fill in the app name and your email, then add your own Google account as a test user.', 'https://console.cloud.google.com/apis/credentials/consent'],
  ['Create an OAuth client', 'Credentials → Create credentials → OAuth client ID → Application type “Desktop app”. Copy the client ID and secret below.', 'https://console.cloud.google.com/apis/credentials'],
];


const TRAFFIC = { YT_SEARCH: 'YouTube search', SHORTS: 'Shorts feed', SUBSCRIBER: 'Subscribers', RELATED_VIDEO: 'Suggested videos', BROWSE: 'Browse / Home', EXT_URL: 'External', PLAYLIST: 'Playlists', NO_LINK_OTHER: 'Direct / unknown', NOTIFICATION: 'Notifications', CHANNEL: 'Channel page', END_SCREEN: 'End screens', YT_OTHER_PAGE: 'Other YouTube', HASHTAGS: 'Hashtags', SOUND_PAGE: 'Sound pages' };

// Channel page: YouTube, TikTok or Instagram (the platform last picked is remembered)
export async function channelPage(page) {
  const plat = (await get('kv', 'ch_platform').catch(() => null)) || 'youtube';
  const tabs = h('div', { class: 'seg so-tabs', role: 'tablist', 'aria-label': 'Platform' }, ...['youtube', 'tiktok', 'instagram'].map((k) =>
    h('button', { class: k === plat ? 'on' : '', role: 'tab', 'aria-selected': String(k === plat), onclick: async () => { if (k === plat) return; await put('kv', 'ch_platform', k); page.replaceChildren(); channelPage(page); } }, icon(k, 15), PLATFORM_LABEL[k])));
  if (plat !== 'youtube') { const wrap = h('div', { class: 'yt rise' }); page.append(wrap); return socialPage(wrap, plat, { tabs }); }
  page.append(h('div', { class: 'yt so-tabbar' }, tabs));
  return ytPage(page);
}
async function ytPage(page) {
  if (!yt()) { page.append(h('div', { class: 'empty' }, h('h3', {}, 'Channel stats need the desktop app'), h('p', {}, 'Open clipd on your computer to connect a YouTube channel.'))); return; }
  const wrap = h('div', { class: 'yt rise' });
  page.append(wrap);
  const reload = () => { page.replaceChildren(); channelPage(page); };
  const list = await channels();
  if (!list.length) return connectView(wrap, { onDone: reload });
  const activeId = await get('kv', ACTIVE).catch(() => null);
  const acct = list.find((a) => a.id === activeId) || list[0];
  curCh = acct.ch || null;
  let data = await get('kv', cacheKey(acct.id)).catch(() => null);
  const switcher = () => h('div', { class: 'yt-switch', role: 'tablist', 'aria-label': 'Your channels' },
    ...list.map((a) => h('button', { class: `yt-chip ${a.id === acct.id ? 'on' : ''}`, role: 'tab', 'aria-selected': String(a.id === acct.id), title: a.oauth ? 'Signed in with Google' : a.handle,
      onclick: async () => { if (a.id !== acct.id) { await put('kv', ACTIVE, a.id); reload(); } } },
      a.thumb ? h('img', { src: a.thumb, alt: '' }) : h('span', { class: 'yt-chip-dot' }), h('span', {}, a.title || (a.oauth ? 'Google account' : a.handle)))),
    h('button', { class: 'yt-chip add', onclick: () => connectView(wrap, { onDone: reload, onCancel: render, adding: true }) }, icon('plus', 14), 'Add channel'));
  const render = () => wrap.replaceChildren(switcher(), ...(data ? statsView(data, { refresh, disconnect, oauth: acct.oauth, acctId: acct.id }) : []).filter(Boolean));
  async function refresh(btn) {
    btn?.classList.add('loading');
    try {
      data = await loadChannel(acct); await put('kv', cacheKey(acct.id), data);
      // remember name and picture for the switcher
      const c = data.channel; if (!acct.oauth && (acct.title !== c.title || acct.thumb !== c.thumb)) { Object.assign(acct, { title: c.title, thumb: c.thumb }); await saveList(list); }
      render();
      import('./submitalert.js').then((m) => m.watchChannel(true)).catch(() => {}); // register new uploads with their campaigns now
    } catch (e) {
      toast(e.message === 'Not connected' ? 'Connect your channel again' : `Couldn’t load ${acct.title || 'your channel'}: ${e.message}`, 'error', 5000);
      if (!data) wrap.replaceChildren(switcher(), h('div', { class: 'empty' }, h('h3', {}, 'Couldn’t load this channel'), h('p', {}, e.message), h('div', { class: 'row gap-s' }, h('button', { class: 'btn ghost sm', onclick: (ev) => refresh(ev.currentTarget) }, 'Try again'), h('button', { class: 'btn ghost sm', onclick: disconnect }, 'Remove channel'))));
    }
    btn?.classList.remove('loading');
  }
  async function disconnect() {
    if (acct.oauth) await yt().disconnect(acct.ch || undefined);
    await del('kv', cacheKey(acct.id)).catch(() => {});
    await saveList(list.filter((a) => a.id !== acct.id)); await del('kv', ACTIVE).catch(() => {});
    toast(`${acct.title || 'Channel'} removed`, 'ok'); reload();
  }
  // show the saved copy at once, then fetch fresh numbers so new uploads appear (at most every 2 minutes)
  if (data) { render(); if (Date.now() - data.at > 2 * 60000) refresh(); }
  else { wrap.replaceChildren(switcher(), h('div', { class: 'yt-loading' }, h('span', { class: 'yt-spin' }), 'Loading your channel…')); refresh(); }
}

function connectView(wrap, { onDone, onCancel, adding = false } = {}) {
  // Simple path: just the channel's @handle or link — public stats, no sign-in
  const handle = h('input', { class: 'yt-handle', placeholder: '@yourchannel', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Your channel handle or link', onkeydown: (e) => e.key === 'Enter' && show() });
  const herr = h('p', { class: 'yt-err', role: 'alert' });
  const showBtn = h('button', { class: 'btn primary', onclick: show }, 'Show my channel');
  async function show() {
    herr.textContent = '';
    if (!handle.value.trim()) { herr.textContent = 'Type your channel’s @handle or paste its link.'; return handle.focus(); }
    showBtn.classList.add('loading'); showBtn.textContent = 'Finding your channel…';
    const r = await yt().public(handle.value);
    showBtn.classList.remove('loading'); showBtn.textContent = 'Show my channel';
    if (!r.ok) { herr.textContent = r.error; return handle.focus(); }
    const c = r.data.channel, list = await channels(), id = keyOf(c.handle || c.id);
    if (!list.some((a) => a.id === id || a.cid === c.id)) list.push({ id, cid: c.id, handle: c.handle || r.data.input, title: c.title, thumb: c.thumb });
    const at = list.find((a) => a.id === id || a.cid === c.id);
    await saveList(list); await put('kv', cacheKey(at.id), r.data); await put('kv', ACTIVE, at.id);
    toast(`Connected ${c.title}`, 'ok'); onDone();
  }
  // Advanced path: Google sign-in for private analytics (watch time, traffic sources, retention)
  const id = h('input', { placeholder: '1234-abc.apps.googleusercontent.com', spellcheck: 'false', 'aria-label': 'OAuth client ID' });
  const secret = h('input', { placeholder: 'GOCSPX-…', type: 'password', spellcheck: 'false', 'aria-label': 'OAuth client secret' });
  const err = h('p', { class: 'yt-err', role: 'alert' });
  const go = h('button', { class: 'btn ghost', onclick: connect }, icon('youtube', 16), 'Sign in with Google');
  const cancel = h('button', { class: 'btn ghost', hidden: true, onclick: () => yt().cancel() }, 'Cancel');
  async function connect() {
    err.textContent = '';
    if (!id.value.trim()) { err.textContent = 'Paste your OAuth client ID first.'; return id.focus(); }
    go.classList.add('loading'); go.lastChild.textContent = 'Waiting for Google…'; cancel.hidden = false;
    const r = await yt().connect(id.value, secret.value);
    go.classList.remove('loading'); go.lastChild.textContent = 'Sign in with Google'; cancel.hidden = true;
    if (r.ok) { await put('kv', ACTIVE, r.ch ? `g:${r.ch}` : 'google'); toast(`${r.title || 'Channel'} connected`, 'ok'); onDone(); } else err.textContent = r.error;
  }
  // already set up once: another channel is just another Google sign-in (pick the account or brand channel there)
  const quick = h('div', { class: 'yt-quick', hidden: true },
    h('button', { class: 'btn primary', onclick: async (e) => {
      const b = e.currentTarget; b.classList.add('loading'); b.lastChild.textContent = 'Waiting for Google…'; qerr.textContent = '';
      const r = await yt().connect('', '');
      b.classList.remove('loading'); b.lastChild.textContent = 'Sign in another Google channel';
      if (r.ok) { await put('kv', ACTIVE, r.ch ? `g:${r.ch}` : 'google'); toast(`${r.title || 'Channel'} connected — clipd can upload to it`, 'ok'); onDone(); } else qerr.textContent = r.error;
    } }, icon('youtube', 16), 'Sign in another Google channel'),
    h('p', { class: 'muted small' }, 'Pick the channel on Google’s page. Each signed-in channel can get uploads straight from clipd.'));
  const qerr = h('p', { class: 'yt-err', role: 'alert' }); quick.append(qerr);
  const intro = h('p', { class: 'muted' }, 'Type your channel’s @handle — the name under your channel title on YouTube. No password needed: clipd reads your public numbers and works out growth ideas from your own videos.');
  // one-click Google sign-in through clipd's sign-in service (no Google Cloud setup)
  const gerr = h('p', { class: 'yt-err', role: 'alert' });
  const gcancel = h('button', { class: 'btn ghost', hidden: true, onclick: () => yt().cancel() }, 'Cancel');
  const gbtn = h('button', { class: 'btn primary lg', onclick: async () => {
    gerr.textContent = ''; gbtn.classList.add('loading'); gbtn.lastChild.textContent = 'Waiting for Google…'; gcancel.hidden = false;
    const r = await yt().connect('', '', true);
    gbtn.classList.remove('loading'); gbtn.lastChild.textContent = 'Connect YouTube'; gcancel.hidden = true;
    if (r.ok) { await put('kv', ACTIVE, r.ch ? `g:${r.ch}` : 'google'); toast(`${r.title || 'Channel'} connected`, 'ok'); onDone(); }
    else if (r.error !== 'Cancelled') gerr.textContent = r.error;
  } }, icon('youtube', 18), 'Connect YouTube');
  const oneClick = h('div', { class: 'yt-oneclick', hidden: true },
    h('ol', { class: 'so-how' }, h('li', {}, 'Press Connect'), h('li', {}, 'Pick your channel'), h('li', {}, 'Press Allow')),
    h('div', { class: 'row gap-s so-quick-actions' }, gbtn, gcancel), gerr,
    h('p', { class: 'muted small' }, 'Shows watch time and retention, and lets clipd upload Shorts. clipd never sees your Google password.'));
  const adv = h('details', { class: 'yt-adv' },
      h('summary', {}, 'Want watch time, retention — or to upload Shorts from clipd? ', h('span', { class: 'muted' }, 'Advanced · about 5 minutes')),
      h('p', { class: 'muted small' }, 'Those numbers are private, so Google only shares them after you sign in through your own free Google Cloud access. clipd never sees your password — you sign in on Google’s own page, and access is read-only.'),
      h('div', { class: 'yt-setup' },
        h('div', { class: 'yt-steps' }, h('h3', {}, 'One-time setup'),
          h('ol', {}, ...SETUP.map(([t, d, url]) => h('li', {}, h('div', {}, h('strong', {}, t), h('span', { class: 'muted' }, d)), h('button', { class: 'btn ghost xs', onclick: () => window.native.openExternal(url) }, 'Open', icon('external', 12)))))),
        h('div', { class: 'yt-form' }, h('h3', {}, 'Your OAuth client'),
          h('div', { class: 'field' }, h('label', {}, 'Client ID'), id),
          h('div', { class: 'field' }, h('label', {}, 'Client secret'), secret),
          h('p', { class: 'muted small' }, 'Stored encrypted on this computer. Your browser opens to sign in with Google; come back here when it says connected.'),
          err, h('div', { class: 'row gap-s' }, go, cancel))));
  const handleRow = h('div', { class: 'yt-handle-row' }, handle, showBtn);
  const more = h('details', { class: 'yt-handle-more', hidden: true }, h('summary', {}, 'No Google sign-in? Track by @handle instead'));
  // with the hosted sign-in, Connect is the only thing on screen; @handle tracking folds away
  yt().status().then((st) => {
    if (st?.hosted) {
      oneClick.hidden = false; more.hidden = false; adv.hidden = true;
      intro.textContent = 'See your channel’s views, watch time and best videos, and upload Shorts straight from clipd.';
      more.append(h('p', { class: 'muted small' }, 'Public numbers only — no watch time or uploads.'), handleRow, herr);
      gbtn.focus();
    } else if (adding && st?.clientId) quick.hidden = false;
  }).catch(() => {});
  wrap.replaceChildren(
    h('div', { class: 'yt-simple' },
      h('div', { class: 'yt-hero-ic' }, icon('youtube', 22)),
      h('h1', {}, adding ? 'Add another channel' : 'Connect your YouTube channel'),
      intro,
      quick, oneClick,
      handleRow, herr, more,
      onCancel ? h('button', { class: 'btn ghost sm', onclick: onCancel }, 'Cancel') : null),
    adv);
  setTimeout(() => { if (more.hidden) handle.focus(); }, 50);
}

function statsView(d, { refresh, disconnect, oauth, acctId }) {
  const c = d.channel, pub = d.mode === 'public', V = d.videos;
  const pv = new Map((d.perVideo || []).map((r) => [r.video, r]));
  const st = { range: 28, metric: 'views', sort: 'views', all: false };
  const root = h('div', { class: 'yt-stats' });
  const daysUp = (v) => Math.max(1, (Date.now() - new Date(v.at)) / 864e5);
  const eng = (v) => (v.views ? ((v.likes + v.comments) / v.views) * 100 : 0);
  const typical = median(V.map((v) => v.views));
  // live counts (YouTube Data API, real time) on videos posted in the last n days
  const live = (n) => { const r = V.filter((v) => Date.now() - new Date(v.at) <= n * 864e5); return { n: r.length, views: r.reduce((a, v) => a + v.views, 0), likes: r.reduce((a, v) => a + v.likes, 0), comments: r.reduce((a, v) => a + v.comments, 0) }; };
  const lastDay = [...(d.daily || [])].reverse().find((r) => r.views > 0)?.day || null;
  const lagging = !pub && d.daily && live(28).views > (d.daily.slice(-28).reduce((a, r) => a + (r.views || 0), 0));
  const open = (v) => videoModal(v, { d, oauth, pv: pv.get(v.id), typical });
  const kpi = (label, value, sub, cls = '') => h('div', { class: 'yt-kpi' }, h('span', { class: 'lbl' }, label), h('strong', {}, value), sub ? h('span', { class: `yt-delta ${cls}` }, sub) : null);
  const seg = (opts, cur, set) => h('div', { class: 'seg' }, ...opts.map(([k, l]) => h('button', { class: k === cur ? 'on' : '', onclick: () => { set(k); draw(); } }, l)));

  function headerAndKpis() {
    const dates = V.map((v) => +new Date(v.at)).sort((a, b) => b - a), gaps = dates.slice(1).map((t, i) => (dates[i] - t) / 864e5);
    const head = h('div', { class: 'yt-head' },
      c.thumb ? h('img', { class: 'yt-avatar', src: c.thumb, alt: '' }) : h('div', { class: 'yt-avatar' }),
      h('div', { class: 'grow' }, h('h1', {}, c.title), h('p', { class: 'muted small' }, `${c.handle ? c.handle + ' · ' : ''}${num(c.videos ?? V.length)} videos${c.since ? ` · since ${new Date(c.since).getFullYear()}` : ''} · updated ${ago(d.at)}`)),
      h('button', { class: 'btn ghost sm', onclick: (e) => refresh(e.currentTarget) }, icon('history', 14), 'Refresh'),
      h('button', { class: 'btn ghost sm', onclick: disconnect }, oauth ? 'Disconnect' : 'Remove'));
    if (pub || !d.daily) {
      const sh = V.filter(isShort), lg = V.filter((v) => !isShort(v));
      return [head, h('div', { class: 'yt-kpis six' },
        kpi('Subscribers', c.hiddenSubs ? 'Hidden' : num(c.subs)),
        kpi(`Views · last ${V.length} uploads`, num(V.reduce((a, v) => a + v.views, 0))),
        kpi('Typical views', num(typical), 'median per upload'),
        kpi('Engagement', `${median(V.filter((v) => v.views).map(eng)).toFixed(1)}%`, 'likes + comments per view'),
        kpi('Shorts · videos', `${num(median(sh.map((v) => v.views)))} · ${num(median(lg.map((v) => v.views)))}`, 'typical views each'),
        kpi('Posts every', gaps.length ? `${Math.max(1, Math.round(median(gaps)))} d` : '—', dates.length ? `last upload ${ago(dates[0])}` : null))];
    }
    const sum = (a, k) => a.reduce((x, r) => x + (r[k] || 0), 0), cur = d.daily.slice(-st.range), prev = d.daily.slice(-2 * st.range, -st.range);
    const delta = (k) => { const a = sum(cur, k), b = sum(prev, k); if (prev.length < st.range || !b) return [null, '']; const ch = (a / b - 1) * 100; return [`${pct(ch)} vs previous`, ch >= 0 ? 'up' : 'down']; };
    const net = sum(cur, 'subscribersGained') - sum(cur, 'subscribersLost'), pnet = sum(prev, 'subscribersGained') - sum(prev, 'subscribersLost');
    const avg = cur.length ? sum(cur, 'estimatedMinutesWatched') * 60 / Math.max(1, sum(cur, 'views')) : null;
    const inter = sum(cur, 'likes') + sum(cur, 'comments') + sum(cur, 'shares');
    // YouTube Analytics runs 2–3 days behind; the live counts on recent uploads fill the gap
    const L = live(st.range), behind = L.views > sum(cur, 'views');
    const later = 'YouTube adds this 2–3 days after';
    return [head, h('div', { class: 'yt-kpis six' },
      kpi('Subscribers', c.hiddenSubs ? 'Hidden' : num(c.subs), `${net >= 0 ? '+' : ''}${num(net)} in ${st.range} days${prev.length >= st.range ? ` (${pnet >= 0 ? '+' : ''}${num(pnet)} before)` : ''}`, net >= 0 ? 'up' : 'down'),
      behind ? kpi(`Views · ${st.range} days`, num(L.views), `live · on ${L.n} video${L.n === 1 ? '' : 's'} posted in ${st.range} days`, 'up') : kpi(`Views · ${st.range} days`, num(sum(cur, 'views')), ...delta('views')),
      kpi(`Watch time · ${st.range} days`, behind && !sum(cur, 'estimatedMinutesWatched') ? '—' : `${num(sum(cur, 'estimatedMinutesWatched') / 60)} h`, ...(behind && !sum(cur, 'estimatedMinutesWatched') ? [later] : delta('estimatedMinutesWatched'))),
      kpi('Avg view duration', avg && sum(cur, 'views') ? fmtDur(avg) : '—', behind && !sum(cur, 'views') ? later : null),
      behind ? kpi('Likes · comments', `${num(L.likes)} · ${num(L.comments)}`, `live · ${L.views ? (((L.likes + L.comments) / L.views) * 1000).toFixed(1) : 0} per 1,000 views`)
        : kpi('Likes · comments · shares', `${num(sum(cur, 'likes'))} · ${num(sum(cur, 'comments'))} · ${num(sum(cur, 'shares'))}`, `${sum(cur, 'views') ? ((inter / sum(cur, 'views')) * 1000).toFixed(1) : 0} per 1,000 views`),
      kpi('Total views', num(c.views), `${num(c.videos)} videos · live`))];
  }

  function trend() {
    if (pub || !d.daily?.length || !d.daily.slice(-90).some((r) => r.views)) {
      const items = [...V].sort((a, b) => new Date(a.at) - new Date(b.at)).map((v) => ({ v: v.views, label: v.title, alt: isShort(v), ref: v }));
      return items.length ? h('section', { class: 'yt-card' }, h('div', { class: 'row between' }, h('h3', {}, 'Views per upload'), h('span', { class: 'muted small yt-legend' }, h('i'), 'Videos', h('i', { class: 'alt' }), 'Shorts')), h('p', { class: 'muted small' }, 'Your recent uploads, oldest to newest — click one to preview it'), bars(items, open)) : null;
    }
    const M = { views: ['Views', (r) => r.views || 0, num], watch: ['Watch time', (r) => (r.estimatedMinutesWatched || 0) / 60, (x) => `${num(x)} h`], subs: ['Subscribers', (r) => (r.subscribersGained || 0) - (r.subscribersLost || 0), (x) => `${x >= 0 ? '+' : ''}${num(x)}`],
      likes: ['Likes', (r) => r.likes || 0, num], comments: ['Comments', (r) => r.comments || 0, num], shares: ['Shares', (r) => r.shares || 0, num],
      avd: ['Avg view', (r) => r.averageViewDuration || 0, (x) => fmtDur(x)], ret: ['Avg % viewed', (r) => r.averageViewPercentage || 0, (x) => `${Math.round(x)}%`], pl: ['Playlist adds', (r) => r.videosAddedToPlaylists || 0, num] };
    const [, get, fmt] = M[st.metric];
    const pts = d.daily.slice(-st.range).map((r) => ({ v: get(r), label: new Date(r.day).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) }));
    return h('section', { class: 'yt-card' },
      h('div', { class: 'row between wrap gap-s' }, seg(Object.entries(M).map(([k, m]) => [k, m[0]]), st.metric, (k) => (st.metric = k)), seg([[7, '7 days'], [28, '28 days'], [90, '90 days'], [365, '12 months']], st.range, (k) => (st.range = k))),
      chart(pts, fmt, `Daily ${M[st.metric][0].toLowerCase()}, last ${st.range} days`));
  }

  function audience() {
    if (pub) return null;
    const cards = [];
    if (d.traffic?.length) cards.push(h('section', { class: 'yt-card' }, h('h3', {}, 'Where views come from'), h('p', { class: 'muted small' }, 'Last 28 days'), share(d.traffic.slice(0, 8), 'insightTrafficSourceType', (k) => TRAFFIC[k] || cap(k))));
    if (d.ctype?.length) {
      const CT = { SHORTS: 'Shorts', VIDEO_ON_DEMAND: 'Videos', LIVE_STREAM: 'Live', STORY: 'Stories', UNSPECIFIED: 'Other' };
      cards.push(card('Shorts, videos and lives', `Last 28 days · ${d.ctype.map((r) => `${CT[r.creatorContentType] || cap(r.creatorContentType)} +${num(r.subscribersGained)} subs`).join(' · ')}`, share(d.ctype, 'creatorContentType', (k) => CT[k] || cap(k))));
    }
    if (d.subStatus?.length) {
      const L = { SUBSCRIBED: 'Subscribers', UNSUBSCRIBED: 'Not subscribed' };
      cards.push(card('Subscribers vs new viewers', `Last 28 days · ${d.subStatus.map((r) => `${L[r.subscribedStatus] || cap(r.subscribedStatus)} watch ${fmtDur(r.averageViewDuration)}`).join(' · ')}`, share(d.subStatus, 'subscribedStatus', (k) => L[k] || cap(k))));
    }
    if (d.demo?.length) {
      const age = {}, gen = {};
      for (const r of d.demo) { age[r.ageGroup] = (age[r.ageGroup] || 0) + r.viewerPercentage; gen[r.gender] = (gen[r.gender] || 0) + r.viewerPercentage; }
      const A = Object.entries(age).sort().map(([k, v]) => ({ k: k.replace('age', '').replace('-', '–'), v })), G = Object.entries(gen).sort((a, b) => b[1] - a[1]);
      cards.push(card('Viewer age', 'Last 90 days, share of watch time', share(A, 'k', (k) => `Age ${k}`, 'v')));
      cards.push(card('Viewer gender', 'Last 90 days', share(G.map(([k, v]) => ({ k, v })), 'k', (k) => ({ male: 'Men', female: 'Women', user_specified: 'Other' })[k] || cap(k), 'v')));
    }
    if (d.geo?.length) cards.push(h('section', { class: 'yt-card' }, h('h3', {}, 'Top countries'), h('p', { class: 'muted small' }, 'Last 28 days, share of views'), share(d.geo.slice(0, 8), 'country', region)));
    if (d.subGeo?.length) cards.push(card('Where subscribers come from', 'Last 90 days, subscribers gained by country', ranked(d.subGeo.map((r) => ({ label: region(r.country), v: r.subscribersGained, sub: `${num(r.subscribersLost)} lost` })))));
    if (d.playback?.length) cards.push(card('Where people watch', 'Last 28 days', share(d.playback, 'insightPlaybackLocationType', (k) => ({ WATCH: 'YouTube watch page', SHORTS: 'Shorts feed', EMBEDDED: 'Embedded on other sites', CHANNEL: 'Channel page', BROWSE: 'Home / browse', SEARCH: 'Search results', YT_OTHER: 'Other YouTube', EXTERNAL_APP: 'Other apps', MOBILE: 'Mobile' })[k] || cap(k))));
    if (d.os?.length) cards.push(card('Operating systems', 'Last 28 days', share(d.os, 'operatingSystem', (k) => ({ ANDROID: 'Android', IOS: 'iPhone / iPad', WINDOWS: 'Windows', MACINTOSH: 'Mac', LINUX: 'Linux', SMART_TV: 'Smart TV', PLAYSTATION: 'PlayStation', XBOX: 'Xbox', CHROMECAST: 'Chromecast' })[k] || cap(k))));
    if (d.live?.length > 1) cards.push(card('Live vs on demand', 'Last 28 days', share(d.live, 'liveOrOnDemand', (k) => ({ LIVE: 'Live', ON_DEMAND: 'On demand' })[k] || cap(k))));
    if (d.sharing?.length) cards.push(card('Where people share', 'Last 28 days, shares by app', share(d.sharing, 'sharingService', cap, 'shares')));
    if (d.searches?.length) cards.push(card('Top searches', 'Last 28 days · what people typed in YouTube search before watching', ranked(d.searches.map((r) => ({ label: r.insightTrafficSourceDetail, v: r.views })))));
    if (d.external?.length) cards.push(card('External sites', 'Last 28 days · views from links outside YouTube', ranked(d.external.map((r) => ({ label: r.insightTrafficSourceDetail, v: r.views })))));
    if (d.daily?.length >= 28) {
      const wd = [0, 0, 0, 0, 0, 0, 0], n = [0, 0, 0, 0, 0, 0, 0];
      for (const r of d.daily.slice(-84)) { const k = new Date(r.day + 'T12:00:00').getDay(); wd[k] += r.views || 0; n[k]++; }
      cards.push(card('Busiest days', 'Average daily views by weekday, last 12 weeks', ranked(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((l, i) => ({ label: l, v: n[i] ? wd[i] / n[i] : 0 })))));
    }
    if (d.device?.length) cards.push(h('section', { class: 'yt-card' }, h('h3', {}, 'Devices'), h('p', { class: 'muted small' }, 'Last 28 days'), share(d.device, 'deviceType', (k) => ({ MOBILE: 'Phone', DESKTOP: 'Computer', TABLET: 'Tablet', TV: 'TV', GAME_CONSOLE: 'Games console' })[k] || cap(k))));
    return cards.length ? h('div', { class: 'yt-cards' }, ...cards) : null;
  }

  // every 28-day total YouTube Analytics reports, with the change from the 28 days before
  function detail() {
    const t = d.totals, p = d.prevTotals || {}, x = d.extra || {};
    if (pub || !t) return null;
    const ch = (k) => (p[k] ? `${pct((t[k] / p[k] - 1) * 100)} vs previous 28 days` : null);
    const per1k = (k) => (t.views ? `${((t[k] / t.views) * 1000).toFixed(1)} per 1,000 views` : null);
    return card('Last 28 days in detail', 'Every total YouTube Analytics reports for your channel', figures([
      ['Views', num(t.views), ch('views')],
      x.engagedViews != null ? ['Engaged views', num(x.engagedViews), 'Shorts views past the first seconds'] : null,
      ['Watch time', `${num(t.estimatedMinutesWatched / 60)} h`, ch('estimatedMinutesWatched')],
      ['Avg view duration', fmtDur(t.averageViewDuration), ch('averageViewDuration')],
      ['Avg % viewed', `${Math.round(t.averageViewPercentage)}%`, ch('averageViewPercentage')],
      x.videoThumbnailImpressions != null ? ['Impressions', num(x.videoThumbnailImpressions), 'times a thumbnail was shown'] : null,
      x.videoThumbnailImpressionsClickRate != null ? ['Click-through rate', `${(+x.videoThumbnailImpressionsClickRate * (x.videoThumbnailImpressionsClickRate < 1 ? 100 : 1)).toFixed(1)}%`, 'of impressions became views'] : null,
      ['Subscribers gained', num(t.subscribersGained), ch('subscribersGained')],
      ['Subscribers lost', num(t.subscribersLost), ch('subscribersLost')],
      ['Net subscribers', `${t.subscribersGained - t.subscribersLost >= 0 ? '+' : ''}${num(t.subscribersGained - t.subscribersLost)}`, t.views ? `${(((t.subscribersGained - t.subscribersLost) / t.views) * 1000).toFixed(2)} per 1,000 views` : null],
      ['Likes', num(t.likes), per1k('likes')],
      ['Dislikes', num(t.dislikes), t.likes + t.dislikes ? `${Math.round((t.likes / (t.likes + t.dislikes)) * 100)}% like ratio` : null],
      ['Comments', num(t.comments), per1k('comments')],
      ['Shares', num(t.shares), per1k('shares')],
      ['Added to playlists', num(t.videosAddedToPlaylists), `${num(t.videosRemovedFromPlaylists)} removed`],
      x.playlistViews != null ? ['Views in your playlists', num(x.playlistViews), x.playlistStarts != null ? `${num(x.playlistStarts)} playlist starts` : null] : null,
      t.redViews ? ['Premium views', num(t.redViews), `${num(t.estimatedRedMinutesWatched / 60)} h watched by YouTube Premium members`] : null,
      x.cardImpressions ? ['Card clicks', num(x.cardClicks), `${(+x.cardClickRate * 100).toFixed(1)}% of ${num(x.cardImpressions)} shown`] : null,
      x.cardTeaserImpressions ? ['Card teaser clicks', num(x.cardTeaserClicks), `${(+x.cardTeaserClickRate * 100).toFixed(1)}% of ${num(x.cardTeaserImpressions)} shown`] : null,
      x.annotationImpressions ? ['End screen clicks', num(x.annotationClicks), `${(+x.annotationClickThroughRate * 100).toFixed(1)}% of ${num(x.annotationClickableImpressions)} clickable`] : null,
    ]));
  }

  function table() {
    const S = pub ? [['views', 'Views', (v) => v.views], ['vpd', 'Views / day', (v) => v.views / daysUp(v)], ['likes', 'Likes', (v) => v.likes], ['eng', 'Engagement', eng], ['at', 'Published', (v) => +new Date(v.at)]]
      : [['views', 'Views', (v) => v.views], ['ret', 'Avg % viewed', (v) => pv.get(v.id)?.averageViewPercentage ?? -1], ['avd', 'Avg view', (v) => pv.get(v.id)?.averageViewDuration ?? -1], ['watch', 'Watch time', (v) => pv.get(v.id)?.estimatedMinutesWatched ?? -1], ['subs', 'Subs', (v) => pv.get(v.id)?.subscribersGained ?? -1],
        ['likes', 'Likes', (v) => v.likes], ['comments', 'Comments', (v) => v.comments], ['shares', 'Shares', (v) => pv.get(v.id)?.shares ?? -1], ['eng', 'Eng. rate', eng], ['at', 'Published', (v) => +new Date(v.at)]];
    const key = S.find((x) => x[0] === st.sort) || S[0], list = [...V].sort((a, b) => key[2](b) - key[2](a)), shown = st.all ? list : list.slice(0, 12);
    const cell = (v, k) => {
      const r = pv.get(v.id);
      switch (k) {
        case 'views': return num(v.views);
        case 'vpd': return num(Math.round(v.views / daysUp(v)));
        case 'likes': return num(v.likes);
        case 'comments': return num(v.comments);
        case 'shares': return r ? num(r.shares) : '—';
        case 'avd': return r ? fmtDur(r.averageViewDuration) : '—';
        case 'eng': return v.views ? `${eng(v).toFixed(1)}%` : '—';
        case 'ret': return r ? `${Math.round(r.averageViewPercentage)}%` : '—';
        case 'watch': return r ? `${num(r.estimatedMinutesWatched / 60)} h` : '—';
        case 'subs': return r ? num(r.subscribersGained) : '—';
        default: return ago(+new Date(v.at));
      }
    };
    return h('section', { class: 'yt-card' }, h('div', { class: 'row between' }, h('h3', {}, 'Your videos'), h('span', { class: 'muted small' }, `${V.length} recent uploads · click a column to sort, a video to preview it`)),
      h('div', { class: 'yt-table', role: 'table', style: `--cols:${S.length}` },
        h('div', { class: 'yt-tr yt-th', role: 'row' }, h('span', {}, 'Video'), ...S.map(([k, l]) => h('button', { class: `yt-sort ${k === st.sort ? 'on' : ''}`, onclick: () => { st.sort = k; draw(); } }, l, k === st.sort ? ' ↓' : ''))),
        ...shown.map((v) => h('div', { class: 'yt-tr', role: 'row' },
          h('button', { class: 'yt-vid', onclick: () => open(v) }, v.thumb ? h('span', { class: 'yt-th-wrap' }, h('img', { src: v.thumb, alt: '', loading: 'lazy' }), h('i', { class: 'yt-play' }, icon('play', 12))) : h('span', { class: 'yt-thumb' }), h('span', { class: 'yt-vt' }, v.title, h('em', {}, `${isShort(v) ? 'Short' : v.dur ? fmtDur(v.dur) : 'Video'}${v.views > typical * 2 && V.length >= 6 ? ' · outlier' : ''}`))),
          ...S.map(([k]) => h('span', { class: k === 'at' ? 'muted' : '' }, cell(v, k)))))),
      list.length > 12 ? h('button', { class: 'btn ghost sm yt-more', onclick: () => { st.all = !st.all; draw(); } }, st.all ? 'Show fewer' : `Show all ${list.length}`) : null);
  }

  // which campaign this channel is for (the same setting as Earn › Stats › Channels)
  const campSlot = h('div', { class: 'learn-slot' });
  import('./campaigns.js').then(async (C) => {
    const e = await C.earnData();
    if (!e.campaigns.length) return campSlot.replaceChildren(h('section', { class: 'yt-card cc-one' }, h('div', { class: 'grow' }, h('h3', {}, 'Campaign for this channel'), h('p', { class: 'muted small' }, 'Add a campaign on the Earn page, then dedicate this channel to it — every Short here is registered under it.'))));
    const count = (cid) => e.posts.filter((p) => p.ytChKey === acctId && p.campaignId === cid).length;
    const note = h('p', { class: 'muted small' });
    const say = () => { const cid = e.chanCamp?.[acctId]; note.textContent = cid ? `Every Short on this channel is registered under this campaign and counts as submitted · ${count(cid)} so far` : 'Not tied to a campaign — Shorts are matched by each campaign’s hashtags'; };
    const sel = h('select', { class: 'earn-pick', 'aria-label': 'Campaign for this channel', onchange: async (ev) => {
      const c = e.campaigns.find((x) => x.id === ev.target.value);
      const n = await C.setChannelCampaign(acctId, c?.id || null);
      toast(c ? `This channel is now for ${c.f.name}${n ? ` · ${n} Short${n > 1 ? 's' : ''} registered` : ''}` : 'This channel isn’t tied to a campaign any more', 'ok', 4000);
      say();
    } }, h('option', { value: '' }, 'Any campaign (match by hashtags)'), e.campaigns.map((c) => h('option', { value: c.id, selected: c.id === e.chanCamp?.[acctId] }, c.f.name)));
    say();
    campSlot.replaceChildren(h('section', { class: 'yt-card cc-one' }, h('div', { class: 'grow' }, h('h3', {}, 'Campaign for this channel'), note), sel));
  }).catch(() => {});
  // what clipd learned from your posted clips' views (made once; draw() re-uses it)
  const learnSlot = h('div', { class: 'learn-slot' });
  Promise.all([import('./learnui.js'), import('./campaigns.js')]).then(async ([L, C]) => learnSlot.replaceChildren(await L.learnCard((await C.earnData()).posts, { cls: 'yt-card' }))).catch(() => {});
  // four tabs instead of one long page: Overview · Audience · Growth · Videos
  function draw() {
    const [head, kpis] = headerAndKpis();
    const TABS = [['overview', 'Overview'], ['audience', 'Audience'], ['growth', 'Growth'], ['videos', `Videos · ${V.length}`]];
    const tabs = h('div', { class: 'seg ch-tabs', role: 'tablist', 'aria-label': 'Channel sections' }, ...TABS.map(([k, l]) => h('button', { class: k === ytTab ? 'on' : '', role: 'tab', 'aria-selected': String(k === ytTab), onclick: () => { if (k !== ytTab) { ytTab = k; draw(); } } }, l)));
    const note = (t) => h('p', { class: 'yt-note' }, icon('info', 14), t);
    let pane;
    if (ytTab === 'audience') {
      const a = audience();
      pane = a || h('section', { class: 'yt-card ch-empty' }, h('h3', {}, 'Audience needs Google sign-in'), h('p', { class: 'muted small' }, pub ? 'Channels added by @handle only show public numbers. Connect YouTube to see traffic sources, countries, ages, devices and more.' : 'YouTube has no audience numbers for this channel yet.'));
    } else if (ytTab === 'growth') {
      const ideas = insights(d), bd = [...postBreakdowns(V.map((v) => ({ ...v, published: +new Date(v.at) }))), cadence(V.map((v) => ({ published: +new Date(v.at) })))].filter(Boolean);
      pane = [h('section', { class: 'yt-card' }, h('h3', {}, 'Ways to grow'), h('p', { class: 'muted small' }, 'Worked out from your own videos — patterns to test, not guarantees.'),
        h('ul', { class: 'yt-ideas' }, ...ideas.map((i) => h('li', { class: `tone-${i.tone}` }, h('strong', {}, i.title), h('p', {}, i.body))))),
      bd.length ? h('div', { class: 'yt-cards' }, ...bd) : null, learnSlot];
    } else if (ytTab === 'videos') pane = table();
    else pane = [kpis, trend(),
      pub ? note('Public stats from your channel page. Watch time, retention, audience and traffic sources need Google sign-in.') : null,
      lagging ? note(`YouTube Analytics runs 2–3 days behind${lastDay ? ` and has numbers up to ${new Date(lastDay + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : ' and hasn’t processed your views yet'}. Views, likes and comments here are live; watch time, retention and audience fill in after.`) : null,
      d.analyticsError ? note(`Detailed analytics aren’t available (${d.analyticsError}). Make sure the YouTube Analytics API is enabled in your Google Cloud project.`) : null,
      detail(), campSlot];
    root.replaceChildren(head, tabs, h('div', { class: 'ch-pane' }, ...[pane].flat().filter(Boolean)));
  }
  draw();
  return [root];
}

// Video preview: plays the video inside clipd, with its numbers beside it.
function videoModal(v, { d, oauth, pv, typical }) {
  const short = isShort(v), days = Math.max(1, (Date.now() - new Date(v.at)) / 864e5);
  const watch = () => (yt()?.watch ? yt().watch(v.id, short) : window.native?.openExternal(`https://www.youtube.com/${short ? 'shorts/' : 'watch?v='}${v.id}`));
  const player = h('button', { class: `yt-player${short ? ' short' : ''}`, onclick: watch, 'aria-label': `Play “${v.title}”` },
    v.thumb ? h('img', { src: v.thumb.replace(/\/(?:mq)?default\.jpg$/, '/hqdefault.jpg'), alt: '' }) : null,
    h('span', { class: 'yt-bigplay' }, icon('play', 26)), h('span', { class: 'yt-pcap' }, 'Play preview'));
  const stat = (l, val, sub) => h('div', { class: 'yt-kpi' }, h('span', { class: 'lbl' }, l), h('strong', {}, val), sub ? h('span', { class: 'yt-delta' }, sub) : null);
  const vs = typical ? v.views / typical : null;
  const stats = h('div', { class: 'yt-vstats' },
    stat('Views', num(v.views), vs ? `${vs >= 1 ? vs.toFixed(1) + '× your typical' : Math.round(vs * 100) + '% of your typical'}` : null),
    stat('Views / day', num(Math.round(v.views / days)), `over ${Math.round(days)} days`),
    stat('Likes', num(v.likes), v.views ? `${((v.likes / v.views) * 100).toFixed(1)}% of viewers` : null),
    v.comments || !d.mode ? stat('Comments', num(v.comments)) : null,
    pv ? stat('Avg % viewed', `${Math.round(pv.averageViewPercentage)}%`, `${fmtDur(pv.averageViewDuration)} on average`) : null,
    pv ? stat('Watch time', `${num(pv.estimatedMinutesWatched / 60)} h`, 'last 12 months') : null,
    pv ? stat('Subs gained', num(pv.subscribersGained), pv.views ? `${((pv.subscribersGained / pv.views) * 1000).toFixed(1)} per 1,000 views` : null) : null,
    pv ? stat('Shares', num(pv.shares)) : null);
  const deep = h('div', { class: 'yt-deep' });
  const m = modal(v.title, h('div', { class: 'yt-vmodal' },
    h('div', { class: 'yt-vleft' }, player, h('p', { class: 'muted small' }, `${short ? 'Short' : v.dur ? fmtDur(v.dur) : 'Video'} · published ${new Date(v.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`),
      v.tags?.length ? h('div', { class: 'yt-tags' }, ...v.tags.map((t) => h('span', {}, t))) : null),
    h('div', { class: 'yt-vright' }, stats, deep)),
    [{ label: 'Open on YouTube', onClick: () => { window.native?.openExternal(`https://www.youtube.com/${short ? 'shorts/' : 'watch?v='}${v.id}`); return false; } }, { label: 'Done', primary: true }]);
  m.el.querySelector('.modal').classList.add('wide', 'xl');
  if (!oauth) return;
  deep.append(h('div', { class: 'yt-loading sm' }, h('span', { class: 'yt-spin' }), 'Loading retention and traffic…'));
  loadVideo(v).then(({ retention, traffic, search, daily }) => {
    const parts = [];
    if (retention?.length) {
      const pts = retention.map((r) => ({ v: r.audienceWatchRatio * 100, label: v.dur ? fmtDur(r.elapsedVideoTimeRatio * v.dur) : `${Math.round(r.elapsedVideoTimeRatio * 100)}%` }));
      const at = (sec) => { const k = v.dur ? Math.min(retention.length - 1, Math.round((sec / v.dur) * (retention.length - 1))) : 0; return retention[k]?.audienceWatchRatio * 100; };
      const rel = median(retention.map((r) => r.relativeRetentionPerformance));
      parts.push(h('section', {}, h('div', { class: 'row between' }, h('h4', {}, 'Audience retention'), h('span', { class: `yt-delta ${rel >= 0.5 ? 'up' : 'down'}` }, rel >= 0.5 ? 'Above similar videos' : 'Below similar videos')),
        h('p', { class: 'muted small' }, v.dur > 90 ? `${Math.round(at(30))}% still watching at 0:30 · ${Math.round(at(v.dur / 2))}% at the halfway point` : v.dur ? `${Math.round(at(3))}% still watching after 3 seconds · ${Math.round(at(v.dur * 0.95))}% at the end` : 'Share of viewers still watching through the video'), chart(pts, (x) => `${Math.round(x)}%`, 'Audience retention')));
    }
    if (daily?.length) parts.push(h('section', {}, h('h4', {}, 'Daily views'), chart(daily.map((r) => ({ v: r.views, label: new Date(r.day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) })), num, 'Daily views')));
    if (traffic?.length) parts.push(h('section', {}, h('h4', {}, 'Where views came from'), share(traffic.slice(0, 6), 'insightTrafficSourceType', (k) => TRAFFIC[k] || cap(k))));
    if (search?.length) parts.push(h('section', {}, h('h4', {}, 'What people searched'), h('div', { class: 'yt-tags' }, ...search.map((r) => h('span', {}, `${r.insightTrafficSourceDetail} · ${num(r.views)}`)))));
    deep.replaceChildren(...(parts.length ? parts : [h('p', { class: 'muted small' }, 'YouTube has no detailed numbers for this video yet.')]));
  });
}
