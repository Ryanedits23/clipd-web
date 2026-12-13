// Persistence: IndexedDB for blobs (videos, audio, images) and records (projects, music).
// Profiles: everyone on this device gets their own projects, clips, music, campaigns, stats and settings.
// 'main' keeps the original storage, so nothing moves for whoever used clipd first.
const PK = 'clipd.profiles';
export function profiles() {
  try { const p = JSON.parse(localStorage.getItem(PK) || 'null'); if (p?.list?.length) return p; } catch { /* first start */ }
  return { active: 'main', list: [{ id: 'main', name: 'Me', createdAt: 0 }] };
}
export const saveProfiles = (p) => localStorage.setItem(PK, JSON.stringify(p));
export const activeProfile = () => { const p = profiles(); return p.list.find((x) => x.id === p.active) || p.list[0]; };
export const dbName = (id) => (id === 'main' ? 'clipos' : `clipos.${id}`);
const DB = dbName(activeProfile().id), VER = 1;
let dbp;
function db() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const s of ['blobs', 'projects', 'music', 'kv']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s);
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out);
    t.onerror = () => rej(t.error);
  });
}
export const put = (store, key, val) => tx(store, 'readwrite', (s) => s.put(val, key));
export const get = (store, key) => tx(store, 'readonly', (s) => s.get(key));
export const del = (store, key) => tx(store, 'readwrite', (s) => s.delete(key));
export async function all(store) {
  const d = await db();
  return new Promise((res, rej) => {
    const out = [], t = d.transaction(store), c = t.objectStore(store).openCursor();
    c.onsuccess = () => { const cur = c.result; if (cur) { out.push(cur.value); cur.continue(); } else res(out); };
    c.onerror = () => rej(c.error);
  });
}

const urlCache = new Map();
export async function blobURL(key) {
  if (urlCache.has(key)) return urlCache.get(key);
  const b = await get('blobs', key);
  if (!b) return null;
  const u = URL.createObjectURL(b);
  urlCache.set(key, u);
  return u;
}

// Settings live in the main process (Electron) or localStorage (browser preview).
export async function getSettings() {
  const def = { claudeKey: '', claudeModel: 'claude-opus-5-5', transcriptionKey: '', transcriptionEndpoint: 'https://api.openai.com/v1/audio/transcriptions', transcriptionModel: 'whisper-1', autoStyle: true, localTranscription: true, defaultAspect: '9:16', captionPreset: 'auto', autoSave: true, transcriptionQuality: 'auto', speechLanguage: 'auto', speakerDetect: true };
  const sk = activeProfile().id === 'main' ? 'clipos.settings' : `clipos.settings.${activeProfile().id}`;
  let s = {};
  try { s = window.native ? await window.native.getSettings() : JSON.parse(localStorage.getItem(sk) || '{}'); } catch { /* damaged saved settings: start from the defaults */ }
  return { ...def, ...s };
}
export async function setSettings(s) {
  if (window.native) await window.native.setSettings(s);
  else localStorage.setItem(activeProfile().id === 'main' ? 'clipos.settings' : `clipos.settings.${activeProfile().id}`, JSON.stringify(s));
}

// Network bridge: routes through main process in Electron (no CORS, host allow-list).
export async function netFetch(url, opts = {}) {
  if (window.native) {
    let body = opts.body, bodyType;
    if (body instanceof FormData) {
      bodyType = 'form';
      const entries = [];
      for (const [k, v] of body.entries()) {
        if (v instanceof Blob) entries.push([k, { __blob: true, data: new Uint8Array(await v.arrayBuffer()), type: v.type, name: v.name || 'audio.wav' }]);
        else entries.push([k, v]);
      }
      body = entries;
    }
    const r = await window.native.fetch({ url, method: opts.method, headers: opts.headers, body, bodyType });
    if (r.error) throw new Error(r.error);
    return { ok: r.ok, status: r.status, text: async () => r.text, json: async () => JSON.parse(r.text) };
  }
  return fetch(url, opts);
}

export async function saveFile(name, blob) {
  if (window.native) return window.native.saveFile(name, new Uint8Array(await blob.arrayBuffer()));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return name;
}

// Simple reactive app state
export const state = { projects: [], music: [], settings: null };
const subs = new Set();
export const subscribe = (fn) => (subs.add(fn), () => subs.delete(fn));
export const emit = () => subs.forEach((f) => f(state));

export async function loadAll() {
  const me = activeProfile();
  try { await window.native?.setProfile?.({ id: me.id, name: me.name }); } catch { /* older bridge: one profile */ }
  state.settings = await getSettings();
  // 'Accurate' was the old default: move it to Auto once, so slower computers transcribe quickly
  if (!state.settings.asrAuto) { if (state.settings.transcriptionQuality === 'accurate') state.settings.transcriptionQuality = 'auto'; state.settings.asrAuto = 1; setSettings(state.settings).catch(() => {}); }
  state.projects = (await all('projects')).sort((a, b) => b.updatedAt - a.updatedAt);
  // clips made before logos were per-video: tag each edit with the video it came from
  for (const p of state.projects) for (const c of p.clips || []) for (const e of [c.edit, ...(c.versions || []).map((v) => v.edit)]) if (e && !e.pid) e.pid = p.id;
  state.music = (await all('music')).sort((a, b) => b.addedAt - a.addedAt);
}
export async function saveProject(p) {
  p.updatedAt = Date.now();
  await put('projects', p.id, p);
  const i = state.projects.findIndex((x) => x.id === p.id);
  if (i >= 0) state.projects[i] = p; else state.projects.unshift(p);
  state.projects.sort((a, b) => b.updatedAt - a.updatedAt);
}
export async function deleteProject(p) {
  await del('projects', p.id);
  if (p.mediaKey) await del('blobs', p.mediaKey);
  await del('kv', 'ck_' + p.id).catch(() => {}); await del('kv', 'an_' + p.id).catch(() => {});
  state.projects = state.projects.filter((x) => x.id !== p.id);
}
export async function saveTrack(t) {
  await put('music', t.id, t);
  const i = state.music.findIndex((x) => x.id === t.id);
  if (i >= 0) state.music[i] = t; else state.music.unshift(t);
}
export async function deleteTrack(t) {
  await del('music', t.id); await del('blobs', t.blobKey);
  state.music = state.music.filter((x) => x.id !== t.id);
}

// Random per-install id for Clipd's hosted services (research agent, screenshot reader). Never tied to an account.
let instKey = null;
export async function installKey() {
  if (instKey) return instKey;
  instKey = await get('kv', 'installKey');
  if (!instKey) { instKey = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join(''); await put('kv', 'installKey', instKey); }
  return instKey;
}
export const HOSTED = 'https://lndpsimholnpcdxwulgp.supabase.co/functions/v1';
