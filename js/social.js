// TikTok and Instagram accounts on the Channel page: connected through each platform's official API,
// with the user's own developer app. Every number shown comes from the account's own data.
import { h, icon, toast, ago } from './ui.js';
import { get, put, del } from './store.js';

const soc = () => window.__socialMock || window.native?.social; // __socialMock: UI tests only
const open = (url) => window.native?.openExternal?.(url);
const nf = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const num = (n) => (n == null || Number.isNaN(+n) ? '—' : nf.format(+n));
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export const PLATFORM_LABEL = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram' };
const cacheKey = (p, id) => `soc_cache:${p}:${id}`;
const activeKey = (p) => `soc_active:${p}`;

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
  const render = () => wrap.replaceChildren(tabs, switcher(), ...(data ? statsView(data, { refresh, disconnect }) : []));
  async function refresh(btn) {
    btn?.classList.add('loading');
    const r = await soc().load(platform, acct.id).catch((e) => ({ ok: false, error: e.message }));
    btn?.classList.remove('loading');
    if (r.ok) { data = r.data; await put('kv', cacheKey(platform, acct.id), data); return render(); }
    toast(`Couldn’t load ${acct.name || 'this account'}: ${r.error}`, 'error', 5000);
    if (!data) wrap.replaceChildren(tabs, switcher(), h('div', { class: 'empty' }, h('h3', {}, 'Couldn’t load this account'), h('p', {}, r.error),
      h('div', { class: 'row gap-s' }, h('button', { class: 'btn ghost sm', onclick: (e) => refresh(e.currentTarget) }, 'Try again'), h('button', { class: 'btn ghost sm', onclick: disconnect }, 'Disconnect'))));
  }
  async function disconnect() {
    await soc().disconnect(platform, acct.id);
    await del('kv', cacheKey(platform, acct.id)).catch(() => {}); await del('kv', activeKey(platform)).catch(() => {});
    toast(`${acct.name || 'Account'} disconnected`, 'ok'); reload();
  }
  if (data) { render(); if (Date.now() - data.at > 30 * 60000) refresh(); }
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

function statsView(d, { refresh, disconnect }) {
  const c = d.channel, V = d.videos || [], ig = d.platform === 'instagram';
  const withViews = V.filter((v) => v.views != null);
  const typical = median(withViews.map((v) => v.views));
  const eng = (v) => (v.views ? ((v.likes || 0) + (v.comments || 0) + (v.shares || 0)) / v.views * 100 : null);
  const dates = V.map((v) => v.published).filter(Boolean).sort((a, b) => b - a), gaps = dates.slice(1).map((t, i) => (dates[i] - t) / 864e5);
  // recent 10 vs the 10 before: the account's own trend, not an outside estimate
  const by = (k) => [...V].sort((a, b) => b.published - a.published).filter((v) => v[k] != null);
  const trend = (k) => { const s = by(k), a = s.slice(0, 10), b = s.slice(10, 20); if (a.length < 5 || b.length < 5) return null; const ma = median(a.map((v) => v[k])), mb = median(b.map((v) => v[k])); return mb ? (ma / mb - 1) * 100 : null; };
  const tv = trend(withViews.length >= 10 ? 'views' : 'likes');
  const kpi = (label, value, sub, cls = '') => h('div', { class: 'yt-kpi' }, h('span', { class: 'lbl' }, label), h('strong', {}, value), sub ? h('span', { class: `yt-delta ${cls}` }, sub) : null);
  const head = h('div', { class: 'yt-head' },
    c.thumb ? h('img', { class: 'yt-avatar', src: c.thumb, alt: '' }) : h('div', { class: 'yt-avatar' }),
    h('div', { class: 'grow' }, h('h1', {}, c.title || c.handle), h('p', { class: 'muted small' }, `${c.handle ? c.handle + ' · ' : ''}${num(c.posts ?? V.length)} posts · updated ${ago(d.at)}`)),
    c.url ? h('button', { class: 'btn ghost sm', onclick: () => open(c.url) }, icon('external', 14), 'Open') : null,
    h('button', { class: 'btn ghost sm', onclick: (e) => refresh(e.currentTarget) }, icon('history', 14), 'Refresh'),
    h('button', { class: 'btn ghost sm', onclick: disconnect }, 'Disconnect'));
  const kpis = h('div', { class: 'yt-kpis six' },
    kpi('Followers', num(c.followers)),
    ig ? kpi('Likes · last posts', num(V.reduce((a, v) => a + (v.likes || 0), 0)), `${V.length} posts`) : kpi('Total likes', num(c.likes)),
    kpi('Typical views', withViews.length ? num(typical) : '—', withViews.length ? 'median per post' : ig ? 'needs the insights permission' : null),
    kpi('Engagement', withViews.length ? `${median(withViews.map(eng).filter((x) => x != null)).toFixed(1)}%` : '—', 'likes + comments per view'),
    kpi('Recent trend', tv == null ? '—' : `${tv > 0 ? '+' : ''}${Math.round(tv)}%`, tv == null ? 'needs 10+ posts' : 'last 10 vs the 10 before', tv == null ? '' : tv >= 0 ? 'up' : 'down'),
    kpi('Posts every', gaps.length ? `${Math.max(1, Math.round(median(gaps)))} d` : '—', dates.length ? `last post ${ago(dates[0])}` : null));
  const rankKey = withViews.length ? 'views' : 'likes';
  const top = [...V].sort((a, b) => (b[rankKey] || 0) - (a[rankKey] || 0)).slice(0, 12);
  const grid = h('div', { class: 'so-grid' }, ...top.map((v) => h('button', { class: 'so-post', title: v.title, onclick: () => v.url && open(v.url) },
    v.thumb ? h('img', { src: v.thumb, alt: '', loading: 'lazy' }) : h('div', { class: 'so-ph' }, icon(d.platform, 20)),
    h('div', { class: 'so-meta' }, h('strong', {}, v.views != null ? `${num(v.views)} views` : `${num(v.likes)} likes`), h('span', { class: 'muted small' }, `${v.views != null ? `${num(v.likes)} likes · ` : ''}${num(v.comments)} comments · ${ago(v.published)}`)))));
  return [head, kpis,
    h('div', { class: 'so-top' }, h('h3', {}, `Your best posts · by ${rankKey}`), V.length ? grid : h('p', { class: 'muted' }, 'No posts yet.')),
    ig && !withViews.length ? h('p', { class: 'yt-note' }, icon('info', 14), 'Views per post need the instagram_business_manage_insights permission. Add it to your Meta app and generate a new token to see them.') : null].filter(Boolean);
}
