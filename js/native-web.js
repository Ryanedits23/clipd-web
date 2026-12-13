// clipd in a web browser: the browser version of the desktop bridge (preload.js → window.native).
// Same names and return shapes, so the app's screens and engine run unchanged.
// AI services are called straight from the browser with your own keys (they never touch clipd's server).
// Pages that browsers can't read directly (YouTube public stats, campaign rules) go through a small
// read-only relay on this site, limited to the same few hosts as the desktop app.
(() => {
  if (window.native || window.Capacitor?.isNativePlatform?.()) return;
  const touch = matchMedia('(pointer: coarse)').matches, ua = navigator.userAgent;
  const os = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'ios' : /Android/.test(ua) ? 'android' : 'desktop';
  const phone = () => touch && Math.min(screen.width, screen.height) < 760;
  document.documentElement.classList.add('web', `os-${os}`);
  if (phone()) document.documentElement.classList.add('mobile');

  // ---- network ----
  const DIRECT = new Set(['api.anthropic.com', 'api.openai.com', 'api.groq.com', 'lndpsimholnpcdxwulgp.supabase.co']); // + Clipd's own Research Agent / screenshot reader
  const RELAY = /^(www\.)?(youtube\.com|itunes\.apple\.com|contentrewards\.com|whop\.com|docs\.google\.com)$/;
  const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:)/i;
  // hosts without the relay (GitHub Pages) say so in a meta tag; those pages then ask for a paste instead
  const RELAY_ON = document.querySelector('meta[name="clipd-relay"]')?.content !== 'off';
  // on claude.ai the page can't reach other sites; files are saved through Claude's download prompt
  const ON_CLAUDE = document.querySelector('meta[name="clipd-host"]')?.content === 'claude';
  const OFFLINE = 'The Claude web version can’t connect to outside services — use the desktop or phone app for this';
  let dlNs;
  const downloads = () => (dlNs ??= (window.claude?.use ? window.claude.use('downloads').catch(() => null) : Promise.resolve(null)));
  const relay = (url) => `/api/relay?url=${encodeURIComponent(url)}`;
  const NO_RELAY = 'The web version can’t open other sites — copy the campaign text and paste it instead';
  async function http({ url, method = 'GET', headers = {}, body, bodyType }) {
    if (ON_CLAUDE) throw new Error(OFFLINE);
    const u = new URL(url);
    let data = body;
    if (bodyType === 'form') { data = new FormData(); for (const [k, v] of body) { if (v && v.__blob) data.append(k, new Blob([v.data], { type: v.type || 'application/octet-stream' }), v.name || 'file'); else data.append(k, String(v)); } }
    const h = { ...headers }; if (bodyType === 'form') { delete h['content-type']; delete h['Content-Type']; }
    const viaRelay = RELAY.test(u.hostname) && method === 'GET';
    if (viaRelay && !RELAY_ON) throw new Error(NO_RELAY);
    const r = await fetch(viaRelay ? relay(u.href) : u.href, { method, headers: viaRelay ? {} : h, body: method === 'GET' ? undefined : data });
    return { ok: r.ok, status: r.status, text: await r.text(), url: r.headers.get('x-final-url') || url };
  }
  async function netFetch(req) {
    let u; try { u = new URL(req.url); } catch { return { ok: false, status: 0, error: 'Bad link' }; }
    const s = await getSettings();
    const custom = s.transcriptionEndpoint ? (() => { try { return new URL(s.transcriptionEndpoint).host; } catch { return null; } })() : null;
    if (u.protocol !== 'https:' || !(DIRECT.has(u.host) || RELAY.test(u.hostname) || u.host === custom)) return { ok: false, status: 0, error: `Host not allowed: ${u.host}` };
    try { const r = await http(req); return { ok: r.ok, status: r.status, text: r.text }; }
    catch (e) { return { ok: false, status: 0, error: e?.message === OFFLINE ? OFFLINE : /fetch|network|load/i.test(String(e?.message)) ? `Couldn’t reach ${u.host} — check your internet connection` : String(e?.message || e) }; }
  }

  // ---- settings: this browser's storage ----
  let SK = 'clipd.web.settings';
  const skOf = (id) => (id === 'main' ? 'clipd.web.settings' : `clipd.web.settings.${id}`);
  async function getSettings() { try { return JSON.parse(localStorage.getItem(SK) || '{}'); } catch { return {}; } }
  async function setSettings(s) { try { localStorage.setItem(SK, JSON.stringify(s || {})); } catch { /* private mode */ } }

  // ---- files: downloads (Files › Downloads on iPhone, Downloads elsewhere); the share sheet where the browser has one ----
  const clean = (x) => String(x || '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80) || 'Untitled';
  const files = new Map(); // blob: url → File, so Post can share what Export made
  const typeOf = (n) => (/\.mp4$/i.test(n) ? 'video/mp4' : /\.webm$/i.test(n) ? 'video/webm' : /\.txt$/i.test(n) ? 'text/plain' : /\.json$/i.test(n) ? 'application/json' : 'application/octet-stream');
  function keep(name, data) {
    const f = new File([data], clean(name), { type: typeOf(name) });
    const url = URL.createObjectURL(f); files.set(url, f);
    if (files.size > 40) { const [old] = files.keys(); URL.revokeObjectURL(old); files.delete(old); }
    return url;
  }
  // claude.ai: one prompt at a time, so saves wait their turn (exporting several clips at once)
  let queue = Promise.resolve();
  function saveOnClaude(f) {
    const run = async () => {
      const d = await downloads();
      if (!d) throw new Error('Saving files isn’t available in this view — open clipd in a browser');
      for (let i = 0; ; i++) {
        try { await d.save({ filename: f.name, data: f }); return true; }
        catch (e) {
          if (e?.code === 'declined') return false;
          if (e?.code === 'rate_limited' && i < 40) { await new Promise((r) => setTimeout(r, 1500)); continue; }
          if (e?.code === 'host_unavailable') throw new Error('This Claude app can’t save files — open clipd in a browser or on a computer');
          throw new Error(e?.message || 'Couldn’t save the file');
        }
      }
    };
    const p = queue.then(run, run); queue = p.catch(() => {}); return p;
  }
  function download(url) { if (ON_CLAUDE) { const f = files.get(url); return f ? saveOnClaude(f) : Promise.resolve(false); } const a = document.createElement('a'); a.href = url; a.download = files.get(url)?.name || 'clip'; document.body.append(a); a.click(); a.remove(); }
  async function share(url, text) {
    const f = files.get(url);
    if (f && navigator.canShare?.({ files: [f] })) {
      const go = () => navigator.share({ files: [f], ...(text ? { text } : {}) });
      try { await go(); return true; }
      catch (e) {
        if (e?.name === 'AbortError') return false;
        if (e?.name === 'NotAllowedError') return tapToShare(go, () => download(url)); // the render outlasted the tap
      }
    }
    if (f) await download(url);
    return false;
  }
  // browsers only open the share sheet straight after a tap, so a long render asks for one more
  function tapToShare(go, fallback) {
    return new Promise((done) => {
      document.querySelector('.web-share')?.remove();
      const bar = document.createElement('div'); bar.className = 'web-share'; bar.setAttribute('role', 'dialog'); bar.setAttribute('aria-label', 'Clip ready');
      bar.innerHTML = '<span>Your clip is ready</span><button class="btn ghost sm" data-k="save">Save</button><button class="btn primary sm" data-k="share">Share</button>';
      const close = (v) => { bar.classList.remove('in'); setTimeout(() => bar.remove(), 200); done(v); };
      bar.addEventListener('click', async (e) => {
        const k = e.target.closest('button')?.dataset.k; if (!k) return;
        if (k === 'save') { fallback(); return close(false); }
        try { await go(); close(true); } catch (err) { if (err?.name !== 'AbortError') fallback(); close(false); }
      });
      document.body.append(bar); requestAnimationFrame(() => bar.classList.add('in')); bar.querySelector('[data-k=share]').focus();
    });
  }
  const external = (url) => {
    if (!/^https:\/\//.test(String(url))) return;
    if (!ON_CLAUDE) return window.open(String(url), '_blank', 'noopener');
    const a = document.createElement('a'); a.href = String(url); a.target = '_blank'; a.rel = 'noopener'; document.body.append(a); a.click(); a.remove(); // claude.ai opens plain links outside the page
  };

  // ---- reading campaign rules from a link ----
  async function readRules(url) {
    let u; try { u = new URL(String(url || '').trim()); } catch { return { ok: false, error: 'That isn’t a link — it should start with https://' }; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, error: 'Only web links (https://…) can be read' };
    if (PRIVATE_HOST.test(u.hostname)) return { ok: false, error: 'That link points to a private network' };
    if (!RELAY_ON) return { ok: false, error: ON_CLAUDE ? 'The Claude web version can’t open links — open the rules, copy them and paste them below' : 'The web version can’t open links — open the rules, copy them and paste them below' };
    try {
      const doc = u.hostname === 'docs.google.com' && u.pathname.match(/^\/document\/(?:u\/\d+\/)?d\/([\w-]{20,})/);
      if (doc) {
        const r = await http({ url: `https://docs.google.com/document/d/${doc[1]}/export?format=txt` });
        if (!r.ok || /<html/i.test(r.text.slice(0, 200))) return { ok: false, error: 'That Google Doc isn’t shared publicly — ask for “Anyone with the link can view”, or copy the rules and paste them' };
        return { ok: true, text: r.text.slice(0, 60000), title: 'Google Doc', url: u.href };
      }
      if (/\.pdf($|\?)/i.test(u.pathname)) return { ok: false, error: 'PDF rules can’t be read yet — open it, copy the text and paste it below' };
      if (!RELAY.test(u.hostname)) return { ok: false, error: 'In the browser clipd can read Content Rewards, Whop and Google Docs links — for other pages, copy the rules and paste them below' };
      const r = await http({ url: u.href });
      if (!r.ok) return { ok: false, error: 'Couldn’t open that page. Check the link and your internet connection.' };
      const d = new DOMParser().parseFromString(r.text, 'text/html');
      d.querySelectorAll('script,style,noscript,svg,template').forEach((n) => n.remove());
      const text = (d.body?.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
      const fin = new URL(r.url || u.href);
      if (/\/(login|log-in|signin|sign-in|auth)\b/i.test(fin.pathname) || (text.length < 600 && /sign in|log in|login/i.test(text))) return { ok: false, needsLogin: true, error: 'That page needs you to sign in — open it, copy the rules and paste them below' };
      if (text.length < 40) return { ok: false, error: 'This page builds itself in the browser, so clipd can’t read it — open it, copy the rules and paste them below' };
      return { ok: true, text: text.slice(0, 60000), title: d.title || '', url: fin.href };
    } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  }

  // ---- background work: keep the screen on while processing, notify when done ----
  let lock = null;
  async function setBusy(on, _label, keepAwake = true) {
    try {
      if (on && keepAwake && !lock && navigator.wakeLock) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); }
      else if (!on && lock) { await lock.release(); lock = null; }
    } catch { /* optional */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && window.__clipdBusy) setBusy(true); });
  async function notify(title, body) {
    if (document.visibilityState === 'visible' || !('Notification' in window)) return;
    try { if (Notification.permission === 'default') await Notification.requestPermission(); if (Notification.permission === 'granted') new Notification(title, { body: body || '', icon: 'icons/icon-192.png' }); } catch { /* a convenience */ }
  }

  // ---- updates: a new deploy is picked up by checking version.json; installing is a reload ----
  const [CUR, BUILD] = (document.querySelector('meta[name="clipd-build"]')?.content || '0.0.0|').split('|');
  let live = null;
  const update = ON_CLAUDE || !BUILD ? undefined : {
    async check() {
      try {
        const r = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!r.ok) return { ok: true, available: false, current: CUR };
        live = await r.json();
        return { ok: true, available: !!live.build && live.build !== BUILD, full: false, version: live.version || CUR, notes: String(live.notes || '').split('|').map((x) => x.trim()).filter(Boolean).join('\n'), size: 0, current: CUR };
      } catch (e) { return { ok: false, error: /fetch|network|load/i.test(String(e?.message)) ? 'You’re offline' : String(e?.message || e), current: CUR }; }
    },
    async download() { try { await (await navigator.serviceWorker?.getRegistration())?.update(); } catch { /* reload still fetches the new files */ } return { ok: true }; },
    async install() { setTimeout(() => location.reload(), 300); return { ok: true }; },
    onProgress: () => () => {},
  };

  window.native = {
    platform: 'web',
    web: true,
    mobile: phone(),
    canReadPages: RELAY_ON && !ON_CLAUDE,
    ...(update ? { update } : {}),
    fetch: netFetch,
    yt: {
      // Google sign-in for your channel's private stats and uploads is on the desktop app; public stats work here
      status: async () => ({ connected: false }),
      connect: async () => ({ ok: false, error: 'Signing in with Google is on the desktop app — add your channel by its @handle here' }),
      cancel: async () => {}, disconnect: async () => {},
      api: async () => ({ ok: false, status: 0, error: 'Not signed in' }),
      public: async (input) => {
        try { return { ok: true, data: await window.__ytpublic.exports.loadPublic(input, async (url) => { const r = await http({ url }); return { ok: r.ok, status: r.status, text: async () => r.text }; }) }; }
        catch (e) { return { ok: false, error: e?.message === NO_RELAY || e?.message === OFFLINE ? 'Channel stats need the desktop or phone app' : String(e?.message || e) }; }
      },
    },
    getSettings, setSettings,
    setProfile: async (p) => { SK = skOf(String(p?.id || 'main')); return true; },
    removeProfile: async (id) => { if (!id || id === 'main' || skOf(id) === SK) return false; try { localStorage.removeItem(skOf(id)); } catch { /* private mode */ } return true; },
    saveFile: async (name, data) => { const url = keep(name, data); await download(url); return url; },
    openExternal: external,
    clipsBase: async () => 'Downloads',
    writeClip: async (_folder, name, data) => { const url = keep(name, data); if (!/\.txt$/i.test(name)) await download(url); return url; }, // the caption .txt stays in the app: one download per clip
    openClips: () => null,
    showClip: async (url) => { if (files.has(url)) await download(url); },
    ...(phone() && !ON_CLAUDE ? { shareClip: (url, text) => share(url, text) } : {}),
    openContentRewards: (url) => { let u; try { u = new URL(String(url || 'https://contentrewards.com/c/discover')); } catch { return false; } if (u.protocol !== 'https:' || !/(^|\.)(contentrewards\.com|whop\.com)$/.test(u.hostname)) return false; external(u.href); return true; },
    readRules,
    setBusy: async (on, label, keepAwake) => { window.__clipdBusy = !!on; return setBusy(on, label, keepAwake); },
    notify,
    startedHidden: async () => false,
  };

  // offline and Add to Home Screen
  if (!ON_CLAUDE && 'serviceWorker' in navigator && location.protocol === 'https:') addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
})();
