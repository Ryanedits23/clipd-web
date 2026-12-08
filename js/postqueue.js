// YouTube post queue: uploads your chosen clips one at a time, spaced out so each 30-minute submit window can be met.
// Runs while clipd is open. When the Google app's daily upload quota is used up, it waits for YouTube's reset (midnight Pacific).
import { toast } from './ui.js';
import { get, put, state } from './store.js';
import { earnData } from './campaigns.js';

const KEY = 'post_queue';
let Q = { items: [], gapMin: 20, lastAt: 0, paused: false, pausedUntil: 0 }, loaded = false, busy = false, timer = null;
const subs = new Set();
const emit = () => subs.forEach((f) => { try { f(); } catch { /* listener gone */ } });
const save = () => put('kv', KEY, Q);

export const queueState = () => Q;
export const onQueue = (f) => { subs.add(f); return () => subs.delete(f); };
async function load() { if (loaded) return; loaded = true; const v = await get('kv', KEY).catch(() => null); if (v?.items) Q = { ...Q, ...v }; for (const x of Q.items) if (x.state === 'uploading') x.state = 'waiting'; }

// next midnight in Los Angeles, when YouTube API quotas reset
export function nextQuotaReset(now = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  const secs = ((+p.hour % 24) * 3600) + (+p.minute * 60) + +p.second;
  return now + (86400 - secs) * 1000 + 2 * 60e3;
}

export async function queueAdd(entries, { gapMin = 20, campaignId = null, privacy = 'public' } = {}) {
  await load();
  const have = new Set(Q.items.filter((x) => x.state !== 'failed').map((x) => x.clipId));
  const add = entries.filter((e) => !have.has(e.clip.id)).map(({ project, clip, title }) => ({ id: `${clip.id}-${Date.now()}`, projectId: project.id, clipId: clip.id, title: title || clip.title, campaignId, privacy, state: 'waiting', addedAt: Date.now() }));
  Q.items.push(...add); Q.gapMin = gapMin; Q.paused = false;
  await save(); emit(); run();
  return add.length;
}
export async function pauseQueue(on) { await load(); Q.paused = !!on; if (!on) Q.pausedUntil = 0; await save(); emit(); if (!on) run(); }
export async function clearQueue() { await load(); Q.items = Q.items.filter((x) => x.state === 'uploading'); await save(); emit(); }

async function run() {
  await load();
  if (busy || Q.paused || Q.pausedUntil > Date.now()) return;
  const item = Q.items.find((x) => x.state === 'waiting');
  if (!item || Date.now() - (Q.lastAt || 0) < Q.gapMin * 60e3) return;
  const project = state.projects.find((p) => p.id === item.projectId), clip = project?.clips?.find((c) => c.id === item.clipId);
  if (!project || !clip) { item.state = 'failed'; item.error = 'Clip was deleted'; await save(); emit(); return run(); }
  busy = true; item.state = 'uploading'; item.pct = 0; await save(); emit();
  try {
    const { uploadToYouTube } = await import('./post.js');
    const d = await earnData(), camp = d.campaigns.find((c) => c.id === item.campaignId) || null;
    const r = await uploadToYouTube(project, clip, { camp, privacy: item.privacy, onP: (p) => { const n = Math.round(p * 100); if (n !== item.pct) { item.pct = n; emit(); } } });
    Object.assign(item, { state: 'done', url: r.url, doneAt: Date.now(), pct: null });
    Q.lastAt = Date.now();
    if (!camp) toast(`Uploaded “${clip.title}”`, 'ok');
  } catch (e) {
    item.pct = null;
    if (e.quota) { item.state = 'waiting'; Q.pausedUntil = nextQuotaReset(); toast('Today’s YouTube upload limit is used up — the queue carries on after it resets', 'info', 7000); }
    else { item.state = 'failed'; item.error = e.message; Q.lastAt = Date.now(); toast(`Upload failed: ${e.message}`, 'error', 6000); }
  }
  // keep the list short: finished items older than two days go
  Q.items = Q.items.filter((x) => x.state === 'waiting' || x.state === 'uploading' || Date.now() - (x.doneAt || x.addedAt) < 2 * 864e5);
  busy = false; await save(); emit();
}

export async function startQueue() {
  if (timer || !window.native?.yt) return;
  await load(); emit();
  timer = setInterval(() => { run(); emit(); }, 20e3);
  run();
}
