// TikTok and Instagram accounts on the Channel page: connected through each platform's official API,
// with the user's own developer app. Every number shown comes from the account's own data.
import { h, icon, toast, ago } from './ui.js';
import { get, put, del } from './store.js';
import { num, median, chart, bars, card, figures, share, postBreakdowns, cadence } from './statkit.js';
const soTab = {}; // section shown per platform, kept across refreshes

const soc = () => window.__socialMock || window.native?.social; // __socialMock: UI tests only
const open = (url) => window.native?.openExternal?.(url);
export const PLATFORM_LABEL = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram' };
const cacheKey = (p, id) => `soc_cache:${p}:${id}`;
const activeKey = (p) => `soc_active:${p}`;
const histKey = (p, id) => `soc_hist:${p}:${id}`;
// one snapshot of the account's totals per day (kept for a year), so follower growth can be charted
async function snapshot(p, id, c) {
  const list = (await get('kv', histKey(p, id)).catch(() => null)) || [], day = new Date().toDateString(), row = { t: Date.now(), followers: c.followers ?? null, likes: c.likes ?? null, posts: c.posts ?? null, following: c.following ?? null };
  if (row.followers == null) return list;
  if (list.length && new Date(list.at(-1).t).toDateString() === day) list[list.length - 1] = row; else list.push(row);
  const out = list.slice(-366); await put('kv', histKey(p, id), out); return out;
}

// Every connected TikTok / Instagram account (for the Post dialog's account list)
export async function socialAccounts() {
  const st = await soc()?.status().catch(() => null);
  if (!st) return [];
  return [...st.tiktok.accounts.map((a) => ({ ...a, platform: 'tiktok' })), ...st.instagram.accounts.map((a) => ({ ...a, platform: 'instagram' }))];
}

const TT_SETUP = [
  ['Create a TikTok developer app', 'Log in at developers.tiktok.com → Manage apps → Connect an app. Any name works, e.g. “clipd”.', 'https://developers.tiktok.com/apps/'],
  ['Add Login Kit for Desktop', 'Products → add Login Kit, choose Desktop, and add the redirect URI shown below exactly.', 'https://developers.tiktok.com/doc/login-kit-desktop/'],
  ['Turn on the scopes', 'user.info.basic, user.info.profile, user.info.stats and video.list. In sandbox mode, add your own TikTok account as a target user.', 'https://developers.tiktok.com/doc/scopes-overview/'],
  ['Copy the Client key and secret', 'From your app’s page. Paste them below, then sign in on TikTok’s own page.', 'https://developers.tiktok.com/apps/'],
];
const IG_SETUP = [
  ['Use a professional account', 'Instagram only shares stats for Business or Creator accounts (free to switch in the Instagram app: Settings → Account type).', 'https://help.instagram.com/502981923235522'],
  ['Create a Meta app', 'At developers.facebook.com → My apps → Create app → type “Business”, then add the Instagram product.', 'https://developers.facebook.com/apps/'],
  ['Generate a token', 'Instagram → API setup with Instagram business login → add your account → Generate token. Log in on Instagram’s own page.', 'https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/get-started'],
  ['Paste the token below', 'It lasts 60 days and clipd renews it automatically while you use the app.', null],
];

export async function socialPage(wrap, platform, { tabs }) {
  if (!soc()) { wrap.replaceChildren(tabs, h('div', { class: 'empty' }, h('h3', {}, `${PLATFORM_LABEL[platform]} needs the desktop app`), h('p', {}, 'Open clipd on your computer to connect an account.'))); return; }
  const reload = () => socialPage(wrap, platform, { tabs });
  const st = await soc().status().catch(() => ({ tiktok: { accounts: [] }, instagram: { accounts: [] } }));
  const list = st[platform].accounts;
  if (!list.length) return connectView(wrap, platform, st, { tabs, onDone: reload });
  const activeId = await get('kv', activeKey(platform)).catch(() => null);
  const acct = list.find((a) => a.id === activeId) || list[0];
  let data = await get('kv', cacheKey(platform, acct.id)).catch(() => null);
  const switcher = () => h('div', { class: 'yt-switch', role: 'tablist', 'aria-label': `Your ${PLATFORM_LABEL[platform]} accounts` },
    ...list.map((a) => h('button', { class: `yt-chip ${a.id === acct.id ? 'on' : ''}`, role: 'tab', 'aria-selected': String(a.id === acct.id), title: a.handle ? '@' + a.handle : a.name,
      onclick: async () => { if (a.id !== acct.id) { await put('kv', activeKey(platform), a.id); reload(); } } },
      a.avatar ? h('img', { src: a.avatar, alt: '' }) : h('span', { class: 'yt-chip-dot' }), h('span', {}, a.name || a.handle || 'Account'))),
    h('button', { class: 'yt-chip add', onclick: () => connectView(wrap, platform, st, { tabs, onDone: reload, onCancel: render, adding: true }) }, icon('plus', 14), 'Add account'));
  let hist = (await get('kv', histKey(platform, acct.id)).catch(() => null)) || [];
  const render = () => wrap.replaceChildren(tabs, switcher(), ...(data ? statsView({ ...data, pub: !!acct.pub }, { refresh, disconnect, hist }) : []));
  async function refresh(btn) {
    btn?.classList.add('loading');
    const r = await soc().load(platform, acct.id).catch((e) => ({ ok: false, error: e.message }));
    btn?.classList.remove('loading');
    if (r.ok) { data = r.data; await put('kv', cacheKey(platform, acct.id), data); hist = await snapshot(platform, acct.id, data.channel || {}).catch(() => hist); return render(); }
    toast(`Couldn’t load ${acct.name || 'this account'}: ${r.error}`, 'error', 5000);
    if (!data) wrap.replaceChildren(tabs, switcher(), h('div', { class: 'empty' }, h('h3', {}, 'Couldn’t load this account'), h('p', {}, r.error),
      h('div', { class: 'row gap-s' }, h('button', { class: 'btn ghost sm', onclick: (e) => refresh(e.currentTarget) }, 'Try again'), h('button', { class: 'btn ghost sm', onclick: disconnect }, 'Disconnect'))));
  }
  async function disconnect() {
    await soc().disconnect(platform, acct.id);
    await del('kv', cacheKey(platform, acct.id)).catch(() => {}); await del('kv', histKey(platform, acct.id)).catch(() => {}); await del('kv', activeKey(platform)).catch(() => {});
    toast(`${acct.name || 'Account'} disconnected`, 'ok'); reload();
  }
  if (data) { render(); if (Date.now() - data.at > 2 * 60000) refresh(); } // fresh numbers and new posts on every visit
  else { wrap.replaceChildren(tabs, switcher(), h('div', { class: 'yt-loading' }, h('span', { class: 'yt-spin' }), 'Loading your account…')); refresh(); }
}

// One-click sign-in through clipd's sign-in service; the manual developer-app setup stays as a fallback
function connectView(wrap, platform, st, opts) {
  if (platform === 'instagram' && !opts.signin) return igHandleView(wrap, st, opts);
  if (!st.hosted?.[platform] || opts.manual) return manualView(wrap, platform, st, opts);
  const { tabs, onDone, onCancel, adding = false } = opts;
  const tt = platform === 'tiktok', label = PLATFORM_LABEL[platform];
  const err = h('p', { class: 'yt-err', role: 'alert' });
  const cancel = h('button', { class: 'btn ghost', hidden: true, onclick: () => soc().cancel() }, 'Cancel');
  const go = h('button', { class: 'btn primary lg', onclick: async () => {
    err.textContent = '';
    go.classList.add('loading'); go.lastChild.textContent = `Waiting for ${label}…`; cancel.hidden = false;
    const r = tt ? await soc().connectTikTok('', '', true) : await soc().connectInstagram({ hosted: true });
    go.classList.remove('loading'); go.lastChild.textContent = `Connect ${label}`; cancel.hidden = true;
    if (r.ok) { await put('kv', activeKey(platform), r.id); toast(`${tt ? r.name || 'TikTok account' : '@' + r.name} connected`, 'ok'); onDone(); }
    else if (r.error !== 'Cancelled') err.textContent = r.error;
  } }, icon(platform, 18), `Connect ${label}`);
  wrap.replaceChildren(tabs,
    h('div', { class: 'yt-simple so-quick' },
      h('div', { class: 'yt-hero-ic' }, icon(platform, 22)),
      h('h1', {}, adding ? `Add another ${label} account` : `Connect your ${label}`),
      h('p', { class: 'muted' }, tt ? 'See your followers, likes and every video’s views in clipd.' : 'See your followers and every post’s likes, comments and views in clipd.'),
      h('ol', { class: 'so-how' },
        h('li', {}, 'Press Connect'),
        h('li', {}, `Log in on ${label}`),
        h('li', {}, 'Press Authorise')),
      !tt ? h('p', { class: 'muted small' }, 'Needs a Business or Creator account (free to switch in the Instagram app: Settings → Account type).') : null,
      err, h('div', { class: 'row gap-s so-quick-actions' }, go, cancel, onCancel ? h('button', { class: 'btn ghost', onclick: onCancel }, 'Back') : null),
      h('p', { class: 'muted small' }, `clipd never sees your ${label} password. Access is read-only, and you can disconnect at any time.`),
      h('button', { class: 'btn link xs', onclick: () => manualView(wrap, platform, st, opts) }, 'Use my own developer app instead')));
}

// Instagram by @handle: any public Business or Creator account, no sign-in (Meta's Business Discovery)
function igHandleView(wrap, st, opts) {
  const { tabs, onDone, onCancel, adding = false } = opts;
  const err = h('p', { class: 'yt-err', role: 'alert' });
  const input = h('input', { placeholder: '@username', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Instagram username', onkeydown: (e) => { if (e.key === 'Enter') go.click(); } });
  const go = h('button', { class: 'btn primary', onclick: async () => {
    err.textContent = '';
    if (!input.value.trim()) { err.textContent = 'Type an Instagram username first.'; return input.focus(); }
    go.classList.add('loading'); go.textContent = 'Finding account…';
    const r = await soc().trackInstagram(input.value);
    go.classList.remove('loading'); go.textContent = 'Track account';
    if (r.ok) { await put('kv', cacheKey('instagram', r.id), r.data); await put('kv', activeKey('instagram'), r.id); toast(`Tracking @${r.name}`, 'ok'); onDone(); }
    else { err.textContent = r.error; input.focus(); }
  } }, 'Track account');
  wrap.replaceChildren(tabs,
    h('div', { class: 'yt-simple' },
      h('div', { class: 'yt-hero-ic' }, icon('instagram', 22)),
      h('h1', {}, adding ? 'Track another Instagram account' : 'Track an Instagram account'),
      h('p', { class: 'muted' }, 'Type the @username. clipd shows its followers, posts, likes and comments. No password or sign-in needed.'),
      h('div', { class: 'yt-handle-row' }, input, go), err,
      h('p', { class: 'muted small' }, 'Works for Business and Creator accounts. Personal accounts are private, so Instagram doesn’t share them.'),
      h('div', { class: 'row gap-s' },
        onCancel ? h('button', { class: 'btn ghost sm', onclick: onCancel }, 'Cancel') : null,
        h('button', { class: 'btn link xs', onclick: () => connectView(wrap, 'instagram', st, { ...opts, signin: true }) }, 'Sign in instead for views per post'))));
  setTimeout(() => input.focus(), 50);
}

function manualView(wrap, platform, st, { tabs, onDone, onCancel, adding = false }) {
  const tt = platform === 'tiktok', label = PLATFORM_LABEL[platform];
  const err = h('p', { class: 'yt-err', role: 'alert' });
  let form, go;
  if (tt) {
    const key = h('input', { placeholder: 'Client key', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'TikTok client key' });
    const secret = h('input', { placeholder: 'Client secret', type: 'password', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'TikTok client secret' });
    const cancel = h('button', { class: 'btn ghost', hidden: true, onclick: () => soc().cancel() }, 'Cancel');
    go = h('button', { class: 'btn primary', onclick: async () => {
      err.textContent = '';
      if (!st.tiktok.configured && !key.value.trim()) { err.textContent = 'Paste your TikTok app’s Client key first.'; return key.focus(); }
      go.classList.add('loading'); go.lastChild.textContent = 'Waiting for TikTok…'; cancel.hidden = false;
      const r = await soc().connectTikTok(key.value, secret.value);
      go.classList.remove('loading'); go.lastChild.textContent = 'Sign in with TikTok'; cancel.hidden = true;
      if (r.ok) { await put('kv', activeKey('tiktok'), r.id); toast(`${r.name || 'TikTok account'} connected`, 'ok'); onDone(); } else err.textContent = r.error;
    } }, icon('tiktok', 16), 'Sign in with TikTok');
    const redirect = h('div', { class: 'so-copy' }, h('code', {}, st.tiktok.redirect), h('button', { class: 'btn ghost xs', onclick: () => { navigator.clipboard?.writeText(st.tiktok.redirect); toast('Redirect URI copied', 'ok'); } }, 'Copy'));
    form = h('div', { class: 'yt-form' }, h('h3', {}, st.tiktok.configured ? 'Sign in another account' : 'Your TikTok app'),
      st.tiktok.configured ? h('p', { class: 'muted small' }, 'Your TikTok app is saved. Sign in and pick the account on TikTok’s page — or paste a different app’s key to switch apps.') : null,
      h('div', { class: 'field' }, h('label', {}, 'Redirect URI (add this to your app)'), redirect),
      h('div', { class: 'field' }, h('label', {}, 'Client key'), key),
      h('div', { class: 'field' }, h('label', {}, 'Client secret'), secret),
      h('p', { class: 'muted small' }, 'Stored encrypted on this computer. clipd never sees your TikTok password — you sign in on TikTok’s own page. Access is read-only.'),
      err, h('div', { class: 'row gap-s' }, go, cancel));
  } else {
    const token = h('textarea', { rows: 3, placeholder: 'IGAA…', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Instagram access token' });
    go = h('button', { class: 'btn primary', onclick: async () => {
      err.textContent = '';
      if (!token.value.trim()) { err.textContent = 'Paste the token from your Meta app first.'; return token.focus(); }
      go.classList.add('loading'); go.lastChild.textContent = 'Checking with Instagram…';
      const r = await soc().connectInstagram(token.value);
      go.classList.remove('loading'); go.lastChild.textContent = 'Connect Instagram';
      if (r.ok) { token.value = ''; await put('kv', activeKey('instagram'), r.id); toast(`@${r.name} connected`, 'ok'); onDone(); } else err.textContent = r.error;
    } }, icon('instagram', 16), 'Connect Instagram');
    form = h('div', { class: 'yt-form' }, h('h3', {}, 'Your access token'),
      h('div', { class: 'field' }, h('label', {}, 'Access token'), token),
      h('p', { class: 'muted small' }, 'Stored encrypted on this computer and renewed automatically. clipd never sees your Instagram password. Access is read-only.'),
      err, h('div', { class: 'row gap-s' }, go));
  }
  const steps = tt ? TT_SETUP : IG_SETUP;
  wrap.replaceChildren(tabs,
    h('div', { class: 'yt-simple' },
      h('div', { class: 'yt-hero-ic' }, icon(platform, 22)),
      h('h1', {}, adding ? `Add another ${label} account` : `Connect your ${label}`),
      h('p', { class: 'muted' }, tt ? 'Sign in through TikTok’s official API to see followers, likes and every video’s views here. One-time setup, about 5 minutes.'
        : 'Connect through Instagram’s official API to see followers and your posts’ likes, comments and views here. One-time setup, about 5 minutes.'),
      onCancel ? h('button', { class: 'btn ghost sm', onclick: onCancel }, 'Cancel') : null),
    h('div', { class: 'yt-setup' },
      h('div', { class: 'yt-steps' }, h('h3', {}, 'One-time setup'),
        h('ol', {}, ...steps.map(([t, d, url]) => h('li', {}, h('div', {}, h('strong', {}, t), h('span', { class: 'muted' }, d)), url ? h('button', { class: 'btn ghost xs', onclick: () => open(url) }, 'Open', icon('external', 12)) : null)))),
      form));
}

function statsView(d, { refresh, disconnect, hist = [] }) {
  const c = d.channel, V = d.videos || [], ig = d.platform === 'instagram';
  const withViews = V.filter((v) => v.views != null);
  const key = withViews.length ? 'views' : 'likes';
  const typical = median(withViews.map((v) => v.views));
  const sum = (k, a = V) => a.reduce((x, v) => x + (v[k] || 0), 0);
  const eng = (v) => (v.views ? ((v.likes || 0) + (v.comments || 0) + (v.shares || 0)) / v.views * 100 : null);
  const rate = (k) => { const vv = sum('views', withViews); return vv ? `${((sum(k, withViews) / vv) * 100).toFixed(2)}%` : '—'; };
  const daysUp = (v) => Math.max(1, (Date.now() - v.published) / 864e5);
  const dates = V.map((v) => v.published).filter(Boolean).sort((a, b) => b - a), gaps = dates.slice(1).map((t, i) => (dates[i] - t) / 864e5);
  // recent 10 vs the 10 before: the account's own trend, not an outside estimate
  const by = (k) => [...V].sort((a, b) => b.published - a.published).filter((v) => v[k] != null);
  const trend = (k) => { const s2 = by(k), a = s2.slice(0, 10), b = s2.slice(10, 20); if (a.length < 5 || b.length < 5) return null; const ma = median(a.map((v) => v[k])), mb = median(b.map((v) => v[k])); return mb ? (ma / mb - 1) * 100 : null; };
  const tv = trend(key);
  // follower change from clipd's own daily snapshots of this account
  const since = (days) => { const t = Date.now() - days * 864e5, old = [...hist].reverse().find((x) => x.t <= t + 864e5 / 2); return old && c.followers != null && old.t >= t - 3 * 864e5 ? c.followers - old.followers : null; }; // only when a snapshot from about that day exists
  const signed = (n) => `${n >= 0 ? '+' : ''}${num(n)}`;
  const f7 = since(7), f30 = since(30);
  const kpi = (label, value, sub, cls = '') => h('div', { class: 'yt-kpi' }, h('span', { class: 'lbl' }, label), h('strong', {}, value), sub ? h('span', { class: `yt-delta ${cls}` }, sub) : null);
  const head = h('div', { class: 'yt-head' },
    c.thumb ? h('img', { class: 'yt-avatar', src: c.thumb, alt: '' }) : h('div', { class: 'yt-avatar' }),
    h('div', { class: 'grow' }, h('h1', {}, c.title || c.handle, c.verified ? h('span', { class: 'so-verified', title: 'Verified' }, icon('check', 12)) : null),
      h('p', { class: 'muted small' }, `${c.handle ? c.handle + ' · ' : ''}${num(c.posts ?? V.length)} posts · updated ${ago(d.at)}`),
      c.bio ? h('p', { class: 'muted small so-bio' }, c.bio) : null),
    c.url ? h('button', { class: 'btn ghost sm', onclick: () => open(c.url) }, icon('external', 14), 'Open') : null,
    h('button', { class: 'btn ghost sm', onclick: (e) => refresh(e.currentTarget) }, icon('history', 14), 'Refresh'),
    h('button', { class: 'btn ghost sm', onclick: disconnect }, d.pub ? 'Remove' : 'Disconnect'));
  const kpis = h('div', { class: 'yt-kpis six' },
    kpi('Followers', num(c.followers), f7 != null ? `${signed(f7)} in 7 days${f30 != null ? ` · ${signed(f30)} in 30` : ''}` : 'growth shows after 7 days of tracking', f7 == null ? '' : f7 >= 0 ? 'up' : 'down'),
    c.following != null ? kpi('Following', num(c.following), c.followers ? `${num(Math.round(c.followers / Math.max(1, c.following)))} followers per follow` : null) : null,
    c.likes != null ? kpi('Total likes', num(c.likes), c.posts ? `${num(c.likes / c.posts)} per post · ${c.followers ? (c.likes / c.followers).toFixed(1) : '—'} per follower` : null) : kpi('Likes · loaded posts', num(sum('likes')), `${V.length} posts`),
    kpi(withViews.length ? `Views · ${withViews.length} posts` : 'Posts', withViews.length ? num(sum('views', withViews)) : num(c.posts ?? V.length), withViews.length ? `${num(sum('views', withViews) / withViews.length)} average` : ig ? 'views need the insights permission' : null),
    kpi('Typical views', withViews.length ? num(typical) : '—', withViews.length && c.followers ? `median · ${((typical / c.followers) * 100).toFixed(0)}% of followers` : 'median per post'),
    kpi('Engagement', withViews.length ? `${median(withViews.map(eng).filter((x) => x != null)).toFixed(1)}%` : '—', ig ? 'likes + comments per view' : 'likes + comments + shares per view'),
    kpi('Like rate', rate('likes'), 'likes per view'),
    kpi('Comment rate', rate('comments'), 'comments per view'),
    !ig ? kpi('Share rate', rate('shares'), `${num(sum('shares'))} shares`) : kpi('Comments', num(sum('comments')), `${V.length} posts`),
    kpi('Recent trend', tv == null ? '—' : `${tv > 0 ? '+' : ''}${Math.round(tv)}%`, tv == null ? 'needs 10+ posts' : `${key}: last 10 vs the 10 before`, tv == null ? '' : tv >= 0 ? 'up' : 'down'),
    kpi('Posts every', gaps.length ? (median(gaps) < 1 ? `${(1 / Math.max(0.05, median(gaps))).toFixed(1)} / day` : `${Math.round(median(gaps))} d`) : '—', dates.length ? `last post ${ago(dates[0])}` : null),
    kpi('Views per day', withViews.length ? num(Math.round(median(withViews.map((v) => v.views / daysUp(v))))) : '—', 'median per post since posting'));
  // per-post chart, oldest to newest, with a metric switch
  const M = [['views', 'Views'], ['likes', 'Likes'], ['comments', 'Comments'], ...(ig ? [] : [['shares', 'Shares']]), ['eng', 'Engagement']].filter(([k]) => k !== 'views' || withViews.length);
  let metric = M[0][0], sort = key, all = false;
  const perPost = h('section', { class: 'yt-card' });
  const drawPerPost = () => {
    const val = (v) => (metric === 'eng' ? eng(v) ?? 0 : v[metric] || 0);
    const items = [...V].filter((v) => v.published).sort((a, b) => a.published - b.published).slice(-80).map((v) => ({ v: val(v), label: v.title || 'Post', ref: v, sub: `posted ${ago(v.published)}` }));
    perPost.replaceChildren(h('div', { class: 'row between wrap gap-s' }, h('h3', {}, 'Every post'), h('div', { class: 'seg' }, ...M.map(([k, l]) => h('button', { class: k === metric ? 'on' : '', onclick: () => { metric = k; drawPerPost(); } }, l)))),
      h('p', { class: 'muted small' }, `${items.length} posts, oldest to newest — click one to open it`), bars(items, (v) => v?.url && open(v.url), metric === 'eng' ? '% engagement' : metric));
  };
  drawPerPost();
  const growth = hist.length >= 2 ? card('Followers over time', `Tracked by clipd each day you open this page · since ${new Date(hist[0].t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`,
    chart(hist.map((x) => ({ v: x.followers, label: new Date(x.t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) })), num, 'Followers over time'),
    hist.some((x) => x.likes != null) ? figures([['Likes gained', signed((c.likes ?? hist.at(-1).likes) - hist[0].likes), 'over this period'], ['Posts added', signed((c.posts ?? hist.at(-1).posts) - hist[0].posts)], ['Followers gained', signed((c.followers ?? 0) - hist[0].followers)]]) : null) : null;
  const deep = [...postBreakdowns(V, key), cadence(V)].filter(Boolean);
  // sortable table of every post
  const COLS = [['views', 'Views', (v) => v.views ?? -1, (v) => num(v.views)], ['likes', 'Likes', (v) => v.likes ?? -1, (v) => num(v.likes)], ['comments', 'Comments', (v) => v.comments ?? -1, (v) => num(v.comments)],
    ...(ig ? [] : [['shares', 'Shares', (v) => v.shares ?? -1, (v) => num(v.shares)]]), ['eng', 'Engagement', (v) => eng(v) ?? -1, (v) => (eng(v) == null ? '—' : `${eng(v).toFixed(1)}%`)],
    ['vpd', 'Views / day', (v) => (v.views == null ? -1 : v.views / daysUp(v)), (v) => (v.views == null ? '—' : num(Math.round(v.views / daysUp(v))))], ['dur', 'Length', (v) => v.dur ?? -1, (v) => (v.dur ? `${v.dur}s` : '—')], ['at', 'Posted', (v) => v.published || 0, (v) => (v.published ? ago(v.published) : '—')]].filter(([k]) => (k !== 'views' && k !== 'vpd') || withViews.length);
  const tbl = h('section', { class: 'yt-card' });
  const drawTable = () => {
    const col = COLS.find((x) => x[0] === sort) || COLS[0], list = [...V].sort((a, b) => col[2](b) - col[2](a)), shown = all ? list : list.slice(0, 15);
    tbl.replaceChildren(h('div', { class: 'row between' }, h('h3', {}, 'All posts'), h('span', { class: 'muted small' }, `${V.length} posts · click a column to sort`)),
      h('div', { class: 'yt-table', role: 'table', style: `--cols:${COLS.length}` },
        h('div', { class: 'yt-tr yt-th', role: 'row' }, h('span', {}, 'Post'), ...COLS.map(([k, l]) => h('button', { class: `yt-sort ${k === sort ? 'on' : ''}`, onclick: () => { sort = k; drawTable(); } }, l, k === sort ? ' ↓' : ''))),
        ...shown.map((v) => h('div', { class: 'yt-tr', role: 'row' },
          h('button', { class: 'yt-vid', onclick: () => v.url && open(v.url) }, v.thumb ? h('span', { class: 'yt-th-wrap' }, h('img', { src: v.thumb, alt: '', loading: 'lazy' })) : h('span', { class: 'yt-thumb' }),
            h('span', { class: 'yt-vt' }, v.title || 'Untitled', h('em', {}, `${v.reel ? 'Reel · ' : ''}${withViews.length && v.views > typical * 2 && V.length >= 6 ? 'breakout' : ago(v.published)}`))),
          ...COLS.map(([k, , , f]) => h('span', { class: k === 'at' ? 'muted' : '' }, f(v)))))),
      list.length > 15 ? h('button', { class: 'btn ghost sm yt-more', onclick: () => { all = !all; drawTable(); } }, all ? 'Show fewer' : `Show all ${list.length}`) : null);
  };
  drawTable();
  const top = [...V].sort((a, b) => (b[key] || 0) - (a[key] || 0)).slice(0, 12);
  const grid = h('div', { class: 'so-grid' }, ...top.map((v) => h('button', { class: 'so-post', title: v.title, onclick: () => v.url && open(v.url) },
    v.thumb ? h('img', { src: v.thumb, alt: '', loading: 'lazy' }) : h('div', { class: 'so-ph' }, icon(d.platform, 20)),
    h('div', { class: 'so-meta' }, h('strong', {}, v.views != null ? `${num(v.views)} views` : `${num(v.likes)} likes`), h('span', { class: 'muted small' }, `${v.views != null ? `${num(v.likes)} likes · ` : ''}${num(v.comments)} comments · ${ago(v.published)}`)))));
  const viewsNote = ig && !withViews.length ? h('p', { class: 'yt-note' }, icon('info', 14), d.pub ? 'Instagram doesn’t share views for accounts tracked by @username. Sign in instead to see them.' : 'Views per post need the instagram_business_manage_insights permission. Add it to your Meta app and generate a new token to see them.') : null;
  // what the posts are: a donut of post types and of lengths
  const mix = [];
  if (V.length) {
    const L = [[0, 15, 'Under 15 s'], [15, 30, '15–30 s'], [30, 60, '30–60 s'], [60, 180, '1–3 min'], [180, Infinity, '3 min +']], cnt = new Map();
    for (const v of V) { const k = ig ? (v.reel ? 'Reels' : 'Posts') : v.dur ? L.find(([x, y]) => v.dur >= x && v.dur < y)[2] : null; if (k) { const o = cnt.get(k) || { k, n: 0, views: 0 }; o.n++; o.views += v.views || v.likes || 0; cnt.set(k, o); } }
    if (cnt.size) {
      mix.push(card(ig ? 'Reels vs posts' : 'Video lengths', `How many of your ${V.length} posts`, share([...cnt.values()], 'k', (k) => k, 'n', 'posts')));
      mix.push(card(ig ? 'Where your reach comes from' : 'Views by length', `Share of all ${key}`, share([...cnt.values()], 'k', (k) => k, 'views', key)));
    }
  }
  const eSplit = withViews.length ? [{ k: 'Likes', v: sum('likes', withViews) }, { k: 'Comments', v: sum('comments', withViews) }, ...(ig ? [] : [{ k: 'Shares', v: sum('shares', withViews) }])] : [];
  if (eSplit.some((x) => x.v)) mix.push(card('How people engage', 'Share of all interactions', share(eSplit, 'k', (k) => k, 'v')));
  // Activity by day (from each post's numbers, on the day it went up) + the same period in detail, like YouTube's overview
  let aMetric = 'views', aRange = 28;
  const activity = h('div', { class: 'ch-pane' });
  const AM = [['views', 'Views'], ['likes', 'Likes'], ['comments', 'Comments'], ...(ig ? [] : [['shares', 'Shares']]), ['posts', 'Posts']].filter(([k]) => k !== 'views' || withViews.length);
  const inRange = (from, to) => V.filter((v) => v.published && v.published > Date.now() - from * 864e5 && v.published <= Date.now() - to * 864e5);
  const drawActivity = () => {
    const days = aRange, pts = [];
    for (let i = days - 1; i >= 0; i--) {
      const end = new Date(); end.setHours(23, 59, 59, 999); end.setDate(end.getDate() - i); const start = +end - 864e5;
      const ps = V.filter((v) => v.published > start && v.published <= +end);
      pts.push({ v: aMetric === 'posts' ? ps.length : ps.reduce((a, v) => a + (v[aMetric] || 0), 0), label: end.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) });
    }
    const cur = inRange(days, 0), prev = inRange(days * 2, days);
    const tot = (a, k) => a.reduce((x, v) => x + (v[k] || 0), 0);
    const vs = (k) => { const a = k === 'posts' ? cur.length : tot(cur, k), b = k === 'posts' ? prev.length : tot(prev, k); return b ? `${a >= b ? '+' : ''}${Math.round((a / b - 1) * 100)}% vs previous ${days} days` : prev.length ? null : 'nothing to compare yet'; };
    const engOf = (a) => { const vv = tot(a, 'views'); return vv ? ((tot(a, 'likes') + tot(a, 'comments') + tot(a, 'shares')) / vv) * 100 : null; };
    const best = [...cur].sort((a, b) => (b[key] || 0) - (a[key] || 0))[0];
    const fNow = since(days);
    const seg = (opts, curv, set) => h('div', { class: 'seg' }, ...opts.map(([k, l]) => h('button', { class: k === curv ? 'on' : '', onclick: () => { set(k); drawActivity(); } }, l)));
    activity.replaceChildren(
      h('section', { class: 'yt-card' },
        h('div', { class: 'row between wrap gap-s' }, seg(AM, aMetric, (k) => (aMetric = k)), seg([[7, '7 days'], [28, '28 days'], [90, '90 days'], [365, '12 months']], aRange, (k) => (aRange = k))),
        chart(pts, num, `${AM.find((x) => x[0] === aMetric)[1]} per day`),
        h('p', { class: 'muted small' }, `${AM.find((x) => x[0] === aMetric)[1]} on the posts that went up each day, last ${days} days — ${ig ? 'Instagram' : 'TikTok'} doesn’t share day-by-day totals`)),
      card(`Last ${days} days in detail`, `Posts that went up in the last ${days} days, against the ${days} days before`, figures([
        ['Posts', String(cur.length), vs('posts')],
        withViews.length ? ['Views', num(tot(cur, 'views')), vs('views')] : null,
        ['Likes', num(tot(cur, 'likes')), vs('likes')],
        ['Comments', num(tot(cur, 'comments')), vs('comments')],
        !ig ? ['Shares', num(tot(cur, 'shares')), vs('shares')] : null,
        withViews.length && cur.length ? ['Avg views per post', num(tot(cur, 'views') / cur.length), `median ${num(median(cur.map((v) => v.views || 0)))}`] : null,
        engOf(cur) != null ? ['Engagement', `${engOf(cur).toFixed(1)}%`, engOf(prev) != null ? `${engOf(prev).toFixed(1)}% before` : null] : null,
        withViews.length && tot(cur, 'views') ? ['Likes per 1,000 views', (tot(cur, 'likes') / tot(cur, 'views') * 1000).toFixed(0)] : null,
        !ig && withViews.length && tot(cur, 'views') ? ['Shares per 1,000 views', (tot(cur, 'shares') / tot(cur, 'views') * 1000).toFixed(1)] : null,
        fNow != null ? ['Followers gained', signed(fNow), 'from clipd’s daily snapshots'] : null,
        best ? ['Best post', num(best[key]), (best.title || 'Untitled').slice(0, 40)] : null,
      ])));
  };
  drawActivity();
  // tabs: Overview · Growth · Posts
  const root = h('div', { class: 'yt-stats' });
  const TABS = [['overview', 'Overview'], ['growth', 'Growth'], ['posts', `Posts · ${V.length}`]];
  const draw = () => {
    const tab = soTab[d.platform] || 'overview';
    const tabs = h('div', { class: 'seg ch-tabs', role: 'tablist', 'aria-label': 'Account sections' }, ...TABS.map(([k, l]) => h('button', { class: k === tab ? 'on' : '', role: 'tab', 'aria-selected': String(k === tab), onclick: () => { if (k !== tab) { soTab[d.platform] = k; draw(); } } }, l)));
    const pane = tab === 'growth' ? [deep.length || mix.length ? h('div', { class: 'yt-cards' }, ...mix, ...deep) : h('section', { class: 'yt-card ch-empty' }, h('h3', {}, 'Not enough posts yet'), h('p', { class: 'muted small' }, 'Post a few more and clipd will show your best days, times, lengths and hashtags.'))]
      : tab === 'posts' ? [V.length ? perPost : null, V.length ? tbl : h('p', { class: 'muted' }, 'No posts yet.'), V.length ? h('div', { class: 'so-top' }, h('h3', {}, `Your best posts · by ${key}`), grid) : null]
      : [kpis, viewsNote, V.length ? activity : null, growth];
    root.replaceChildren(head, tabs, h('div', { class: 'ch-pane' }, ...pane.filter(Boolean)));
  };
  draw();
  return [root];
}
