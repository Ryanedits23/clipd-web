// clipd on Android and iPhone: the phone version of the desktop bridge (preload.js → window.native).
// Same names and return shapes, so the app's screens and engine run unchanged.
// Desktop-only features (OBS live folder, start with the computer, in-app updates, YouTube sign-in)
// are left out, and the screens hide them because their functions are missing.
(() => {
  const C = window.Capacitor;
  if (!C?.isNativePlatform?.()) return;
  const P = C.Plugins, plat = C.getPlatform();
  document.documentElement.classList.add('mobile', `plat-${plat}`);

  // ---- network: the same allow-list as the desktop app, sent natively (no browser CORS limits) ----
  const ALLOWED = new Set(['www.youtube.com', 'youtube.com', 'itunes.apple.com', 'api.anthropic.com', 'api.openai.com', 'api.groq.com', 'contentrewards.com', 'whop.com']);
  const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:)/i;
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const asText = (d) => (typeof d === 'string' ? d : d == null ? '' : JSON.stringify(d));
  async function http({ url, method = 'GET', headers = {}, body, bodyType }) {
    const o = { url, method, headers: { ...headers }, responseType: 'text', connectTimeout: 30000, readTimeout: 600000 };
    if (bodyType === 'form') {
      o.dataType = 'formData';
      o.data = body.map(([key, v]) => (v && v.__blob ? { key, type: 'base64File', value: b64(v.data), contentType: v.type || 'application/octet-stream', fileName: v.name || 'file' } : { key, type: 'string', value: String(v) }));
      delete o.headers['content-type']; delete o.headers['Content-Type'];
    } else if (body != null) o.data = body;
    const r = await P.CapacitorHttp.request(o);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: asText(r.data), url: r.url || url };
  }
  async function netFetch(req) {
    let u; try { u = new URL(req.url); } catch { return { ok: false, status: 0, error: 'Bad link' }; }
    const s = await getSettings();
    const custom = s.transcriptionEndpoint ? (() => { try { return new URL(s.transcriptionEndpoint).host; } catch { return null; } })() : null;
    if (u.protocol !== 'https:' || !(ALLOWED.has(u.host) || u.host === custom)) return { ok: false, status: 0, error: `Host not allowed: ${u.host}` };
    try { const r = await http(req); return { ok: r.ok, status: r.status, text: r.text }; }
    catch (e) { return { ok: false, status: 0, error: String(e?.message || e) }; }
  }

  // ---- settings: private app storage ----
  // each profile keeps its own settings ('main' = the original key)
  let prof = { id: 'main', name: '' };
  const skey = (id = prof.id) => (id === 'main' ? 'settings' : `settings.${id}`);
  async function getSettings() { try { return JSON.parse((await P.Preferences.get({ key: skey() })).value || '{}'); } catch { return {}; } }
  async function setSettings(s) { await P.Preferences.set({ key: skey(), value: JSON.stringify(s || {}) }); }

  // ---- files: clips go to Documents/clipd/… (visible in the Files app) and videos also to the gallery ----
  const clean = (x) => String(x || '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80) || 'Untitled';
  let BASE = 'clipd';
  const dirOf = (folder) => [BASE, ...[].concat(folder || []).map(clean)].join('/');
  async function writeBytes(rel, data, directory = 'DOCUMENTS') {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    const CH = 3 * 1024 * 1024; // a multiple of 3, so each base64 piece stands alone
    await P.Filesystem.writeFile({ path: rel, directory, data: b64(u8.subarray(0, CH)), recursive: true });
    for (let i = CH; i < u8.length; i += CH) await P.Filesystem.appendFile({ path: rel, directory, data: b64(u8.subarray(i, i + CH)) });
    return (await P.Filesystem.getUri({ path: rel, directory })).uri;
  }
  const isVideo = (n) => /\.(mp4|webm|mov|m4v)$/i.test(n);
  let album = null;
  async function toGallery(uri) {
    if (!P.Media) return;
    try {
      if (plat === 'android' && album == null) {
        const a = (await P.Media.getAlbums()).albums || [];
        album = a.find((x) => x.name === 'clipd')?.identifier || null;
        if (!album) { await P.Media.createAlbum({ name: 'clipd' }).catch(() => {}); album = ((await P.Media.getAlbums()).albums || []).find((x) => x.name === 'clipd')?.identifier || ''; }
      }
      await P.Media.saveVideo({ path: uri, ...(album ? { albumIdentifier: album } : {}) });
    } catch { /* the file is still in Documents/clipd */ }
  }
  async function share(uri, text) {
    try { await P.Share.share({ files: [uri], ...(text ? { text } : {}), dialogTitle: 'Share clip' }); return true; }
    catch (e) { if (/cancel/i.test(String(e?.message || e))) return false; throw e; }
  }
  const external = (url) => (/^https:\/\//.test(String(url)) ? P.Browser.open({ url: String(url), presentationStyle: 'popover', toolbarColor: '#0A0A0B' }) : null);

  // ---- reading campaign rules from a link (text only: pages that need JavaScript ask you to paste) ----
  async function readRules(url) {
    let u; try { u = new URL(String(url || '').trim()); } catch { return { ok: false, error: 'That isn’t a link — it should start with https://' }; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, error: 'Only web links (https://…) can be read' };
    if (PRIVATE_HOST.test(u.hostname)) return { ok: false, error: 'That link points to this phone or a private network' };
    try {
      const doc = u.hostname === 'docs.google.com' && u.pathname.match(/^\/document\/(?:u\/\d+\/)?d\/([\w-]{20,})/);
      if (doc) {
        const r = await http({ url: `https://docs.google.com/document/d/${doc[1]}/export?format=txt` });
        if (!r.ok || /<html/i.test(r.text.slice(0, 200))) return { ok: false, error: 'That Google Doc isn’t shared publicly — ask for “Anyone with the link can view”, or copy the rules and paste them' };
        return { ok: true, text: r.text.slice(0, 60000), title: 'Google Doc', url: u.href };
      }
      if (/\.pdf($|\?)/i.test(u.pathname)) return { ok: false, error: 'PDF rules can’t be read yet — open it, copy the text and paste it below' };
      const r = await http({ url: u.href });
      if (!r.ok) return { ok: false, error: 'Couldn’t open that page. Check the link and your internet connection.' };
      const d = new DOMParser().parseFromString(r.text, 'text/html');
      d.querySelectorAll('script,style,noscript,svg,template').forEach((n) => n.remove());
      const text = (d.body?.innerText || d.body?.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
      const fin = new URL(r.url || u.href);
      if (/\/(login|log-in|signin|sign-in|auth)\b/i.test(fin.pathname) || (text.length < 600 && /sign in|log in|login/i.test(text))) return { ok: false, needsLogin: true, error: 'That page needs you to sign in — open it in your browser, copy the rules and paste them below' };
      if (text.length < 40) return { ok: false, error: 'This page builds itself in the browser, so clipd can’t read it on a phone — open it, copy the rules and paste them below' };
      return { ok: true, text: text.slice(0, 60000), title: d.title || '', url: fin.href };
    } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  }

  // ---- background work: keep the screen on while processing, notify when done ----
  let notifyOk = null;
  async function notify(title, body) {
    if (!P.LocalNotifications) return;
    try {
      if (notifyOk == null) notifyOk = (await P.LocalNotifications.requestPermissions()).display === 'granted';
      if (notifyOk) await P.LocalNotifications.schedule({ notifications: [{ id: Date.now() % 2147483647, title, body: body || '' }] });
    } catch { /* notifications are a convenience */ }
  }

  // ---- updates: the same sheet and the same flow as the desktop app ----
  // The sheet's mobile rows name a small pack with the changed files; files that didn't change (models, fonts)
  // are copied from the running app and checked against their checksums. The new version runs from
  // app storage; if it doesn't start, clipd goes back to the version it had.
  const UPDATE_URL = 'https://docs.google.com/spreadsheets/d/1jmsy9NESvJHB0KrWcvgKE76SLEMbuq8zE8masPC7OmE/export?format=csv';
  const driveFile = (id) => `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;
  const SNAP = 'NoCloud/ionic_built_snapshots'; // where both Android and iOS look for a saved app version
  const UKEY = 'clipd.mobileUpdate';
  function parseCsv(txt) {
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < txt.length; i++) {
      const c = txt[i];
      if (q) { if (c === '"' && txt[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && txt[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const sha256 = async (u8) => hex(await crypto.subtle.digest('SHA-256', u8));
  const fromB64 = (s) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
  let bundleP = null;
  const bundle = () => (bundleP ||= fetch('bundle.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => ({ version: '0.0.0', files: {} })));
  const ustate = () => { try { return JSON.parse(localStorage.getItem(UKEY) || '{}'); } catch { return {}; } };
  const usave = (o) => localStorage.setItem(UKEY, JSON.stringify({ ...ustate(), ...o }));
  const progressFns = new Set();
  const emit = (p) => progressFns.forEach((f) => { try { f(p); } catch { /* listener gone */ } });
  let upd = { manifest: null, ready: null };
  async function nativeBuild() { try { return +(await P.App.getInfo()).build || 0; } catch { return 0; } }
  const update = {
    async check() {
      const current = (await bundle()).version;
      try {
        const r = await http({ url: UPDATE_URL + '&t=' + Date.now() });
        if (r.status === 404) return { ok: true, available: false, current };
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const kv = Object.fromEntries(parseCsv(r.text).filter((x) => x[0]).map((x) => [x[0].trim(), (x[1] || '').trim()]));
        if (!kv.mobileVersion || !kv.mobileFileId) return { ok: true, available: false, current };
        const m = { version: kv.mobileVersion, fileId: kv.mobileFileId, sha256: (kv.mobileSha256 || '').toLowerCase(), size: +kv.mobileSize || 0, native: +kv.mobileNative || 0,
          page: plat === 'ios' ? (kv.mobileIosPage || null) : (kv.mobileApk || null), notes: (kv.mobileNotes || kv.notes || '').split('|').map((x) => x.trim()).filter(Boolean).join('\n') };
        if (!/^\d+\.\d+\.\d+$/.test(m.version) || !/^[a-f0-9]{64}$/.test(m.sha256)) throw new Error('Update information is malformed');
        upd.manifest = m;
        const available = newer(m.version, current) && ustate().bad !== m.version;
        // a version that needs newer phone code than this app has: that one is a new app download
        const full = available && m.native > (await nativeBuild());
        return { ok: true, available, full, version: m.version, notes: m.notes, size: m.size, current, page: m.page, ready: upd.ready === m.version };
      } catch (e) { return { ok: false, error: String(e?.message || e), current }; }
    },
    async download() {
      const m = upd.manifest;
      if (!m) return { ok: false, error: 'Check for updates first' };
      if (upd.ready === m.version) return { ok: true };
      let listener = null;
      try {
        emit(0);
        listener = await P.Filesystem.addListener('progress', (s) => { if (s.contentLength > 0) emit(0.6 * s.bytes / s.contentLength); });
        await P.Filesystem.downloadFile({ url: driveFile(m.fileId), path: 'clipd-update.pack.gz', directory: 'CACHE', progress: true });
        listener.remove(); listener = null;
        const gz = fromB64((await P.Filesystem.readFile({ path: 'clipd-update.pack.gz', directory: 'CACHE' })).data);
        P.Filesystem.deleteFile({ path: 'clipd-update.pack.gz', directory: 'CACHE' }).catch(() => {});
        if ((await sha256(gz)) !== m.sha256) throw new Error('The download was damaged (checksum mismatch). Try again.');
        let pack;
        try { pack = new Uint8Array(await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()); }
        catch { throw new Error('The update file couldn’t be read (Google Drive may be busy). Try again in a few minutes.'); }
        if (new TextDecoder().decode(pack.subarray(0, 8)) !== 'CLIPDPK1') throw new Error('The update file couldn’t be read. Try again.');
        const hl = new DataView(pack.buffer, pack.byteOffset + 8, 4).getUint32(0, true);
        const head = JSON.parse(new TextDecoder().decode(pack.subarray(12, 12 + hl)));
        if (head.version !== m.version) throw new Error('The update file is for a different version. Try again later.');
        const inside = new Map(); let off = 12 + hl;
        for (const [p, n] of head.include) { inside.set(p, pack.subarray(off, off + n)); off += n; }
        const dir = `${SNAP}/www-${m.version}`;
        await P.Filesystem.rmdir({ path: dir, directory: 'LIBRARY', recursive: true }).catch(() => {});
        if (!inside.has('bundle.json')) throw new Error('The update file is incomplete. Try again later.');
        const paths = [...Object.keys(head.files), 'bundle.json']; let i = 0;
        for (const p of paths) {
          // changed files come in the pack; the rest are copied from the running app (bundle.json: covered by the pack's checksum)
          const data = inside.get(p) || new Uint8Array(await (await fetch(encodeURI(p), { cache: 'no-store' })).arrayBuffer());
          if (p !== 'bundle.json' && (await sha256(data)) !== head.files[p]) throw new Error('This update needs the latest version of the app — download it once, then updates install here again.');
          await writeBytes(`${dir}/${p}`, data, 'LIBRARY');
          emit(0.6 + 0.4 * (++i / paths.length));
        }
        upd.ready = m.version;
        emit(1);
        return { ok: true };
      } catch (e) { listener?.remove(); return { ok: false, error: String(e?.message || e) }; }
    },
    async install() {
      const m = upd.manifest;
      if (!m || upd.ready !== m.version) return { ok: false, error: 'Nothing downloaded yet' };
      try {
        const uri = (await P.Filesystem.getUri({ path: `${SNAP}/www-${m.version}`, directory: 'LIBRARY' })).uri;
        const from = (await bundle()).version;
        usave({ pending: m.version, from, at: Date.now() });
        // the new version opens now; it is kept for later launches only once it has started properly
        await P.WebView.setServerBasePath({ path: decodeURIComponent(uri.replace(/^file:\/\//, '')) });
        return { ok: true };
      } catch (e) { return { ok: false, error: String(e?.message || e) }; }
    },
    onProgress: (fn) => { progressFns.add(fn); return () => progressFns.delete(fn); },
  };
  // first start of a freshly installed version: keep it if the app comes up, otherwise go back
  (async () => {
    const st = ustate(); if (!st.pending) return;
    const me = (await bundle()).version;
    if (me !== st.pending) return; // still the old version (the switch didn't happen)
    for (let i = 0; i < 50; i++) {
      if (document.querySelector('#titlebar .nav')) {
        try { await P.WebView.persistServerBasePath(); } catch { /* stays for this session */ }
        usave({ pending: null, done: me });
        // tidy up older saved versions
        try { for (const f of (await P.Filesystem.readdir({ path: SNAP, directory: 'LIBRARY' })).files) { const n = f.name || f; if (n !== `www-${me}`) await P.Filesystem.rmdir({ path: `${SNAP}/${n}`, directory: 'LIBRARY', recursive: true }).catch(() => {}); } } catch { /* nothing to tidy */ }
        setTimeout(() => { try { const t = document.getElementById('toasts'); if (t) { const d = document.createElement('div'); d.className = 'toast ok'; d.textContent = `Updated to clipd ${me}`; t.append(d); setTimeout(() => d.remove(), 4000); } } catch { /* cosmetic */ } }, 800);
        return;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    // it didn't start: back to the version you had (a saved update, or the one that came with the app)
    usave({ pending: null, bad: me });
    try {
      await P.Filesystem.stat({ path: `${SNAP}/www-${st.from}/index.html`, directory: 'LIBRARY' });
      const uri = (await P.Filesystem.getUri({ path: `${SNAP}/www-${st.from}`, directory: 'LIBRARY' })).uri;
      await P.WebView.setServerBasePath({ path: decodeURIComponent(uri.replace(/^file:\/\//, '')) });
    } catch { await P.WebView.setServerAssetPath({ path: 'public' }).catch(() => location.reload()); }
  })();

  window.native = {
    platform: plat,
    mobile: true,
    update,
    fetch: netFetch,
    yt: {
      // Google sign-in for your channel's private stats and uploads is on the desktop app; public stats work here
      status: async () => ({ connected: false }),
      connect: async () => ({ ok: false, error: 'Signing in with Google is on the desktop app — add your channel by its @handle here' }),
      cancel: async () => {}, disconnect: async () => {},
      api: async () => ({ ok: false, status: 0, error: 'Not signed in' }),
      public: async (input) => {
        try { return { ok: true, data: await window.__ytpublic.exports.loadPublic(input, async (url) => { const r = await http({ url, headers: { 'accept-language': 'en' } }); return { ok: r.ok, status: r.status, text: async () => r.text }; }) }; }
        catch (e) { return { ok: false, error: String(e?.message || e) }; }
      },
    },
    getSettings, setSettings,
    setProfile: async (p) => { prof = { id: String(p?.id || 'main'), name: String(p?.name || '') }; BASE = prof.id === 'main' ? 'clipd' : `clipd - ${clean(prof.name || prof.id)}`; return true; },
    removeProfile: async (id) => { if (!id || id === 'main' || id === prof.id) return false; await P.Preferences.remove({ key: skey(id) }).catch(() => {}); return true; },
    saveFile: async (name, data) => { const uri = await writeBytes(`${BASE}/${clean(name)}`, data); await share(uri); return uri; },
    openExternal: external,
    clipsBase: async () => `Documents/${BASE}`,
    writeClip: async (folder, name, data) => { const uri = await writeBytes(`${dirOf(folder)}/${clean(name)}`, data); if (isVideo(name)) await toGallery(uri); return uri; },
    openClips: () => null,
    showClip: (uri) => share(uri),
    shareClip: (uri, text) => share(uri, text),
    openContentRewards: (url) => { let u; try { u = new URL(String(url || 'https://contentrewards.com/c/discover')); } catch { return false; } if (u.protocol !== 'https:' || !/(^|\.)(contentrewards\.com|whop\.com)$/.test(u.hostname)) return false; external(u.href); return true; },
    readRules,
    setBusy: async (on, _label, keepAwake = true) => { try { if (on && keepAwake) await P.KeepAwake?.keepAwake(); else await P.KeepAwake?.allowSleep(); } catch { /* optional */ } },
    notify,
    startedHidden: async () => false,
  };
})();
