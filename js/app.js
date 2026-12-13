import { h, $, $$, icon, toast, modal, ring, fmtTime, fmtDur, ago, uid, installPointerFX, reducedMotion } from './ui.js';
import { state, loadAll, saveProject, deleteProject, getSettings, setSettings, netFetch, blobURL, saveTrack, deleteTrack, put, profiles, saveProfiles, activeProfile, dbName } from './store.js';
import { runPipeline, runTranscriptOnly, STAGES } from './pipeline.js';
import { openEditor } from './editor.js';
import { openExport, exportAll, watchExport, exportJob, clipFolder, folderLabel, CATEGORY_ROOT } from './exportui.js';
import { captionPicker } from './captionui.js';
import { ensureFonts, ZOOM_STYLES, TRANSITIONS } from './render.js';
import { startSplash } from './splash.js';
import { loadAnalysis, titleFromFile, refreshFraming, FRAMING_V } from './pipeline.js';
import { packFromZip, packFromFiles, filesFromDrop } from './packs.js';
import { importTrack, searchOnline, MOODS, AUDIO_EXT, platformWorkflow, VIRAL } from './music.js';
import { timelineDur, CAPTION_PRESETS, TYPE_CAPTIONS, captionItems, FORMATS, presetKey, buildEdit, buildRanking, blankEdit, ASPECTS, VARIATIONS, variationClip } from './autoedit.js';
import { TYPES, LENGTHS, sttProvider, grabThumb } from './analysis.js';
import { brandPage, loadBrandFonts } from './brand.js';
import { openSeo } from './seoui.js';
import { aiReportCard, viralEmpty } from './viralui.js';
import { channelPage } from './channel.js';
import { earnPage } from './campaigns.js';
import { openPost, quickPost } from './post.js';
import { updateButton, checkForUpdates, startUpdateChecks } from './updates.js';
import { gate, makePin, checkPin, unlock, signOut } from './gate.js';
import { installSubmitAlerts, startChannelWatch } from './submitalert.js';
import { startQueue, queueAdd, queueState } from './postqueue.js';
import { earnData } from './campaigns.js';
import { FEATURES } from './features.js';
import { finderView } from './finderui.js';
import { analyticsPage } from './analyticsui.js';
import { researchPage } from './researchui.js';
import { aiPage } from './aiui.js';

const view = $('#view');
let current = null, cleanup = null;
const VIDEO_EXT = /\.(mp4|mov|mkv|webm|m4v)$/i;

/* ---------------- Router with animated transitions ---------------- */
async function go(name, params = {}, { replace = false } = {}) {
  cleanup?.destroy?.(); cleanup = null;
  let work;
  const render = async () => {
    current = { name, params };
    $$('.nav-btn').forEach((b) => b.classList.toggle('on', b.dataset.route === name || ((name === 'editor' || name === 'discovery') && b.dataset.route === 'clips')));
    const page = h('div', { class: `page page-${name}` });
    view.replaceChildren(page);
    work = PAGES[name](page, params);
    // fast pages render inside the transition; slow ones finish after it
    await Promise.race([work, new Promise((r) => setTimeout(r, 250))]);
  };
  // phones: no full-screen snapshot transition (it flickers and stutters in mobile WebViews)
  if (document.startViewTransition && !reducedMotion() && !document.documentElement.classList.contains('mobile')) await document.startViewTransition(render).updateCallbackDone.catch(() => {});
  else await render();
  await work;
  updateQueuePill();
  if (!replace) history.pushState({ name, params }, '');
}
addEventListener('popstate', (e) => e.state && go(e.state.name, e.state.params, { replace: true }));

/* ---------------- Shell ---------------- */
function shell() {
  const nav = h('nav', { class: 'nav' },
    navBtn('home', 'home', 'Home'), navBtn('clips', 'edit', 'Editor'), navBtn('library', 'music', 'Library'), navBtn('brand', 'badge', 'Brand'), navBtn('channel', 'youtube', 'Channel'), navBtn('analytics', 'sliders', 'Analytics'), navBtn('research', 'search', 'Research'), navBtn('ai', 'sparkle', 'AI'), navBtn('earn', 'bolt', 'Earn'));
  $('#titlebar').replaceChildren(
    h('div', { class: 'brand' }, h('span', { class: 'logo', html: `<svg width="22" height="22" viewBox="0 0 64 64" aria-hidden="true"><g class="m-back"><rect x="10" y="12" width="26" height="40" rx="6" transform="rotate(-14 23 32)" fill="#3A2E7A"/></g><g class="m-mid"><rect x="19" y="10" width="26" height="42" rx="6" transform="rotate(-4 32 31)" fill="#6E4BFF"/></g><g class="m-front"><rect x="28" y="10" width="26" height="44" rx="6" transform="rotate(8 41 32)" fill="#B79CFF"/><path d="M37.5 25.5v13.5l11-6.4z" fill="#0A0A0B" transform="rotate(8 41 32)"/></g></svg>` }), h('b', {}, 'clipd')),
    nav,
    h('div', { class: 'tb-right' }, updateButton(), qpill, profileButton(), h('button', { class: 'icon-btn', title: 'Settings', 'aria-label': 'Settings', onclick: settingsModal }, icon('settings'))));
  document.body.classList.add(`plat-${window.native?.platform || 'web'}`);
}
function navBtn(route, ic, label) {
  return h('button', { class: 'nav-btn', 'data-route': route, onclick: () => {
    if (route === 'clips') {
      // Editor: reopens the clip you edited last, else the top pick of your latest video
      const last = state.settings.lastEdit, lp = last && state.projects.find((x) => x.id === last.p && x.mediaKey && x.clips?.some((c) => c.id === last.c));
      if (lp) return go('editor', { id: lp.id, clip: last.c });
      const p = state.projects.find((x) => x.status === 'ready' && x.mediaKey && x.clips?.length);
      if (!p) return toast('Add a video first — the Editor opens your clips');
      const top = p.clips.find((c) => c.finder?.rank === 1) || p.clips[0];
      return go('editor', { id: p.id, clip: top.id });
    }
    go(route);
  } }, icon(ic, 16), label);
}

/* ---------------- Profiles ---------------- */
// Everyone on this device gets their own clipd: projects, clips, music, campaigns, stats, settings and keys
const initial = (n) => (String(n || '?').trim()[0] || '?').toUpperCase();
function profileButton() {
  const me = activeProfile();
  return h('button', { class: 'pf-btn', title: `Profile: ${me.name}`, 'aria-label': `Profile: ${me.name}. Switch profile`, onclick: profilesModal }, h('span', { class: 'pf-av' }, initial(me.name)));
}
const busy = () => state.projects.some((p) => ['analysing', 'queued'].includes(p.status)) && (toast('A video is still being processed — switch profiles when it’s done', 'error', 4500), true);
function switchProfile(id) {
  if (busy()) return;
  const p = profiles(), x = p.list.find((y) => y.id === id);
  const go = () => { p.active = id; saveProfiles(p); unlock(id); location.reload(); };
  if (!x?.pin) return go();
  const pin = h('input', { type: 'password', inputmode: 'numeric', maxlength: 4, autocomplete: 'off', class: 'gate-pin', 'aria-label': `PIN for ${x.name}`, oninput: (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); } });
  const ok = async () => { if (await checkPin(x, pin.value)) { go(); return true; } toast('That PIN isn’t right', 'error'); pin.value = ''; pin.focus(); return false; };
  pin.onkeydown = (e) => e.key === 'Enter' && ok();
  modal(`Enter ${x.name}’s PIN`, pin, [{ label: 'Cancel' }, { label: 'Switch', primary: true, onClick: ok }]);
  setTimeout(() => pin.focus(), 60);
}
function pinModal(P, x, done) {
  const pin = h('input', { type: 'password', inputmode: 'numeric', maxlength: 4, autocomplete: 'off', class: 'gate-pin', 'aria-label': 'New 4-digit PIN', oninput: (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); } });
  const save = async () => { if (pin.value.length !== 4) { toast('A PIN is 4 digits', 'error'); return false; } x.pin = await makePin(pin.value); saveProfiles(P); toast('PIN set — clipd asks for it when it opens'); done(); return true; };
  pin.onkeydown = (e) => e.key === 'Enter' && save();
  modal(x.pin ? 'Change PIN' : 'Set a PIN', h('div', { class: 'stack' }, h('p', { class: 'muted small' }, 'clipd asks for this PIN when it opens on your profile. It locks clipd’s screens on this device; it doesn’t encrypt your files.'), pin),
    [x.pin ? { label: 'Remove PIN', onClick: () => { delete x.pin; saveProfiles(P); toast('PIN removed'); done(); } } : null, { label: 'Cancel' }, { label: 'Save', primary: true, onClick: save }].filter(Boolean));
  setTimeout(() => pin.focus(), 60);
}
function profilesModal() {
  const P = profiles(), me = activeProfile();
  const name = h('input', { type: 'text', placeholder: 'Name, e.g. Sam', maxlength: 30, 'aria-label': 'New profile name', onkeydown: (e) => e.key === 'Enter' && create() });
  function create() {
    const n = name.value.trim(); if (!n) return name.focus();
    if (P.list.some((x) => x.name.toLowerCase() === n.toLowerCase())) return toast('There’s already a profile with that name', 'error');
    const id = uid().replace(/[^a-z0-9]/gi, '').slice(0, 12) || String(Date.now());
    P.list.push({ id, name: n, createdAt: Date.now() }); saveProfiles(P);
    switchProfile(id);
  }
  const row = (x) => {
    const cur = x.id === me.id;
    return h('div', { class: `pf-row${cur ? ' on' : ''}` },
      h('span', { class: 'pf-av' }, initial(x.name)),
      h('div', { class: 'grow' }, h('strong', {}, x.name), h('div', { class: 'muted small' }, cur ? 'Using now' : x.id === 'main' ? 'First profile on this device' : 'Own projects, clips, campaigns and settings')),
      cur ? h('button', { class: 'icon-btn', title: x.pin ? 'Change PIN' : 'Set a PIN', 'aria-label': x.pin ? 'Change PIN' : 'Set a PIN', onclick: () => pinModal(P, x, () => { m.close(); profilesModal(); }) }, icon('lock', 15)) : null,
      h('button', { class: 'icon-btn', title: 'Rename', 'aria-label': `Rename ${x.name}`, onclick: () => {
        const inp = h('input', { type: 'text', value: x.name, maxlength: 30, 'aria-label': 'Profile name' });
        const done = () => { const v = inp.value.trim(); if (!v) return false; if (P.list.some((y) => y !== x && y.name.toLowerCase() === v.toLowerCase())) { toast('There’s already a profile with that name', 'error'); return false; } x.name = v; saveProfiles(P); m.close(); if (cur) location.reload(); else profilesModal(); return true; };
        inp.onkeydown = (e) => { if (e.key === 'Enter' && done()) r.close(); };
        const r = modal('Rename profile', inp, [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: done }]);
        setTimeout(() => inp.select(), 60);
      } }, icon('edit', 15)),
      !cur && x.id !== 'main' ? h('button', { class: 'icon-btn', title: 'Delete profile', 'aria-label': `Delete ${x.name}`, onclick: async () => {
        if (!confirm(`Delete “${x.name}”? Their projects, clips, music, campaigns, stats and settings on this device are removed. Clips already saved to folders stay.`)) return;
        await window.native?.removeProfile?.(x.id).catch(() => {});
        await new Promise((res) => { const r = indexedDB.deleteDatabase(dbName(x.id)); r.onsuccess = r.onerror = r.onblocked = res; });
        try { localStorage.removeItem(`clipos.settings.${x.id}`); } catch { /* fine */ }
        P.list = P.list.filter((y) => y !== x); saveProfiles(P); m.close(); profilesModal(); toast('Profile deleted');
      } }, icon('trash', 15)) : null,
      cur ? h('span', { class: 'pf-tag' }, icon('check', 14)) : h('button', { class: 'btn sm ghost', onclick: () => switchProfile(x.id) }, 'Switch'));
  };
  const m = modal('Profiles', h('div', { class: 'stack' },
    h('p', { class: 'muted small' }, 'Each profile starts empty and keeps its own projects, clips, music, campaigns, stats, settings and API keys. Nothing is shared between them.'),
    h('div', { class: 'pf-list' }, P.list.map(row)),
    h('div', { class: 'field' }, h('label', {}, 'New profile'), h('div', { class: 'row gap-s' }, name, h('button', { class: 'btn primary', onclick: create }, icon('plus', 15), 'Create'))),
    P.list.length > 1 || P.list.some((x) => x.pin) ? h('button', { class: 'btn ghost', onclick: () => { if (!busy()) signOut(); } }, icon('back', 15), 'Sign out') : null));
}

/* ---------------- Home ---------------- */
// Format tiles on Home: a small, original preview of each edit style (shapes only), so picking a look is one tap
// five main formats; any other format stays usable if a saved preset or project already uses it
const FORMAT_TILES = ['simple', 'podcast', 'react', 'gaming', 'rant'];
const mainFormats = (cur) => Object.entries(FORMATS).filter(([k]) => FORMAT_TILES.includes(k) || k === cur);
function formatArt(k) {
  const i = (c, t = '') => h('i', { class: c }, t);
  const img = (f, c = 'fa-img') => h('img', { class: c, src: `img/formats/${f}.webp`, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
  // previews use frames of the same streamer (podcast: the host and guest from its reference clip)
  const parts = {
    simple: [img('lacy-simple'), i('fa-shade'), i('fa-hook', h('span', {}, 'He didn’t see that coming 😭')), i('fa-cap', 'no way'), i('fa-eq')],
    stream: [img('lacy-stream'), i('fa-shade'), i('fa-hook', h('span', {}, 'He wasn’t ready 💀')), i('fa-cap pop', 'WAIT'), i('fa-tag', '*LAUGHS*')],
    react: [img('lacy-cam1', 'fa-img top'), img('game1', 'fa-img bottom'), i('fa-cap seamcaps', 'CLIX SKIN')],
    split: [img('lacy-cam1', 'fa-img top'), img('game1', 'fa-img bottom'), i('fa-seam'), i('fa-cap seam', 'are you serious?')],
    gaming: [img('lacy-cam2', 'fa-img cam'), img('game2', 'fa-img game'), i('fa-cap low', 'team'), i('fa-hook seam', h('span', {}, 'Wait for his reaction 😭'))],
    rant: [img('lacy-rant'), i('fa-shade'), i('fa-flash'), i('fa-cap chest', 'STOP')],
    podcast: [img('pod-host', 'fa-img top'), img('pod-guest', 'fa-img bottom'), i('fa-hook pod', h('span', {}, 'HOW IT FEELS TO LOSE', h('br'), 'MILLIONS OVERNIGHT'))],
    headline: [i('fa-head', 'NOBODY TALKS ABOUT THIS 👀'), img('lacy-head', 'fa-img square'), i('fa-ring'), i('fa-cap word', 'THIS')],
  };
  return h('div', { class: `fa fa-${k} photo`, 'aria-hidden': 'true' }, parts[k] || parts.simple);
}
const greeting = () => { const hr = new Date().getHours(); return hr < 5 ? 'Up late' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening'; };

async function home(page) {
  const drop = dropZone('Upload a video', 'Drag files here or click to browse · MP4, MOV, MKV or WebM · stays on this device', 'video/*,.mkv,.mov', (fs) => startFiles(fs), h('span', { class: 'btn primary drop-cta' }, icon('plus', 15), 'New clips'), { multiple: true });
  drop.classList.add('big');
  const recentP = state.projects.slice(0, 8);
  const recentC = state.projects.flatMap((p) => (p.clips || []).map((c) => ({ p, c }))).sort((a, b) => b.c.createdAt - a.c.createdAt || b.c.scores.total - a.c.scores.total).slice(0, 12);
  const name = (activeProfile()?.name || '').split(' ')[0];
  // a format tile opens the file picker with that edit style chosen
  const fpick = h('input', { type: 'file', accept: 'video/*,.mkv,.mov', multiple: true, hidden: true });
  const pickFormat = (k) => { fpick.onchange = () => { const fs = [...fpick.files]; fpick.value = ''; if (fs.length) startFiles(fs, null, null, k); }; fpick.click(); };
  const usedFmt = state.settings.lastSetup?.editFormat;

  page.append(...[
    h('div', { class: 'ambient soft' }, h('i'), h('i')),
    h('section', { class: 'hero dash rise' },
      h('div', { class: 'dash-head' },
        h('div', {}, h('h1', {}, `${greeting()}${name ? `, ${name}` : ''}`), h('p', { class: 'lead' }, FEATURES.autoEdit ? 'Drop a long video — clipd finds the moments worth posting and edits them for TikTok, Reels and Shorts.' : 'Drop a long video — clipd ranks the moments worth posting, then you edit the best one.')),
        state.projects.length ? h('div', { class: 'dash-stats' },
          h('div', {}, h('b', {}, String(state.projects.length)), h('span', {}, state.projects.length === 1 ? 'video' : 'videos')),
          h('div', {}, h('b', {}, String(state.projects.reduce((a, p) => a + (p.clips?.length || 0), 0))), h('span', {}, 'clips'))) : null),
      h('div', { class: 'create-grid' }, drop, h('div', { class: 'create-side' }, FEATURES.autoEdit ? autopilotSwitch() : linkBox(), liveCard()))),
    FEATURES.autoEdit ? h('section', { class: 'shelf rise', style: { '--d': '90ms' } },
      h('div', { class: 'shelf-head' }, h('h2', {}, 'Start with a format'), h('span', { class: 'muted small' }, 'Pick a look, then choose your video')),
      h('div', { class: 'fmt-row hscroll' }, FORMAT_TILES.filter((k) => FORMATS[k]).map((k, i) => h('button', { class: `fmt-tile spot ${k === usedFmt ? 'last' : ''}`, style: { '--i': i }, title: FORMATS[k].desc, onclick: () => pickFormat(k) },
        formatArt(k), h('div', { class: 'fmt-meta' }, h('b', {}, FORMATS[k].label), k === usedFmt ? h('span', { class: 'fmt-last' }, 'Last used') : null)))), fpick) : null,
    recentC.length ? h('section', { class: 'shelf rise', style: { '--d': '160ms' } }, h('div', { class: 'shelf-head' }, h('h2', {}, 'Recent clips'), h('button', { class: 'link-btn small', onclick: () => go('clips') }, 'See all')),
      h('div', { class: 'hscroll' }, recentC.map(({ p, c }, i) => h('button', { class: 'mini-clip spot', style: { '--i': i }, onclick: () => go('editor', { id: p.id, clip: c.id }) },
        h('div', { class: 'mini-thumb' }, c.thumb ? h('img', { src: c.thumb, alt: '' }) : h('div', { class: 'thumb-ph' }, icon('film', 20)), h('span', { class: 'score-pill' }, c.scores.total), h('span', { class: 'badge' }, fmtDur(timelineDur(c.edit))),
          h('div', { class: 'mini-title' }, c.title)))))) : null,
    recentP.length ? h('section', { class: 'shelf rise', style: { '--d': '220ms' } }, h('div', { class: 'shelf-head' }, h('h2', {}, 'Recent projects'), h('span', { class: 'muted small' }, `${state.projects.length} total`)),
      h('div', { class: 'hscroll' }, recentP.map((p, i) => projectCard(p, i)))) : null,
    h('section', { class: 'shelf rise', style: { '--d': '280ms' } },
      h('button', { class: 'lib-card spot', onclick: () => go('library') },
        h('div', { class: 'eq big' }, h('i'), h('i'), h('i'), h('i'), h('i')),
        h('div', { class: 'grow' }, h('h3', {}, 'Music library'), h('div', { class: 'muted' }, state.music.length ? `${state.music.filter((t) => t.kind !== 'sfx').length} tracks · ${state.music.filter((t) => t.kind === 'sfx').length} sound effects — analysed for mood, tempo and energy` : 'Upload your own music and sound effects. clipd matches them to clips automatically.')),
        icon('chevron'))),
  ].filter(Boolean));
}
// YouTube watch, Shorts or youtu.be link: preview + timestamps; analysis needs the original file or your own captions
function linkBox() {
  const inp = h('input', { type: 'url', class: 'grow', placeholder: 'Paste a YouTube, Shorts or youtu.be link', 'aria-label': 'YouTube link' });
  const goLink = async () => {
    const v = inp.value.trim(), id = ytId(v);
    if (!id) { toast('That doesn’t look like a YouTube watch, Shorts or youtu.be link', 'error'); return inp.focus(); }
    btn.disabled = true; btn.textContent = 'Opening…';
    try {
      const p = state.projects.find((x) => x.source?.ytId === id) || await youtubeProject(v, id);
      const ranked = p.status === 'ready' || !!p.finder || await ownCaptions(p, (t) => (btn.textContent = t));
      go(ranked ? 'discovery' : 'analysis', { id: p.id });
    } finally { btn.disabled = false; btn.textContent = 'Find clips'; }
  };
  const btn = h('button', { class: 'btn primary sm', onclick: goLink }, 'Find clips');
  inp.addEventListener('keydown', (e) => e.key === 'Enter' && goLink());
  return h('div', { class: 'fd-linkcard' },
    h('div', { class: 'strong' }, 'Start from a YouTube link'),
    h('div', { class: 'muted small' }, 'Your own videos: Clipd reads your captions through YouTube’s official API and ranks the moments. Other channels: preview and timestamps — Clipd never downloads from YouTube.'),
    h('div', { class: 'fd-link' }, icon('youtube', 18), inp, btn));
}
async function youtubeProject(v, id) {
  const p = { id: uid(), title: 'YouTube video', createdAt: Date.now(), clips: [], status: 'needs-source', source: { type: 'youtube', url: v, ytId: id } };
  try {
    const r = await netFetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`);
    if (r.ok) { const j = await r.json(); p.title = j.title; p.source.author = j.author_name; p.thumb = j.thumbnail_url; p.source.thumb = j.thumbnail_url; }
    else if (r.status === 401 || r.status === 403) toast('This video is private or embedding is disabled', 'error');
  } catch { toast('Couldn’t reach YouTube for metadata — you can still import the source file'); }
  await saveProject(p);
  return p;
}
// A video on one of your connected channels: fetch its captions (official API, owner-only) and run the Finder on them
const isoSecs = (d) => { const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(d || ''); return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0; };
async function ownCaptions(p, onStep = () => {}) {
  if (!window.native?.yt?.captions || !p.source?.ytId) return false;
  const st = await window.native.yt.status().catch(() => null);
  if (!st?.connected) return false;
  onStep('Checking your channel…');
  const r = await window.native.yt.captions(p.source.ytId);
  p.source.caps = r.ok ? 'own' : r.reason;
  if (r.title && p.title === 'YouTube video') p.title = r.title;
  if (r.duration) p.duration = p.source.duration = isoSecs(r.duration) || p.duration;
  if (!r.ok) {
    if (r.reason === 'reconnect') toast('This is your video — reconnect your channel on the Channel page so Clipd may read its captions', 'error', 7000);
    else if (r.reason === 'no-captions') toast('Your video has no captions yet. YouTube adds automatic ones a little after upload — or add your own SRT', 'error', 7000);
    else if (r.reason === 'error') toast(`Couldn’t get captions: ${r.error}`, 'error', 6000);
    await saveProject(p); return false;
  }
  onStep('Finding clips…');
  try { await runTranscriptOnly(p, r.srt, `your YouTube captions${r.kind === 'auto' ? ', automatic' : ''}`); }
  catch (e) { toast(`Couldn’t read those captions: ${e.message}`, 'error'); return false; }
  toast(`Ranked from your ${r.kind === 'auto' ? 'automatic ' : ''}YouTube captions — add the original file to edit and export`, 'ok', 6000);
  return true;
}
// Other pages (Earn → Clip ideas) ask for a YouTube link to be analysed; reuses a project for the same video
addEventListener('clipd:analyse', async ({ detail: { url, onProject } }) => {
  const id = ytId(url || '');
  if (!id) return toast('That doesn’t look like a YouTube link', 'error');
  const p = state.projects.find((x) => x.source?.ytId === id) || await youtubeProject(url, id);
  const ranked = p.status === 'ready' || !!p.finder || await ownCaptions(p);
  await onProject?.(p);
  go(ranked ? 'earn' : 'analysis', ranked ? {} : { id: p.id });
});
function ytId(u) {
  const m = u.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1] : null;
}
function projectCard(p, i) {
  const del = h('button', { class: 'icon-btn card-del', title: 'Delete project', 'aria-label': 'Delete project', onclick: (e) => { e.stopPropagation(); confirmDelete(p); } }, icon('trash', 15));
  return h('div', { class: 'proj-card spot', role: 'button', tabindex: 0, style: { '--i': i }, onclick: () => go(p.status === 'ready' ? 'discovery' : 'analysis', { id: p.id }) },
    h('div', { class: 'proj-thumb' }, p.thumb ? h('img', { src: p.thumb, alt: '' }) : h('div', { class: 'thumb-ph' }, icon('film', 22)), del,
      p.status === 'ready' ? h('span', { class: 'badge' }, `${p.clips.length} clips`) : h('span', { class: 'badge warn' }, p.status === 'needs-source' ? 'Needs source' : 'Incomplete')),
    h('div', { class: 'ellipsis strong' }, p.title), h('div', { class: 'muted small' }, `${p.duration ? fmtTime(p.duration) + ' · ' : ''}${ago(p.updatedAt)}`));
}
function dropZone(title, sub, accept, onFile, extra, { multiple = false } = {}) {
  const pick = (list) => { const fs = [...(list || [])]; if (fs.length) multiple ? onFile(fs) : onFile(fs[0]); };
  const inp = h('input', { type: 'file', accept, hidden: true, multiple, onchange: () => pick(inp.files) });
  const z = h('div', { class: 'drop', role: 'button', tabindex: 0, onclick: () => inp.click(), onkeydown: (e) => e.key === 'Enter' && inp.click() },
    h('div', { class: 'drop-ic' }, icon('upload', 22)), h('div', {}, h('div', { class: 'strong' }, title), h('div', { class: 'muted small' }, sub)), extra, inp);
  z.addEventListener('dragover', (e) => { e.preventDefault(); z.classList.add('over'); });
  z.addEventListener('dragleave', () => z.classList.remove('over'));
  z.addEventListener('drop', (e) => { e.preventDefault(); z.classList.remove('over'); pick(e.dataTransfer.files); });
  return z;
}
const isVideo = (f) => VIDEO_EXT.test(f.name) || f.type.startsWith('video/');
// Every new video goes through "Set up your clips" before anything is processed
function startFiles(files, project, subs, format) {
  const vids = files.filter(isVideo);
  if (!vids.length) return toast('Please choose an MP4, MOV, MKV or WebM file', 'error');
  if (vids.length < files.length) toast(`${files.length - vids.length} file${files.length - vids.length > 1 ? 's' : ''} skipped — not a video`);
  go('setup', { files: vids, id: project?.id, subs, format });
}

/* ---------------- Set up your clips (chosen before processing) ---------------- */
const PLATFORMS = {
  tiktok: { label: 'TikTok', desc: 'Vertical 9:16', aspect: '9:16' },
  shorts: { label: 'YouTube Shorts', desc: 'Vertical 9:16', aspect: '9:16' },
  reels: { label: 'Instagram Reels', desc: 'Vertical 9:16', aspect: '9:16' },
  youtube: { label: 'YouTube', desc: 'Landscape 16:9', aspect: '16:9' },
};
const CONTENT = {
  auto: { label: 'Auto', desc: 'Works it out per clip', format: 'simple' },
  stream: { label: 'Stream', desc: 'Reactions, chat moments, hype', format: 'stream' },
  podcast: { label: 'Podcast / interview', desc: 'Two people stacked when both are on camera', format: 'podcast' },
  vlog: { label: 'Vlog / IRL', desc: 'Stories and moments on the go', format: 'simple' },
  gaming: { label: 'Gaming', desc: 'Facecam on top, gameplay below', format: 'gaming' },
  motivation: { label: 'Motivation / Finance', desc: 'Cinematic money edits or story headlines', format: 'finance' },
  value: { label: 'Finance value', desc: 'Finds the clips where someone gives advice or useful information', format: 'simple' },
};
const COUNTS = [['auto', 'Every viral moment'], ['5', '5'], ['10', '10'], ['15', '15'], ['20', '20']];
function defaultSetup() {
  const s = state.settings;
  const d = { platform: 'tiktok', content: 'auto', count: 'auto', length: 'auto', editFormat: 'simple', captionPreset: s.captionPreset || 'auto', zoomStyle: s.zoomStyle || 'smooth', transition: s.transition || 'auto', sfx: s.autoSfx !== false, music: true, speakerCamera: s.speakerCamera !== false, seo: true, titleHook: true, progress: true, variations: '1', autoSave: s.autoSave !== false, ...(s.lastSetup || {}) };
  // 1.4.5: the Simple edit (captions, music, text hook) becomes the default once, whatever was used before
  if (!s.lastSetup?.simpleV) Object.assign(d, { editFormat: 'simple', music: true, titleHook: true });
  d.simpleV = 1;
  return d;
}
// Autopilot: the setup that suits short-form best — vertical, 20–50s clips cut question → answer, captions, music,
// 3 versions of each with different question hooks, titles and hashtags, saved to your clips folder
const VIRAL_SETUP = { mix: true, platform: 'tiktok', content: 'auto', count: 'auto', length: 'auto', editFormat: 'simple', captionPreset: 'auto', music: true, sfx: true, speakerCamera: true, seo: true, titleHook: true, progress: true, variations: '3', autoSave: true, simpleV: 1 };
// Setup always comes first unless Autopilot was switched on by hand (1.7.0: it used to be on by default)
const autopilot = () => state.settings.autopilot === true && state.settings.autopilotOptIn === true;
// ---- Live clipping ----
// clipd watches your recordings folder while you stream. With your recorder splitting the recording into
// short parts, each finished part goes straight through Autopilot, so clips arrive while you're still live.
const live = { on: false, dir: '', recording: null, parts: 0, busy: 0, error: '', draw: null };
window.native?.onLive?.(async (kind, d) => {
  if (kind === 'status') { Object.assign(live, { recording: d.recording ?? null, error: d.error || '' }); return live.draw?.(); }
  live.busy++; live.draw?.();
  try {
    const buf = await window.native.liveRead(d.path);
    const f = new File([buf], d.name, { type: /\.mkv$/i.test(d.name) ? 'video/x-matroska' : /\.webm$/i.test(d.name) ? 'video/webm' : 'video/mp4' });
    const su = { ...VIRAL_SETUP, focus: (state.settings.autopilotFocus || '').trim() };
    const p = { id: uid(), title: `Live · ${titleFromFile(d.name)}`, createdAt: Date.now(), clips: [], source: { type: 'live' }, live: true };
    p.mediaKey = 'v_' + p.id;
    await put('blobs', p.mediaKey, f);
    Object.assign(p, { fileName: d.name, fileSize: f.size, setup: { ...pickSetup(su), aspect: PLATFORMS[su.platform].aspect }, editFormat: su.editFormat, captionPreset: su.captionPreset,
      brandOn: !!state.settings.brand?.enabled, status: 'queued', queuedAt: Date.now() });
    await saveProject(p);
    live.parts++; toast(`Live: clipping ${d.name}`, 'ok', 3500);
    runQueue();
  } catch (e) { toast(/quota|space/i.test(e.message) ? 'Live: not enough free disk space for the next part' : `Live: couldn’t add ${d.name} — ${e.message}`, 'error', 6000); }
  live.busy--; live.draw?.();
});
async function liveToggle() {
  if (live.on) { await window.native.liveStop(); Object.assign(live, { on: false, recording: null }); toast('Live clipping stopped'); return live.draw?.(); }
  let dir = state.settings.liveDir;
  if (!dir) { dir = await window.native.livePick(); if (!dir) return; }
  try { await window.native.liveStart(dir); } catch { state.settings.liveDir = ''; await setSettings(state.settings); return toast('That folder can’t be opened — choose it again', 'error'); }
  state.settings.liveDir = dir; await setSettings(state.settings);
  Object.assign(live, { on: true, dir, parts: 0, error: '' }); toast('Live clipping on — new recording parts will be clipped as they finish', 'ok', 4000);
  live.draw?.();
}
function liveCard() {
  if (!window.native?.liveStart) return null;
  const el = h('div', { class: 'live-card' });
  const mb = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
  live.draw = () => {
    if (!el.isConnected && el.childNodes.length) { live.draw = null; return; }
    const folder = live.dir || state.settings.liveDir;
    el.classList.toggle('on', live.on);
    el.replaceChildren(
      h('div', { class: 'live-head' },
        h('span', { class: 'live-dot', 'aria-hidden': 'true' }),
        h('div', { class: 'grow' }, h('b', {}, 'Live clipping'), h('div', { class: 'muted small' }, live.on
          ? (live.error || (live.recording ? `Recording ${live.recording.name} · ${mb(live.recording.size)}` : 'Waiting for your recorder to write a part…'))
          : 'Clip your stream while you’re still live')),
        h('button', { class: `btn ${live.on ? 'ghost' : 'primary'} sm`, onclick: liveToggle }, live.on ? 'Stop' : 'Start')),
      live.on ? h('div', { class: 'live-stats muted small' }, `${live.parts} part${live.parts === 1 ? '' : 's'} sent to the Clip Finder${live.busy ? ' · adding one now…' : ''}`, h('span', {}, ' · '), h('button', { class: 'link-btn', onclick: () => { const q = state.projects.filter((x) => x.live).sort((a, b) => b.createdAt - a.createdAt); const r = q.find((x) => x.status === 'ready') || q[0]; if (!r) return toast('No parts yet — clips appear once the first part finishes'); go(r.status === 'ready' ? 'discovery' : 'analysis', { id: r.id }); } }, 'See clips'))
        : h('details', { class: 'live-how muted small' }, h('summary', {}, 'How to set it up'),
          h('div', {}, '1. In OBS: Settings → Output → Recording. Set the format to MP4 or MKV and turn on “Automatic file splitting” (every 5 minutes).'),
          h('div', {}, '2. Start recording when you go live, then press Start here.'),
          h('div', {}, '3. Each finished part is clipped with Autopilot — clips show up during the stream.'),
          h('div', { class: 'row gap-s' }, h('span', { class: 'ellipsis' }, folder ? `Folder: ${folder}` : 'You’ll choose your recordings folder'),
            folder ? h('button', { class: 'link-btn', onclick: async () => { const d = await window.native.livePick(); if (d) { state.settings.liveDir = d; await setSettings(state.settings); live.draw(); } } }, 'Change') : null)));
  };
  live.draw();
  return el;
}
function autopilotSwitch() {
  return h('label', { class: 'switch-row autopilot' }, h('input', { type: 'checkbox', checked: autopilot(), onchange: async (e) => { state.settings.autopilot = e.target.checked; state.settings.autopilotOptIn = e.target.checked; await setSettings(state.settings); toast(e.target.checked ? 'Autopilot on — videos go straight to viral clips' : 'Autopilot off — you’ll choose the setup each time', 'ok', 2500); } }), h('span', { class: 'switch' }),
    h('div', { class: 'grow' }, h('div', {}, h('b', {}, 'Autopilot')), h('div', { class: 'muted small' }, 'Skips setup: finds every moment strong enough to go viral (no set number), cuts each as question → answer with captions and music, mixes caption styles, makes 3 versions with different hooks, and saves them'),
      h('input', { class: 'ap-focus', type: 'text', value: state.settings.autopilotFocus || '', placeholder: 'Focus (optional) — e.g. only the parts about trading', 'aria-label': 'Focus', onclick: (e) => e.preventDefault(), onchange: async (e) => { state.settings.autopilotFocus = e.target.value.trim(); await setSettings(state.settings); } })));
}
const PRESET_KEYS = ['mix', 'focus', 'platform', 'content', 'count', 'length', 'editFormat', 'captionPreset', 'zoomStyle', 'transition', 'sfx', 'music', 'speakerCamera', 'seo', 'hooks', 'titleHook', 'progress', 'variations', 'autoSave', 'simpleV'];
const sameSetup = (a, b) => PRESET_KEYS.every((k) => String(a[k]) === String(b[k]));
const pickSetup = (o) => Object.fromEntries(PRESET_KEYS.filter((k) => k in o).map((k) => [k, o[k]]));

async function setup(page, { files = [], id, subs, manual, format }) {
  if (!files.length) return go('home', {}, { replace: true });
  const existing = id ? state.projects.find((x) => x.id === id) : null;
  let su = defaultSetup(), queue = [...files];
  if (format && FORMATS[format]) su.editFormat = format;
  const presets = () => state.settings.presets || [];
  const savePresets = async (list) => { state.settings.presets = list; await setSettings(state.settings); };

  const opts = (entries, cur, onPick) => h('div', { class: 'fmt-grid su-grid', role: 'radiogroup' }, entries.map(([k, o]) =>
    h('button', { class: `fmt ${k === cur ? 'on' : ''}`, role: 'radio', 'aria-checked': String(k === cur), onclick: () => onPick(k) }, h('b', {}, o.label), o.desc ? h('span', {}, o.desc) : null)));
  const seg = (entries, cur, onPick) => h('div', { class: 'seg' }, entries.map(([k, l]) => h('button', { class: k === cur ? 'on' : '', 'aria-pressed': String(k === cur), onclick: () => onPick(k) }, l)));
  const toggle = (key, label, hint) => h('label', { class: 'switch-row su-toggle' }, h('input', { type: 'checkbox', checked: !!su[key], onchange: (e) => { su[key] = e.target.checked; summary(); markCustom(); } }), h('span', { class: 'switch' }),
    h('div', {}, h('div', {}, label), hint ? h('div', { class: 'muted small' }, hint) : null));
  const sec = (n, title, sub, ...body) => h('section', { class: 'su-sec' }, h('div', { class: 'su-sec-head' }, h('span', { class: 'su-num' }, n), h('div', {}, h('h3', {}, title), sub ? h('div', { class: 'muted small' }, sub) : null)), ...body);

  const body = h('div', { class: 'su-body' });
  const set = (k, v, redraw = true) => { su[k] = v; if (k === 'content') su.editFormat = CONTENT[v].format; markCustom(); if (redraw) draw(); else summary(); };
  // presets
  let presetId = presets().find((p) => sameSetup(p.setup, su))?.id || '';
  const markCustom = () => { const p = presets().find((x) => x.id === presetId); if (p && !sameSetup(p.setup, su)) { presetId = ''; drawPresets(); } };
  const presetBar = h('div', { class: 'su-presets' });
  function drawPresets() {
    const list = presets();
    presetBar.replaceChildren(
      h('span', { class: 'psec-title' }, 'Preset'),
      h('select', { class: 'su-select', 'aria-label': 'Preset', onchange: (e) => { presetId = e.target.value; const p = list.find((x) => x.id === presetId); if (p) { su = { ...defaultSetup(), ...p.setup }; draw(); drawPresets(); } } },
        h('option', { value: '', selected: !presetId }, list.length ? 'Custom' : 'No presets yet'), list.map((p) => h('option', { value: p.id, selected: p.id === presetId }, p.name))),
      h('button', { class: 'btn ghost sm', onclick: savePreset }, icon('plus', 14), presetId ? 'Update preset' : 'Save as preset'),
      presetId ? h('button', { class: 'icon-btn', title: 'Delete preset', 'aria-label': 'Delete preset', onclick: async () => { await savePresets(list.filter((x) => x.id !== presetId)); presetId = ''; drawPresets(); toast('Preset deleted'); } }, icon('trash', 15)) : null);
  }
  function savePreset() {
    const cur = presets().find((x) => x.id === presetId);
    if (cur) { cur.setup = pickSetup(su); savePresets(presets()); return toast(`“${cur.name}” updated`, 'ok'); }
    const name = h('input', { class: 'su-name', placeholder: 'e.g. Stream highlights for TikTok', maxlength: 40, value: `${CONTENT[su.content].label === 'Auto' ? '' : CONTENT[su.content].label + ' · '}${PLATFORMS[su.platform].label}` });
    const m = modal('Save preset', h('div', { class: 'stack' }, h('div', { class: 'field' }, h('label', {}, 'Name'), name), h('div', { class: 'muted small' }, 'Saves every choice on this screen so you can reuse it in one click.')),
      [{ label: 'Cancel' }, { label: 'Save preset', primary: true, onClick: async () => {
        const n = name.value.trim(); if (!n) { name.focus(); return false; }
        const p = { id: uid(), name: n, setup: pickSetup(su) }; await savePresets([...presets().filter((x) => x.name !== n), p]); presetId = p.id; drawPresets(); toast(`Preset “${n}” saved`, 'ok');
      } }]);
    name.addEventListener('keydown', (e) => e.key === 'Enter' && m.el.querySelector('.modal-foot .btn.primary').click());
    setTimeout(() => { name.focus(); name.select(); }, 60);
  }

  function draw() {
    if (!FEATURES.autoEdit) {
      body.replaceChildren(
        sec(1, 'What happens', 'The Viral Clip Finder scans the whole video and ranks distinct moments',
          h('ul', { class: 'reasons' }, h('li', {}, 'Every second is checked in overlapping chunks: speech, reactions, motion, faces and pauses.'), h('li', {}, 'You get one “Post this first” pick and every other strong moment — no padding.'), h('li', {}, 'Nothing is edited for you: each clip opens in the Manual Editor as a plain source range.'))),
        sec(2, 'Options', null, h('div', { class: 'su-toggles' }, toggle('speakerCamera', 'Track faces', 'Used only to suggest framing in the editor'))));
      return summary();
    }
    const sfxOk = !(su.editFormat === 'split'), simple = su.editFormat === 'simple';
    body.replaceChildren(
      sec(1, 'Where will you post?', 'Sets the shape of every clip', opts(Object.entries(PLATFORMS), su.platform, (k) => set('platform', k))),
      sec(2, 'What kind of video is it?', 'Tunes framing, pacing and captions', opts(Object.entries(CONTENT), su.content, (k) => set('content', k))),
      sec(3, 'Clips', 'How many and how long',
        h('div', { class: 'su-row' }, h('span', { class: 'su-lbl' }, 'Number of clips'), seg(COUNTS, String(su.count), (k) => set('count', k))),
        h('div', { class: 'su-row' }, h('span', { class: 'su-lbl' }, 'Length'), seg(Object.entries(LENGTHS).map(([k, l]) => [k, l.label]), su.length, (k) => set('length', k))),
        h('div', { class: 'muted small' }, su.count === 'auto' ? 'Auto finds every strong moment — more for longer videos. Fewer are returned if the video doesn’t have enough.' : `Up to ${su.count} per video — only moments that clear the quality bar.`)),
      sec(4, 'Editing format', 'How clips are cut, framed and captioned', opts(mainFormats(su.editFormat), su.editFormat, (k) => set('editFormat', k))),
      sec(5, 'Caption style', null, h('div', { class: 'su-caps' }, captionPicker({ value: su.captionPreset === 'auto' ? 'auto' : presetKey(su.captionPreset), auto: true, onPick: (k) => set('captionPreset', k, false) }))),
      sec(6, simple ? 'Variations' : 'Motion', simple ? 'Extra versions of each clip' : 'Zooms and the transition at each cut',
        simple ? null : h('div', { class: 'su-row' }, h('span', { class: 'su-lbl' }, 'Zoom style'), seg(Object.entries(ZOOM_STYLES).map(([k, z]) => [k, z.label]), su.zoomStyle, (k) => set('zoomStyle', k))),
        h('div', { class: 'su-row' }, h('span', { class: 'su-lbl' }, 'Focus'), h('input', { type: 'text', class: 'grow', value: su.focus || '', placeholder: 'Optional — e.g. only the parts about money', oninput: (e) => { su.focus = e.target.value; markCustom(); } })),
        h('div', { class: 'su-row' }, h('span', { class: 'su-lbl' }, 'Caption styles'), seg([['mix', 'Mix styles'], ['one', 'One style']], su.mix ? 'mix' : 'one', (k) => set('mix', k === 'mix'))),
        h('div', { class: 'su-row' }, h('span', { class: 'su-lbl' }, 'Variations per clip'), seg([['1', '1'], ['3', '3'], ['5', '5'], ['10', '10']], String(su.variations || (su.hooks ? 3 : 1)), (k) => { su.hooks = false; set('variations', k); })),
        simple ? null : h('div', { class: 'su-row' }, h('span', { class: 'su-lbl' }, 'Transitions'), seg([['auto', 'Auto'], ...Object.entries(TRANSITIONS).map(([k, t]) => [k, t.label])], su.transition, (k) => set('transition', k)))),
      sec(7, 'Sound & extras', null, h('div', { class: 'su-toggles' },
        simple ? null : toggle('sfx', 'Sound effects', sfxOk ? 'Whooshes, impacts and pops placed on the edit' : 'Whooshes, impacts and pops (kept light for conversations)'),
        toggle('music', 'Background music', state.music.some((t) => t.kind !== 'sfx') ? (simple ? 'On every clip — the best match from your library, kept low under the talking' : 'Matched from your library by mood and tempo') : 'Your library is empty — add tracks in Library to use this'),
        toggle('speakerCamera', 'Speaker camera', 'Keeps whoever is talking centred'),
        toggle('seo', 'Titles & hashtags', 'A title and 3 hashtags for each clip'),
        simple ? null : toggle('progress', 'Progress bar', 'A thin bar along the bottom, so viewers stay to see the end'),
        state.settings.brand?.logoKey && state.settings.brand.enabled !== false ? toggle('brand', 'Add my logo', 'Puts your Brand kit logo on every clip from this video') : null,
        window.native ? toggle('autoSave', 'Save clips automatically', 'Exports every clip to your clips folder when done') : null)));
    summary();
  }

  const list = h('div', { class: 'su-files' });
  const sumEl = h('div', { class: 'su-summary muted small' });
  const goBtn = h('button', { class: 'btn primary lg su-go', onclick: start }, h('span', {}), icon('chevron', 16));
  function drawFiles() {
    list.replaceChildren(...queue.map((f, i) => h('div', { class: 'su-file', style: { '--i': i } },
      h('span', { class: 'su-file-ic' }, icon('film', 16)),
      h('div', { class: 'grow ellipsis' }, h('div', { class: 'ellipsis' }, f.name), h('div', { class: 'muted small' }, `${(f.size / 1048576).toFixed(f.size > 1073741824 ? 0 : 1)} MB`)),
      queue.length > 1 ? h('button', { class: 'icon-btn', title: 'Remove', 'aria-label': `Remove ${f.name}`, onclick: () => { queue.splice(i, 1); drawFiles(); summary(); } }, icon('x', 14)) : null)));
  }
  function summary() {
    const n = queue.length;
    sumEl.textContent = [PLATFORMS[su.platform].label + ' · ' + PLATFORMS[su.platform].aspect, CONTENT[su.content].label === 'Auto' ? null : CONTENT[su.content].label, su.count === 'auto' ? 'Every viral moment' : `Up to ${su.count} clips each`, LENGTHS[su.length].label.split(' ·')[0] + ' length', +su.variations > 1 ? `${su.variations} versions of each` : null].filter(Boolean).join(' · ');
    goBtn.firstChild.textContent = !FEATURES.autoEdit ? (n > 1 ? `Find clips in ${n} videos` : 'Find clips') : n > 1 ? `Create clips from ${n} videos` : 'Create clips';
    if (!FEATURES.autoEdit) sumEl.textContent = `${n} video${n === 1 ? '' : 's'} · ranked by the Viral Clip Finder · opened in the Manual Editor`;
  }
  async function start() {
    if (!queue.length) return toast('Add a video first', 'error');
    if (goBtn.classList.contains('loading')) return;
    goBtn.classList.add('loading');
    if (!auto) { state.settings.lastSetup = pickSetup(su); await setSettings(state.settings); }
    // every video is copied into the local library first, so the queue survives closing the app,
    // a restart or a shutdown and picks up where it stopped
    const batchId = uid(), subsSaved = subs ? { name: subs.name, text: await subs.text() } : null;
    try {
      for (const [i, f] of queue.entries()) {
        goBtn.firstChild.textContent = queue.length > 1 ? `Adding video ${i + 1} of ${queue.length}…` : 'Preparing…';
        const p = i === 0 && existing ? existing : { id: uid(), title: titleFromFile(f.name), createdAt: Date.now(), clips: [], source: { type: 'file' } };
        p.mediaKey = 'v_' + p.id;
        await put('blobs', p.mediaKey, f);
        Object.assign(p, { fileName: f.name, fileSize: f.size, setup: { ...pickSetup(su), aspect: PLATFORMS[su.platform].aspect }, editFormat: su.editFormat, captionPreset: su.captionPreset,
          brandOn: !!su.brand, status: 'queued', queuedAt: Date.now() + i, batch: batchId, subtitles: i === 0 ? subsSaved : null });
        await saveProject(p);
      }
    } catch (e) {
      goBtn.classList.remove('loading'); summary();
      return toast(/quota|space/i.test(e.message) ? 'Not enough free disk space to add these videos' : `Couldn’t add the videos: ${e.message}`, 'error', 6000);
    }
    runQueue();
    go('analysis', { id: (runner.p || state.projects.filter((x) => x.batch === batchId).sort(qOrder)[0]).id }, { replace: true });
  }

  page.append(h('div', { class: 'su-layout' },
    h('aside', { class: 'su-side rise' },
      h('div', { class: 'eyebrow' }, h('span', { class: 'dot' }), 'Before processing'),
      h('h1', { class: 'su-title' }, FEATURES.autoEdit ? 'Set up your clips' : 'Find clips'),
      h('p', { class: 'muted' }, 'Choose everything now — clipd processes the video once, exactly how you want it.'),
      h('div', { class: 'psec-title', style: { marginTop: '18px' } }, queue.length > 1 ? 'Videos' : 'Video'), list,
      h('button', { class: 'link-btn su-add', onclick: () => { const i = h('input', { type: 'file', accept: 'video/*,.mkv,.mov', multiple: true }); i.onchange = () => addFiles([...i.files]); i.click(); } }, icon('plus', 14), 'Add more videos — same setup'),
      h('div', { class: 'su-foot' }, sumEl, goBtn, h('button', { class: 'btn ghost sm', onclick: () => history.length > 1 ? history.back() : go('home') }, 'Cancel'))),
    h('div', { class: 'su-main rise', style: { '--d': '80ms' } }, FEATURES.autoEdit ? presetBar : null, body)));
  function addFiles(fs) {
    const add = fs.filter(isVideo).filter((f) => !queue.some((q) => q.name === f.name && q.size === f.size));
    queue.push(...add); drawFiles(); summary();
    if (add.length) toast(`${add.length} video${add.length > 1 ? 's' : ''} added — same setup`, 'ok');
  }
  cleanup = { addFiles };
  drawPresets(); drawFiles(); draw();
  const auto = FEATURES.autoEdit && autopilot() && !manual;
  if (auto) { Object.assign(su, VIRAL_SETUP, { focus: (state.settings.autopilotFocus || '').trim() }, format && FORMATS[format] ? { editFormat: format } : {}); summary(); return start(); }
  page.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) start(); });
}

/* ---------------- Analysis ---------------- */
function formatPicker(cur, onPick) {
  const wrap = h('div', { class: 'fmt-grid', role: 'radiogroup' });
  const draw = () => wrap.replaceChildren(...mainFormats(cur).map(([k, f]) => h('button', { class: `fmt ${k === cur ? 'on' : ''}`, role: 'radio', 'aria-checked': String(k === cur), onclick: () => { cur = k; draw(); onPick(k); } }, h('b', {}, f.label), h('span', {}, f.desc))));
  draw(); return wrap;
}
/* ---------------- Processing queue (runs in the background, whatever page is open) ---------------- */
const qOrder = (a, b) => (a.queuedAt || 0) - (b.queuedAt || 0);
const pendingQueue = () => state.projects.filter((x) => (x.status === 'queued' || x.status === 'analysing') && x.mediaKey).sort(qOrder);
const runner = { p: null, st: null, logs: [], ctrl: null, t0: 0, subs: new Set(), stats: { videos: 0, clips: 0, failed: 0 } };
const emit = (type, data) => { for (const f of [...runner.subs]) f(type, data); updateQueuePill(); };
function batchPos(p) {
  const all = p.batch ? state.projects.filter((x) => x.batch === p.batch).sort(qOrder) : [p];
  return all.length > 1 ? { i: all.indexOf(p) + 1, n: all.length } : null;
}
const progressOf = (st) => STAGES.reduce((a, s) => a + s.w * (!st || st[s.id].state === 'wait' ? 0 : st[s.id].p), 0);
function busyLabel(p) { const b = batchPos(p); return `${b ? `Video ${b.i} of ${b.n}: ` : 'Processing '}${p.title}`; }

async function runQueue() {
  if (runner.p) return;
  for (let p = pendingQueue()[0]; p; p = pendingQueue()[0]) {
    Object.assign(runner, { p, st: null, logs: [], ctrl: new AbortController(), t0: performance.now() });
    p.status = 'analysing'; await saveProject(p);
    window.native?.setBusy(true, busyLabel(p), state.settings.keepAwake !== false);
    emit('start', p);
    try {
      const subtitleFile = p.subtitles ? new File([p.subtitles.text], p.subtitles.name) : null;
      const { signal } = runner.ctrl;
      const job = runPipeline(p, { file: null, subtitleFile, settings: state.settings, signal,
        onStage: (st) => { runner.st = st; if (!runner.raf) runner.raf = setTimeout(() => { runner.raf = 0; emit('stage', runner.st); }, 100); },
        onLog: (m) => { runner.logs.push(m); emit('log', m); } });
      job.catch(() => {}); // after a stop it winds down on its own and saves nothing
      // Stop and Delete answer at once, without waiting for the current step to finish
      await Promise.race([job, new Promise((_, rej) => signal.addEventListener('abort', () => rej(new DOMException('Cancelled', 'AbortError')), { once: true }))]);
      delete p.error; delete p.retries; await saveProject(p);
      runner.stats.videos++; runner.stats.clips += p.clips.length;
      if (FEATURES.autoEdit && p.clips.length && window.native && (p.setup?.autoSave ?? state.settings.autoSave) !== false) exportAll(p, { auto: true });
      emit('done', p);
    } catch (e) {
      if (e.name === 'AbortError' && runner.ctrl.signal.reason === 'deleted') { emit('deleted', p); continue; }
      if (e.name === 'AbortError') {
        // stopped by you: everything waiting is paused, with progress kept for later
        for (const q of pendingQueue()) { q.status = 'incomplete'; await saveProject(q); }
        emit('stopped', p); break;
      }
      console.error(e);
      // a one-off failure (memory, a decoder hiccup): carry on from the last saved step by itself
      if ((p.retries || 0) < 2 && p.status !== 'deleted') {
        p.retries = (p.retries || 0) + 1; p.status = 'queued'; await saveProject(p);
        emit('log', `Something went wrong (${e.message}) — carrying on from the last saved step (try ${p.retries + 1} of 3)`);
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      p.status = 'incomplete'; p.error = e.message; await saveProject(p);
      runner.stats.failed++; emit('failed', { p, e });
      toast(`“${p.title}” couldn’t be processed: ${e.message}`, 'error', 6000);
    }
  }
  const { videos, clips, failed } = runner.stats;
  runner.p = null; runner.stats = { videos: 0, clips: 0, failed: 0 };
  window.native?.setBusy(false, '');
  if ((videos || failed) && state.settings.notifyDone !== false) {
    window.native?.notify(failed && !videos ? 'Processing failed' : `${videos} video${videos === 1 ? '' : 's'} finished`,
      `${clips} clip${clips === 1 ? '' : 's'} ready${failed ? ` · ${failed} video${failed === 1 ? '' : 's'} couldn’t be processed` : ''}`);
  }
  emit('idle');
}
function stopQueue() { runner.ctrl?.abort(); }
function confirmDelete(p) {
  modal('Delete project?', h('p', { class: 'muted' }, `“${p.title}” and its clips will be removed from this device.${runner.p?.id === p.id ? ' Processing stops straight away.' : ''} Exported files are not affected.`),
    [{ label: 'Cancel' }, { label: 'Delete', primary: true, onClick: () => { removeProject(p); go('home', {}, { replace: true }); } }]);
}
// Deleting the video that's processing cancels it right away; the queue moves on to the next one
async function removeProject(p) {
  p.status = 'deleted'; // so the queue never picks it up again
  if (runner.p?.id === p.id) runner.ctrl?.abort('deleted');
  state.projects = state.projects.filter((x) => x.id !== p.id); // gone from screen at once; files are erased in the background
  await deleteProject(p).catch((e) => toast(`Couldn’t fully remove “${p.title}”: ${e.message}`, 'error', 5000));
}
async function resumeProject(p) {
  p.status = 'queued'; p.queuedAt = Date.now(); delete p.error; await saveProject(p);
  runQueue();
  go('analysis', { id: p.id }, { replace: true });
}

// Title-bar pill: what's processing, from any page
const qpill = h('button', { class: 'qpill', hidden: true, 'aria-label': 'Open the video being processed', onclick: () => runner.p && go('analysis', { id: runner.p.id }) }, h('i', { class: 'spin' }), h('span'), h('b', { class: 'mono' }));
function updateQueuePill() {
  const p = runner.p; qpill.hidden = !p || current?.name === 'analysis';
  if (!p) return;
  const b = batchPos(p);
  qpill.querySelector('span').textContent = b ? `Video ${b.i} of ${b.n}` : 'Processing';
  qpill.querySelector('b').textContent = `${Math.round(progressOf(runner.st) * 100)}%`;
  qpill.title = busyLabel(p);
}

async function analysis(page, { id }) {
  const p = state.projects.find((x) => x.id === id);
  if (!p) return go('home');
  const meta = h('div', { class: 'an-meta rise' },
    h('div', { class: 'an-thumb' }, p.thumb ? h('img', { src: p.thumb, alt: '' }) : h('div', { class: 'thumb-ph' }, icon('film', 26)), h('div', { class: 'scanline' })),
    h('h2', {}, p.title), h('div', { class: 'muted small' }, p.source?.type === 'youtube' ? `YouTube · ${p.source.author || 'Unknown channel'}` : p.fileName || 'Local file'),
    p.source?.url ? h('button', { class: 'link-btn', onclick: () => window.native ? window.native.openExternal(p.source.url) : open(p.source.url) }, icon('external', 14), 'Open on YouTube') : null);


  // stopped or failed earlier: the video and its progress are kept, so it can carry on
  if (!(runner.p?.id === id) && !pendingQueue().includes(p) && p.mediaKey && p.status !== 'ready') {
    page.append(h('div', { class: 'an-layout' }, meta, h('div', { class: 'an-side rise', style: { '--d': '80ms' } },
      h('div', { class: 'callout' }, h('div', { class: 'callout-ic' }, icon('clock', 18)), h('div', {},
        h('h3', {}, 'Processing paused'),
        h('p', { class: 'muted' }, p.error ? `It stopped with an error: ${p.error}` : 'Progress so far is saved. Resume and clipd carries on from where it stopped.'),
        h('div', { class: 'row gap-s wrap big-choose' }, h('button', { class: 'btn primary', onclick: () => resumeProject(p) }, icon('play', 15), 'Resume processing')))),
      setupChips(p))));
    return;
  }
  if (!p.mediaKey) {
    let subs = null;
    const subPick = h('button', { class: 'btn ghost sm', onclick: (e) => { e.stopPropagation(); const i = h('input', { type: 'file', accept: '.srt,.vtt' }); i.onchange = () => { subs = i.files[0]; subPick.textContent = `✓ ${subs.name}`; }; i.click(); } }, 'Add captions file (optional)');
    page.append(h('div', { class: 'an-layout' }, meta, h('div', { class: 'an-side rise', style: { '--d': '80ms' } },
      h('div', { class: 'callout' }, h('div', { class: 'callout-ic' }, icon('film', 18)), h('div', {},
        h('h3', {}, 'Now choose the video file'),
        h('p', { class: 'muted' }, 'clipd can’t download videos from YouTube — that’s against YouTube’s rules. Choose the file on your computer and clipd does the rest: finds the moments, cuts the clips, adds captions and music.'),
        h('p', { class: 'muted small' }, 'Your own video? Download it from YouTube Studio → Content → ⋮ → Download.'),
        h('div', { class: 'row gap-s wrap big-choose' },
          h('button', { class: 'btn primary', onclick: () => { const i = h('input', { type: 'file', accept: 'video/*,.mkv,.mov' }); i.onchange = () => i.files[0] && startFiles([i.files[0]], p, subs); i.click(); } }, icon('upload', 16), 'Choose video file'),
          h('button', { class: 'btn ghost', onclick: () => (window.native ? window.native.openExternal('https://studio.youtube.com') : open('https://studio.youtube.com')) }, icon('external', 15), 'Open YouTube Studio')))),
      dropZone('Or drop it here', 'MP4, MOV, MKV or WebM', 'video/*,.mkv,.mov', (f) => startFiles([f], p, subs), subPick),
      FEATURES.autoEdit ? null : h('div', { class: 'callout fd-caponly' }, h('div', { class: 'callout-ic' }, icon('captions', 18)), h('div', {},
        h('h3', {}, 'No video file? Rank from captions'),
        p.source?.caps === 'not-yours' ? h('p', { class: 'note small' }, `This video is on ${p.source.author || 'another channel'}, not a channel you’ve connected. YouTube only lets a video’s owner read its captions, so Clipd can’t rank it without the file or captions from the creator.`)
          : p.source?.type === 'youtube' && window.native?.yt?.captions ? h('div', { class: 'row gap-s wrap' }, h('button', { class: 'btn primary sm', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; const okk = await ownCaptions(p, (t) => (b.textContent = t)).catch(() => false); if (okk) go('discovery', { id: p.id }); else { b.disabled = false; b.textContent = 'Get captions from my channel'; if (!p.source.caps) { toast('Connect your YouTube channel first', 'error'); go('channel'); } else if (p.source.caps === 'not-yours' || p.source.caps === 'reconnect') go('analysis', { id: p.id }, { replace: true }); } } }, icon('youtube', 15), 'Get captions from my channel')) : null,
        h('p', { class: 'muted' }, 'Clipd can’t read another channel’s captions. Add your own SRT/VTT (for your video: YouTube Studio → Subtitles → ⋮ → Download) and the Finder ranks moments from what’s said. Results are labelled transcript-only; editing and export need the original file.'),
        h('div', { class: 'row gap-s wrap' }, h('button', { class: 'btn ghost', onclick: () => { const i = h('input', { type: 'file', accept: '.srt,.vtt' }); i.onchange = async () => { const f = i.files[0]; if (!f) return; try { await runTranscriptOnly(p, await f.text(), f.name); go('discovery', { id: p.id }); } catch (e) { toast(`Couldn’t read that captions file: ${e.message}`, 'error'); } }; i.click(); } }, icon('upload', 15), 'Choose SRT/VTT'),
          p.finder ? h('button', { class: 'btn ghost', onclick: () => go('discovery', { id: p.id }) }, 'See transcript-only results') : null))))));
    return;
  }

  // waiting its turn in the queue
  if (runner.p && runner.p.id !== id) {
    const pos = pendingQueue().filter((x) => x.id !== runner.p.id).indexOf(p) + 1;
    page.append(h('div', { class: 'an-layout' }, meta, h('div', { class: 'an-side rise', style: { '--d': '80ms' } },
      h('div', { class: 'callout' }, h('div', { class: 'callout-ic' }, icon('clock', 18)), h('div', {},
        h('h3', {}, pos > 0 ? `In the queue · ${pos === 1 ? 'next up' : `#${pos}`}` : 'In the queue'),
        h('p', { class: 'muted' }, `Videos are processed one at a time. Now working on “${runner.p.title}”.`),
        h('div', { class: 'row gap-s wrap big-choose' }, h('button', { class: 'btn ghost', onclick: () => go('analysis', { id: runner.p.id }) }, 'See progress')))),
      setupChips(p))));
    return;
  }
  if (!runner.p) runQueue();

  const rows = STAGES.map((s, i) => h('div', { class: 'stage', style: { '--i': i }, 'data-id': s.id },
    h('span', { class: 'st-ic' }, h('i', { class: 'spin' }), icon('check', 14)), h('div', { class: 'grow' }, h('div', { class: 'row between' }, h('span', { class: 'st-l' }, s.label), h('span', { class: 'st-p mono muted small' })), h('div', { class: 'st-note muted small' }), h('div', { class: 'st-bar' }, h('i')))));
  const overall = h('div', { class: 'overall' }, h('div', { class: 'row between' }, h('span', { class: 'strong' }), h('span', { class: 'mono pct' }, '0%')), h('div', { class: 'progress big' }, h('i')));
  const logBox = h('div', { class: 'log muted small' }, runner.logs.map((m) => h('div', {}, m)));
  const b = batchPos(p), label = b ? `Video ${b.i} of ${b.n}` : 'Analysing';
  overall.querySelector('.strong').textContent = label;
  const stop = h('button', { class: 'btn ghost sm', title: 'Progress is kept — resume any time', onclick: stopQueue }, pendingQueue().length > 1 ? 'Stop queue' : 'Stop');
  const awake = h('div', { class: 'note' }, icon('info', 16), h('span', {}, window.native
    ? 'You can close this window or keep working — clipd carries on in the tray and keeps the computer awake. Closing the laptop lid or shutting down pauses it; progress is saved and it resumes next time clipd opens.'
    : 'Keep this tab open while processing.'));
  page.append(h('div', { class: 'an-layout' }, meta, h('div', { class: 'an-side rise', style: { '--d': '80ms' } }, overall, h('div', { class: 'stages' }, rows), logBox, h('div', { class: 'row between' }, h('button', { class: 'btn ghost sm an-del', title: 'Stop and delete this video', onclick: () => confirmDelete(p) }, icon('trash', 14), 'Delete'), stop), awake, setupChips(p))));
  const draw = (st) => {
    if (!st) return;
    const th = meta.querySelector('.an-thumb');
    if (p.thumb && !th.querySelector('img')) { th.querySelector('.thumb-ph')?.remove(); th.prepend(h('img', { src: p.thumb, alt: '', class: 'fade-in' })); meta.querySelector('h2').textContent = p.title; }
    STAGES.forEach((s, i) => {
      const r = rows[i], x = st[s.id];
      r.className = `stage ${x.state}`;
      r.querySelector('.st-bar i').style.transform = `scaleX(${x.p})`;
      r.querySelector('.st-p').textContent = x.state === 'run' ? `${Math.round(x.p * 100)}%` : x.state === 'skip' ? 'skipped' : '';
      r.querySelector('.st-note').textContent = x.note || '';
    });
    const tot = progressOf(st);
    overall.querySelector('.progress i').style.transform = `scaleX(${tot})`;
    overall.querySelector('.pct').textContent = `${Math.round(tot * 100)}%`;
    const el = (performance.now() - runner.t0) / 1000;
    if (tot > 0.08 && tot < 1) overall.querySelector('.strong').textContent = `${label} · about ${fmtDur(Math.max(1, el / tot - el))} left`;
  };
  draw(runner.st);
  const sub = async (type, data) => {
    if (!page.isConnected) return runner.subs.delete(sub);
    if (type === 'stage') draw(data);
    else if (type === 'log') logBox.append(h('div', {}, data));
    else if (type === 'start' && data.id !== id) { runner.subs.delete(sub); go('analysis', { id: data.id }, { replace: true }); }
    else if (type === 'failed' && data.p.id === id) { logBox.append(h('div', { class: 'err' }, data.e.message)); }
    else if (type === 'stopped') { runner.subs.delete(sub); toast('Stopped — progress is saved. Resume from the project any time.'); go('home'); }
    else if (type === 'done' && data.id === id) {
      overall.querySelector('.strong').textContent = 'Done';
      page.querySelector('.an-layout').classList.add('complete');
      if (!pendingQueue().length) { runner.subs.delete(sub); await new Promise((r) => setTimeout(r, reducedMotion() ? 0 : 700)); if (page.isConnected) go('discovery', { id }, { replace: true }); }
    } else if (type === 'idle') { runner.subs.delete(sub); if (page.isConnected && p.status !== 'ready') { stop.textContent = 'Back home'; stop.onclick = () => go('home'); } }
  };
  runner.subs.add(sub);
}

// What was chosen on the setup screen, shown while processing
function setupChips(p) {
  const su = p.setup; if (!su) return null;
  const chips = [PLATFORMS[su.platform]?.label, CONTENT[su.content]?.label !== 'Auto' ? CONTENT[su.content]?.label : null, FORMATS[su.editFormat]?.label, su.count === 'auto' ? null : `${su.count} clips`, su.length === 'auto' ? null : LENGTHS[su.length]?.label,
    ZOOM_STYLES[su.zoomStyle]?.label ? `${ZOOM_STYLES[su.zoomStyle].label} zoom` : null, su.sfx && su.editFormat !== 'simple' ? 'Sound effects' : null, su.music ? 'Music' : null].filter(Boolean);
  return h('div', { class: 'cap-panel su-chips' }, h('div', { class: 'psec-title' }, 'Your setup'), h('div', { class: 'row gap-s wrap' }, chips.map((c) => h('span', { class: 'chip' }, c))));
}

/* ---------------- Clip discovery ---------------- */
const byTypes = (ts) => (a, b) => (ts.includes(b.type) - ts.includes(a.type)) || b.scores.total - a.scores.total;
const SORTS = { viral: ['Highest viral potential', (a, b) => b.scores.total - a.scores.total], funny: ['Funniest', (a, b) => b.scores.comedy - a.scores.comedy],
  emotional: ['Most emotional', (a, b) => b.scores.emotion - a.scores.emotion], controversial: ['Most controversial', byTypes(['hottake'])],
  gaming: ['Gaming highlights', byTypes(['action', 'hype', 'reaction'])], story: ['Best storytelling', byTypes(['story', 'emotional'])],
  surprising: ['Most surprising', (a, b) => (b.scores.unexpected ?? 0) - (a.scores.unexpected ?? 0)], retention: ['Highest retention', (a, b) => b.scores.retention - a.scores.retention], hook: ['Best hooks', (a, b) => b.scores.hook - a.scores.hook], engaging: ['Most engaging', (a, b) => (b.scores.hook + b.scores.retention) - (a.scores.hook + a.scores.retention)], short: ['Shortest', (a, b) => timelineDur(a.edit) - timelineDur(b.edit)], long: ['Longest', (a, b) => timelineDur(b.edit) - timelineDur(a.edit)] };
let sortKey = 'viral';
// Older projects (or ones framed before face finding improved): re-check framing once, in the background.
const framing = new Set();
async function checkFraming(p, redraw) {
  if ((p.framingV || 0) >= FRAMING_V || framing.has(p.id) || runner.p || !p.mediaKey || state.settings.speakerCamera === false || !p.clips.length) return;
  framing.add(p.id);
  const t = toast('Checking the framing of these clips so every speaker stays in shot…', 'info', 60000);
  try {
    const n = await refreshFraming(p, state.settings);
    t?.remove?.();
    toast(n ? `Framing fixed on ${n} clip${n === 1 ? '' : 's'}` : 'Framing checked — every clip was already fine', 'ok');
    redraw();
  } catch (e) { t?.remove?.(); console.warn('framing check failed', e); }
  framing.delete(p.id);
}
async function discovery(page, { id }) {
  const p = state.projects.find((x) => x.id === id);
  if (!p) return go('home');
  if (!FEATURES.autoEdit && p.finder) return page.append(finderView(p, { go }));
  const url = await blobURL(p.mediaKey);
  const grid = h('div', { class: 'clip-grid' });
  let typeKey = 'all';
  const draw = () => {
    const list = [...p.clips].filter((c) => typeKey === 'all' || (c.type || 'funny') === typeKey).sort(SORTS[sortKey][1]);
    grid.replaceChildren(...list.map((c, i) => clipCard(p, c, i, url)));
    if (!list.length && viralEmpty(p)) grid.append(viralEmpty(p));
    else if (!list.length) grid.append(h('div', { class: 'empty' }, icon('smile', 28), h('h3', {}, 'No strong moments found'), h('p', { class: 'muted' }, 'Try another filter, or add a transcript (SRT/VTT) so insights, stories and hot takes can be found from what’s said.')));
  };
  const sorter = h('label', { class: 'sort-sel' }, h('span', { class: 'muted small' }, 'Show'), h('select', { 'aria-label': 'Sort clips', onchange: (e) => { sortKey = e.target.value; draw(); } }, Object.entries(SORTS).map(([k, [l]]) => h('option', { value: k, selected: k === sortKey }, l))));
  const projects = state.projects.filter((x) => x.status === 'ready');
  page.append(
    h('div', { class: 'disc-head rise' },
      h('div', {}, projects.length > 1 ? h('select', { class: 'proj-sel', onchange: (e) => go('discovery', { id: e.target.value }, { replace: true }) }, projects.map((x) => h('option', { value: x.id, selected: x.id === p.id }, x.title))) : h('h1', {}, p.title),
        h('div', { class: 'muted small stats' }, `${p.clips.length} clips`, h('span', {}, '·'), `${fmtTime(p.duration)} source`, h('span', {}, '·'), p.genre ? h('span', { title: `Detected from speech, speakers and motion (${p.genre.confidence}% sure). Moments are chosen and weighted for this kind of video.` }, p.genre.label) : null, p.genre ? h('span', {}, '·') : null, p.transcriptSource ? `Transcript: ${({ api: 'speech-to-text', local: 'on-device', file: 'subtitle file' })[p.transcriptSource]}` : 'Audio & visual analysis (no transcript)')),
      h('div', { class: 'row gap-s' }, h('button', { class: 'btn ghost sm', title: 'Save every clip’s data (timestamps, scores, reasons, captions) as a JSON file', onclick: () => saveClipData(p) }, icon('export', 15), 'Clip data'), h('button', { class: 'btn ghost sm', onclick: () => scratchModal(p, url) }, icon('edit', 15), 'Edit from scratch'), sorter)),
    exportBar(p),
    aiReportCard(p),
    typeChips(p, (k) => { typeKey = k; draw(); }),
    h('div', { class: 'disclaimer muted small rise', style: { '--d': '60ms' } }, icon('info', 14), 'Viral potential scores are estimates based on detected signals, not guarantees of performance.'),
    grid);
  draw();
  const onSeo = () => (grid.isConnected ? draw() : document.removeEventListener('clipd:seo', onSeo));
  if (FEATURES.autoEdit) checkFraming(p, () => grid.isConnected && draw());
  document.addEventListener('clipd:seo', onSeo);
  // older projects: write titles & hashtags once
  if (p.clips.some((c) => !c.seo)) {
    const an = await loadAnalysis(p.id);
    const { seoForClips } = await import('./seo.js');
    await seoForClips(p.clips.filter((c) => !c.seo), { project: p, tr: an?.tr, settings: state.settings });
    await saveProject(p); if (grid.isConnected) draw();
  }
}
function typeChips(p, onPick) {
  const counts = {}; p.clips.forEach((c) => { const t = c.type || 'funny'; counts[t] = (counts[t] || 0) + 1; });
  const keys = Object.keys(TYPES).filter((k) => counts[k]);
  if (keys.length < 2) return null;
  const wrap = h('div', { class: 'type-chips rise', style: { '--d': '50ms' } });
  const btn = (k, label, n) => h('button', { class: k === 'all' ? 'on' : '', onclick: (e) => { $$('button', wrap).forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); onPick(k); } }, label, h('b', {}, n));
  wrap.append(btn('all', 'All', p.clips.length), ...keys.map((k) => btn(k, TYPES[k].label, counts[k])));
  return wrap;
}
async function applyCaptionStyle(p, k) {
  const an = await loadAnalysis(p.id);
  p.captionPreset = k;
  for (const c of p.clips) {
    const key = k === 'auto' ? ((c.genre === 'finance' && p.editFormat !== 'finance' ? 'financeValue' : null) || FORMATS[p.editFormat]?.caption || TYPE_CAPTIONS[c.type] || 'stream') : k, st = { ...CAPTION_PRESETS[key], ...(c.type === 'compilation' ? { size: 46 } : {}) };
    const e = c.edit;
    e.captions.preset = key; e.captions.style = { ...st };
    if (an?.tr) { e.captions.enabled = true; e.captions.items = captionItems(an.tr, e, st, an.D); }
  }
  await saveProject(p);
  return !!an?.tr;
}
async function applyFormat(p, fmt) {
  const an = await loadAnalysis(p.id);
  if (!an) return null;
  const s = state.settings;
  p.editFormat = fmt;
  p.clips = p.clips.filter((c) => c.type !== 'compilation');
  const proj = { ...p, settingsAspect: s.defaultAspect, captionPreset: p.captionPreset || s.captionPreset, editFormat: fmt };
  for (const c of p.clips) {
    c.versions ||= [];
    if (c.edit) c.versions.push({ id: uid(), label: 'Before format change', at: Date.now(), edit: structuredClone(c.edit) });
    c.edit = buildEdit({ clip: c, project: proj, A: an.A, D: an.D, V: an.V, tr: an.tr });
    c.versions.push({ id: uid(), label: `${FORMATS[fmt].label} edit`, at: Date.now(), edit: structuredClone(c.edit) });
  }
  if (fmt === 'ranking') {
    const comp = buildRanking({ project: p, clips: [...p.clips].sort((a, b) => (b.scores?.total ?? 0) - (a.scores?.total ?? 0)), D: an.D, tr: an.tr });
    if (comp) { comp.versions = [{ id: uid(), label: 'AI edit', at: Date.now(), edit: structuredClone(comp.edit) }]; p.clips.unshift(comp); }
  }
  await saveProject(p);
  return p.clips.length;
}
// Post many clips to YouTube: the best version of each moment, one upload at a time, each with its own 30-minute submit alert
async function postAllModal(p) {
  const st = await window.native.yt.status().catch(() => ({}));
  if (!st.connected || !st.canUpload) return modal('Post to YouTube', h('p', { class: 'muted' }, st.connected ? 'Reconnect your channel on the Channel page to allow uploads — clipd only asked to read stats before.' : 'Connect your YouTube channel on the Channel page first. Uploading needs the advanced sign-in there.'), [{ label: 'Close' }, { label: 'Open Channel', primary: true, onClick: () => go('channel') }]);
  const d = await earnData();
  const camps = [...d.campaigns].sort((a, b) => (b.chosen ? 1 : 0) - (a.chosen ? 1 : 0));
  const queued = new Set(queueState().items.filter((x) => x.state === 'waiting' || x.state === 'uploading' || x.state === 'done').map((x) => x.clipId));
  // best version of each moment: variations share hookOf
  const best = new Map();
  for (const c of p.clips) { const k = c.hookOf || c.id, b = best.get(k); if (!b || (c.scores?.total || 0) > (b.scores?.total || 0)) best.set(k, c); }
  const picked = new Set([...best.values()].filter((c) => !queued.has(c.id)).map((c) => c.id));
  const count = h('strong', {});
  const sync = () => { count.textContent = `${picked.size} clip${picked.size === 1 ? '' : 's'}`; addBtn.disabled = !picked.size; };
  const rows = [...p.clips].sort((a, b) => (b.scores?.total || 0) - (a.scores?.total || 0)).map((c) => {
    const cb = h('input', { type: 'checkbox', checked: picked.has(c.id), disabled: queued.has(c.id), onchange: (e) => { e.target.checked ? picked.add(c.id) : picked.delete(c.id); sync(); } });
    return h('label', { class: 'pq-row' }, cb, h('img', { src: c.thumb, alt: '' }), h('div', { class: 'grow' }, h('div', { class: 'ellipsis' }, c.title), h('div', { class: 'muted small' }, [c.hookLabel || 'Original', `${Math.round(c.end - c.start)}s`, queued.has(c.id) ? 'already queued' : null].filter(Boolean).join(' · '))), h('span', { class: 'score-pill' }, c.scores?.total ?? '—'));
  });
  const camp = h('select', {}, h('option', { value: '' }, 'No campaign'), camps.map((c) => h('option', { value: c.id, selected: c.chosen }, c.f.name)));
  const gap = h('select', {}, [[10, 'Every 10 minutes'], [20, 'Every 20 minutes'], [30, 'Every 30 minutes'], [60, 'Every hour']].map(([v, l]) => h('option', { value: v, selected: v === (queueState().gapMin || 20) }, l)));
  const priv = h('select', {}, [['studio', 'Publish in Studio'], ['public', 'Public'], ['unlisted', 'Unlisted'], ['private', 'Private']].map(([v, l]) => h('option', { value: v }, l)));
  const addBtn = h('button', { class: 'btn primary', onclick: async () => {
    const entries = p.clips.filter((c) => picked.has(c.id)).map((clip) => ({ project: p, clip }));
    const n = await queueAdd(entries, { gapMin: +gap.value, campaignId: camp.value || null, privacy: priv.value });
    m.close(); toast(`${n} clip${n === 1 ? '' : 's'} queued — clipd uploads them while it’s open and alerts you to submit each one`, 'ok', 6000);
  } }, icon('upload', 15), 'Queue uploads');
  const m = modal('Post to YouTube', h('div', { class: 'stack' },
    h('p', { class: 'muted small' }, 'The best version of each moment is picked, so you don’t post near-duplicates. Each upload starts a 30-minute alert to submit it to the campaign.'),
    h('div', { class: 'pq-opts' }, h('div', { class: 'field' }, h('label', {}, 'Campaign'), camp), h('div', { class: 'field' }, h('label', {}, 'Spacing'), gap), h('div', { class: 'field' }, h('label', {}, 'Visibility'), priv)),
    h('div', { class: 'pq-list' }, rows),
    h('div', { class: 'row between wrap gap-s' }, h('span', { class: 'muted small' }, 'About 6 uploads a day fit your Google app’s quota — the rest wait for the next day.'), h('div', { class: 'row gap-s' }, count, addBtn))));
  m.el.querySelector('.modal').classList.add('wide');
  sync();
}
function exportBar(p) {
  if (!p.clips.length) return null;
  const bar = h('div', { class: 'progress' }, h('i'));
  const ready = `${p.clips.length} clips ready — edited, captioned${p.clips.some((c) => c.edit.music) ? ', with music' : ''}.`;
  const label = h('div', { class: 'muted small' }, p.exportedAt ? `${ready} Saved ${ago(p.exportedAt)}.` : ready);
  const folder = h('div', { class: 'row gap-s wrap' }, h('button', { class: 'link-btn folder', title: 'Open this video’s clips folder', onclick: () => window.native?.openClips(clipFolder(p)) }, icon('folder', 14), folderLabel(p)),
    state.settings.categoryFolders !== false ? h('button', { class: 'link-btn folder', title: 'All clips from every video, sorted into Funny, Hype, Insights, Stories…', onclick: () => window.native?.openClips([CATEGORY_ROOT]) }, icon('grid', 14), 'By category') : null);
  const btn = h('button', { class: 'btn primary', 'data-magnetic': '', onclick: () => { exportAll(p); bind(); } }, icon('export', 16), p.exportedAt ? 'Save all again' : 'Save all clips');
  const postBtn = window.native?.yt ? h('button', { class: 'btn ghost', onclick: () => postAllModal(p) }, icon('youtube', 16), 'Post to YouTube') : null;
  const capBtn = h('button', { class: 'btn ghost', onclick: () => {
    let pick = !p.captionPreset || p.captionPreset === 'auto' ? 'auto' : presetKey(p.captionPreset);
    modal('Caption style for all clips', h('div', { class: 'stack' }, h('div', { class: 'muted small' }, 'Applies to every clip in this video. You can still change single clips in the editor.'), h('div', { class: 'cap-modal' }, captionPicker({ value: pick, auto: true, onPick: (k) => (pick = k) }))),
      [{ label: 'Cancel' }, { label: 'Apply to all', primary: true, onClick: async () => {
        const hasTr = await applyCaptionStyle(p, pick);
        toast(hasTr ? `Captions set to ${pick === 'auto' ? 'Auto' : CAPTION_PRESETS[pick].label}` : 'Style saved — this video has no transcript yet, so captions will appear once one is added', hasTr ? 'ok' : 'info', 4500);
        if (p.exportedAt) label.textContent = 'Caption style changed — press “Save all again” to update the saved clips.';
      } }]).el.querySelector('.modal').classList.add('wide');
  } }, icon('captions', 16), 'Caption style');
  const fmtBtn = h('button', { class: 'btn ghost', onclick: () => {
    let pick = p.editFormat || state.settings.editFormat || 'auto';
    modal('Editing format', h('div', { class: 'stack' }, h('div', { class: 'muted small' }, 'Re-edits every clip in this video in the chosen format. Manual changes made in the editor are kept as an earlier version.'), formatPicker(pick, (k) => (pick = k))),
      [{ label: 'Cancel' }, { label: 'Apply', primary: true, onClick: async () => {
        const n = await applyFormat(p, pick);
        if (n == null) return toast('Analysis data for this video is missing — analyse it again to change the format', 'error', 5000);
        toast(`${FORMATS[pick].label}: ${n} clip${n === 1 ? '' : 's'} re-edited`, 'ok');
        go('discovery', { id: p.id }, { replace: true });
      } }]).el.querySelector('.modal').classList.add('wide');
  } }, icon('film', 16), FORMATS[p.editFormat]?.label || 'Format');
  let unwatch = () => {};
  const bind = () => {
    unwatch();
    unwatch = watchExport(p.id, (j) => {
      bar.classList.toggle('run', !j.done);
      bar.firstChild.style.transform = `scaleX(${j.frac})`;
      label.textContent = j.text; btn.disabled = !j.done;
      if (j.done && j.ok) btn.lastChild.textContent = 'Save all again';
    });
  };
  if (exportJob(p.id)) bind();
  const el = h('div', { class: 'export-all rise', style: { '--d': '40ms' } }, h('div', { class: 'grow stack', style: { gap: '8px' } }, label, bar, window.native && !window.native.mobile && !window.native.web ? folder : null), FEATURES.autoEdit ? fmtBtn : null, FEATURES.autoEdit ? capBtn : null, postBtn, btn);
  return el;
}
function seoRow(p, c) {
  const el = h('button', { class: 'cc-seo', title: 'Choose the title and your 3 hashtags', onclick: () => openSeo(p, c, (all) => (all ? document.dispatchEvent(new CustomEvent('clipd:seo')) : el.replaceWith(seoRow(p, c)))) });
  if (!c.seo) { el.append(h('span', { class: 'muted small' }, 'Title & hashtags: being written…')); return el; }
  el.append(h('div', { class: 'cc-seo-t ellipsis' }, c.seo.title), h('div', { class: 'cc-seo-tags' }, (c.seo.picked || []).map((t) => h('span', {}, t)), h('span', { class: 'cc-seo-edit' }, icon('edit', 12), 'Change')));
  return el;
}
// Intro → build-up → payoff, to scale, so you can see each clip tells a whole story
function storyBar(c) {
  const st = c.story; if (!st) return null;
  const len = Math.max(1, c.end - c.start), a = (st.intro[1] - c.start) / len, b = (st.payoff - st.intro[1]) / len, e = Math.max(0.04, 1 - a - b);
  return h('div', { class: 'cc-story', title: `Story structure ${st.score}/100: intro, build-up, payoff and ending` },
    h('div', { class: 'cc-story-bar' }, h('i', { class: 'in', style: { flex: a } }), h('i', { class: 'mid', style: { flex: Math.max(0.04, b) } }), h('i', { class: 'end', style: { flex: e } })),
    h('div', { class: 'cc-story-lbl' }, h('span', {}, 'Intro'), h('span', {}, 'Build-up'), h('span', {}, 'Payoff')));
}
// Post order: the strongest moments (not their extra versions) first
function postRank(p, c) {
  if (c.manual || c.hookOf || c.type === 'compilation') return null; // shown once per moment, on its original
  const base = p.clips.filter((x) => !x.hookOf && !x.manual && x.type !== 'compilation').sort((a, b) => b.scores.total - a.scores.total);
  const i = base.findIndex((x) => x.id === c.id);
  return i >= 0 && i < 3 ? i + 1 : null;
}
// Review: skip a clip you don't want (its saved file, if any, stays in your folder)
// Feedback that changes future ranking (analysis.prefBoost): kept = exported or posted, rejected = skipped.
// Counted once per clip, by the kind of moment.
async function notePref(c, kind, undo = false) {
  if (!c.type || c.manual) return;
  const P = (state.settings.prefs ||= { types: {}, seen: {} }); P.types ||= {}; P.seen ||= {};
  const id = c.hookOf || c.id, t = (P.types[c.type] ||= { a: 0, r: 0 });
  if (undo) { if (P.seen[id] === kind) { t[kind] = Math.max(0, t[kind] - 1); delete P.seen[id]; } }
  else { if (P.seen[id] === kind) return; if (P.seen[id]) t[P.seen[id]] = Math.max(0, t[P.seen[id]] - 1); P.seen[id] = kind; t[kind]++; }
  const ks = Object.keys(P.seen); if (ks.length > 2000) for (const k of ks.slice(0, ks.length - 2000)) delete P.seen[k];
  await setSettings(state.settings);
}
const scoreBand = (v) => (v >= 90 ? 'Exceptional potential' : v >= 80 ? 'Strong potential' : v >= 70 ? 'Promising' : v >= 60 ? 'Average' : 'Below the usual bar');
// Structured data for every clip: what was found, where, why, and how it was edited
async function saveClipData(p) {
  const { profileForClip } = await import('./music.js');
  const an = await loadAnalysis(p.id).catch(() => null);
  const words = an?.tr?.words || [];
  const say = (a, b) => words.filter((w) => w.t0 >= a - 0.05 && w.t1 <= b + 0.05).map((w) => w.w).join(' ').replace(/\s+/g, ' ').trim();
  const clips = p.clips.filter((c) => c.type !== 'compilation').map((c) => {
    const e = c.edit || {}, start = Math.max(0, Math.min(c.start, p.duration || c.start)), end = Math.max(start, Math.min(c.end, p.duration || c.end));
    return {
      id: c.id, versionOf: c.hookOf || null, version: c.hookLabel || null, start: +start.toFixed(2), end: +end.toFixed(2),
      hookAt: c.hookAt ?? +start.toFixed(2), payoffAt: c.payoffAt ?? c.peak ?? null, title: c.title, category: c.category, type: c.type, contentType: p.genre?.label || null,
      transcript: say(start, end) || null, score: c.scores?.total ?? null, band: c.scores ? scoreBand(c.scores.total) : null, confidence: c.scores?.confidence ?? null,
      metrics: c.scores ? Object.fromEntries(['hook', 'entertainment', 'retention', 'emotion', 'payoff', 'share', 'unexpected', 'context', 'visual'].map((k) => [k, c.scores[k] ?? null])) : null,
      reasons: c.reasons || [], caption: c.seo ? { title: c.seo.title, hashtags: (c.seo.tags || c.seo.picked || []).map((t) => t.tag || t) } : null,
      editing: { style: e.style || null, captions: e.captions?.preset || null, zoom: e.zoomStyle || null, transition: e.transition || null, hookTitle: e.overlays?.find((o) => o.type === 'hook')?.text || null, music: e.music?.name || null },
      reframing: { aspect: e.aspect || null, layout: e.reframe?.layout || null, tracking: e.reframe?.mode || null, people: c.people?.length || 0 },
      musicMood: (() => { try { return profileForClip(c).moods; } catch { return null; } })(), duplicateKey: c.dupKey || null,
    };
  });
  const data = { video: p.title, duration: p.duration, contentType: p.genre || null, generatedAt: new Date().toISOString(), note: 'Scores are estimates of content potential, not predictions of views.', clips };
  const path = await window.native?.saveFile(`${p.title.replace(/[^\w\- ]+/g, '').trim() || 'clips'} - clip data.json`, new TextEncoder().encode(JSON.stringify(data, null, 2)));
  if (path) toast('Clip data saved', 'ok');
}
async function skipClip(p, c) {
  notePref(c, 'r');
  const i = p.clips.indexOf(c); if (i < 0) return;
  p.clips.splice(i, 1); await saveProject(p);
  go('discovery', { id: p.id }, { replace: true });
  const t = toast('Clip skipped — click to undo', 'ok', 5000);
  t?.classList.add('undo');
  t?.addEventListener?.('click', async () => { notePref(c, 'r', true); p.clips.splice(Math.min(i, p.clips.length), 0, c); await saveProject(p); t.remove(); go('discovery', { id: p.id }, { replace: true }); });
}
// Remix: one more version of a clip in a style it doesn't have yet
async function remix(p, c, btn) {
  const root = p.clips.find((x) => x.id === (c.hookOf || c.id)) || c;
  const used = new Set(p.clips.filter((x) => x.id === root.id || x.hookOf === root.id).map((x) => x.hookIdx || 0));
  const k = VARIATIONS.findIndex((_, i) => i > 0 && !used.has(i));
  if (k < 0) return toast('This clip already has every version', 'ok');
  btn.classList.add('loading');
  try {
    const an = await loadAnalysis(p.id);
    const { v, spec } = variationClip(root, k);
    v.edit = buildEdit({ clip: v, project: { ...p, settingsAspect: root.edit?.aspect || state.settings.defaultAspect, ...(spec.captionPreset ? { captionPreset: spec.captionPreset } : {}), ...(spec.editFormat ? { editFormat: spec.editFormat } : {}) }, A: an.A, D: an.D, V: an.V, tr: an.tr, style: spec.style });
    v.versions = [{ id: uid(), label: v.hookLabel, at: Date.now(), edit: structuredClone(v.edit) }];
    root.hookLabel ||= 'V1 · Original';
    const at = p.clips.reduce((a, x, i) => (x.id === root.id || x.hookOf === root.id ? i : a), p.clips.indexOf(root));
    p.clips.splice(at + 1, 0, v);
    await saveProject(p);
    toast(`New version: ${spec.label}`, 'ok');
    go('discovery', { id: p.id }, { replace: true });
  } catch (e) { btn.classList.remove('loading'); toast(`Couldn’t remix: ${e.message}`, 'error'); }
}
function clipCard(p, c, i, url) {
  const d = timelineDur(c.edit), s = c.scores, rank = postRank(p, c);
  const vid = h('video', { muted: true, playsinline: true, preload: 'none' });
  const thumb = h('div', { class: 'cc-thumb' }, h('img', { src: c.thumb, alt: '' }), vid, h('span', { class: 'badge' }, fmtDur(d)), h('span', { class: 'cc-cat' }, c.category), c.hookLabel ? h('span', { class: 'cc-hook' }, c.hookLabel) : null, rank ? h('span', { class: 'cc-rank', title: 'Your strongest clips — post these first' }, `Post ${['1st', '2nd', '3rd'][rank - 1]}`) : null, h('div', { class: 'cc-prog' }, h('i')));
  let hov;
  thumb.addEventListener('pointerenter', () => { hov = setTimeout(() => { vid.src = `${url}#t=${c.peak - 3},${c.end}`; vid.muted = true; vid.play().then(() => thumb.classList.add('playing')).catch(() => {}); }, 220); });
  thumb.addEventListener('pointerleave', () => { clearTimeout(hov); thumb.classList.remove('playing'); vid.pause(); });
  vid.addEventListener('timeupdate', () => { thumb.querySelector('.cc-prog i').style.transform = `scaleX(${(vid.currentTime - (c.peak - 3)) / (c.end - c.peak + 3)})`; });
  const why = h('div', { class: 'cc-why' }, h('ul', {}, c.reasons.slice(0, 5).map((r) => h('li', {}, r))),
    s.confidence != null ? h('div', { class: 'muted small' }, `${scoreBand(s.total)} · confidence ${s.confidence}% · ${fmtDur(c.end - c.start)}`) : null);
  const music = c.edit.music ? `♪ ${c.edit.music.name}` : c.edit.platformSound ? `♪ ${c.edit.platformSound.name} (platform)` : 'No music — original audio';
  return h('article', { class: 'clip-card spot', style: { '--i': i } },
    thumb,
    h('div', { class: 'cc-body' },
      h('div', { class: 'row between top' }, h('div', { class: 'grow' }, h('h3', { class: 'cc-title' }, c.title), (() => { const hk = c.edit?.overlays?.find((o) => o.type === 'hook' || o.type === 'headline')?.text; return hk ? h('div', { class: 'cc-hookline small ellipsis', title: 'Hook title shown at the start' }, icon('bolt', 12), hk) : null; })(), h('div', { class: 'muted small mono' }, `${fmtTime(c.start)} – ${fmtTime(c.end)} in source${c.styleName ? ` · ${c.styleName}` : ''}`)), h('div', { class: 'cc-score10', title: 'Viral potential out of 10 — an estimate, not a guarantee' }, ring(s.total, 46, 3.5, (s.total / 10).toFixed(1)))),
      storyBar(c),
      c.manual ? h('div', { class: 'cc-manual muted small' }, icon('edit', 13), 'Made by you — no automatic edits') : h('div', { class: 'cc-scores' }, [['Hook', s.hook], ['Entertain', s.entertainment ?? s.payoff ?? s.comedy], ['Retention', s.retention], ['Surprise', s.unexpected ?? s.replay], ['Share', s.share]].map(([l, v]) => h('div', { class: 'mini-score' }, h('span', {}, l), h('b', {}, v), h('div', { class: 'bar' }, h('i', { style: { '--v': `${v}%` } }))))),
      seoRow(p, c),
      h('div', { class: 'cc-foot' }, h('div', { class: 'cc-music muted small ellipsis', title: music }, music),
        !FEATURES.autoEdit || c.manual || c.type === 'compilation' ? null : h('button', { class: 'icon-btn sm', title: 'Remix — one more version in another style', 'aria-label': 'Remix', onclick: (e) => remix(p, c, e.currentTarget) }, icon('layers', 15)),
        h('button', { class: 'icon-btn sm', title: 'Skip — remove this clip', 'aria-label': 'Skip clip', onclick: () => skipClip(p, c) }, icon('x', 15))),
      c.manual ? null : h('details', {}, h('summary', {}, 'Why this moment'), why),
      h('div', { class: 'cc-actions' }, h('button', { class: 'btn primary sm', onclick: () => go('editor', { id: p.id, clip: c.id }) }, icon('edit', 15), 'Edit'), h('button', { class: 'btn ghost sm', onclick: () => { notePref(c, 'a'); openExport(p, c); } }, icon('export', 15), 'Export'), h('button', { class: 'btn ghost sm', title: 'Post to one of your channels (Shift-click for more options)', onclick: (e) => { notePref(c, 'a'); if (e.shiftKey) openPost(p, c); else quickPost(p, c, e.currentTarget); } }, icon('upload', 15), 'Post'))));
}

/* ---------------- Edit from scratch ---------------- */
// Pick any stretch of the source, then edit it by hand: one plain cut, nothing added automatically.
function scratchModal(p, url) {
  const D = p.duration || 0;
  let a = 0, b = Math.min(D, 60), aspect = state.settings.defaultAspect || '9:16';
  const vid = h('video', { src: url, controls: true, preload: 'auto', playsinline: true, class: 'scr-vid' });
  const name = h('input', { type: 'text', value: `My edit ${p.clips.filter((c) => c.manual).length + 1}`, 'aria-label': 'Clip name' });
  const parse = (v) => { const m = String(v).trim().split(':').map(Number); return m.some(isNaN) ? null : m.reduce((x, y) => x * 60 + y, 0); };
  const tIn = (set) => h('input', { type: 'text', class: 'mono', inputmode: 'numeric', onchange: (e) => { const v = parse(e.target.value); if (v != null) set(Math.max(0, Math.min(D, v))); sync(); } });
  const inA = tIn((v) => (a = v)), inB = tIn((v) => (b = v));
  const bar = h('div', { class: 'scr-bar' }, h('i'));
  const len = h('span', { class: 'mono' });
  const sync = () => {
    if (b < a) [a, b] = [b, a];
    inA.value = fmtTime(a); inB.value = fmtTime(b); len.textContent = fmtDur(b - a);
    bar.firstChild.style.left = `${(a / D) * 100}%`; bar.firstChild.style.width = `${((b - a) / D) * 100}%`;
  };
  const here = (which) => () => { const t = vid.currentTime; if (which === 'a') a = t; else b = t; sync(); };
  const seg = h('div', { class: 'seg' }, Object.keys(ASPECTS).map((k) => h('button', { class: k === aspect ? 'on' : '', onclick: (e) => { aspect = k; $$('button', seg).forEach((x) => x.classList.remove('on')); e.currentTarget.classList.add('on'); } }, k)));
  sync();
  const m = modal('Edit from scratch', h('div', { class: 'stack scr' },
    h('div', { class: 'muted small' }, 'Play or scrub to the part you want, set its start and end, then edit it by hand — cuts, zooms, captions, music and effects are all yours to add.'),
    vid, bar,
    h('div', { class: 'scr-row' },
      h('div', { class: 'field' }, h('label', {}, 'Start'), h('div', { class: 'row gap-s' }, inA, h('button', { class: 'btn ghost sm', onclick: here('a') }, 'Use current time'))),
      h('div', { class: 'field' }, h('label', {}, 'End'), h('div', { class: 'row gap-s' }, inB, h('button', { class: 'btn ghost sm', onclick: here('b') }, 'Use current time'))),
      h('div', { class: 'field' }, h('label', {}, 'Length'), h('div', { class: 'scr-len' }, len))),
    h('div', { class: 'scr-row' }, h('div', { class: 'field grow' }, h('label', {}, 'Name'), name), h('div', { class: 'field' }, h('label', {}, 'Shape'), seg))),
  [{ label: 'Cancel' }, { label: 'Start editing', primary: true, onClick: async () => {
    if (b - a < 1) { toast('Pick at least one second of video', 'error'); return false; }
    vid.pause();
    const an = await loadAnalysis(p.id).catch(() => null);
    const c = { id: uid(), title: name.value.trim() || 'My edit', category: 'Made by you', type: 'manual', manual: true, start: a, end: b, peak: a + Math.min(3, (b - a) / 2), scores: { total: 0, comedy: 0, hook: 0, retention: 0, share: 0, replay: 0 }, reasons: [], createdAt: Date.now() };
    c.seo = { title: c.title, picked: [] };
    c.edit = blankEdit({ clip: c, project: p, tr: an?.tr, D: an?.D, aspect });
    c.versions = [{ id: uid(), label: 'Blank start', at: Date.now(), edit: structuredClone(c.edit) }];
    c.thumb = await grabThumb(url, a + Math.min(1, (b - a) / 2), 360).catch(() => null);
    p.clips.push(c); await saveProject(p);
    go('editor', { id: p.id, clip: c.id });
  } }], { onClose: () => vid.pause() });
  m.el.querySelector('.modal')?.classList.add('wide');
}

/* ---------------- Editor ---------------- */
async function editor(page, { id, clip }) {
  const p = state.projects.find((x) => x.id === id);
  if (!p) return go('home');
  page.classList.add('full');
  if (clip) { state.settings.lastEdit = { p: id, c: clip }; setSettings(state.settings).catch(() => {}); }
  cleanup = await openEditor(page, p, clip, { back: () => go('discovery', { id }) });
}

/* ---------------- Music library ---------------- */
let libTab = 'mine';
const lf = { q: '', mood: null, bpm: [60, 200], folder: 'All', fav: false, kind: 'music', recent: false };
async function library(page, params = {}) {
  const list = h('div', { class: 'lib-list' });
  const body = h('div', {});
  let playing = null;
  const play = (t, btn, row) => {
    if (playing?.t === t.id) { playing.a.pause(); return; }
    playing?.a.pause();
    const a = new Audio(); a.volume = 0.8; playing = { t: t.id, a };
    (t.kind === 'online' ? Promise.resolve(t.preview) : blobURL(t.blobKey)).then((u) => { a.src = u; a.play(); });
    btn.classList.add('on'); row.classList.add('playing');
    a.ontimeupdate = () => row.style.setProperty('--pp', a.currentTime / (a.duration || 1));
    a.onpause = a.onended = () => { btn.classList.remove('on'); row.classList.remove('playing'); if (playing?.a === a) playing = null; };
  };
  const filters = () => {
    const folders = ['All', ...new Set(state.music.filter((t) => (t.kind === 'sfx') === (lf.kind === 'sfx')).map((t) => t.folder))];
    return h('div', { class: 'lib-filters' },
      h('div', { class: 'search' }, icon('search', 16), h('input', { placeholder: 'Search name, tag, genre…', value: lf.q, oninput: (e) => { lf.q = e.target.value; drawList(); } })),
      h('div', { class: 'seg' }, [['music', 'Background music'], ['sfx', 'Sound effects']].map(([k, l]) => h('button', { class: lf.kind === k ? 'on' : '', onclick: () => { lf.kind = k; lf.folder = 'All'; drawMine(); } }, l))),
      h('select', { onchange: (e) => { lf.folder = e.target.value; drawMine(); } }, folders.map((f) => h('option', { selected: f === lf.folder }, f))),
      h('label', { class: 'bpm' }, 'BPM', h('input', { type: 'number', value: lf.bpm[0], min: 40, max: 220, onchange: (e) => { lf.bpm[0] = +e.target.value; drawList(); } }), '–', h('input', { type: 'number', value: lf.bpm[1], min: 40, max: 220, onchange: (e) => { lf.bpm[1] = +e.target.value; drawList(); } })),
      h('button', { class: `chip ${lf.fav ? 'on' : ''}`, onclick: (e) => { lf.fav = !lf.fav; e.currentTarget.classList.toggle('on'); drawList(); } }, icon('heart', 14), 'Favourites'),
      h('button', { class: `chip ${lf.recent ? 'on' : ''}`, onclick: (e) => { lf.recent = !lf.recent; e.currentTarget.classList.toggle('on'); drawList(); } }, icon('clock', 14), 'Recently used'),
      h('div', { class: 'mood-chips' }, MOODS.map((m) => h('button', { class: `chip ${lf.mood === m ? 'on' : ''}`, onclick: (e) => { lf.mood = lf.mood === m ? null : m; $$('.mood-chips .chip', page).forEach((b) => b.classList.toggle('on', b.textContent === lf.mood)); drawList(); } }, m))));
  };
  const drawList = () => {
    let ts = state.music.filter((t) => (t.kind === 'sfx') === (lf.kind === 'sfx'));
    const q = lf.q.toLowerCase();
    if (q) ts = ts.filter((t) => [t.name, t.genre, t.folder, ...t.tags, ...t.moods].join(' ').toLowerCase().includes(q));
    if (lf.mood) ts = ts.filter((t) => t.moods.includes(lf.mood));
    if (lf.folder !== 'All') ts = ts.filter((t) => t.folder === lf.folder);
    if (lf.fav) ts = ts.filter((t) => t.favourite);
    if (lf.recent) ts = ts.filter((t) => t.lastUsed).sort((a, b) => b.lastUsed - a.lastUsed);
    if (lf.kind === 'music') ts = ts.filter((t) => t.bpm >= lf.bpm[0] && t.bpm <= lf.bpm[1]);
    list.replaceChildren(...ts.map((t, i) => trackRow(t, i)));
    if (!ts.length) list.append(h('div', { class: 'empty' }, icon('music', 28), h('h3', {}, state.music.length ? 'No tracks match these filters' : 'Your library is empty'), h('p', { class: 'muted' }, 'Upload MP3, WAV, AAC, M4A, FLAC or OGG files — or a whole ZIP pack or folder. Each track is analysed for tempo, energy and mood.')));
  };
  const trackRow = (t, i) => {
    const pb = h('button', { class: 'play-sm', 'aria-label': 'Preview' }, icon('play', 14));
    const wf = h('canvas', { class: 'tr-wave', width: 240, height: 28 });
    const row = h('div', { class: 'track', style: { '--i': i } }, pb, h('div', { class: 'tr-main' }, h('input', { class: 'tr-name', value: t.name, onchange: (e) => { t.name = e.target.value; saveTrack(t); } }), h('div', { class: 'muted small' }, `${fmtTime(t.duration)} · ${t.source}`)),
      wf, h('div', { class: 'tr-bpm mono' }, `${t.bpm}`, h('small', {}, 'BPM')), h('div', { class: 'tr-energy', title: `Energy ${Math.round(t.energy * 100)}%` }, h('i', { style: { '--v': `${t.energy * 100}%` } })),
      h('div', { class: 'tr-moods' }, t.moods.map((m) => h('span', { class: 'tag' }, m)), t.tags.map((m) => h('span', { class: 'tag user' }, '#' + m))),
      h('input', { class: 'tr-folder', value: t.folder, title: 'Folder', onchange: (e) => { t.folder = e.target.value || 'Unsorted'; saveTrack(t); } }),
      t.kind !== 'sfx' ? h('button', { class: `icon-btn viral ${t.folder === VIRAL ? 'on' : ''}`, title: t.folder === VIRAL ? 'In Viral background — preferred for clips' : 'Add to Viral background (preferred for clips)', 'aria-label': 'Viral background', onclick: (e) => { const on = t.folder !== VIRAL; if (on) t.prevFolder = t.folder; t.folder = on ? VIRAL : (t.prevFolder || 'Unsorted'); saveTrack(t); e.currentTarget.classList.toggle('on', on); toast(on ? `“${t.name}” added to Viral background` : 'Removed from Viral background', 'ok'); } }, icon('bolt', 15)) : null,
      h('button', { class: 'icon-btn', title: 'Edit tags & genre', onclick: () => tagModal(t) }, icon('edit', 15)),
      h('button', { class: `icon-btn heart ${t.favourite ? 'on' : ''}`, 'aria-label': 'Favourite', onclick: (e) => { t.favourite = !t.favourite; e.currentTarget.classList.toggle('on'); saveTrack(t); } }, icon('heart', 16)),
      h('button', { class: 'icon-btn', 'aria-label': 'Delete', onclick: async () => { await deleteTrack(t); drawList(); } }, icon('trash', 15)));
    pb.onclick = () => play(t, pb, row);
    const g = wf.getContext('2d'), mx = Math.max(...t.waveform) || 1; g.fillStyle = 'rgba(245,245,247,.28)';
    t.waveform.forEach((v, k) => { const x = (k / t.waveform.length) * 240, a = (v / mx) * 12; g.fillRect(x, 14 - a, 1.2, a * 2 || 1); });
    return row;
  };
  const tagModal = (t) => {
    const tags = h('input', { value: t.tags.join(', '), placeholder: 'e.g. intro, drop, goofy' }), genre = h('input', { value: t.genre, placeholder: 'Genre' });
    modal(`Edit “${t.name}”`, h('div', { class: 'stack' }, h('div', { class: 'field' }, h('label', {}, 'Genre'), genre), h('div', { class: 'field' }, h('label', {}, 'Custom tags'), tags),
      h('div', { class: 'muted small' }, `Detected: ${t.bpm} BPM · energy ${Math.round(t.energy * 100)}% · ${t.moods.join(', ')} (estimates)`)),
    [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async () => { t.genre = genre.value; t.tags = tags.value.split(',').map((x) => x.trim()).filter(Boolean); await saveTrack(t); drawList(); } }]);
  };
  const upload = async (files) => {
    for (const f of files) {
      if (/\.zip$/i.test(f.name)) { await importPack(() => packFromZip(f)); continue; }
      if (!AUDIO_EXT.test(f.name)) { toast(`${f.name}: unsupported format`, 'error'); continue; }
      const ph = h('div', { class: 'track ghost' }, h('span', { class: 'spin' }), h('div', {}, h('div', {}, f.name), h('div', { class: 'muted small' }, 'Analysing tempo, energy and mood…')));
      list.prepend(ph);
      try { await importTrack(f, { kind: lf.kind }); } catch (e) { toast(`${f.name}: ${e.message}`, 'error'); }
      ph.remove();
    }
    drawMine();
  };
  // Imports every audio file in a pack; folder = pack name, sub-folders become tags.
  const importPack = async (load) => {
    const card = h('div', { class: 'pack-card' }, h('span', { class: 'spin' }), h('div', { class: 'grow stack', style: { gap: '6px' } }, h('div', { class: 'strong pk-t' }, 'Opening pack…'), h('div', { class: 'muted small pk-s' }, ''), h('div', { class: 'progress run' }, h('i'))));
    const stopBtn = h('button', { class: 'btn ghost sm' }, 'Stop'); card.append(stopBtn);
    let stop = false; stopBtn.onclick = () => (stop = true);
    body.insertBefore(card, body.children[1] || null);
    const set = (t, sub, frac) => { card.querySelector('.pk-t').textContent = t; card.querySelector('.pk-s').textContent = sub; if (frac != null) card.querySelector('.progress i').style.transform = `scaleX(${frac})`; };
    let pack;
    try { pack = await load(); } catch (e) { card.remove(); return toast(`Couldn’t open pack: ${e.message}`, 'error', 5000); }
    if (!pack.audio.length) { card.remove(); return toast(`“${pack.name}” has no MP3, WAV, AAC, M4A, FLAC or OGG files`, 'error', 5000); }
    const have = new Set(state.music.map((t) => `${t.fileName}|${t.size}`));
    let ok = 0, dup = 0, bad = 0, sfx = 0;
    for (const [i, it] of pack.audio.entries()) {
      if (stop) break;
      const nm = it.path.split('/').pop();
      set(`Importing “${pack.name}”`, `${i + 1} of ${pack.audio.length} · ${nm}`, i / pack.audio.length);
      if (have.has(`${nm}|${it.size}`)) { dup++; continue; }
      try { const t = await importTrack(await it.get(), { folder: pack.name, pack: pack.name, path: it.path, license: pack.license, autoKind: true }); ok++; if (t.kind === 'sfx') sfx++; }
      catch { bad++; }
    }
    card.remove();
    lf.folder = 'All'; if (sfx === ok && ok) lf.kind = 'sfx';
    const bits = [`${ok} added`, sfx && sfx < ok ? `${sfx} sorted into Sound effects` : '', dup && `${dup} already in library`, bad && `${bad} couldn’t be read`, pack.locked && `${pack.locked} password-protected`, stop && 'stopped early'].filter(Boolean);
    toast(`“${pack.name}”: ${bits.join(' · ')}${ok && pack.licenseFile ? ` · licence “${pack.licenseFile}” saved with tracks` : ''}`, ok ? 'ok' : 'info', 6500);
    drawMine();
  };
  const incoming = async ({ files, folders }) => {
    if (libTab !== 'mine') { libTab = 'mine'; $$('button', tabs).forEach((b, i) => b.classList.toggle('on', i === 0)); drawMine(); }
    for (const name of folders) await importPack(() => packFromFiles(files.filter((f) => f.root === name), name));
    const loose = files.filter((f) => !f.root || !folders.includes(f.root)).map((f) => f.file);
    if (loose.length) await upload(loose);
  };
  const drawMine = () => {
    const inp = h('input', { type: 'file', multiple: true, accept: '.mp3,.wav,.aac,.m4a,.flac,.ogg,.zip,audio/*', hidden: true, onchange: () => upload([...inp.files]) });
    const zipIn = h('input', { type: 'file', multiple: true, accept: '.zip,application/zip', hidden: true, onchange: async () => { for (const f of zipIn.files) await importPack(() => packFromZip(f)); } });
    const dirIn = h('input', { type: 'file', webkitdirectory: true, multiple: true, hidden: true, onchange: async () => {
      const fs = [...dirIn.files].map((f) => ({ file: f, path: f.webkitRelativePath || f.name }));
      if (fs.length) await importPack(() => packFromFiles(fs, ''));
    } });
    const dz = h('div', { class: 'drop slim pack-drop', onclick: () => inp.click() }, icon('upload', 18),
      h('span', { class: 'grow' }, h('b', {}, `Upload ${lf.kind === 'sfx' ? 'sound effects' : 'music'}`), h('span', { class: 'muted' }, ' — files, ZIP packs or whole folders')),
      h('button', { class: 'btn ghost sm', onclick: (e) => { e.stopPropagation(); zipIn.click(); } }, icon('folder', 14), 'Import pack (.zip)'),
      h('button', { class: 'btn ghost sm', onclick: (e) => { e.stopPropagation(); dirIn.click(); } }, icon('folder', 14), 'Import folder'),
      inp, zipIn, dirIn);
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); }); dz.addEventListener('dragleave', () => dz.classList.remove('over'));
    dz.addEventListener('drop', async (e) => { e.preventDefault(); dz.classList.remove('over'); await incoming(await filesFromDrop(e.dataTransfer)); });
    const tools = lf.folder !== 'All' ? h('div', { class: 'row gap-s pack-tools' }, h('span', { class: 'muted small' }, `Folder “${lf.folder}”`),
      h('button', { class: 'btn ghost xs', onclick: () => {
        const ts = state.music.filter((t) => t.folder === lf.folder);
        modal(`Remove “${lf.folder}”?`, h('p', { class: 'muted' }, `${ts.length} track${ts.length === 1 ? '' : 's'} will be removed from your library. Clips already using them keep working until re-exported.`),
          [{ label: 'Cancel' }, { label: 'Remove', primary: true, onClick: async () => { for (const t of ts) await deleteTrack(t); lf.folder = 'All'; drawMine(); toast('Folder removed', 'ok'); } }]);
      } }, icon('trash', 13), 'Remove folder')) : null;
    body.replaceChildren(dz, h('div', { class: 'muted small rights-note' }, 'Only import music you have the rights to use. Licence files inside packs are saved with each track.'), filters(), ...(tools ? [tools] : []), list); drawList();
  };
  const drawOnline = () => {
    const res = h('div', { class: 'online-grid' });
    const q = h('input', { placeholder: 'Search the catalogue or choose a mood…', onkeydown: (e) => e.key === 'Enter' && run(q.value) });
    const run = async (term) => {
      res.replaceChildren(...Array.from({ length: 8 }, () => h('div', { class: 'ot skeleton' })));
      try {
        const r = await searchOnline(term);
        res.replaceChildren(...r.map((t, i) => { const pb = h('button', { class: 'play-sm' }, icon('play', 14)); const card = h('div', { class: 'ot', style: { '--i': i } }, h('img', { src: t.artwork, alt: '' }), h('div', { class: 'grow' }, h('div', { class: 'ellipsis strong' }, t.name), h('div', { class: 'muted small ellipsis' }, `${t.artist} · ${t.genre}`), h('div', { class: 'rights small' }, 'Preview only · platform sound')), pb,
          h('button', { class: 'icon-btn', title: 'How to use', onclick: () => modal(t.name, h('div', { class: 'stack' }, h('div', { class: 'muted small' }, `Source: ${t.source} · Popularity: not provided by source`), h('div', { class: 'note warn' }, icon('info', 16), h('span', {}, t.rights)), h('ol', { class: 'steps' }, platformWorkflow(t).map((s) => h('li', {}, s)))), [{ label: 'Done', primary: true }]) }, icon('info', 16)));
          pb.onclick = () => play(t, pb, card); return card; }));
        if (!r.length) res.replaceChildren(h('div', { class: 'empty' }, h('p', { class: 'muted' }, 'No results.')));
      } catch (e) { res.replaceChildren(h('div', { class: 'empty' }, h('p', { class: 'muted' }, `Online search unavailable: ${e.message}`))); }
    };
    body.replaceChildren(h('div', { class: 'note' }, icon('info', 16), h('span', {}, 'Real tracks from the Apple Music catalogue. Previews can’t be embedded in exports — clipd shows the platform workflow instead. No trending data is shown because the catalogue doesn’t provide it.')),
      h('div', { class: 'search lg' }, icon('search', 18), q), h('div', { class: 'mood-chips' }, MOODS.map((m) => h('button', { class: 'chip', onclick: () => { q.value = m; run(m); } }, m))), res);
    run('Funny & goofy');
  };
  const tabs = h('div', { class: 'seg' }, [['mine', 'My library'], ['online', 'Discover online']].map(([k, l]) => h('button', { class: libTab === k ? 'on' : '', onclick: (e) => { libTab = k; $$('button', tabs).forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); playing?.a.pause(); k === 'mine' ? drawMine() : drawOnline(); } }, l)));
  page.append(h('div', { class: 'disc-head rise' }, h('div', {}, h('h1', {}, 'Music library'), h('div', { class: 'muted small' }, 'Real music only — your uploads, analysed locally, plus catalogue discovery.')), tabs), h('div', { class: 'rise', style: { '--d': '80ms' } }, body));
  if (params.incoming) libTab = 'mine';
  libTab === 'mine' ? drawMine() : drawOnline();
  cleanup = { destroy: () => playing?.a.pause(), accept: incoming };
  if (params.incoming) incoming(params.incoming);
}

/* ---------------- Settings ---------------- */
// Hardware video decoding (desktop): applied at the next start; turns itself off if the graphics driver keeps crashing.
function gpuRow() {
  const box = h('input', { type: 'checkbox', checked: true, disabled: true });
  const note = h('div', { class: 'muted small' }, 'Faster preview and scrubbing. Clipd falls back to software decoding if the graphics driver crashes. Takes effect after a restart.');
  window.native.gpu().then((g) => {
    box.checked = g.hw; box.disabled = false;
    if (g.auto && !g.hw) note.textContent = 'Turned off automatically after the graphics driver crashed. Turn it back on to try again — takes effect after a restart.';
  }).catch(() => {});
  box.onchange = async () => { await window.native.gpu(box.checked); toast('Restart Clipd to apply', 'info'); };
  return h('div', {}, h('label', { class: 'switch-row' }, box, h('span', { class: 'switch' }), 'Use the graphics card for video decoding'), note);
}
async function settingsModal() {
  const s = { ...(await getSettings()) };
  const baseLbl = h('input', { class: 'grow', readonly: true, value: window.native ? await window.native.clipsBase() : '' });
  const f = (label, key, type = 'text', ph = '', hint) => h('div', { class: 'field' }, h('label', {}, label), h('input', { type, value: s[key] || '', placeholder: ph, oninput: (e) => (s[key] = e.target.value) }), hint ? h('div', { class: 'muted small' }, hint) : null);
  // Where speech is turned into text: Groq takes seconds for a long video; on-device is free and private but slower.
  s.transcriptionProvider = sttProvider(s);
  const sttFields = h('div', { class: 'stack' });
  const drawStt = () => {
    const p = s.transcriptionProvider;
    sttFields.replaceChildren(...(p === 'groq' ? [f('Groq API key', 'groqKey', 'password', 'gsk_…', h('span', {}, 'Free to create at ', h('a', { href: 'https://console.groq.com/keys', onclick: (e) => { e.preventDefault(); window.native?.openExternal ? window.native.openExternal('https://console.groq.com/keys') : window.open('https://console.groq.com/keys'); } }, 'console.groq.com/keys'), '. Audio is sent to Groq to be transcribed.'))]
      : p === 'openai' ? [f('OpenAI API key', 'transcriptionKey', 'password', 'sk-…', 'Audio is sent to OpenAI to be transcribed.')]
      : p === 'custom' ? [f('API key', 'transcriptionKey', 'password', 'Key for an OpenAI-compatible /audio/transcriptions endpoint'), f('Endpoint', 'transcriptionEndpoint', 'url', 'https://…/v1/audio/transcriptions'), f('Model', 'transcriptionModel', 'text', 'whisper-1')]
      : []));
  };
  const sttBox = h('div', { class: 'stack' },
    h('div', { class: 'field' }, h('label', {}, 'Speech-to-text'), h('select', { onchange: (e) => { s.transcriptionProvider = e.target.value; drawStt(); } }, [['groq', 'Groq — fastest, a long video in seconds (free key)'], ['local', 'On this computer — free and private, slower'], ['openai', 'OpenAI Whisper'], ['custom', 'Other OpenAI-compatible service']].map(([v, l]) => h('option', { value: v, selected: s.transcriptionProvider === v }, l)))),
    sttFields);
  drawStt();
  modal('Settings', h('div', { class: 'stack' },
    h('div', { class: 'psec-title' }, 'Moment understanding'),
    f('Claude API key', 'claudeKey', 'password', 'sk-ant-…', 'Optional. Lets clipd read the transcript for jokes, insights, stories and hot takes, power the assistant and translate captions.'),
    f('OpenAI API key (AI page)', 'openaiKey', 'password', 'sk-…', 'Optional. Lets the AI page use OpenAI with your own key when Clipd’s server isn’t set up for it.'),
    h('div', { class: 'field' }, h('label', {}, 'Model'), h('select', { onchange: (e) => (s.claudeModel = e.target.value) }, [['claude-opus-5-5', 'Claude Opus 5.5 — best understanding'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5 — faster'], ['claude-haiku-5-5', 'Claude Haiku 5.5 — fastest']].map(([v, l]) => h('option', { value: v, selected: s.claudeModel === v }, l)))),
    h('div', { class: 'psec-title' }, 'Transcription'),
    sttBox,
    h('label', { class: 'switch-row' }, h('input', { type: 'checkbox', checked: s.localTranscription !== false, onchange: (e) => (s.localTranscription = e.target.checked) }), h('span', { class: 'switch' }), 'Free on-device transcription (Whisper) — also the fallback if the cloud is unreachable'),
    h('div', { class: 'field' }, h('label', {}, 'Accuracy'), h('select', { onchange: (e) => (s.transcriptionQuality = e.target.value) }, [['auto', 'Auto — fastest that suits this computer (recommended)'], ['fast', 'Fast — Whisper Base (~80 MB)'], ['accurate', 'Accurate — Whisper Small (~250 MB)'], ['best', 'Best — Whisper Large v3 Turbo (~800 MB, needs a GPU)']].map(([v, l]) => h('option', { value: v, selected: (s.transcriptionQuality || 'auto') === v }, l))),
      h('div', { class: 'muted small' }, 'The model downloads once, then runs offline. Word-by-word timing is used when the model supports it.')),
    h('div', { class: 'field' }, h('label', {}, 'Spoken language'), h('select', { onchange: (e) => (s.speechLanguage = e.target.value) }, [['auto', 'Detect automatically'], ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt', 'Portuguese'], ['it', 'Italian'], ['nl', 'Dutch'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh', 'Chinese'], ['ru', 'Russian'], ['tr', 'Turkish'], ['pl', 'Polish']].map(([v, l]) => h('option', { value: v, selected: (s.speechLanguage || 'auto') === v }, l))),
      h('div', { class: 'muted small' }, 'Setting the language avoids mis-detection on short or noisy videos.')),
    h('label', { class: 'switch-row' }, h('input', { type: 'checkbox', checked: s.speakerDetect !== false, onchange: (e) => (s.speakerDetect = e.target.checked) }), h('span', { class: 'switch' }), 'Recognise speakers and colour captions per person'),
    h('div', { class: 'psec-title' }, 'Saving clips'),
    window.native?.pickClipsBase ? h('div', { class: 'field' }, h('label', {}, 'Clips folder'), h('div', { class: 'row gap-s' }, baseLbl, h('button', { class: 'btn ghost sm', onclick: async () => { const d = await window.native.pickClipsBase(); if (d) { s.exportBase = d; baseLbl.textContent = d; } } }, 'Change')), h('div', { class: 'muted small' }, 'Each video gets its own folder (Clips for <channel> / <video>), and every clip also appears in By category / Funny moments, Hype, Insights, Stories…')) : null,
    h('label', { class: 'switch-row' }, h('input', { type: 'checkbox', checked: s.autoSave !== false, onchange: (e) => (s.autoSave = e.target.checked) }), h('span', { class: 'switch' }), 'Save clips automatically after each analysis'),
    window.native?.update ? h('div', { class: 'psec-title' }, 'Updates') : null,
    window.native?.update ? h('div', { class: 'row between gap-s' }, h('span', { class: 'muted' }, 'clipd checks for new versions automatically.'), h('button', { class: 'btn ghost sm', onclick: (e) => { const b = e.currentTarget; b.classList.add('loading'); checkForUpdates({ quiet: false }).finally(() => b.classList.remove('loading')); } }, 'Check for updates')) : null,
    window.native ? h('div', { class: 'psec-title' }, 'Background processing') : null,
    window.native ? h('label', { class: 'switch-row' }, h('input', { type: 'checkbox', checked: s.keepAwake !== false, onchange: (e) => (s.keepAwake = e.target.checked) }), h('span', { class: 'switch' }), window.native.mobile ? 'Keep the screen on while videos are processing (phones pause apps in the background)' : 'Keep the computer awake while videos are processing') : null,
    window.native?.setStartWithSystem ? h('label', { class: 'switch-row' }, h('input', { type: 'checkbox', checked: s.startWithSystem !== false, onchange: (e) => (s.startWithSystem = e.target.checked) }), h('span', { class: 'switch' }), `Start with ${window.native.platform === 'darwin' ? 'macOS' : 'Windows'} and finish any unfinished videos`) : null,
    window.native?.gpu ? gpuRow() : null,
    window.native ? h('label', { class: 'switch-row' }, h('input', { type: 'checkbox', checked: s.notifyDone !== false, onchange: (e) => (s.notifyDone = e.target.checked) }), h('span', { class: 'switch' }), 'Notify me when the queue finishes') : null,
    h('label', { class: 'switch-row' }, h('input', { type: 'checkbox', checked: s.categoryFolders !== false, onchange: (e) => (s.categoryFolders = e.target.checked) }), h('span', { class: 'switch' }), 'Also sort clips into category folders (Funny, Hype, Insights…) — no extra disk space'),
    h('div', { class: 'psec-title' }, 'Defaults'),
    !FEATURES.autoEdit ? null : h('div', { class: 'field' }, h('label', {}, 'Caption style'), h('select', { onchange: (e) => (s.captionPreset = e.target.value) }, [['auto', 'Auto — best per clip'], ...Object.entries(CAPTION_PRESETS).map(([k, v]) => [k, v.label])].map(([v, l]) => h('option', { value: v, selected: (!s.captionPreset || s.captionPreset === 'auto' ? 'auto' : presetKey(s.captionPreset)) === v }, l)))),
    !FEATURES.autoEdit ? null : h('div', { class: 'field' }, h('label', {}, 'Editing format'), h('select', { onchange: (e) => (s.editFormat = e.target.value) }, mainFormats(s.editFormat || 'auto').map(([v, f]) => h('option', { value: v, selected: (s.editFormat || 'auto') === v }, f.label)))),
    !FEATURES.autoEdit ? null : h('label', { class: 'switch-row' }, h('input', { type: 'checkbox', checked: s.autoSfx !== false, onchange: (e) => (s.autoSfx = e.target.checked) }), h('span', { class: 'switch' }), 'Add sound effects automatically (whooshes, impacts, pops)'),
    h('label', { class: 'switch-row' }, h('input', { type: 'checkbox', checked: s.speakerCamera !== false, onchange: (e) => (s.speakerCamera = e.target.checked) }), h('span', { class: 'switch' }), 'Speaker camera — keep whoever is talking centred and cut between people'),
    !FEATURES.autoEdit ? null : h('div', { class: 'field' }, h('label', {}, 'Transitions'), h('select', { onchange: (e) => (s.transition = e.target.value) }, [['auto', 'Auto — suits each editing style'], ...Object.entries(TRANSITIONS).map(([v, t]) => [v, `${t.label} — ${t.hint}`])].map(([v, l]) => h('option', { value: v, selected: (s.transition || 'auto') === v }, l)))),
    !FEATURES.autoEdit ? null : h('div', { class: 'field' }, h('label', {}, 'Zoom style'), h('select', { onchange: (e) => (s.zoomStyle = e.target.value) }, Object.entries(ZOOM_STYLES).map(([v, z]) => h('option', { value: v, selected: (s.zoomStyle || 'smooth') === v }, `${z.label} — ${z.hint}`)))),
    h('div', { class: 'field' }, h('label', {}, 'Default format'), h('select', { onchange: (e) => (s.defaultAspect = e.target.value) }, ['9:16', '16:9', '1:1', '4:5'].map((a) => h('option', { selected: s.defaultAspect === a }, a)))),
    h('div', { class: 'note' }, icon('info', 16), h('span', {}, 'Keys are stored only on this device and sent directly to the provider you configure. Your videos never leave your computer except audio sent for transcription.'))),
  [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async () => { await setSettings(s); state.settings = s; window.native?.setStartWithSystem?.(s.startWithSystem !== false); toast('Settings saved', 'ok'); } }]);
}

const PAGES = { home, setup, analysis, discovery, editor, library, brand: brandPage, clips: discovery, channel: channelPage, analytics: analyticsPage, research: researchPage, ai: aiPage, earn: earnPage };

/* ---------------- Boot ---------------- */
/* ---------------- Drag & drop anywhere ---------------- */
const SUB_EXT = /\.(srt|vtt)$/i;
function installGlobalDrop() {
  const label = h('div', { class: 'dz-label' }), sub = h('div', { class: 'dz-sub' });
  const ov = h('div', { class: 'dz-overlay', 'aria-hidden': 'true' },
    h('div', { class: 'dz-frame' }, h('i'), h('i'), h('i'), h('i')),
    h('div', { class: 'dz-card' }, h('div', { class: 'dz-icon' }, h('span', { class: 'dz-ring' }), h('span', { class: 'dz-ring r2' }), icon('upload', 30)), label, sub));
  document.body.append(ov);
  let depth = 0;
  const guess = (dt) => {
    const types = [...(dt.items || [])].filter((i) => i.kind === 'file').map((i) => i.type);
    if (types.some((t) => t.startsWith('video/'))) return ['Drop to find the best clips', 'clipd analyses the video and cuts the clips'];
    if (types.length && types.every((t) => t.startsWith('audio/'))) return ['Drop to add to your music library', 'Tracks are analysed for tempo, energy and mood'];
    if (types.some((t) => /zip/.test(t))) return ['Drop to import the music pack', 'Every track in the pack goes into your library'];
    if (current?.name === 'editor') return ['Drop captions or music', 'SRT/VTT captions, audio files, packs or folders'];
    return ['Drop your files', 'Videos to clip · music, packs or folders for your library · SRT/VTT captions'];
  };
  const hide = () => { depth = 0; ov.classList.remove('on'); };
  addEventListener('dragenter', (e) => {
    if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
    e.preventDefault(); depth++;
    const [l, s] = guess(e.dataTransfer); label.textContent = l; sub.textContent = s;
    ov.classList.add('on');
  });
  addEventListener('dragover', (e) => { e.preventDefault(); ov.classList.toggle('local', !!e.target.closest?.('.drop')); });
  addEventListener('dragleave', () => { if (--depth <= 0) hide(); });
  addEventListener('dragend', hide);
  addEventListener('drop', async (e) => {
    e.preventDefault(); hide();
    if (e.target.closest?.('.drop')) return; // a page drop zone handled it
    const got = await filesFromDrop(e.dataTransfer);
    const all = got.files.map((f) => f.file);
    const videos = all.filter((f) => VIDEO_EXT.test(f.name) || f.type.startsWith('video/'));
    const subs = all.filter((f) => SUB_EXT.test(f.name));
    const audioish = got.files.filter((f) => AUDIO_EXT.test(f.file.name) || /\.zip$/i.test(f.file.name) || (f.root && got.folders.includes(f.root)));
    if (videos.length) {
      const waiting = current?.name === 'analysis' && !current.params.file ? state.projects.find((x) => x.id === current.params.id) : null;
      if (current?.name === 'setup' && cleanup?.addFiles) return cleanup.addFiles(videos);
      startFiles(videos, waiting || undefined, subs[0]);
      return;
    }
    if (subs.length && current?.name === 'editor' && cleanup?.acceptSubs) { cleanup.acceptSubs(subs[0]); return; }
    const media = got.files.filter((f) => audioish.includes(f));
    if (media.length) {
      const folders = got.folders.filter((n) => media.some((f) => f.root === n));
      const payload = { files: media, folders };
      if (current?.name === 'library' && cleanup?.accept) cleanup.accept(payload); else go('library', { incoming: payload });
      return;
    }
    if (subs.length) return toast('Open a clip in the editor, then drop the captions file there', 'info', 4500);
    toast('Nothing clipd can use here — drop a video, audio, a ZIP music pack, a folder or SRT/VTT captions', 'error', 5000);
  });
}

(async function boot() {
  if (!(await gate())) return;
  const sp = startSplash();
  installPointerFX();
  installGlobalDrop();
  shell();
  sp.step(0.25, 'Loading your library');
  await loadAll();
  sp.step(0.55, 'Warming up the analysis engine');
  await import('./analysis.js');
  sp.step(0.75, 'Preparing caption styles');
  await ensureFonts();
  await loadBrandFonts();
  navigator.storage?.persist?.().catch(() => {});
  // Resume interrupted analyses as incomplete
  // videos that were processing or waiting when clipd closed carry on from their last saved point
  for (const p of state.projects) if ((p.status === 'analysing' || p.status === 'queued') && !p.mediaKey) { p.status = 'incomplete'; await saveProject(p); }
  const resume = pendingQueue();
  window.native?.setStartWithSystem?.(state.settings.startWithSystem !== false);
  // tidy titles that are raw file names (e.g. downloader prefixes, underscores, no spaces)
  for (const p of state.projects) if (p.fileName && p.title && !/\s/.test(p.title) && /[_-]/.test(p.title)) { const t = titleFromFile(p.fileName); if (t !== p.title) { p.title = t; await saveProject(p); } }
  document.body.classList.add('booted');
  sp.step(0.92, 'Almost ready');
  await sp.settled(); // draw the first page only after the intro has played, so it never stutters
  if (resume.length) {
    runQueue(); startUpdateChecks();
    await go('analysis', { id: resume[0].id }, { replace: true });
    history.replaceState({ name: 'analysis', params: { id: resume[0].id } }, '');
    toast(`Resuming ${resume.length} video${resume.length > 1 ? 's' : ''} from where ${resume.length > 1 ? 'they' : 'it'} stopped`, 'info', 5000);
  } else {
    await go('home', {}, { replace: true });
    history.replaceState({ name: 'home', params: {} }, '');
    // opened at sign-in with nothing to finish: close again quietly
    if (window.native?.quitIfHidden && (await window.native.startedHidden())) window.native.quitIfHidden();
    startUpdateChecks();
  }
  await sp.finish();
  installSubmitAlerts(); startQueue(); startChannelWatch();
})();
