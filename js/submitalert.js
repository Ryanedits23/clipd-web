// Submit alerts: when a campaign clip goes live on YouTube, a 30-minute countdown to submit it on Content Rewards / Whop.
// clipd never touches those sites: the Submit button copies the link and opens the campaign page; you paste and submit.
import { h, icon } from './ui.js';
import { earnData, saveEarn, submitOnCR, syncYouTube } from './campaigns.js';
import { get } from './store.js';
import { queueState, onQueue, pauseQueue, clearQueue } from './postqueue.js';

export const WINDOW_MS = 30 * 60e3;
const REMIND_MS = 20 * 60e3; // second reminder when 10 minutes are left
const KEEP_MS = 3 * 3600e3; // a missed card stays this long unless you close it
let dock = null, list = null, qbox = null, timer = null;

const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function notify(title, body) {
  try {
    if (!('Notification' in window)) return;
    const go = () => { const n = new Notification(title, { body, silent: true }); n.onclick = () => { window.focus(); n.close(); }; };
    if (Notification.permission === 'granted') go();
    else if (Notification.permission !== 'denied') Notification.requestPermission().then((p) => p === 'granted' && go());
  } catch { /* notifications unavailable: the in-app alert still shows */ }
}
function chime(urgent = false) {
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    (urgent ? [880, 660, 880] : [660, 880]).forEach((f, i) => {
      const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + i * 0.16;
      o.frequency.value = f; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.18, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
      o.connect(g).connect(ac.destination); o.start(t); o.stop(t + 0.15);
    });
    setTimeout(() => ac.close(), 900);
  } catch { /* no audio */ }
}

const open = (p) => p.alert && !p.crOpened && !p.review && !p.alertDone && (!p.liveAt || Date.now() - p.liveAt < KEEP_MS);

// A post went up: live → countdown now; not public yet → wait for "It's public"
export async function startWindow(p, { live, title, campName, studio } = {}) {
  p.alert = true; p.alertAt = Date.now(); p.alertDone = false; p.reminded = false; p.missed = false;
  if (live) { p.liveAt = Date.now(); p.awaitPublic = false; } else { p.liveAt = null; p.awaitPublic = true; }
  await saveEarn();
  notify(live ? 'Submit within 30 minutes' : studio ? 'Press Publish in YouTube Studio' : 'Make your Short public', `${title || 'Your clip'}${campName ? ` · ${campName}` : ''}`);
  chime();
  draw();
}

function card(p, d) {
  const c = d.campaigns.find((x) => x.id === p.campaignId);
  const left = p.liveAt ? p.liveAt + WINDOW_MS - Date.now() : null;
  const save = async () => { await saveEarn(); draw(); };
  const name = h('div', { class: 'sa-name ellipsis' }, p.ytTitle || p.hook || 'Your clip');
  const camp = h('div', { class: 'muted small ellipsis' }, c?.f.name || 'Campaign');
  const done = () => h('button', { class: 'icon-btn sa-x', title: 'Close', 'aria-label': 'Close alert', onclick: async () => { p.alertDone = true; await save(); } }, icon('x', 14));
  if (p.awaitPublic) {
    return h('div', { class: 'sa-card wait' }, h('div', { class: 'sa-top' }, h('div', { class: 'grow' }, name, camp), done()),
      h('div', { class: 'muted small' }, p.ytId ? 'Waiting for you to press Publish in YouTube Studio. clipd will copy the link and open the campaign for you.' : 'YouTube uploaded it as private. Make it public in YouTube Studio, then start your 30 minutes.'),
      h('div', { class: 'sa-btns' },
        h('button', { class: 'btn sm ghost', onclick: () => window.native?.openExternal?.(`https://studio.youtube.com/video/${p.ytId}/edit`) }, icon('external', 13), 'YouTube Studio'),
        h('button', { class: 'btn sm primary', onclick: async () => { p.awaitPublic = false; p.liveAt = Date.now(); await save(); } }, 'It’s public')));
  }
  const missed = left <= 0;
  const t = h('strong', { class: 'sa-time', 'data-live': p.liveAt }, missed ? 'Missed' : mmss(left));
  const el = h('div', { class: `sa-card${missed ? ' missed' : left < WINDOW_MS - REMIND_MS ? ' late' : ''}` },
    h('div', { class: 'sa-top' }, h('div', { class: 'grow' }, name, camp), t, done()),
    h('div', { class: 'sa-bar' }, h('i', { style: { transform: `scaleX(${missed ? 0 : left / WINDOW_MS})` }, 'data-live': p.liveAt })),
    missed ? h('div', { class: 'muted small' }, 'The 30 minutes are up. You can still try submitting, or close this.') : null,
    h('div', { class: 'sa-btns' },
      h('button', { class: 'btn sm primary grow', onclick: () => submitPost(p, c) }, icon('external', 13), 'Submit now')));
  return el;
}

// copy the link, open the campaign, and count it as submitted straight away (shows as "In review" in Earn › Stats); Undo if you didn't finish
async function submitPost(p, c) {
  await submitOnCR(c, p.url);
  p.crOpened = true; p.noSubmit = false; p.submitted ||= true; p.submittedAt = Date.now(); p.okUntil = Date.now() + 12e3; await saveEarn();
  await draw(); setTimeout(draw, 12.5e3);
}
// shown for a few seconds after submitting, across redraws
function okCard(p, d) {
  const c = d.campaigns.find((x) => x.id === p.campaignId);
  return h('div', { class: 'sa-card ok', 'data-post': p.id }, h('div', { class: 'sa-top' }, h('span', { class: 'sa-ok' }, icon('check', 15)), h('div', { class: 'grow' }, h('div', { class: 'sa-name ellipsis' }, 'Link copied · campaign opened'), h('div', { class: 'muted small ellipsis' }, `Paste it on ${c?.f.name || 'the campaign'}, press Submit`)),
    h('button', { class: 'btn sm ghost', onclick: async () => { p.crOpened = false; p.okUntil = 0; await saveEarn(); draw(); } }, 'Undo')));
}

// Uploads waiting in YouTube Studio: check every 20 s whether you've published. Once public, clipd starts the
// 30 minutes, copies the link and opens the campaign page; you only press Submit there.
let polling = false, lastPoll = 0;
async function pollStudio() {
  const api = window.native?.yt?.api;
  if (!api || polling || Date.now() - lastPoll < 20e3) return;
  const d = await earnData();
  const wait = d.posts.filter((p) => open(p) && p.awaitPublic && p.ytId && Date.now() - (p.alertAt || 0) < 2 * 864e5);
  if (!wait.length) return;
  polling = true; lastPoll = Date.now();
  try {
    // grouped by the channel each was uploaded to (each signed-in channel has its own access)
    const items = [];
    for (const acc of new Set(wait.map((p) => p.ytAccount || ''))) {
      const ids = wait.filter((p) => (p.ytAccount || '') === acc).map((p) => encodeURIComponent(p.ytId)).join(',');
      const r = await api(`https://www.googleapis.com/youtube/v3/videos?part=status&id=${ids}`, acc || undefined);
      if (r?.ok) items.push(...(r.data?.items || []));
    }
    for (const v of items) {
      if (v.status?.privacyStatus !== 'public') continue;
      const p = wait.find((x) => x.ytId === v.id); if (!p) continue;
      p.awaitPublic = false; p.liveAt = Date.now();
      const c = d.campaigns.find((x) => x.id === p.campaignId);
      await saveEarn();
      notify('Published — link copied', `${p.ytTitle || 'Your clip'}${c ? ` · press Submit on ${c.f.name}` : ''}`); chime();
      await submitPost(p, c);
    }
  } catch { /* offline: next round */ } finally { polling = false; }
}

// posted through the share sheet / YouTube upload page: waiting for the Short to show up on that channel
function pendingCard(x, d) {
  const c = d.campaigns.find((k) => k.id === x.campaignId);
  return h('div', { class: 'sa-card wait' },
    h('div', { class: 'sa-top' }, h('div', { class: 'grow' }, h('div', { class: 'sa-name ellipsis' }, x.title || 'Your clip'), h('div', { class: 'muted small ellipsis' }, `${x.channel || 'Your channel'} · ${c?.f.name || 'Campaign'}`)),
      h('button', { class: 'icon-btn sa-x', title: 'Stop waiting', 'aria-label': 'Stop waiting', onclick: async () => { d.pending = d.pending.filter((k) => k !== x); await saveEarn(); draw(); } }, icon('x', 14))),
    h('div', { class: 'muted small' }, `Post it on YouTube as ${x.channel || 'your channel'}. When it shows up, clipd copies the link and opens the campaign for you.`),
    h('div', { class: 'sa-btns' }, h('button', { class: 'btn sm ghost', onclick: async (e) => { const b = e.currentTarget; b.classList.add('loading'); await watchChannel(true); b.classList.remove('loading'); } }, 'Check now')));
}

async function draw() {
  if (!dock) return;
  const d = await earnData();
  const cards = d.posts.filter(open).sort((a, b) => (a.liveAt || 9e15) - (b.liveAt || 9e15));
  const pend = (d.pending || []).filter((x) => Date.now() - x.at < 6 * 36e5);
  const oks = d.posts.filter((p) => p.crOpened && p.okUntil > Date.now());
  list.replaceChildren(...oks.map((p) => okCard(p, d)), ...pend.map((x) => pendingCard(x, d)), ...cards.map((p) => card(p, d)));
  cards.push(...pend, ...oks);
  drawQueue();
  dock.classList.toggle('on', cards.length > 0 || !qbox.hidden);
}

function drawQueue() {
  const q = queueState();
  const wait = q.items.filter((x) => x.state === 'waiting').length, up = q.items.find((x) => x.state === 'uploading');
  qbox.hidden = !wait && !up;
  if (qbox.hidden) return;
  const next = q.pausedUntil > Date.now() ? `paused until ${new Date(q.pausedUntil).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`
    : q.paused ? 'paused' : up ? `uploading “${up.title}”${up.pct != null ? ` · ${up.pct}%` : ''}` : `next ${new Date(Math.max(Date.now(), (q.lastAt || 0) + q.gapMin * 60e3)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  qbox.replaceChildren(
    h('div', { class: 'grow' }, h('div', { class: 'sa-name' }, icon('youtube', 14), `YouTube queue · ${wait} waiting`), h('div', { class: 'muted small ellipsis' }, next)),
    h('button', { class: 'icon-btn', title: q.paused ? 'Resume' : 'Pause', 'aria-label': q.paused ? 'Resume queue' : 'Pause queue', onclick: () => pauseQueue(!q.paused) }, icon(q.paused ? 'play' : 'pause', 14)),
    h('button', { class: 'icon-btn', title: 'Clear waiting uploads', 'aria-label': 'Clear waiting uploads', onclick: () => { if (confirm('Remove all waiting uploads from the queue?')) clearQueue(); } }, icon('trash', 14)));
}

// countdowns tick every second without rebuilding the cards
async function tick() {
  if (!dock) return;
  const now = Date.now();
  dock.querySelectorAll('.sa-time[data-live]').forEach((el) => { const l = +el.dataset.live + WINDOW_MS - now; el.textContent = l > 0 ? mmss(l) : 'Missed'; });
  dock.querySelectorAll('.sa-bar i[data-live]').forEach((el) => { el.style.transform = `scaleX(${Math.max(0, (+el.dataset.live + WINDOW_MS - now) / WINDOW_MS)})`; });
  const d = await earnData(); let changed = false;
  for (const p of d.posts.filter(open)) {
    if (!p.liveAt) continue;
    const age = now - p.liveAt;
    if (age >= REMIND_MS && !p.reminded) { p.reminded = true; changed = true; notify('10 minutes left to submit', p.ytTitle || p.hook || 'Your clip'); chime(true); }
    if (age >= WINDOW_MS && !p.missed) { p.missed = true; changed = true; }
  }
  if (changed) { await saveEarn(); draw(); }
  pollStudio();
}

export function installSubmitAlerts() {
  if (dock) return;
  list = h('div', { class: 'sa-list' });
  qbox = h('div', { class: 'sa-q' }); qbox.hidden = true;
  dock = h('aside', { class: 'sa-dock', 'aria-label': 'Submit alerts', 'aria-live': 'polite' }, qbox, list);
  document.body.append(dock);
  onQueue(() => draw());
  draw();
  timer ||= setInterval(tick, 1000);
}
export const refreshAlerts = () => draw();

// Shorts you post yourself: clipd checks your channel every 3 minutes while it's open. A new campaign Short gets the
// same countdown, timed from when YouTube published it. (YouTube's public feed can lag a few minutes behind.)
let watching = null, checking = false;
export async function watchChannel(force = false) {
  if (checking) return; checking = true;
  try {
    const d = await earnData();
    const chans = await get('kv', 'yt_channels').catch(() => null);
    const signedIn = chans?.length ? true : !!(await window.native?.yt?.status?.().catch(() => null))?.connected;
    if (!d.campaigns.length || !signedIn) return;
    if (!force && Date.now() - (d.ytSync?.at || 0) < (d.pending?.length ? 25e3 : 150e3)) return;
    const r = await syncYouTube(d);
    for (const p of r.fresh) {
      if (p.alert || p.crOpened || p.review) continue;
      const at = p.publishedAt || Date.now();
      if (Date.now() - at > WINDOW_MS) continue; // already past its window when found
      const c = d.campaigns.find((x) => x.id === p.campaignId);
      await startWindow(p, { live: true, title: p.ytTitle, campName: c?.f.name });
      p.liveAt = at;
      if (p.autoSubmit) { p.autoSubmit = false; await saveEarn(); notify('Your Short is up — link copied', `${p.ytTitle || 'Your clip'}${c ? ` · press Submit on ${c.f.name}` : ''}`); await submitPost(p, c); }
    }
    await saveEarn(); draw();
  } catch (e) { // offline or the sign-in expired: note it for the Earn page and try again next round
    try { const d = await earnData(); d.ytSync = { ...(d.ytSync || {}), error: e.message, errAt: Date.now() }; await saveEarn(); } catch { /* storage busy */ }
  } finally { checking = false; }
}
export function startChannelWatch() {
  if (watching) return;
  watching = setInterval(() => watchChannel(), 20e3); setTimeout(() => watchChannel(), 8000);
  // back from the YouTube app: look straight away
  document.addEventListener('visibilitychange', async () => { if (document.visibilityState === 'visible' && (await earnData()).pending?.length) watchChannel(true); });
}
