// Editing workspace: preview, multi-track timeline, contextual inspector, AI assistant.
import { h, $, $$, icon, fmtTime, fmtDur, clamp, uid, toast, modal, ago, ring } from './ui.js';
import { state, blobURL, saveProject, put, get, del, netFetch, setSettings } from './store.js';
import { requestThumbs, thumbAt, buildProxy, proxyState, proxyURL, wantsProxy } from './media.js';
import { ACTIONS as KEY_ACTIONS, actionFor, keyOf, label as keyLabel, bindings, rebind, resetKeys, comboOf } from './shortcuts.js';
import { Player, ensureFonts, ZOOM_STYLES, TRANSITIONS, transitionOf, LOOK_LIST } from './render.js';
// Styles: one click sets the whole look of a clip (pace, captions, zooms, transitions, colour)
const EDIT_STYLES = [
  { id: 'talk', label: 'Clean talk', hint: 'Calm cuts, readable captions', style: 'natural', caption: 'stream', zoom: 'smooth', transition: 'cut', look: '' },
  { id: 'hype', label: 'Hype', hint: 'Fast cuts, big words, hard zooms', style: 'energy', caption: 'bigWord', zoom: 'snap', transition: 'flash', look: 'punchy' },
  { id: 'boxed', label: 'Boxed', hint: 'Boxed captions, punch-in zooms', style: 'viral', caption: 'streamBox', zoom: 'smooth', transition: 'zoom', look: 'vivid' },
  { id: 'story', label: 'Story', hint: 'One word at a time, warm colour', style: 'natural', caption: 'storyWord', zoom: 'smooth', transition: 'crossfade', look: 'warm' },
  { id: 'duo', label: 'Two-word', hint: 'Two words at a time, light zooms', style: 'natural', caption: 'streamDuo', zoom: 'smooth', transition: 'cut', look: 'cool' },
  { id: 'cine', label: 'Cinematic', hint: 'Slow pace, film colour', style: 'minimal', caption: 'stream', zoom: 'smooth', transition: 'blur', look: 'cinematic' },
];
import { captionPicker } from './captionui.js';
import { loadAnalysis } from './pipeline.js';
import { openSeo } from './seoui.js';
import { ASPECTS, STYLES, CAPTION_PRESETS, FONTS, payoffHook, buildEdit, captionItems, segDur, timelineDur, tlToSrc, srcToTl, musicFor, autoStyle, framingFor, presetKey } from './autoedit.js';
import { SPEAKER_COLORS } from './speakers.js';
import { searchOnline, profileForClip, platformWorkflow, importTrack, AUDIO_EXT } from './music.js';
import { FR, grabThumb, CLIP_MIN, CLIP_MAX } from './analysis.js';
import { runCommand } from './assistant.js';
import { openExport } from './exportui.js';
import { BUILTIN } from './sfx.js';
import { viralPlan } from './viralui.js';
import { FEATURES } from './features.js';
import { TOOLS as AI_TOOLS, suggest as aiSuggest } from './aiassist.js';

export async function openEditor(root, project, clipId, nav) {
  const an = (await loadAnalysis(project.id)) || {};
  const url = await blobURL(project.mediaKey);
  let clip = project.clips.find((c) => c.id === clipId) || project.clips[0];
  const E = () => clip.edit;
  let sel = null, pps = 60, leftTab = 'media', undo = [], redo = [], saveT, snap = null;
  const fps = project.fps || 30;
  let snapOn = state.settings.snap !== false, linkOn = state.settings.linkTracks !== false;
  const multi = new Set();
  let tlBuilt = false, area, cv, rulerC, labelsEl, viewW = 800, scrollL = 0, laneEls = {}, tlEls = {};
  let thumbGen = 0, thumbNeed = new Set();
  let tlCanvas = null, tlReady = false;
  const chat = [];

  /* ---------- layout ---------- */
  const title = h('input', { class: 'title-input', value: clip.title, 'aria-label': 'Clip title', onchange: (e) => { clip.title = e.target.value; save(); } });
  const saveState = h('span', { class: 'save-state' }, h('i'), 'Saved');
  const btnUndo = h('button', { class: 'icon-btn', title: 'Undo (⌘Z)', onclick: () => doUndo() }, icon('undo'));
  const btnRedo = h('button', { class: 'icon-btn', title: 'Redo (⇧⌘Z)', onclick: () => doRedo() }, icon('redo'));
  const top = h('div', { class: 'ed-top' },
    h('div', { class: 'row gap-s' }, h('button', { class: 'icon-btn', title: 'Back to results', onclick: () => nav.back() }, icon('back')), h('div', { class: 'crumbs' }, h('span', { class: 'muted' }, project.title), h('span', { class: 'sep' }, '/'), title), saveState),
    h('div', { class: 'row gap-s' }, btnUndo, btnRedo, h('button', { class: 'btn ghost sm', onclick: () => openSeo(project, clip) }, icon('type', 16), 'Title & tags'), h('button', { class: 'btn ghost sm', onclick: () => versionsModal() }, icon('history', 16), 'Versions'),
      h('button', { class: 'btn primary sm', 'data-magnetic': '', onclick: () => openExport(project, clip) }, icon('export', 16), 'Export')));

  const canvas = h('canvas', { class: 'preview' });
  const safe = h('div', { class: 'safe' }, h('i', { class: 'rail' }), h('i', { class: 'bottom' }), h('i', { class: 'topbar' }));
  const stageBox = h('div', { class: 'stage-box' }, canvas, safe);
  const tNow = h('span', { class: 'mono' }, '0:00.00'), tDur = h('span', { class: 'mono muted tc-dur' }, '0:00.00');
  const pxBtn = h('button', { class: 'chip px-chip', 'data-proxy': 'off', onclick: () => toggleProxy() }, 'Full quality');
  const playBtn = h('button', { class: 'play-btn', 'aria-label': 'Play', onclick: () => player.toggle() }, icon('play', 20));
  const transport = h('div', { class: 'transport' },
    h('div', { class: 'row gap-s' }, tNow, h('span', { class: 'muted' }, '/'), tDur),
    h('div', { class: 'row gap-s' }, h('button', { class: 'icon-btn', title: `Previous frame (${keyOf('frameBack')})`, 'aria-label': 'Previous frame', onclick: () => stepFrame(-1) }, icon('back')), playBtn, h('button', { class: 'icon-btn', title: `Next frame (${keyOf('frameFwd')})`, 'aria-label': 'Next frame', onclick: () => stepFrame(1) }, icon('chevron'))),
    h('div', { class: 'row gap-s' }, pxBtn, h('button', { class: 'chip', title: 'Show platform safe zones', onclick: (e) => { safe.classList.toggle('on'); e.currentTarget.classList.toggle('on'); } }, 'Safe zones'), aspectMenu()));
  const stage = h('section', { class: 'ed-stage' }, h('div', { class: 'stage-wrap' }, stageBox), transport);

  const leftTabs = h('nav', { class: 'ltabs' });
  const leftPanel = h('div', { class: 'lpanel scroll' });
  const left = h('aside', { class: 'ed-left' }, leftTabs, leftPanel);
  const inspector = h('div', { class: 'inspector scroll' });
  const chatLog = h('div', { class: 'chat-log scroll' });
  const chatInput = h('textarea', { rows: 1, placeholder: 'Ask for an edit…', onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); } } });
  const assistant = h('div', { class: 'assistant' },
    h('div', { class: 'panel-title' }, icon('sparkle', 15), 'Assistant'),
    chatLog,
    h('div', { class: 'chat-suggest' }, ['Make this clip funnier', 'Remove the boring parts', 'Find a better song', 'Make this 30 seconds', 'Zoom in when he starts laughing'].map((s) => h('button', { class: 'chip', onclick: () => { chatInput.value = s; sendChat(); } }, s))),
    h('div', { class: 'chat-input' }, chatInput, h('button', { class: 'icon-btn accent', 'aria-label': 'Send', onclick: () => sendChat() }, icon('send', 16))));
  const aiBox = h('div', { class: 'ai-assist' });
  const right = h('aside', { class: 'ed-right' }, inspector, FEATURES.autoEdit ? assistant : aiBox);
  const resL = h('div', { class: 'resizer', 'data-side': 'l' }), resR = h('div', { class: 'resizer', 'data-side': 'r' });
  const body = h('div', { class: 'ed-body' }, left, resL, stage, resR, right);

  const tlTools = h('div', { class: 'tl-tools' });
  const tlScroll = h('div', { class: 'tl-scroll' });
  const timeline = h('div', { class: 'ed-timeline' }, tlTools, tlScroll);
  const root2 = h('div', { class: 'editor enter' }, top, body, timeline);
  root.replaceChildren(root2);

  const playhead = h('div', { class: 'playhead' }, h('i'));
  /* ---------- player ---------- */
  let previewEdit = null; // AI Assist preview: a copy with one suggestion applied, never saved
  const player = new Player({ url, D: an.D, canvas, getEdit: () => previewEdit || E(), onTime: (t) => { const s2 = fmtTime(t, true); if (tNow.textContent !== s2) tNow.textContent = s2; movePlayhead(t); } });
  // drags and sliders fire faster than the screen refreshes: redraw at most once per frame
  let liveQ = 0;
  // a trim seeks the preview to the edge frame: it redraws when that frame arrives, not every refresh
  const live = () => { if (!liveQ) liveQ = requestAnimationFrame(() => { liveQ = 0; renderTimeline(); if (!player.v.seeking) player.draw(); }); };
  player.onEnd = syncPlay;
  function syncPlay() { playBtn.innerHTML = ''; playBtn.append(icon(player.playing ? 'pause' : 'play', 20)); playBtn.classList.toggle('on', player.playing); }
  const origToggle = player.toggle.bind(player);
  player.toggle = async () => { await origToggle(); syncPlay(); };
  async function loadMusic() {
    const t = E().music && state.music.find((x) => x.id === E().music.trackId);
    await player.setMusic(t ? await blobURL(t.blobKey) : null);
  }
  function sizeCanvas() {
    const [w, hh] = ASPECTS[E().aspect]; const k = 720 / Math.max(w, hh);
    canvas.width = Math.round(w * k); canvas.height = Math.round(hh * k);
    stageBox.style.aspectRatio = `${w} / ${hh}`;
    stageBox.classList.toggle('vertical', hh > w);
    safe.dataset.aspect = E().aspect;
  }
  function seek(t) { player.seek(t); }
  // frame steps land exactly on frame boundaries of the timeline
  function stepFrame(n) { if (player.playing) { player.pause(); syncPlay(); } seek((Math.round(player.t * fps) + n) / fps + 1e-4); }
  /* ---------- preview quality: proxy for smooth editing, originals for export ---------- */
  let usingProxy = false;
  function pxLabel(st, p) {
    pxBtn.dataset.proxy = st; pxBtn.classList.toggle('on', st === 'on');
    pxBtn.textContent = st === 'on' ? 'Proxy preview' : st === 'building' ? `Optimising ${Math.round((p || 0) * 100)}%` : 'Full quality';
    pxBtn.title = st === 'on' ? 'Previewing a lighter copy for smooth editing. Export always uses the original file. Click for full quality.' : st === 'building' ? 'Building a lighter preview copy in the background. Editing still works.' : 'Previewing the original file. Click to build a lighter preview copy for smoother scrubbing.';
  }
  async function useProxy(on) {
    const u = on ? await proxyURL(project) : null;
    usingProxy = !!u; await player.setSource(u || url); pxLabel(usingProxy ? 'on' : 'off'); thumbGen++; renderTimeline();
  }
  async function startProxy() {
    pxLabel('building', proxyState(project).p);
    try { await buildProxy(project, (p) => pxLabel('building', p)); if (document.body.contains(root2) && state.settings.previewQuality !== 'full') await useProxy(true); else pxLabel('off'); }
    catch (e) { pxLabel('off'); toast(`Preview copy failed: ${e.message}`, 'error'); }
  }
  async function toggleProxy() {
    const st = proxyState(project).state;
    if (st === 'building') return toast('Optimising in the background — editing still works');
    if (usingProxy) { state.settings.previewQuality = 'full'; setSettings(state.settings); return useProxy(false); }
    state.settings.previewQuality = 'proxy'; setSettings(state.settings);
    if (st === 'ready') return useProxy(true);
    startProxy();
  }
  sizeCanvas(); await ensureFonts(); await player.ready; await loadMusic(); player.seek(0);
  { const q = state.settings.previewQuality || 'auto', st = proxyState(project).state;
    if (q !== 'full' && st === 'ready') await useProxy(true);
    else if (st === 'building') startProxy();
    else if ((q === 'proxy' || (q === 'auto' && wantsProxy(project))) && st === 'none') startProxy();
    else pxLabel('off'); }

  /* ---------- history ---------- */
  function begin() { if (aiPrev) { stopPreview(); renderAI(); } snap = structuredClone(E()); }
  // Linked (default): zooms, text and sounds follow the moment they were on when the main track changes.
  // Unlinked, or a plain delete that leaves a gap: other tracks keep their timeline positions.
  function commit(label, opts = {}) {
    if (!snap) return;
    if (!opts.noRetime && linkOn && JSON.stringify(snap.segments) !== JSON.stringify(E().segments)) retime(snap, E());
    else clampToEnd(E());
    undo.push({ edit: snap, label }); if (undo.length > 120) undo.shift(); redo = []; snap = null; changed();
  }
  function clampToEnd(ed) {
    const dur = timelineDur(ed);
    ed.overlays = ed.overlays.filter((o) => o.t0 < dur - 0.05).map((o) => (o.t1 > dur + 0.05 && o.t1 < 1e5 ? { ...o, t1: dur } : o));
    ed.sfx = ed.sfx.filter((x) => x.t < dur - 0.05); ed.zooms = ed.zooms.filter((z) => z.t < dur - 0.1);
  }
  // After the video is trimmed, cut or reordered, zooms, sound effects and overlays follow the moment they were on;
  // anything whose moment was cut out goes, the opening hook stays at the start and nothing runs past the new end.
  function retime(old, ed) {
    const dur = timelineDur(ed), oldDur = timelineDur(old);
    const at = (t) => srcToTl(ed, tlToSrc(old, t).src);
    ed.zooms = (ed.zooms || []).flatMap((z) => { const t = at(z.t); return t == null || t >= dur - 0.2 ? [] : [{ ...z, t, dur: Math.min(z.dur, dur - t) }]; });
    ed.sfx = (ed.sfx || []).flatMap((s) => { const t = at(s.t); return t == null || t >= dur - 0.05 ? [] : [{ ...s, t }]; });
    ed.overlays = (ed.overlays || []).flatMap((o) => {
      if (o.t0 <= 0.05) return [{ ...o, t0: 0, t1: o.t1 >= oldDur - 0.05 ? Math.max(o.t1, dur) : Math.min(o.t1, dur) }]; // hooks and headlines open the clip
      const t0 = at(o.t0); if (t0 == null || t0 >= dur - 0.2) return [];
      return [{ ...o, t0, t1: o.t1 >= oldDur - 0.05 ? Math.max(o.t1, dur) : Math.min(dur, t0 + (o.t1 - o.t0)) }];
    });
    if (ed.music && ed.music.start >= dur - 1) ed.music.start = 0;
  }
  function change(label, fn, opts) { begin(); fn(E()); commit(label, opts); }
  function doUndo() { stopPreview(); const u = undo.pop(); if (!u) return; redo.push({ edit: structuredClone(E()), label: u.label }); clip.edit = u.edit; changed(true); toast(`Undid ${u.label}`); }
  function doRedo() { stopPreview(); const r = redo.pop(); if (!r) return; undo.push({ edit: structuredClone(E()), label: r.label }); clip.edit = r.edit; changed(true); toast(`Redid ${r.label}`); }
  function changed(full) {
    btnUndo.disabled = !undo.length; btnRedo.disabled = !redo.length;
    if (sel && !findSel()) sel = null;
    sizeCanvas(); player.applyAudio(); if (player.t > player.duration) player.seek(player.duration);
    tDur.textContent = fmtTime(player.duration, true);
    const out = player.duration < CLIP_MIN - 0.05 || player.duration > CLIP_MAX + 0.05;
    tDur.classList.toggle('len-warn', out); tDur.title = out ? `Clips are meant to be ${CLIP_MIN}–${CLIP_MAX} seconds` : '';
    // the timeline and preview update in this frame; side panels and the crash journal right after it paints
    renderTimeline(); player.draw(); save();
    lateFull ||= !!full; if (!lateQ) lateQ = requestAnimationFrame(() => setTimeout(() => { lateQ = 0; renderInspector(); if (lateFull) renderLeft(); lateFull = false; journal(); }, 0));
  }
  let lateQ = 0, lateFull = false;
  // crash safety: every change is written synchronously to a small journal until the project save lands
  // crash journal in IndexedDB: written at once (localStorage is flushed lazily and is lost if the app is killed)
  const jKey = () => `recover_${project.id}_${clip.id}`;
  let recPending = false; // a recovery offer is open: its journal entry stays until you choose
  function journal() { if (recPending) return; put('kv', jKey(), { at: Date.now(), title: clip.title, edit: E() }).catch(() => { /* the regular save still runs */ }); }
  function save() {
    saveState.className = 'save-state saving'; saveState.lastChild.textContent = 'Saving…';
    clearTimeout(saveT);
    saveT = setTimeout(flush, 500);
  }
  async function flush() {
    clearTimeout(saveT); saveT = null; const k = jKey();
    await saveProject(project); if (!recPending) del('kv', k).catch(() => {}); saveState.className = 'save-state'; saveState.lastChild.textContent = 'Saved';
  }
  function snapshotVersion(label) { clip.versions.unshift({ id: uid(), label, at: Date.now(), edit: structuredClone(E()) }); clip.versions = clip.versions.slice(0, 40); }

  /* ---------- left sidebar ---------- */
  const TABS = [['media', 'image', 'Media'], ['audio', 'music', 'Audio'], ['text', 'type', 'Text'], ['captions', 'captions', 'Captions'], ['effects', 'wand', 'Effects'], ['clips', 'film', 'Clips']];
  function renderTabs() {
    leftTabs.replaceChildren(...TABS.map(([id, ic, l]) => h('button', { class: `ltab ${leftTab === id ? 'on' : ''}`, onclick: () => { leftTab = id; renderTabs(); renderLeft(); } }, icon(ic, 18), h('span', {}, l))));
  }
  function section(t, ...kids) { return h('div', { class: 'psec' }, t ? h('div', { class: 'psec-title' }, t) : null, ...kids); }
  function slider(label, val, min, max, step, on, fmt = (v) => v) {
    const out = h('span', { class: 'mono muted' }, fmt(val));
    const inp = h('input', { type: 'range', min, max, step, value: val });
    inp.addEventListener('pointerdown', begin);
    inp.addEventListener('input', () => { on(+inp.value); out.textContent = fmt(+inp.value); player.applyAudio(); live(); });
    inp.addEventListener('change', () => commit(label, { noRetime: !/speed|hold/i.test(label) }));
    return h('div', { class: 'slider' }, h('div', { class: 'row between' }, h('label', {}, label), out), inp);
  }
  function toggle(label, val, on) {
    return h('label', { class: 'switch-row' }, h('input', { type: 'checkbox', checked: val, onchange: (e) => change(label, () => on(e.target.checked)) }), h('span', { class: 'switch' }), label);
  }
  function segc(opts, cur, on) { return h('div', { class: 'seg' }, opts.map(([v, l]) => h('button', { class: v === cur ? 'on' : '', onclick: () => on(v) }, l))); }

  function renderLeft() {
    const e = E(); let c;
    if (leftTab === 'clips') {
      c = [section(`${project.clips.length} clips`, h('div', { class: 'clip-list' }, project.clips.map((k, i) => h('button', { class: `clip-row ${k.id === clip.id ? 'on' : ''}`, style: { '--i': i }, onclick: () => switchClip(k.id) },
        h('img', { src: k.thumb || project.thumb, alt: '' }), h('div', { class: 'grow' }, h('div', { class: 'ellipsis' }, k.title), h('div', { class: 'muted small ellipsis' }, `${fmtDur(timelineDur(k.edit))} · ${k.hookLabel ? k.hookLabel.split(' · ')[0] : k.category}`)), h('span', { class: 'score-pill' }, k.scores.total)))))];
    } else if (leftTab === 'media') {
      const bin = project.bin || [];
      c = [section('Media', h('button', { class: 'btn ghost sm full', onclick: () => pickFiles('video/*,image/*', importMedia) }, icon('upload', 16), 'Import video or images'),
          bin.length ? h('div', { class: 'media-grid' }, bin.map((m) => mediaTile(m))) : h('div', { class: 'empty-s' }, 'Import clips or pictures, then drag them onto the timeline.'),
          h('div', { class: 'muted small' }, 'Drag onto the timeline, or press + to add at the playhead. Videos go on the Overlay track over your clip.')),
        section('Source', h('div', { class: 'muted small' }, `${project.fileName || project.title} · ${fmtTime(project.duration)} · ${project.width}×${project.height}`),
          h('div', { class: 'muted small' }, 'Drag either edge of a clip on the main track to reveal more of the source.'))];
    } else if (leftTab === 'audio') {
      const cur = e.music, lib = state.music.filter((t) => t.kind !== 'sfx'), sfx = state.music.filter((t) => t.kind === 'sfx');
      c = [section('Music', cur ? h('div', { class: 'now-track' }, h('div', { class: 'eq' }, h('i'), h('i'), h('i')), h('div', { class: 'grow' }, h('div', {}, cur.name), h('div', { class: 'muted small' }, 'Select it on the timeline to change volume and fades')), h('button', { class: 'icon-btn', title: 'Remove music', onclick: () => { change('remove music', (ed) => { ed.music = null; }, { noRetime: true }); loadMusic(); renderLeft(); } }, icon('x', 16))) : null,
          lib.length ? h('div', { class: 'list' }, lib.slice(0, 30).map((t) => dragRow({ kind: 'music', trackId: t.id, name: t.name }, t.name, fmtDur(t.duration), () => dropMedia({ kind: 'music', trackId: t.id }, 0), cur?.trackId === t.id)))
            : h('div', { class: 'empty-s' }, 'Your music library is empty. Clipd never generates music — upload tracks you have the rights to.'),
          h('button', { class: 'btn ghost sm full', onclick: () => pickFile('audio/*', async (f) => { toast('Analysing track…'); await importTrack(f); renderLeft(); }) }, icon('upload', 16), 'Upload track')),
        section('Sound effects', sfx.length ? h('div', { class: 'list' }, sfx.map((t) => dragRow({ kind: 'sfx', key: t.blobKey, trackId: t.id, name: t.name, dur: t.duration }, t.name, fmtDur(t.duration), () => dropMedia({ kind: 'sfx', key: t.blobKey, trackId: t.id, name: t.name, dur: t.duration }, player.t)))) : null,
          h('div', { class: 'row wrap gap-s' }, Object.entries(BUILTIN).map(([k, n]) => { const m = { kind: 'sfx', key: 'sfx:' + k, name: n, dur: 1, volume: 0.4 }; return h('button', { class: 'chip', draggable: 'true', title: 'Drag onto the timeline, or click to add at the playhead', ondragstart: (ev) => dragData(ev, m), onclick: () => dropMedia(m, player.t) }, n); })),
          h('button', { class: 'btn ghost sm full', onclick: () => pickFile('audio/*', async (f) => { if (!AUDIO_EXT.test(f.name)) return toast('Unsupported audio format', 'error'); toast('Analysing sound effect…'); await importTrack(f, { kind: 'sfx' }); renderLeft(); }) }, icon('upload', 16), 'Upload sound effect')),
        section('Online suggestions', h('div', { class: 'muted small' }, `Looking for: ${profileForClip(clip).moods.join(', ')}. Trending data is not provided by the catalogue, so none is shown.`), onlineBox(profileForClip(clip).moods[0]))];
    } else if (leftTab === 'text') {
      const P = [{ label: 'Default', text: 'Your text', size: 0.07, outline: 10 }, { label: 'Bold outline', text: 'BOLD TEXT', size: 0.09, outline: 16, weight: 900 }, { label: 'Title', text: 'Title', size: 0.11, outline: 14, y: 0.16 }, { label: 'Small', text: 'small text', size: 0.05, outline: 8, y: 0.8 }, { label: 'Yellow', text: 'Look at this', size: 0.08, outline: 14, color: '#FFD60A' }];
      const hk = e.overlays.find((o) => o.type === 'hook');
      c = [section('Add text', h('div', { class: 'text-grid' }, P.map((pr) => h('button', { class: 'text-tile', draggable: 'true', title: 'Drag onto the timeline, or click to add at the playhead', ondragstart: (ev) => dragData(ev, { kind: 'text', preset: pr }), onclick: () => addTextAt(player.t, pr) },
          h('span', { style: { color: pr.color || '#fff', fontWeight: 900, fontSize: `${Math.round(pr.size * 160)}px`, WebkitTextStroke: `${Math.max(1, pr.outline / 6)}px #000`, paintOrder: 'stroke fill' } }, pr.label)))),
          h('div', { class: 'muted small' }, 'Bold, with a thick outline and no box. Select text on the timeline to change font, size and colour, or drag it in the preview.')),
        section('Hook title', toggle('Show a hook title on the first seconds', !!hk, (v) => { const ed = E(); if (v && !ed.overlays.some((o) => o.type === 'hook')) ed.overlays.push({ id: uid(), type: 'hook', kind: 'title', text: payoffHook(clip, an.tr), t0: 0, t1: 3.2 }); if (!v) ed.overlays = ed.overlays.filter((o) => o.type !== 'hook'); }),
          h('div', { class: 'muted small' }, 'AI Assist can suggest hook lines — nothing is added until you apply one.'))];
    } else if (leftTab === 'captions') {
      const cap = e.captions;
      c = [
        section(null, toggle('Show captions', cap.enabled, (v) => (cap.enabled = v)),
          !an.tr ? h('div', { class: 'note' }, icon('info', 16), h('span', {}, 'No transcript yet. On-device captions need a one-time model download (internet) — re-analyse to retry, or import an SRT/VTT file.'), h('button', { class: 'btn ghost xs', onclick: () => pickFile('.srt,.vtt', importSubs) }, 'Import SRT/VTT')) : h('div', { class: 'muted small' }, `Transcript: ${({ api: 'speech-to-text', local: 'on-device', file: 'imported file' })[an.tr.source]}${an.tr.language ? ` · language: ${an.tr.language}` : ''}`)),
        section(`Styles · ${Object.keys(CAPTION_PRESETS).length}`, captionPicker({ value: presetKey(cap.preset), dense: true, onPick: (k) => { const p = CAPTION_PRESETS[k]; change('caption preset', (ed) => { ed.captions.enabled = true; ed.captions.preset = k; ed.captions.style = { ...p }; if (an.tr) ed.captions.items = captionItems(an.tr, ed, p, an.D); }); } })),
        section('Style',
          h('div', { class: 'row gap-s' }, h('label', { class: 'lbl' }, 'Font'), h('select', { onchange: (ev) => change('caption font', () => (cap.style.font = ev.target.value)) }, FONTS.map((f) => h('option', { selected: cap.style.font === f, style: { fontFamily: f } }, f)))),
          slider('Size', cap.style.size, 28, 110, 1, (v) => (cap.style.size = v)),
          slider('Position', cap.pos, 0.15, 0.85, 0.01, (v) => (cap.pos = v), (v) => `${Math.round(v * 100)}%`),
          slider('Outline', cap.style.outline, 0, 16, 1, (v) => (cap.style.outline = v)),
          slider('Shadow', cap.style.shadow, 0, 30, 1, (v) => (cap.style.shadow = v)),
          h('div', { class: 'row gap-m' }, h('label', { class: 'color' }, h('input', { type: 'color', value: cap.style.color, onchange: (ev) => change('caption colour', () => (cap.style.color = ev.target.value)) }), 'Text'),
            h('label', { class: 'color' }, h('input', { type: 'color', value: cap.style.highlight, onchange: (ev) => change('highlight colour', () => (cap.style.highlight = ev.target.value)) }), 'Highlight')),
          h('div', { class: 'lbl' }, 'Background'), segc([['none', 'None'], ['pill', 'Pill'], ['box', 'Box']], cap.style.bg, (v) => change('caption background', () => (cap.style.bg = v))),
          h('div', { class: 'lbl' }, 'Animation'), segc([['pop', 'Pop'], ['slide', 'Slide'], ['fade', 'Fade']], cap.style.anim, (v) => change('caption animation', () => (cap.style.anim = v))),
          h('div', { class: 'lbl' }, 'Grouping'), segc([['word', 'Word'], ['chunk', '3 words'], ['line', 'Line']], cap.style.mode, (v) => change('caption grouping', (ed) => { cap.style.mode = v; if (an.tr) ed.captions.items = captionItems(an.tr, ed, cap.style, an.D); })),
          toggle('Uppercase', cap.style.upper, (v) => (cap.style.upper = v))),
        speakerSection(cap),
        section('Translate', h('div', { class: 'row gap-s' }, h('select', { id: 'tlang' }, ['Spanish', 'Portuguese', 'French', 'German', 'Italian', 'Japanese', 'Korean', 'Hindi', 'Arabic', 'English'].map((l) => h('option', {}, l))),
          h('button', { class: 'btn ghost sm', onclick: translate }, 'Translate')), h('div', { class: 'muted small' }, 'Uses your Claude key. Timing is preserved.')),
        section(`Lines (${cap.items.length})`, h('div', { class: 'cap-lines' }, cap.items.map((it) => {
          const tl = srcToTl(e, it.s0);
          return h('div', { class: `cap-line ${sel?.id === it.id ? 'on' : ''}`, onclick: () => { select('caption', it.id); if (tl != null) seek(tl); } },
            h('span', { class: 'mono muted small' }, tl == null ? 'cut' : fmtTime(tl, true)), h('span', { class: 'grow' }, it.words.map((w) => w.w).join(' ')));
        }))),
      ];
    } else {
      const r = e.reframe;
      c = [
        !FEATURES.autoEdit ? null : section('Styles', h('div', { class: 'style-grid' }, EDIT_STYLES.map((s) => h('button', { class: `style-btn ${e.editStyle === s.id ? 'on' : ''}`, title: s.hint, onclick: () => applyStyle(s) }, s.label))),
          h('div', { class: 'muted small' }, 'One click sets the pace, captions, zooms, transitions and colour. Your previous edit is kept in Versions.')),
        !FEATURES.autoEdit ? null : section('Editing intensity', h('div', { class: 'style-grid' }, [['auto', 'Auto'], ...Object.entries(STYLES).map(([k, s]) => [k, s.label])].map(([k, l]) =>
          h('button', { class: `style-btn ${e.style === k ? 'on' : ''}`, onclick: () => restyle(k === 'auto' ? autoStyle(clip) : k) }, l))), h('div', { class: 'muted small' }, 'Rebuilds cuts, zooms and captions. Your previous edit is kept in Versions.')),
        section('Zoom style', h('div', { class: 'style-grid', style: { gridTemplateColumns: '1fr 1fr' } }, Object.entries(ZOOM_STYLES).map(([k, z]) => h('button', { class: `style-btn ${(e.zoomStyle || state.settings.zoomStyle || 'smooth') === k ? 'on' : ''}`, title: z.hint, onclick: () => { change('zoom style', (ed) => { ed.zoomStyle = k; }); renderLeft(); } }, z.label))),
          h('div', { class: 'muted small' }, (ZOOM_STYLES[e.zoomStyle || state.settings.zoomStyle] || ZOOM_STYLES.smooth).hint)),
        section('Format', segc(Object.keys(ASPECTS).map((a) => [a, a]), e.aspect, (v) => change('aspect ratio', (ed) => { ed.aspect = v; ed.reframe.track = framingFor(clip, an.V, project.width, project.height, v); })),
          state.settings.brand?.logoKey && state.settings.brand.enabled !== false && project.brandOn ? toggle('Show brand logo on this clip', !e.brandOff, (v) => (E().brandOff = !v)) : null,
          h('div', { class: 'lbl' }, 'Layout'), segc([['single', 'Single'], ['split', 'Split'], ['gaming', 'Gaming'], ['fit', 'Fit']], r.layout, (v) => { change('layout', () => (r.layout = v)); renderLeft(); }),
          toggle('Auto-track speakers & action', r.mode === 'auto', (v) => (r.mode = v ? 'auto' : 'manual')),
          slider('Horizontal framing', r.x, 0, 1, 0.01, (v) => { r.x = v; r.mode = 'manual'; }, (v) => `${Math.round(v * 100)}%`),
          slider('Vertical framing', r.y, 0, 1, 0.01, (v) => (r.y = v), (v) => `${Math.round(v * 100)}%`),
          slider('Base zoom', r.zoom, 1, 2.5, 0.01, (v) => (r.zoom = v), (v) => `${v.toFixed(2)}×`),
          r.layout === 'split' ? [slider('Top speaker', r.splitA ?? 0.27, 0, 1, 0.01, (v) => (r.splitA = v)), slider('Bottom speaker', r.splitB ?? 0.73, 0, 1, 0.01, (v) => (r.splitB = v))] : null,
          r.layout === 'fit' || r.noSubject ? [slider('Background blur', r.blur ?? 0.6, 0, 1, 0.01, (v) => (r.blur = v), (v) => (v < 0.01 ? 'Off' : `${Math.round(v * 100)}%`)), slider('Background darkness', r.dim ?? (r.layout === 'fit' ? 0.18 : 0.25), 0, 0.7, 0.01, (v) => (r.dim = v), (v) => `${Math.round(v * 100)}%`)] : null,
          r.layout === 'gaming' ? [slider('Facecam X', r.camX ?? 0.12, 0, 1, 0.01, (v) => (r.camX = v)), slider('Facecam Y', r.camY ?? 0.15, 0, 1, 0.01, (v) => (r.camY = v)), slider('Facecam zoom', r.camZ ?? 3.2, 1, 6, 0.05, (v) => (r.camZ = v))] : null,
          h('div', { class: 'muted small' }, an.V?.faceDetection ? 'Face tracking active.' : 'Tracking follows motion (face detection unavailable on this system). Drag the preview to reframe.')),
        section('Transitions', h('div', { class: 'style-grid' }, Object.entries(TRANSITIONS).map(([k, tr]) => h('button', { class: `style-btn ${transitionOf(e) === k ? 'on' : ''}`, title: tr.hint, onclick: () => { change('transition', (ed) => { ed.transition = k; }); renderLeft(); } }, tr.label))),
          h('div', { class: 'muted small' }, `${TRANSITIONS[transitionOf(e)].hint}. Applied at every cut.`)),
        section('Retention', toggle('Progress bar', !!e.progress, (v) => (E().progress = v)),
          (() => { const hk = e.overlays.find((o) => o.type === 'hook'); return toggle('Hook title on the first seconds', !!hk, (v) => { const ed = E(); if (v && !ed.overlays.some((o) => o.type === 'hook')) ed.overlays.push({ id: uid(), type: 'hook', kind: 'title', text: payoffHook(clip, an.tr), t0: 0, t1: 3.2 }); if (!v) ed.overlays = ed.overlays.filter((o) => o.type !== 'hook'); }); })(),
          h('div', { class: 'muted small' }, 'Both keep people watching: the title teases the payoff, the bar shows the end is close.')),
        section('Colour', h('div', { class: 'lbl' }, 'Look'), h('div', { class: 'style-grid' }, LOOK_LIST.map(([k, l]) => h('button', { class: `style-btn ${(e.look || '') === k ? 'on' : ''}`, onclick: () => { change('colour look', (ed) => { ed.look = k || undefined; }); renderLeft(); } }, l))),
          slider('Brightness', e.adjust.brightness, 50, 150, 1, (v) => (e.adjust.brightness = v)), slider('Contrast', e.adjust.contrast, 50, 150, 1, (v) => (e.adjust.contrast = v)), slider('Saturation', e.adjust.saturation, 0, 200, 1, (v) => (e.adjust.saturation = v))),
        section('Sound', h('div', { class: 'muted small' }, 'Three separate tracks, each with its own volume.'),
          slider('Imported sound', e.audio.dialogue, 0, 2, 0.01, (v) => (e.audio.dialogue = v), (v) => `${Math.round(v * 100)}%`),
          slider('Sound effects', e.audio.sfx ?? 1, 0, 2, 0.01, (v) => (e.audio.sfx = v), (v) => `${Math.round(v * 100)}%`),
          e.music ? slider('Background music', e.music.volume, 0, 1, 0.01, (v) => (e.music.volume = v), (v) => `${Math.round(v * 100)}%`) : h('div', { class: 'muted small' }, 'Background music — none added (Music tab)'), toggle('Normalise loudness', e.audio.normalize, (v) => (e.audio.normalize = v)), toggle('Reduce background noise', e.audio.denoise, (v) => (e.audio.denoise = v)), toggle('Clean up voice (less hum, hiss and boxy room sound)', !!e.audio.voice, (v) => (e.audio.voice = v))),
      ];
    }
    leftPanel.replaceChildren(h('div', { class: 'panel-in' }, c));
  }

  function onlineBox(mood) {
    const box = h('div', { class: 'online' }, h('div', { class: 'skeleton-list' }, h('i'), h('i'), h('i')));
    searchOnline(mood).then((res) => {
      box.replaceChildren(...res.slice(0, 8).map((t) => h('div', { class: 'list-row' }, h('img', { class: 'art', src: t.artwork, alt: '' }),
        h('div', { class: 'grow' }, h('div', { class: 'ellipsis' }, t.name), h('div', { class: 'muted small ellipsis' }, `${t.artist} · ${t.genre}`)),
        h('button', { class: 'icon-btn', title: 'Preview', onclick: (ev) => previewAudio(t.preview, ev.currentTarget) }, icon('play', 14)),
        h('button', { class: 'btn ghost xs', onclick: () => platformModal(t) }, 'Use'))));
      if (!res.length) box.replaceChildren(h('div', { class: 'empty-s' }, 'No results.'));
    }).catch((err) => box.replaceChildren(h('div', { class: 'empty-s' }, `Online search unavailable: ${err.message}`)));
    return box;
  }
  function platformModal(t) {
    modal('Use as platform sound', h('div', { class: 'stack' },
      h('div', { class: 'row gap-m' }, h('img', { class: 'art lg', src: t.artwork, alt: '' }), h('div', {}, h('div', { class: 'strong' }, t.name), h('div', { class: 'muted' }, `${t.artist} · ${t.genre}`), h('div', { class: 'muted small' }, `Source: ${t.source}`), h('div', { class: 'muted small' }, 'Popularity: not provided by source'))),
      h('div', { class: 'note warn' }, icon('info', 16), h('span', {}, t.rights)),
      h('ol', { class: 'steps' }, platformWorkflow(t).map((s) => h('li', {}, s)))), [
      { label: 'Close' },
      { label: 'Attach recommendation', primary: true, onClick: async () => { change('platform sound', (ed) => { ed.platformSound = { name: t.name, artist: t.artist, link: t.link }; ed.music = null; }); await loadMusic(); renderLeft(); toast('Recommendation saved — export without music and add it on the platform', 'ok', 4200); } },
    ]);
  }
  let prevAudio;
  function previewAudio(src, btn) {
    if (prevAudio && !prevAudio.paused && prevAudio.src === src) { prevAudio.pause(); return; }
    prevAudio?.pause(); prevAudio = new Audio(src); prevAudio.volume = 0.7; prevAudio.play();
    $$('.list-row .icon-btn.playing').forEach((b) => b.classList.remove('playing')); btn.classList.add('playing');
    prevAudio.onpause = () => btn.classList.remove('playing');
  }

  async function translate() {
    const s = state.settings; const lang = $('#tlang').value;
    if (!s.claudeKey) return toast('Add a Claude API key in Settings to translate captions', 'error');
    const items = E().captions.items; if (!items.length) return toast('No captions to translate');
    toast(`Translating to ${lang}…`);
    try {
      const r = await netFetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': s.claudeKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify({ model: s.claudeModel, max_tokens: 4000, messages: [{ role: 'user', content: `Translate each caption line into natural, punchy ${lang} for short-form video. Keep slang and humour. Return ONLY a JSON array of strings with exactly ${items.length} entries.\n${JSON.stringify(items.map((i) => i.words.map((w) => w.w).join(' ')))}` }] }) });
      if (!r.ok) throw new Error(`Claude request failed (${r.status})`);
      const j = await r.json(), mt = (j.content?.[0]?.text || '').match(/\[[\s\S]*\]/); if (!mt) throw new Error('no translation came back');
      const arr = JSON.parse(mt[0]);
      change('translate captions', () => items.forEach((it, i) => { if (typeof arr[i] === 'string' && arr[i].trim()) setCaptionText(it, arr[i]); }));
      toast('Captions translated', 'ok');
    } catch (e) { toast(`Translation failed: ${e.message}`, 'error'); }
  }
  // Per-speaker caption colours and names
  function speakerSection(cap) {
    const n = an.tr?.speakers || 0;
    if (n < 2) return an.tr ? section('Speakers', h('div', { class: 'muted small' }, 'One voice detected in this video. Speaker colours turn on automatically when two or more people talk.')) : null;
    cap.speakers ||= { enabled: true, colors: SPEAKER_COLORS.slice(0, n), names: [] };
    const sp = cap.speakers;
    const rows = Array.from({ length: n }, (_, i) => {
      sp.colors[i] ||= SPEAKER_COLORS[i % SPEAKER_COLORS.length];
      const lines = cap.items.filter((it) => it.speaker === i).length;
      return h('div', { class: 'spk-row' },
        h('label', { class: 'spk-dot', style: { background: sp.colors[i] } }, h('input', { type: 'color', value: sp.colors[i], onchange: (ev) => change('speaker colour', () => (sp.colors[i] = ev.target.value)) })),
        h('input', { class: 'grow', value: sp.names?.[i] || '', placeholder: an.tr.speakerNames?.[i] || `Speaker ${i + 1}`, onchange: (ev) => change('speaker name', () => { sp.names ||= []; sp.names[i] = ev.target.value.trim(); }) }),
        h('span', { class: 'muted small mono' }, `${lines} line${lines === 1 ? '' : 's'}`));
    });
    return section(`Speakers · ${n}`, toggle('Colour captions by speaker', sp.enabled, (v) => (sp.enabled = v)), h('div', { class: 'spk-list' }, rows),
      h('div', { class: 'muted small' }, an.tr.source === 'file' && an.tr.speakerNames ? 'Speakers come from the names in your caption file.' : 'Recognised on this computer from each voice. Select a caption line to change who said it.'));
  }
  function setCaptionText(it, text) {
    const ws = text.split(/\s+/).filter(Boolean), d = it.s1 - it.s0;
    it.words = ws.map((w, i) => ({ w, s0: it.s0 + (i / ws.length) * d, s1: it.s0 + ((i + 1) / ws.length) * d, em: false }));
  }
  async function importSubs(f) {
    const { parseSubtitles } = await import('./analysis.js');
    an.tr = parseSubtitles(await f.text(), an.D); await put('kv', 'an_' + project.id, an);
    change('import captions', (ed) => { ed.captions.enabled = true; ed.captions.items = captionItems(an.tr, ed, ed.captions.style, an.D); });
    renderLeft(); toast(`${an.tr.segments.length} caption lines imported`, 'ok');
  }

  async function applyStyle(s) {
    if (clip.type === 'compilation') return toast('This is a ranking compilation — change its format from the clips page instead', 'info', 4500);
    snapshotVersion(`Before ${s.label} style`);
    begin();
    const keep = E(), p = CAPTION_PRESETS[s.caption];
    const ed = buildEdit({ clip, project: { ...project, settingsAspect: keep.aspect, captionPreset: s.caption }, ...an, style: s.style });
    if (keep.platformSound) ed.platformSound = keep.platformSound;
    const extra = keep.overlays.filter((o) => o.type === 'broll' || o.type === 'image' || o.type === 'text');
    ed.overlays = [...ed.overlays.filter((o) => !extra.some((x) => x.id === o.id)), ...extra];
    ed.audio = { ...ed.audio, voice: keep.audio.voice, denoise: keep.audio.denoise };
    if (p) { ed.captions.preset = s.caption; ed.captions.style = { ...p }; if (an.tr) ed.captions.items = captionItems(an.tr, ed, p, an.D); }
    ed.zoomStyle = s.zoom; ed.transition = s.transition; ed.look = s.look || undefined; ed.editStyle = s.id;
    clip.edit = ed; commit(`${s.label} style`);
    await loadMusic(); renderLeft(); toast(`${s.label} style applied`, 'ok');
  }
  async function restyle(style) {
    if (clip.type === 'compilation') return toast('This is a ranking compilation — change its format from the clips page instead', 'info', 4500);
    snapshotVersion(`Before ${STYLES[style].label} style`);
    begin();
    const keepAspect = E().aspect;
    const ed = buildEdit({ clip, project: { ...project, settingsAspect: keepAspect }, ...an, style });
    if (E().platformSound) ed.platformSound = E().platformSound;
    clip.edit = ed; commit(`${STYLES[style].label} style`);
    await loadMusic(); renderLeft(); toast(`${STYLES[style].label} edit applied`, 'ok');
  }

  function aspectMenu() {
    const s = h('select', { class: 'aspect-sel', 'aria-label': 'Aspect ratio', onchange: (e) => change('aspect ratio', (ed) => { ed.aspect = e.target.value; ed.reframe.track = framingFor(clip, an.V, project.width, project.height, ed.aspect); renderLeft(); }) }, Object.keys(ASPECTS).map((a) => h('option', { value: a, selected: clip.edit.aspect === a }, a)));
    return s;
  }

  async function switchClip(id) {
    if (player.playing) player.pause();
    stopPreview(); aiRes = null; if (!FEATURES.autoEdit) renderAI();
    clip = project.clips.find((c) => c.id === id); title.value = clip.title; undo = []; redo = []; sel = null;
    $('.aspect-sel', root2).value = clip.edit.aspect;
    await loadMusic(); player.seek(0); changed(true); stageBox.classList.remove('swap'); void stageBox.offsetWidth; stageBox.classList.add('swap');
  }

  /* ---------- selection & inspector ---------- */
  function select(type, id) { sel = type ? { type, id } : null; if (!type) multi.clear(); renderTimeline(); renderInspector(); if (leftTab === 'captions') renderLeft(); }
  function findSel() {
    return sel ? itemOf(sel.type, sel.id) : null;
  }
  function renderInspector() {
    const e = E(), item = findSel(); let c;
    if (multi.size > 1) {
      return inspector.replaceChildren(h('div', { class: 'panel-in fade-in' }, h('div', { class: 'panel-title' }, icon('layers', 15), `${multi.size} clips selected`),
        h('div', { class: 'muted small' }, 'Shift- or Ctrl-click clips to add or remove them from the selection.'),
        h('div', { class: 'row gap-s wrap' }, h('button', { class: 'btn ghost sm', onclick: duplicateSelection }, icon('copy', 15), 'Duplicate'), h('button', { class: 'btn ghost sm', onclick: () => deleteSelection(false) }, icon('trash', 15), 'Delete'), h('button', { class: 'btn ghost sm', onclick: () => deleteSelection(true) }, icon('ripple', 15), 'Ripple delete'))));
    }
    const del = (label, arrName) => h('button', { class: 'btn ghost sm danger', onclick: () => { change(label, (ed) => { if (arrName === 'music') ed.music = null; else if (arrName === 'caption') ed.captions.items = ed.captions.items.filter((x) => x.id !== sel.id); else ed[arrName] = ed[arrName].filter((x) => x.id !== sel.id); }); sel = null; renderInspector(); if (arrName === 'music') loadMusic(); } }, icon('trash', 15), 'Delete');
    if (!item && clip.finder) {
      const d = clip.finder, t = (x) => fmtTime(x, true);
      c = [h('div', { class: 'panel-title' }, icon('search', 15), d.rank === 1 ? 'Finder · post this first' : `Finder · #${d.rank}`),
        h('div', { class: 'muted small' }, `Editorial ranking ${d.score}/100 — how clearly the moment shows hook → setup → turn → payoff. Not a view prediction.`),
        h('div', { class: 'fd-facts small' },
          h('div', {}, h('span', { class: 'fd-lbl' }, 'Hook idea'), `${d.hook.text} `, h('span', { class: 'fd-src' }, 'editor-written')),
          h('div', {}, h('span', { class: 'fd-lbl' }, 'Alternate'), `${d.altHook.text} `, h('span', { class: 'fd-src' }, 'editor-written')),
          d.payoffLine ? h('div', {}, h('span', { class: 'fd-lbl' }, 'Payoff line'), `“${d.payoffLine.text}” `, h('span', { class: 'fd-src' }, 'dialogue')) : null,
          h('div', { class: 'row gap-s wrap' }, ...[['Payoff', d.payoff], ['Reaction', d.reaction]].map(([l, x]) => h('button', { class: 'fd-ts mono', onclick: () => { const tl = srcToTl(E(), x); if (tl != null) seek(Math.max(0, tl - 1)); else toast(`${l} is outside the current cut`); } }, `${l} ${t(x)}`)))),
        d.risks.length ? h('details', { class: 'fd-risk' }, h('summary', {}, `Why it might flop (${d.risks.length})`), h('ul', {}, d.risks.map((r) => h('li', {}, r)))) : null,
        h('div', { class: 'muted small' }, 'Nothing has been applied. Use AI Assist for hooks, captions, framing, pacing and sound, or edit by hand.'),
        h('div', { class: 'muted small' }, `Source ${fmtTime(e.segments[0].src0)} – ${fmtTime(e.segments.at(-1).src1)} · ${e.segments.length} cut${e.segments.length === 1 ? '' : 's'}`)];
    } else if (!item && clip.manual) {
      c = [h('div', { class: 'panel-title' }, icon('edit', 15), 'Your edit'),
        h('div', { class: 'muted small' }, 'Built by hand from a blank start. Split with S, add zooms with Z, and use the tabs on the left for captions, music, media and effects. Click anything on the timeline to adjust it here.'),
        h('div', { class: 'muted small' }, `Source ${fmtTime(e.segments[0].src0)} – ${fmtTime(e.segments.at(-1).src1)} · ${e.segments.length} cut${e.segments.length === 1 ? '' : 's'}`)];
    } else if (!item) {
      const s = clip.scores;
      c = [h('div', { class: 'panel-title' }, icon('sparkle', 15), 'Why this clip'),
        h('div', { class: 'insp-score' }, ring(s.total, 64, 5), h('div', {}, h('div', { class: 'strong' }, 'Viral potential'), h('div', { class: 'muted small' }, 'Estimate — not a guarantee'))),
        scoreBars(s), h('ul', { class: 'reasons' }, clip.reasons.map((r) => h('li', {}, r))),
        e.rant ? h('div', { class: 'vr-rules' }, h('div', { class: 'lbl' }, e.rant.ai ? 'Streamer rant · planned by Claude' : 'Streamer rant · on-device rules'),
          h('ul', { class: 'reasons' }, e.rant.warnings.map((w) => h('li', {}, w)))) : null,
        viralPlan(clip, { onTitle: (t) => change('title bar', () => { const ed = E(), hk = ed.overlays.find((o) => o.type === 'hook'); if (hk) hk.text = t; else ed.overlays.push({ id: uid(), type: 'hook', kind: 'title', text: t, t0: 0, t1: 1e6 }); }) }),
        h('div', { class: 'muted small' }, `Source ${fmtTime(e.segments[0].src0)} – ${fmtTime(e.segments.at(-1).src1)} · ${e.segments.length} cuts · ${STYLES[e.style]?.label || e.style}`)];
    } else if (sel.type === 'seg' && item.gap) {
      c = [h('div', { class: 'panel-title' }, icon('film', 15), 'Gap'), h('div', { class: 'muted small' }, `${item.freeze.toFixed(2)}s of black and silence. Everything after it stays where it is.`),
        slider('Length', item.freeze, 0.1, 30, 0.05, (v) => (item.freeze = v), (v) => `${v.toFixed(2)}s`),
        h('button', { class: 'btn ghost sm', onclick: () => deleteSelection(false) }, icon('ripple', 15), 'Close gap')];
    } else if (sel.type === 'seg') {
      const i = e.segments.indexOf(item), tf = item.tf || { x: e.reframe.x ?? 0.5, y: e.reframe.y ?? 0.5, scale: e.reframe.zoom || 1 }, cr = item.crop || { l: 0, r: 0, t: 0, b: 0 };
      const setTf = (k) => (v) => { item.tf = { ...(item.tf || tf), [k]: v }; };
      const setCr = (k) => (v) => { item.crop = { ...(item.crop || cr), [k]: v }; };
      const pct = (v) => `${Math.round(v * 100)}%`;
      c = [h('div', { class: 'panel-title' }, icon('film', 15), item.freeze ? 'Freeze frame' : `Clip ${i + 1}`),
        h('div', { class: 'muted small' }, item.freeze ? `Holds ${fmtTime(item.src0, true)} for ${item.freeze.toFixed(2)}s` : `Source ${fmtTime(item.src0, true)} → ${fmtTime(item.src1, true)} · drag either edge on the timeline to trim`),
        section('Transform', slider('Scale', tf.scale, 1, 4, 0.01, setTf('scale'), (v) => `${Math.round(v * 100)}%`),
          slider('Position X', tf.x, 0, 1, 0.005, setTf('x'), pct), slider('Position Y', tf.y, 0, 1, 0.005, setTf('y'), pct),
          h('div', { class: 'muted small' }, 'Or drag the picture in the preview.'),
          item.tf ? h('button', { class: 'btn ghost xs', onclick: () => { change('reset transform', () => { delete item.tf; }, { noRetime: true }); renderInspector(); } }, 'Reset transform') : null),
        section('Crop', slider('Left', cr.l, 0, 0.45, 0.005, setCr('l'), pct), slider('Right', cr.r, 0, 0.45, 0.005, setCr('r'), pct), slider('Top', cr.t, 0, 0.45, 0.005, setCr('t'), pct), slider('Bottom', cr.b, 0, 0.45, 0.005, setCr('b'), pct),
          item.crop ? h('button', { class: 'btn ghost xs', onclick: () => { change('reset crop', () => { delete item.crop; }, { noRetime: true }); renderInspector(); } }, 'Reset crop') : null),
        item.freeze ? null : section('Audio', slider('Volume', item.vol ?? 1, 0, 2, 0.01, (v) => (item.vol = v), (v) => `${Math.round(v * 100)}%`), h('div', { class: 'muted small' }, 'Original voices are kept as recorded; this only changes their level.')),
        section('Speed', item.freeze ? slider('Hold', item.freeze, 0.2, 4, 0.05, (v) => (item.freeze = v), (v) => `${v.toFixed(2)}s`) : slider('Speed', item.speed, 0.25, 3, 0.05, (v) => (item.speed = v), (v) => `${v.toFixed(2)}×`)),
        h('div', { class: 'row gap-s wrap' }, h('button', { class: 'btn ghost sm', onclick: splitAtPlayhead }, icon('scissors', 15), 'Split'), h('button', { class: 'btn ghost sm', onclick: freezeAtPlayhead }, icon('freeze', 15), 'Freeze'), h('button', { class: 'btn ghost sm', onclick: duplicateSelection }, icon('copy', 15), 'Duplicate'),
          e.segments.length > 1 ? [h('button', { class: 'btn ghost sm', onclick: () => deleteSelection(false) }, icon('trash', 15), 'Delete'), h('button', { class: 'btn ghost sm', onclick: () => deleteSelection(true) }, icon('ripple', 15), 'Ripple delete')] : null)];
    } else if (sel.type === 'zoom') {
      c = [h('div', { class: 'panel-title' }, icon('zoom', 15), 'Zoom keyframe'),
        segc([['punch', 'Smooth'], ['cut', 'Hard cut'], ['push', 'Slow push']], item.kind || 'punch', (v) => { change('zoom type', () => (item.kind = v)); renderInspector(); }),
        h('div', { class: 'muted small' }, { punch: 'Eases in and out — for emphasis.', cut: 'Jumps instantly to the new framing — keeps talking-head clips moving.', push: 'Leans in slowly over the whole duration.' }[item.kind || 'punch']),
        slider('Zoom', item.zoom, 1, 2.5, 0.01, (v) => (item.zoom = v), (v) => `${v.toFixed(2)}×`), slider('Duration', item.dur, 0.3, 12, 0.05, (v) => (item.dur = v), (v) => `${v.toFixed(2)}s`), del('delete zoom', 'zooms')];
    } else if (sel.type === 'caption') {
      const ta = h('textarea', { rows: 3 }, item.words.map((w) => w.w).join(' '));
      ta.addEventListener('change', () => change('edit caption', () => setCaptionText(item, ta.value)));
      c = [h('div', { class: 'panel-title' }, icon('captions', 15), 'Caption'), ta,
        (an.tr?.speakers || 0) > 1 ? h('div', { class: 'stack', style: { gap: '6px' } }, h('div', { class: 'lbl' }, 'Speaker'), segc(Array.from({ length: an.tr.speakers }, (_, i) => [i, e.captions.speakers?.names?.[i] || an.tr.speakerNames?.[i] || `Speaker ${i + 1}`]), item.speaker ?? 0, (v) => { change('caption speaker', () => (item.speaker = v)); renderInspector(); })) : null,
        h('div', { class: 'lbl' }, 'Emphasise words'), h('div', { class: 'word-chips' }, item.words.map((w) => h('button', { class: `chip ${w.em ? 'on' : ''}`, onclick: () => change('emphasis', () => (w.em = !w.em)) }, w.w))),
        h('div', { class: 'muted small' }, `${fmtTime(item.s0, true)} → ${fmtTime(item.s1, true)} (source) · drag on the timeline to retime`),
        section('Style · all captions', textStyle(e.captions.style, { font: 'font', size: ['size', 28, 120, 1, (v) => v], color: 'color', outline: ['outline', 0, 24, 1, (v) => v] }),
          slider('Position', e.captions.pos, 0.1, 0.9, 0.01, (v) => (e.captions.pos = v), (v) => `${Math.round(v * 100)}%`),
          e.captions.style.bg && e.captions.style.bg !== 'none' ? h('button', { class: 'btn ghost xs', onclick: () => { change('caption background', () => (e.captions.style.bg = 'none')); renderInspector(); } }, 'Remove the box behind captions') : null),
        del('delete caption', 'caption')];
    } else if (sel.type === 'music') {
      c = [h('div', { class: 'panel-title' }, icon('music', 15), item.name), h('div', { class: 'muted small' }, item.why),
        slider('Volume', item.volume, 0, 1, 0.01, (v) => (item.volume = v), (v) => `${Math.round(v * 100)}%`), slider('Duck under dialogue', item.duck, 0, 1, 0.01, (v) => (item.duck = v), (v) => `${Math.round(v * 100)}%`),
        slider('Song section', item.offset, 0, 600, 0.1, (v) => (item.offset = v), (v) => fmtTime(v)), del('remove music', 'music')];
    } else if (sel.type === 'sfx') {
      c = [h('div', { class: 'panel-title' }, icon('volume', 15), item.name), slider('Volume', item.volume, 0, 1.5, 0.01, (v) => (item.volume = v), (v) => `${Math.round(v * 100)}%`), del('delete sound', 'sfx')];
    } else if (sel.type === 'overlay') {
      if (item.type === 'ref') {
        c = [h('div', { class: 'panel-title' }, icon('image', 15), `Split screen · ${item.text}`),
          h('div', { class: 'muted small' }, item.key ? 'Streamer on top, your picture below on black, while they talk about it.' : 'No picture yet, so the clip stays full-screen with a bigger caption. Add a picture you’re allowed to use (your own, the stream’s or the campaign’s) to show it split-screen.'),
          item.source ? h('div', { class: 'muted small' }, `Suggested source: ${item.source}`) : null,
          h('div', { class: 'row gap-s wrap' },
            h('button', { class: 'btn ghost sm', onclick: () => pickFile('image/*', async (f) => { const key = 'i_' + uid(); await put('blobs', key, f); change('split picture', () => { item.key = key; item.name = f.name; }); renderInspector(); }) }, icon('upload', 15), item.key ? 'Replace picture' : 'Add picture'),
            item.key ? h('button', { class: 'btn ghost sm', onclick: () => { change('remove split picture', () => { delete item.key; delete item.name; }); renderInspector(); } }, 'Remove picture') : null),
          del('delete split screen', 'overlays')];
        return inspector.replaceChildren(h('div', { class: 'panel-in fade-in' }, c));
      }
      if (item.type === 'broll') {
        c = [h('div', { class: 'panel-title' }, icon('film', 15), 'B-roll · ' + (item.name || 'video')),
          h('div', { class: 'muted small' }, 'Shown full screen over the clip. Captions stay on top.'),
          slider('Start inside the b-roll', item.in || 0, 0, 30, 0.1, (v) => (item.in = v), (v) => `${v.toFixed(1)}s`),
          toggle('Play the b-roll’s own sound', !!item.sound, (v) => (item.sound = v)),
          item.sound ? [slider('B-roll volume', item.volume ?? 1, 0, 1, 0.01, (v) => (item.volume = v), (v) => `${Math.round(v * 100)}%`),
            slider('Clip sound while it plays', item.duck ?? 0.25, 0, 1, 0.01, (v) => (item.duck = v), (v) => `${Math.round(v * 100)}%`)]
            : h('div', { class: 'muted small' }, 'Turn on its sound and the clip’s sound is lowered automatically while it plays.'),
          del('delete b-roll', 'overlays')];
        return inspector.replaceChildren(h('div', { class: 'panel-in fade-in' }, c));
      }
      const wordy = item.type === 'text' || item.type === 'hook';
      const txt = wordy ? h('input', { value: item.text, onchange: (ev) => change('overlay text', () => (item.text = ev.target.value)) }) : null;
      c = [h('div', { class: 'panel-title' }, icon(wordy ? 'edit' : 'image', 15), item.type === 'hook' ? 'Hook text' : item.type === 'text' ? 'Text' : item.name || 'Image'), txt,
        item.type === 'text' ? textStyle(item, { font: 'font', size: ['size', 0.03, 0.16, 0.001, (v) => `${Math.round(v * 1000)}`], color: 'color', outline: ['outline', 0, 24, 1, (v) => v] }) : null,
        ...(item.type === 'hook' ? [] : [slider('X', item.x, 0, 1, 0.01, (v) => (item.x = v)), slider('Y', item.y, 0, 1, 0.01, (v) => (item.y = v))]), item.type === 'image' ? slider('Size', item.w, 0.05, 1, 0.01, (v) => (item.w = v)) : null, del('delete overlay', 'overlays')];
    }
    inspector.replaceChildren(h('div', { class: 'panel-in fade-in' }, c));
  }
  // shared text controls: font, size, colour, thick outline (no box)
  function textStyle(o, k) {
    if (k.font && !o[k.font]) o[k.font] = 'Montserrat';
    return h('div', { class: 'stack', style: { gap: '8px' } },
      h('div', { class: 'row gap-s' }, h('label', { class: 'lbl' }, 'Font'), h('select', { onchange: (ev) => change('font', () => (o[k.font] = ev.target.value), { noRetime: true }) }, FONTS.map((f) => h('option', { selected: o[k.font] === f, style: { fontFamily: f } }, f)))),
      slider('Size', o[k.size[0]] ?? (k.size[1] + k.size[2]) / 2, k.size[1], k.size[2], k.size[3], (v) => (o[k.size[0]] = v), k.size[4]),
      slider('Outline', o[k.outline[0]] ?? 9, k.outline[1], k.outline[2], k.outline[3], (v) => (o[k.outline[0]] = v), (v) => (v ? `${v}px` : 'None')),
      h('div', { class: 'row gap-m' }, h('label', { class: 'color' }, h('input', { type: 'color', value: o[k.color] || '#ffffff', onchange: (ev) => change('text colour', () => (o[k.color] = ev.target.value), { noRetime: true }) }), 'Text'),
        'outlineColor' in o || k.size[2] < 1 ? h('label', { class: 'color' }, h('input', { type: 'color', value: o.outlineColor || '#000000', onchange: (ev) => change('outline colour', () => (o.outlineColor = ev.target.value), { noRetime: true }) }), 'Outline') : null));
  }
  function scoreBars(s) {
    return h('div', { class: 'bars' }, [['Payoff', s.payoff ?? s.comedy], ['Hook', s.hook], ['Retention', s.retention], ['Shareability', s.share], ['Replayability', s.replay]].map(([l, v], i) =>
      h('div', { class: 'bar-row' }, h('span', {}, l), h('div', { class: 'bar' }, h('i', { style: { '--v': `${v}%`, '--d': `${i * 60}ms` } })), h('span', { class: 'mono' }, v))));
  }

  /* ---------- editing ops ---------- */
  const keyOfSel = (type, id) => `${type}:${id}`;
  const parseKey = (k) => { const i = k.indexOf(':'); return { type: k.slice(0, i), id: k.slice(i + 1) }; };
  function itemOf(type, id) {
    const e = E();
    if (type === 'music') return e.music;
    return ({ seg: e.segments, zoom: e.zooms, caption: e.captions.items, sfx: e.sfx, overlay: e.overlays })[type]?.find((x) => x.id === id) || null;
  }
  const TEXTY = new Set(['text', 'hook', 'ranking', 'headline', 'ring']);
  function laneOf(type, item) {
    if (type === 'seg') return 'video'; if (type === 'zoom') return 'zoom'; if (type === 'caption') return 'captions';
    if (type === 'music') return 'music'; if (type === 'sfx') return 'sfx';
    return TEXTY.has(item?.type) ? 'text' : 'overlay';
  }
  const trk = (lane) => E().tracks?.[lane] || {};
  const locked = (type, item) => !!trk(laneOf(type, item)).lock;
  function selectedKeys() { return multi.size ? [...multi] : sel ? [keyOfSel(sel.type, sel.id)] : []; }

  function splitAtPlayhead() {
    // a selected text/overlay clip under the playhead splits too; otherwise the main track
    const it = sel && sel.type === 'overlay' ? findSel() : null;
    if (it && player.t > it.t0 + 0.1 && player.t < it.t1 - 0.1 && !locked('overlay', it)) {
      change('split', (ed) => { const o = ed.overlays.find((x) => x.id === it.id); const b = { ...structuredClone(o), id: uid(), t0: player.t }; o.t1 = player.t; ed.overlays.push(b); }, { noRetime: true });
      return toast('Split');
    }
    if (trk('video').lock) return toast('The main track is locked');
    const m = tlToSrc(E(), player.t);
    if (!m.seg || m.seg.freeze || m.local < 0.1 || segDur(m.seg) - m.local < 0.1) return toast('Move the playhead inside a clip to split');
    change('split', (ed) => { const s = ed.segments[m.index]; const b = { ...structuredClone(s), id: uid(), src0: m.src }; s.src1 = m.src; ed.segments.splice(m.index + 1, 0, b); });
  }
  function freezeAtPlayhead() {
    const m = tlToSrc(E(), player.t); if (!m.seg || m.seg.gap) return;
    change('freeze frame', (ed) => {
      const s = ed.segments[m.index];
      if (s.freeze) return;
      const after = { ...s, id: uid(), src0: m.src }; const fr = { id: uid(), src0: m.src, src1: m.src + 0.04, speed: 1, freeze: 1 };
      s.src1 = m.src; ed.segments.splice(m.index + 1, 0, fr, after);
      ed.segments = ed.segments.filter((x) => x.freeze || x.src1 - x.src0 > 0.05);
    });
  }
  // Delete leaves a gap where a main-track clip was (nothing else moves); ripple delete closes it.
  function deleteSelection(ripple = false) {
    const keys = selectedKeys(); if (!keys.length) return;
    const items = keys.map(parseKey).map((k) => ({ ...k, item: itemOf(k.type, k.id) })).filter((k) => k.item);
    const free = items.filter((k) => !locked(k.type, k.item));
    if (!free.length) return toast('That track is locked');
    const segIds = new Set(free.filter((k) => k.type === 'seg').map((k) => k.id));
    const left = E().segments.filter((s) => !segIds.has(s.id) && !s.gap);
    if (segIds.size && !left.length) return toast('A clip needs at least one section of video');
    const anyGapDel = free.some((k) => k.type === 'seg' && k.item.gap);
    change(ripple ? 'ripple delete' : 'delete', (ed) => {
      if (segIds.size) {
        // ripple removes the clip; plain delete swaps it for a gap of the same length; deleting a gap closes it
        ed.segments = ed.segments.flatMap((s) => (!segIds.has(s.id) ? [s] : ripple || s.gap ? [] : [{ id: uid(), gap: true, freeze: segDur(s), src0: s.src0, src1: s.src0 + 0.04, speed: 1 }]));
        // neighbouring gaps merge; a gap at the very end is dropped (nothing to hold open)
        ed.segments = ed.segments.reduce((a, s) => { const p = a.at(-1); if (p?.gap && s.gap) p.freeze += s.freeze; else a.push(s); return a; }, []);
        while (ed.segments.at(-1)?.gap) ed.segments.pop();
      }
      for (const k of free) {
        if (k.type === 'seg') continue;
        const span = k.type === 'zoom' ? [k.item.t, k.item.t + k.item.dur] : k.type === 'sfx' ? [k.item.t, k.item.t + (k.item.dur || 1)] : k.type === 'overlay' ? [k.item.t0, k.item.t1] : null;
        if (k.type === 'caption') ed.captions.items = ed.captions.items.filter((x) => x.id !== k.id);
        else if (k.type === 'music') ed.music = null;
        else ed[{ zoom: 'zooms', sfx: 'sfx', overlay: 'overlays' }[k.type]] = ed[{ zoom: 'zooms', sfx: 'sfx', overlay: 'overlays' }[k.type]].filter((x) => x.id !== k.id);
        // ripple on another track: later clips on the same track slide left by the removed length
        if (ripple && span) {
          const d = span[1] - span[0], lane = laneOf(k.type, k.item);
          for (const o of ed.overlays) if (laneOf('overlay', o) === lane && o.t0 >= span[1] - 0.01) { o.t0 -= d; o.t1 -= d; }
          if (k.type === 'zoom') for (const z of ed.zooms) if (z.t >= span[1] - 0.01) z.t -= d;
          if (k.type === 'sfx') for (const x of ed.sfx) if (x.t >= span[1] - 0.01) x.t -= d;
        }
      }
    }, { noRetime: !(ripple || anyGapDel) });
    if (free.some((k) => k.type === 'music')) loadMusic();
    sel = null; multi.clear(); renderInspector(); renderTimeline();
    if (free.length < items.length) toast('Locked tracks were left as they are');
  }
  function duplicateSelection() {
    const keys = selectedKeys(); if (!keys.length) return toast('Select a clip to duplicate');
    let last = null;
    change('duplicate', (ed) => {
      for (const { type, id } of keys.map(parseKey)) {
        const it = itemOf(type, id); if (!it || locked(type, it)) continue;
        const c = { ...structuredClone(it), id: uid() };
        if (type === 'seg') { const i = ed.segments.indexOf(it); ed.segments.splice(i + 1, 0, c); }
        else if (type === 'overlay') { const d = it.t1 - it.t0; c.t0 = it.t1; c.t1 = it.t1 + d; ed.overlays.push(c); }
        else if (type === 'zoom') { c.t = it.t + it.dur; ed.zooms.push(c); }
        else if (type === 'sfx') { c.t = it.t + (it.dur || 1); ed.sfx.push(c); }
        else continue;
        last = { type, id: c.id };
      }
    });
    if (last) { multi.clear(); select(last.type, last.id); toast('Duplicated'); }
  }
  // A new item goes into the first free gap on its track at or after t, so it never hides under an existing one.
  // If the track is full to the end, it goes at t (overlapping) as before.
  function freeSpot(o, kind) {
    const d = o.t1 - o.t0, lane = laneOf('overlay', o), busy = E().overlays.filter((x) => laneOf('overlay', x) === lane).sort((a, b) => a.t0 - b.t0);
    let t = o.t0;
    for (const x of busy) if (x.t1 > t + 0.01 && x.t0 < t + d - 0.01) t = x.t1;
    if (t + Math.min(d, 0.5) > player.duration + 0.01) return;
    if (t !== o.t0) { o.t0 = t; o.t1 = Math.min(Math.max(player.duration, t + 0.5), t + d); toast(`Added at ${fmtTime(t)}, after the ${kind} already there`); }
  }
  function addTextAt(t, preset = {}) {
    if (trk('text').lock) return toast('The text track is locked');
    const o = { id: uid(), type: 'text', text: preset.text || 'Your text', t0: t, t1: Math.min(Math.max(player.duration, t + 0.5), t + (preset.dur || 3)), x: 0.5, y: preset.y ?? 0.22, w: 0.6, font: preset.font || 'Montserrat', size: preset.size || 0.075, color: preset.color || '#FFFFFF', outline: preset.outline ?? 12, outlineColor: '#000000', weight: preset.weight || 900 };
    freeSpot(o, 'text');
    change('add text', (ed) => ed.overlays.push(o), { noRetime: true });
    select('overlay', o.id);
  }
  function stepCut(dir) {
    let acc = 0; const pts = [0]; for (const s of E().segments) { acc += segDur(s); pts.push(acc); }
    const t = player.t, n = dir > 0 ? pts.find((p) => p > t + 0.01) : [...pts].reverse().find((p) => p < t - 0.01);
    if (n != null) seek(Math.min(n, player.duration));
  }

  /* ---------- timeline (incremental + virtualised) ---------- */
  // Built once; each render only moves, resizes, adds or removes the clips that are on screen.
  const LANES = [['text', 'Text', 'type', ['hide', 'lock']], ['captions', 'Captions', 'captions', ['hide', 'lock']], ['overlay', 'Overlay', 'image', ['hide', 'lock']], ['zoom', 'Zoom', 'zoom', ['lock']],
    ['video', 'Main', 'film', ['hide', 'mute', 'lock']], ['music', 'Music', 'music', ['mute', 'lock']], ['sfx', 'Sound FX', 'volume', ['mute', 'lock']]];
  const NICE = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 30, 60, 120];
  function renderTools() {
    const zoomIn = h('input', { type: 'range', min: 4, max: 300, value: pps, 'aria-label': 'Timeline zoom', oninput: (e) => setPps(+e.target.value, false) });
    const tb = (ic, act, t, fn, on) => h('button', { class: `icon-btn ${on ? 'on' : ''}`, title: `${t}${act ? ` (${keyOf(act)})` : ''}`, 'aria-label': t, 'aria-pressed': on == null ? null : String(!!on), onclick: fn }, icon(ic, 17));
    tlTools.replaceChildren(
      h('div', { class: 'row gap-xs' },
        tb('scissors', 'split', 'Split', splitAtPlayhead), tb('trash', 'delete', 'Delete', () => deleteSelection(false)), tb('ripple', 'ripple', 'Ripple delete', () => deleteSelection(true)),
        tb('copy', 'duplicate', 'Duplicate', duplicateSelection), tb('freeze', 'freeze', 'Freeze frame', freezeAtPlayhead),
        tb('zoom', 'zoomKey', 'Add zoom at playhead', () => change('add zoom', (ed) => ed.zooms.push({ id: uid(), t: player.t, dur: 1.6, zoom: 1.2 }), { noRetime: true })),
        tb('type', 'addText', 'Add text at playhead', () => addTextAt(player.t)),
        h('span', { class: 'divider' }),
        tb('magnet', 'snap', snapOn ? 'Snapping on' : 'Snapping off', toggleSnap, snapOn),
        tb('link', null, linkOn ? 'Linked: zooms, text and sounds follow edits to the main track' : 'Unlinked: other tracks stay where they are', toggleLink, linkOn)),
      h('div', { class: 'row gap-s muted small' }, tb('keyboard', 'keys', 'Keyboard shortcuts', shortcutsModal), tb('fit', 'zoomFit', 'Fit timeline', fitTimeline), icon('search', 14), zoomIn));
  }
  function toggleSnap() { snapOn = !snapOn; state.settings.snap = snapOn; setSettings(state.settings); renderTools(); toast(snapOn ? 'Snapping on' : 'Snapping off'); }
  function toggleLink() { linkOn = !linkOn; state.settings.linkTracks = linkOn; setSettings(state.settings); renderTools(); toast(linkOn ? 'Tracks linked to the main video' : 'Tracks unlinked'); }
  function setPps(v, tools = true) {
    const keep = player.t * pps - scrollL; // keep the playhead where it is on screen
    pps = clamp(v, 4, 300); if (tools) renderTools();
    renderTimeline(); cv.scrollLeft = Math.max(0, player.t * pps - keep); scrollL = cv.scrollLeft; renderTimeline();
  }
  function fitTimeline() { setPps((viewW - 60) / Math.max(1, player.duration)); }

  function buildTimeline() {
    labelsEl = h('div', { class: 'tl-labels' }, h('div', { class: 'ruler-pad' }), LANES.map(([id, l, ic, ctl]) => h('div', { class: `tl-label lab-${id}`, 'data-lane': id },
      h('span', { class: 'tl-name' }, icon(ic, 14), h('span', {}, l)),
      h('span', { class: 'tl-ctl' }, ctl.map((k) => h('button', { class: 'tl-tog', 'data-k': k, title: { hide: 'Hide track', mute: 'Mute track', lock: 'Lock track' }[k], onclick: () => toggleTrack(id, k) }))))));
    rulerC = h('canvas', { class: 'ruler', height: 24 });
    rulerC.addEventListener('pointerdown', (ev) => scrub(ev));
    area = h('div', { class: 'tl-area' }, rulerC);
    for (const [id] of LANES) {
      const ln = laneEls[id] = h('div', { class: `lane lane-${id}`, 'data-lane': id });
      ln.addEventListener('pointerdown', (ev) => { if (ev.target === ln) { if (!ev.shiftKey && !ev.ctrlKey && !ev.metaKey) { multi.clear(); select(null); } scrub(ev); } });
      area.append(ln); tlEls[id] = new Map();
    }
    area.append(playhead, dropMark);
    playhead.onpointerdown = (ev) => scrub(ev);
    cv = h('div', { class: 'tl-canvas' }, area);
    cv.addEventListener('scroll', () => { scrollL = cv.scrollLeft; rulerC.style.transform = `translateX(${scrollL}px)`; renderTimeline(); }, { passive: true });
    new ResizeObserver(() => { viewW = cv.clientWidth; renderTimeline(); }).observe(cv);
    // media dragged in from the left panel
    area.addEventListener('dragover', (ev) => { if (!ev.dataTransfer.types.includes('text/x-clipd')) return; ev.preventDefault(); const r = area.getBoundingClientRect(); dropMark.style.transform = `translateX(${ev.clientX - r.left}px)`; dropMark.classList.add('on'); });
    area.addEventListener('dragleave', () => dropMark.classList.remove('on'));
    area.addEventListener('drop', (ev) => { dropMark.classList.remove('on'); const d = ev.dataTransfer.getData('text/x-clipd'); if (!d) return; ev.preventDefault(); const r = area.getBoundingClientRect(); dropMedia(JSON.parse(d), clamp((ev.clientX - r.left) / pps, 0, player.duration)); });
    tlScroll.replaceChildren(labelsEl, cv); tlCanvas = cv;
    viewW = cv.clientWidth || 800; tlBuilt = true;
  }
  const dropMark = h('div', { class: 'drop-mark' });
  function toggleTrack(lane, k) {
    change(`${k} ${lane} track`, (ed) => { ed.tracks ||= {}; ed.tracks[lane] ||= {}; ed.tracks[lane][k] = !ed.tracks[lane][k]; }, { noRetime: true });
    player.applyAudio(); player.draw();
  }
  function laneItems(e, lane, lo, hi) {
    const out = [], vis = (a, b) => b >= lo && a <= hi;
    if (lane === 'video') {
      let acc = 0;
      e.segments.forEach((s) => { const d = segDur(s); if (vis(acc, acc + d)) out.push({ type: 'seg', it: s, t0: acc, t1: acc + d, cls: `video ${s.gap ? 'gap' : s.freeze ? 'freeze' : ''}`, label: s.gap ? 'Gap' : s.freeze ? 'Freeze' : `${fmtTime(s.src0)}${s.speed !== 1 ? ` · ${s.speed}×` : ''}${s.vol != null && s.vol !== 1 ? ` · ${Math.round(s.vol * 100)}%` : ''}`, hl: !s.freeze, hr: true }); acc += d; });
    } else if (lane === 'zoom') e.zooms.forEach((z) => vis(z.t, z.t + z.dur) && out.push({ type: 'zoom', it: z, t0: z.t, t1: z.t + z.dur, cls: 'zoom', label: `${z.kind === 'cut' ? '▮ ' : z.kind === 'push' ? '↗ ' : ''}${z.zoom.toFixed(2)}×`, hl: true, hr: true }));
    else if (lane === 'music') {
      if (e.music) { const t = state.music.find((k) => k.id === e.music.trackId); const len = Math.max(0.5, Math.min(timelineDur(e) - e.music.start, t ? t.duration - e.music.offset : 1e9)); if (vis(e.music.start, e.music.start + len)) out.push({ type: 'music', it: e.music, id: 'music', t0: e.music.start, t1: e.music.start + len, cls: 'music', label: `♪ ${e.music.name}` }); }
    } else if (lane === 'sfx') e.sfx.forEach((s) => { const d = Math.min(s.dur || 1, 3); if (vis(s.t, s.t + d)) out.push({ type: 'sfx', it: s, t0: s.t, t1: s.t + d, cls: 'sfx', label: s.name }); });
    else if (lane === 'captions') e.captions.items.forEach((c) => {
      const a = srcToTl(e, c.s0), z = srcToTl(e, c.s1); if (a == null && z == null) return;
      const t0 = a ?? (z - (c.s1 - c.s0)), t1 = z ?? (a + (c.s1 - c.s0));
      if (vis(t0, t1)) out.push({ type: 'caption', it: c, t0, t1, cls: `cap ${e.captions.enabled ? '' : 'off'}`, label: (c.unclear ? '(?) ' : '') + c.words.map((q) => q.w).join(' '), hl: true, hr: true });
    });
    else e.overlays.forEach((o) => { if (laneOf('overlay', o) !== lane || !vis(o.t0, o.t1)) return; out.push({ type: 'overlay', it: o, t0: o.t0, t1: o.t1, cls: `ov ${o.type}`, label: o.type === 'text' ? o.text : o.type === 'hook' ? `Hook · ${o.text}` : o.type === 'ranking' ? 'Ranking list' : o.type === 'headline' ? 'Headline' : o.type === 'ring' ? 'Face ring' : o.type === 'broll' ? `B-roll · ${o.name || 'video'}` : o.type === 'ref' ? `Split · ${o.text}${o.key ? '' : ' (no picture)'}` : o.name || 'Image', hl: true, hr: true }); });
    return out;
  }
  function renderTimeline() {
    if (!tlReady) return;
    if (!tlBuilt) buildTimeline();
    const e = E(), dur = timelineDur(e), W = Math.ceil(Math.max(dur * pps + 240, viewW - 4));
    if (area._w !== W) { area._w = W; area.style.width = `${W}px`; }
    drawRuler(dur);
    const lo = (scrollL - 200) / pps, hi = (scrollL + viewW + 200) / pps;
    const selSet = new Set(selectedKeys());
    for (const [lane] of LANES) {
      const map = tlEls[lane], seen = new Set(), st = e.tracks?.[lane] || {};
      const lab = labelsEl.children[LANES.findIndex((l) => l[0] === lane) + 1];
      for (const b of lab.querySelectorAll('.tl-tog')) { const k = b.dataset.k, on = !!st[k]; if (b._on !== on) { b._on = on; b.classList.toggle('on', on); b.replaceChildren(icon(k === 'hide' ? (on ? 'eyeOff' : 'eye') : k === 'mute' ? (on ? 'mute' : 'volume') : on ? 'lock' : 'unlock', 14)); b.setAttribute('aria-pressed', String(on)); } }
      laneEls[lane].classList.toggle('locked', !!st.lock); laneEls[lane].classList.toggle('dim', !!(st.hide || st.mute));
      for (const d of laneItems(e, lane, lo, hi)) {
        const id = d.id || d.it.id, key = keyOfSel(d.type, id); seen.add(key);
        let el = map.get(key);
        if (!el) { el = makeBlock(); map.set(key, el); laneEls[lane].append(el); }
        el._d = { ...d, id, lane };
        const left = Math.round(d.t0 * pps), width = Math.max(4, Math.round((d.t1 - d.t0) * pps));
        if (el._l !== left) { el._l = left; el.style.transform = `translateX(${left}px)`; }
        if (el._w !== width) { el._w = width; el.style.width = `${width}px`; }
        const cls = `blk ${d.cls}${selSet.has(key) ? ' sel' : ''}`;
        if (el._c !== cls) { el._c = cls; el.className = cls; }
        if (el._t !== d.label) { el._t = d.label; el.firstChild.textContent = d.label; }
        el.children[1].hidden = !d.hl; el.children[2].hidden = !d.hr;
        if (lane === 'video') drawStrip(el, d, left, width);
        else if (lane === 'music' && el._mw !== `${width}|${d.it.offset}`) drawMusicWave(el, d, width);
      }
      for (const [k, el] of map) if (!seen.has(k)) { el.remove(); map.delete(k); }
    }
    if (thumbNeed.size) { const src = thumbKey(), need = [...thumbNeed]; thumbNeed = new Set(); requestThumbs(src, need, 96, 54, () => { thumbGen++; if (!stripQ) stripQ = requestAnimationFrame(() => { stripQ = 0; renderTimeline(); }); }); }
    movePlayhead(player.t);
  }
  let stripQ = 0;
  const thumbKey = () => (project.proxy?.key) || project.mediaKey;
  function makeBlock() {
    const el = h('div', { class: 'blk' }, h('span', { class: 'blk-l' }), h('i', { class: 'hl' }), h('i', { class: 'hr' }));
    el.addEventListener('pointerdown', (ev) => blockDown(ev, el));
    el.addEventListener('dblclick', () => { const d = el._d; if (d.type === 'seg') seek(d.t0 + 0.001); });
    return el;
  }
  // filmstrip + dialogue waveform, drawn only for the part of the clip that is on screen
  function drawStrip(el, d, left, width) {
    const s = d.it, x0 = Math.max(left, scrollL - 120), x1 = Math.min(left + width, scrollL + viewW + 120);
    let c = el._strip; if (!c) { c = el._strip = h('canvas', { class: 'strip' }); el.prepend(c); }
    if (x1 <= x0) { c.hidden = true; return; }
    const H = 52, w = Math.round(x1 - x0), key = `${x0 - left}|${w}|${s.src0}|${s.src1}|${s.speed}|${s.gap ? 1 : 0}|${pps}|${thumbGen}`;
    c.hidden = false;
    if (c._k === key) return; c._k = key;
    if (c.width !== w) c.width = w; c.height = H; c.style.left = `${x0 - left}px`; c.style.width = `${w}px`;
    const g = c.getContext('2d'); g.clearRect(0, 0, w, H);
    if (s.gap) return;
    const tw = 54, th = 32, src = thumbKey(), sp = s.speed || 1;
    const step = NICE.find((n) => n >= (tw / pps) * sp) || 120;
    for (let k = Math.floor((x0 - left) / tw); k * tw < x1 - left; k++) {
      const st = s.freeze ? s.src0 : s.src0 + ((k * tw) / pps) * sp, q = +(Math.floor(st / step) * step + step * 0.37).toFixed(2);
      const bmp = thumbAt(src, q), dx = k * tw - (x0 - left);
      if (bmp) g.drawImage(bmp, dx, 0, tw, th); else { g.fillStyle = 'rgba(255,255,255,.05)'; g.fillRect(dx, 0, tw - 1, th); thumbNeed.add(q); }
    }
    if (!an.A) return;
    g.fillStyle = 'rgba(10,10,11,.55)'; g.fillRect(0, th, w, H - th);
    g.fillStyle = 'rgba(183,156,255,.7)';
    for (let px = 0; px < w; px++) {
      const lt = (x0 - left + px) / pps, sr = s.freeze ? s.src0 : s.src0 + lt * sp;
      const v = an.A.rms[Math.floor(sr * FR)] ?? -90, amp = clamp((v - (an.D.floor - 3)) / 50, 0, 1) * 8;
      g.fillRect(px, 43 - amp, 1, amp * 2 || 1);
    }
  }
  function drawMusicWave(el, d, width) {
    const t = state.music.find((k) => k.id === d.it.trackId); el._mw = `${width}|${d.it.offset}`;
    if (!t?.waveform) return;
    let c = el._strip; if (!c) { c = el._strip = h('canvas', { class: 'mwave', height: 24 }); el.prepend(c); }
    c.width = Math.min(4000, width); c.style.width = `${width}px`;
    const g = c.getContext('2d'), wf = t.waveform, mx = Math.max(...wf) || 1, len = d.t1 - d.t0;
    g.clearRect(0, 0, c.width, 24); g.fillStyle = 'rgba(255,255,255,.35)';
    for (let px = 0; px < c.width; px++) { const i = Math.floor(((d.it.offset + (px / c.width) * len) / t.duration) * wf.length); const a = ((wf[i] || 0) / mx) * 10; g.fillRect(px, 12 - a, 1, a * 2); }
  }
  function drawRuler(dur) {
    const w = viewW, dpr = devicePixelRatio || 1;
    const key = `${w}|${scrollL}|${pps}|${dur.toFixed(2)}`; if (rulerC._k === key) return; rulerC._k = key;
    if (rulerC.width !== Math.round(w * dpr)) { rulerC.width = Math.round(w * dpr); rulerC.height = 24 * dpr; rulerC.style.width = `${w}px`; }
    const g = rulerC.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, 22);
    const major = NICE.find((n) => n * pps >= 70) || 120, minor = major / (major >= 1 ? 5 : 2);
    g.font = '10px Inter, system-ui'; g.textBaseline = 'top';
    for (let t = Math.floor(scrollL / pps / minor) * minor; t * pps - scrollL < w; t += minor) {
      const x = Math.round(t * pps - scrollL) + 0.5, isMaj = Math.abs(t / major - Math.round(t / major)) < 1e-6;
      g.fillStyle = t > dur ? 'rgba(142,142,147,.25)' : isMaj ? 'rgba(142,142,147,.9)' : 'rgba(142,142,147,.4)';
      g.fillRect(x, isMaj ? 12 : 16, 1, isMaj ? 10 : 6);
      if (isMaj) g.fillText(major < 1 ? fmtTime(t, true) : fmtTime(t), x + 3, 2);
    }
  }
  function movePlayhead(t) {
    playhead.style.transform = `translateX(${t * pps}px)`;
    if (player.playing && tlCanvas) { const px = t * pps - scrollL; if (px > viewW - 80 || px < 0) tlCanvas.scrollLeft = t * pps - 120; }
  }
  function scrub(ev) {
    const r = area.getBoundingClientRect(); let x = ev.clientX, q = 0;
    const go = () => { q = 0; seek((x - r.left) / pps); };
    go();
    const mv = (e2) => { x = e2.clientX; movePlayhead(clamp((x - r.left) / pps, 0, player.duration)); if (!q) q = requestAnimationFrame(go); };
    const up = () => { cancelAnimationFrame(q); go(); removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  }
  // snap targets: playhead, start/end, and the edges of every other clip (gathered once per drag)
  function snapPoints(skipId) {
    const e = E(), pts = [player.t, 0, timelineDur(e)];
    let acc = 0; for (const s of e.segments) { acc += segDur(s); pts.push(acc); }
    for (const o of e.overlays) if (o.id !== skipId) pts.push(o.t0, o.t1);
    for (const z of e.zooms) if (z.id !== skipId) pts.push(z.t, z.t + z.dur);
    for (const x of e.sfx) if (x.id !== skipId) pts.push(x.t);
    return pts;
  }
  let snapPts = null;
  function snapT(t) { if (!snapOn || !snapPts) return t; let best = t, d0 = 8 / pps; for (const p of snapPts) { const d = Math.abs(t - p); if (d < d0) { d0 = d; best = p; } } return best; }
  function blockDown(ev, el) {
    ev.stopPropagation();
    const d = el._d, type = d.type, item = itemOf(type, d.id); if (!item) return;
    const key = keyOfSel(type, d.id);
    if (ev.shiftKey || ev.ctrlKey || ev.metaKey) { // multi-select
      if (!multi.size && sel) multi.add(keyOfSel(sel.type, sel.id));
      if (multi.has(key)) multi.delete(key); else multi.add(key);
      sel = multi.size ? parseKey([...multi].at(-1)) : null; renderTimeline(); renderInspector(); return;
    }
    if (!multi.has(key)) multi.clear();
    if (sel?.id !== d.id || sel?.type !== type) select(type, d.id);
    if (locked(type, item)) { toast('This track is locked'); return; }
    const mode = ev.target.classList.contains('hl') ? 'l' : ev.target.classList.contains('hr') ? 'r' : 'move';
    const x0 = ev.clientX, o = structuredClone(item), segs = E().segments, index = segs.indexOf(item);
    const segStart = d.t0;
    begin(); snapPts = snapPoints(d.id); let moved = false;
    if (type === 'seg' && mode !== 'move') { const s2 = snapPts; snapPts = s2.filter((p) => Math.abs(p - (mode === 'l' ? segStart : d.t1)) > 1e-3); }
    const mv = (e2) => {
      const dx = e2.clientX - x0, dt = dx / pps; if (Math.abs(dx) > 2) moved = true; if (!moved) return;
      if (type === 'seg') {
        if (mode === 'l' && !item.freeze) { item.src0 = clamp(o.src0 + (snapT(segStart + dt) - segStart) * item.speed, 0, item.src1 - 0.1); seek(segStart + 0.001); }
        else if (mode === 'r') { if (item.freeze) item.freeze = clamp(o.freeze + dt, 0.1, 60); else item.src1 = clamp(o.src1 + (snapT(d.t1 + dt) - d.t1) * item.speed, item.src0 + 0.1, project.duration); seek(segStart + segDur(item) - 1 / fps); }
        else { el.style.transform = `translateX(${d.t0 * pps + dx}px)`; el.classList.add('dragging'); return; }
      } else if (type === 'zoom') { if (mode === 'r') item.dur = Math.max(0.2, snapT(o.t + o.dur + dt) - o.t); else if (mode === 'l') { const nt = clamp(snapT(o.t + dt), 0, o.t + o.dur - 0.2); item.dur = o.t + o.dur - nt; item.t = nt; } else item.t = Math.max(0, snapT(o.t + dt)); }
      else if (type === 'music') item.start = Math.max(0, snapT(o.start + dt));
      else if (type === 'sfx') item.t = Math.max(0, snapT(o.t + dt));
      else if (type === 'overlay') { if (mode === 'l') item.t0 = clamp(snapT(o.t0 + dt), 0, item.t1 - 0.2); else if (mode === 'r') item.t1 = Math.max(item.t0 + 0.2, snapT(o.t1 + dt)); else { const nt = Math.max(0, snapT(o.t0 + dt)); const en = snapT(nt + (o.t1 - o.t0)); item.t0 = en !== nt + (o.t1 - o.t0) ? en - (o.t1 - o.t0) : nt; item.t1 = item.t0 + (o.t1 - o.t0); } }
      else if (type === 'caption') {
        const k = tlToSrc(E(), d.t0).seg?.speed || 1;
        if (mode === 'r') { const ns1 = Math.max(o.s0 + 0.2, o.s1 + dt * k); const sc = (ns1 - o.s0) / (o.s1 - o.s0); item.s1 = ns1; item.words.forEach((w, i) => { w.s0 = o.s0 + (o.words[i].s0 - o.s0) * sc; w.s1 = o.s0 + (o.words[i].s1 - o.s0) * sc; }); }
        else if (mode === 'l') { const ns0 = Math.min(o.s1 - 0.2, o.s0 + dt * k); const sc = (o.s1 - ns0) / (o.s1 - o.s0); item.s0 = ns0; item.words.forEach((w, i) => { w.s0 = o.s1 - (o.s1 - o.words[i].s0) * sc; w.s1 = o.s1 - (o.s1 - o.words[i].s1) * sc; }); }
        else { item.s0 = o.s0 + dt * k; item.s1 = o.s1 + dt * k; item.words.forEach((w, i) => { w.s0 = o.words[i].s0 + dt * k; w.s1 = o.words[i].s1 + dt * k; }); }
      }
      live();
    };
    const up = (e2) => {
      removeEventListener('pointermove', mv); removeEventListener('pointerup', up); snapPts = null;
      if (!moved) { snap = null; return; } // a click selects; the playhead stays put (double-click jumps to the clip)
      el.classList.remove('dragging');
      if (type === 'seg' && mode === 'move') {
        // reorder by drop position (main track is magnetic: clips close up around it)
        const sg = E().segments, dropT = segStart + segDur(item) / 2 + (e2.clientX - x0) / pps;
        sg.splice(index, 1); let acc = 0, ni = sg.length;
        for (let i = 0; i < sg.length; i++) { if (dropT < acc + segDur(sg[i]) / 2) { ni = i; break; } acc += segDur(sg[i]); }
        sg.splice(ni, 0, item);
      }
      commit(type === 'seg' ? (mode === 'move' ? 'move clip' : 'trim') : `move ${type}`, type !== 'seg' ? { noRetime: true } : undefined);
    };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  }
  // ctrl/cmd + wheel zooms the timeline; shift + wheel scrolls it sideways
  tlScroll.addEventListener('wheel', (ev) => {
    if (ev.ctrlKey || ev.metaKey) { ev.preventDefault(); setPps(pps * (ev.deltaY < 0 ? 1.15 : 0.87)); }
    else if (ev.shiftKey && cv) { ev.preventDefault(); cv.scrollLeft += ev.deltaY; }
  }, { passive: false });

  // drop media from the left panel at a timeline time
  async function dropMedia(m, t) {
    if (m.kind === 'text') return addTextAt(t, m.preset);
    if (m.kind === 'sfx') { if (trk('sfx').lock) return toast('The sound track is locked'); const s = { id: uid(), key: m.key, trackId: m.trackId, name: m.name, t, dur: m.dur || 1, volume: m.volume ?? 0.8 }; change('add sound effect', (ed) => ed.sfx.push(s), { noRetime: true }); return select('sfx', s.id); }
    if (m.kind === 'music') { const tr = state.music.find((x) => x.id === m.trackId); if (!tr) return; change('add music', (ed) => { ed.music = { ...musicFor(tr, ed, clip, 'Added by you'), start: t }; delete ed.platformSound; }, { noRetime: true }); await loadMusic(); renderLeft(); return select('music', 'music'); }
    if (m.kind === 'image') { const o = { id: uid(), type: 'image', key: m.key, t0: t, t1: Math.min(player.duration, t + 3), x: 0.5, y: 0.3, w: 0.4, name: m.name }; freeSpot(o, 'overlay'); change('add image', (ed) => ed.overlays.push(o), { noRetime: true }); return select('overlay', o.id); }
    if (m.kind === 'video') return addBrollKey(m, t);
  }

  /* ---------- preview: drag to move the selected clip (or reframe the whole video) ---------- */
  canvas.addEventListener('pointerdown', (ev) => {
    const it = findSel(), rect = canvas.getBoundingClientRect(), x0 = ev.clientX, y0 = ev.clientY;
    canvas.setPointerCapture(ev.pointerId); canvas.classList.add('grab'); begin();
    let mv;
    if (sel?.type === 'overlay' && it && (it.type === 'text' || it.type === 'image')) {
      const ox = it.x, oy = it.y;
      mv = (e2) => { it.x = clamp(ox + (e2.clientX - x0) / rect.width, 0.02, 0.98); it.y = clamp(oy + (e2.clientY - y0) / rect.height, 0.02, 0.98); player.draw(); };
    } else if (sel?.type === 'seg' && it && !it.gap) {
      const tf = it.tf || { x: E().reframe.x ?? 0.5, y: E().reframe.y ?? 0.5, scale: E().reframe.zoom || 1 }, ox = tf.x, oy = tf.y;
      const [tw, th] = ASPECTS[E().aspect]; const frac = Math.min(1, (project.height * (tw / th)) / project.width) / (tf.scale || 1);
      mv = (e2) => { it.tf = { ...tf, x: clamp(ox - ((e2.clientX - x0) / rect.width) * frac, 0, 1), y: clamp(oy - ((e2.clientY - y0) / rect.height) * 0.5 / (tf.scale || 1), 0, 1) }; player.draw(); };
    } else {
      const r = E().reframe, ox = r.x, oy = r.y;
      const [tw, th] = ASPECTS[E().aspect]; const frac = Math.min(1, (project.height * (tw / th)) / project.width);
      mv = (e2) => { r.mode = 'manual'; r.x = clamp(ox - ((e2.clientX - x0) / rect.width) * frac, 0, 1); r.y = clamp(oy - (e2.clientY - y0) / rect.height * 0.5, 0, 1); player.draw(); };
    }
    let moved = false;
    const mv2 = (e2) => { if (Math.abs(e2.clientX - x0) + Math.abs(e2.clientY - y0) > 2) moved = true; if (moved) mv(e2); };
    const up = () => { canvas.removeEventListener('pointermove', mv2); canvas.removeEventListener('pointerup', up); canvas.classList.remove('grab'); if (moved) { commit('move in preview', { noRetime: true }); renderInspector(); } else snap = null; };
    canvas.addEventListener('pointermove', mv2); canvas.addEventListener('pointerup', up);
  });

  /* ---------- assistant ---------- */
  function renderChat() {
    chatLog.replaceChildren(...(chat.length ? chat : [{ role: 'ai', text: 'Tell me how to change this clip — pacing, music, captions, length or framing. Every change is saved as a version you can restore.' }]).map((m) =>
      h('div', { class: `msg ${m.role}` }, m.typing ? h('span', { class: 'typing' }, h('i'), h('i'), h('i')) : m.text)));
    chatLog.scrollTop = chatLog.scrollHeight;
  }
  async function sendChat() {
    const text = chatInput.value.trim(); if (!text) return; chatInput.value = '';
    chat.push({ role: 'me', text }); const pending = { role: 'ai', typing: true }; chat.push(pending); renderChat();
    snapshotVersion(`Before: “${text}”`);
    const ctx = { clip, an, project, settings: state.settings, player, selSegment: sel?.type === 'seg' ? findSel() : null };
    begin();
    try {
      const res = await runCommand(text, ctx);
      pending.typing = false; pending.text = res.msg;
      if (res.ok) {
        commit(text);
        if (ctx.reloadMusic) await loadMusic();
        if (ctx.addMoments?.length) await addMoments(ctx.addMoments);
        renderLeft();
      } else { snap = null; clip.versions.shift(); }
    } catch (e) { pending.typing = false; pending.text = `Something went wrong: ${e.message}`; snap = null; }
    renderChat();
  }
  async function addMoments(ms) {
    const { tr, A, D, V } = an;
    for (const m of ms) {
      const c = { id: uid(), title: m.title, category: m.category, start: m.start, end: m.end, peak: m.peak, scores: m.scores, reasons: m.reasons, createdAt: Date.now() };
      c.edit = buildEdit({ clip: c, project: { ...project, settingsAspect: E().aspect }, A, D, V, tr });
      c.versions = [{ id: uid(), label: 'AI edit', at: Date.now(), edit: structuredClone(c.edit) }];
      c.thumb = await grabThumb(url, c.peak, 360);
      project.clips.push(c);
    }
    project.clips.sort((a, b) => b.scores.total - a.scores.total); save();
  }

  /* ---------- AI Assist: suggest → preview → apply, one suggestion at a time ---------- */
  let aiTool = 'hooks', aiRes = null, aiPrev = null;
  const aiCtx = () => ({ clip, edit: E(), an, project, music: state.music, lib: { captionItems, CAPTION_PRESETS, framingFor, srcToTl } });
  function stopPreview() { if (!aiPrev) return; aiPrev = null; previewEdit = null; player.draw(); }
  function renderAI() {
    const res = aiRes;
    const list = !res ? h('div', { class: 'muted small' }, 'Nothing changes until you apply a suggestion. Manual tools work without this panel.')
      : h('div', { class: 'ai-list' }, ...res.notes.map((n) => h('div', { class: 'ai-note small' }, icon('info', 13), n)),
        ...res.items.map((sg) => h('div', { class: `ai-item ${aiPrev === sg.id ? 'on' : ''}`, 'data-tool': sg.tool },
          h('div', { class: 'grow' }, h('div', { class: 'strong small' }, sg.title), h('div', { class: 'muted small' }, sg.detail)),
          h('div', { class: 'row gap-xs' },
            h('button', { class: `btn ghost xs ai-prev ${aiPrev === sg.id ? 'on' : ''}`, onclick: () => {
              if (aiPrev === sg.id) { stopPreview(); return renderAI(); }
              const copy = structuredClone(E()); sg.apply(copy); previewEdit = copy; aiPrev = sg.id; player.draw();
              if (sg.at != null) { const tl = srcToTl(copy, sg.at); if (tl != null) seek(Math.max(0, tl - 1)); }
              renderAI();
            } }, aiPrev === sg.id ? 'Stop preview' : 'Preview'),
            h('button', { class: 'btn primary xs ai-apply', onclick: () => {
              stopPreview(); snapshotVersion(`Before AI Assist: ${sg.title}`);
              change(`AI Assist: ${sg.title}`, (ed) => sg.apply(ed));
              if (sg.tool === 'sound') loadMusic();
              aiRes.items = aiRes.items.filter((x) => x.id !== sg.id); renderAI(); renderLeft();
              toast('Applied — undo with ⌘Z', 'ok');
            } }, 'Apply')))),
        res.items.length ? null : h('div', { class: 'muted small' }, 'No more suggestions from this tool.'));
    aiBox.replaceChildren(
      h('div', { class: 'panel-title' }, icon('sparkle', 15), 'AI Assist'),
      h('div', { class: 'ai-tools seg' }, AI_TOOLS.map((t) => h('button', { class: aiTool === t.id ? 'on' : '', title: t.hint, onclick: () => { stopPreview(); aiTool = t.id; aiRes = null; renderAI(); } }, t.label))),
      h('button', { class: 'btn ghost sm full ai-go', onclick: () => { stopPreview(); aiRes = aiSuggest(aiTool, aiCtx()); renderAI(); } }, icon('wand', 14), `Suggest ${AI_TOOLS.find((t) => t.id === aiTool).label.toLowerCase()}`),
      list);
  }

  function versionsModal() {
    const list = h('div', { class: 'list' }, clip.versions.map((v) => h('div', { class: 'list-row' }, icon('history', 15), h('div', { class: 'grow' }, h('div', {}, v.label), h('div', { class: 'muted small' }, `${ago(v.at)} · ${fmtDur(timelineDur(v.edit))}`)),
      h('button', { class: 'btn ghost xs', onclick: async () => { snapshotVersion('Before restore'); change(`restore ${v.label}`, () => {}); clip.edit = structuredClone(v.edit); changed(true); await loadMusic(); m.close(); toast(`Restored “${v.label}”`, 'ok'); } }, 'Restore'))));
    const m = modal('Versions', h('div', { class: 'stack' }, h('div', { class: 'muted small' }, 'AI edits never overwrite your work — every assistant change and style switch saves the prior state here. The original source file is never modified.'), list),
      [{ label: 'Save current as version', primary: true, onClick: () => { snapshotVersion(`Manual save · ${new Date().toLocaleTimeString()}`); save(); toast('Version saved', 'ok'); } }]);
  }

  /* ---------- resizable / collapsible panels ---------- */
  for (const r of [resL, resR]) {
    r.addEventListener('pointerdown', (ev) => {
      const side = r.dataset.side, x0 = ev.clientX, w0 = (side === 'l' ? left : right).getBoundingClientRect().width;
      r.setPointerCapture(ev.pointerId); body.classList.add('resizing');
      const mv = (e2) => { const wv = clamp(w0 + (side === 'l' ? 1 : -1) * (e2.clientX - x0), 0, 520); body.style.setProperty(side === 'l' ? '--lw' : '--rw', `${wv < 160 ? 0 : wv}px`); };
      const up = () => { r.removeEventListener('pointermove', mv); body.classList.remove('resizing'); };
      r.addEventListener('pointermove', mv); r.addEventListener('pointerup', up, { once: true });
    });
    r.addEventListener('dblclick', () => { const v = r.dataset.side === 'l' ? '--lw' : '--rw'; body.style.setProperty(v, body.style.getPropertyValue(v) === '0px' ? '' : '0px'); });
  }
  let tlDrag = h('div', { class: 'tl-resize', title: 'Drag to resize timeline' });
  timeline.prepend(tlDrag);
  tlDrag.addEventListener('pointerdown', (ev) => {
    const y0 = ev.clientY, h0 = timeline.getBoundingClientRect().height; tlDrag.setPointerCapture(ev.pointerId);
    const mv = (e2) => root2.style.setProperty('--th', `${clamp(h0 - (e2.clientY - y0), 150, 520)}px`);
    tlDrag.addEventListener('pointermove', mv); tlDrag.addEventListener('pointerup', () => tlDrag.removeEventListener('pointermove', mv), { once: true });
  });

  /* ---------- keyboard ---------- */
  function onKey(ev) {
    if (!document.body.contains(root2) || ev.target?.closest?.('input,textarea,select,[contenteditable]') || document.querySelector('.modal-wrap')) return;
    const act = actionFor(ev); if (!act) return;
    ev.preventDefault();
    const zk = () => change('add zoom', (ed) => ed.zooms.push({ id: uid(), t: player.t, dur: 1.6, zoom: 1.2 }), { noRetime: true });
    ({
      play: () => player.toggle(), split: splitAtPlayhead, delete: () => deleteSelection(false), ripple: () => deleteSelection(true), duplicate: duplicateSelection,
      undo: doUndo, redo: doRedo, frameBack: () => stepFrame(-1), frameFwd: () => stepFrame(1), secBack: () => seek(player.t - 1), secFwd: () => seek(player.t + 1),
      prevCut: () => stepCut(-1), nextCut: () => stepCut(1), start: () => seek(0), end: () => seek(player.duration),
      zoomIn: () => setPps(pps * 1.25), zoomOut: () => setPps(pps / 1.25), zoomFit: fitTimeline, addText: () => addTextAt(player.t), freeze: freezeAtPlayhead, zoomKey: zk,
      snap: toggleSnap, selectAll: () => { multi.clear(); E().segments.forEach((x) => multi.add(keyOfSel('seg', x.id))); sel = { type: 'seg', id: E().segments[0].id }; renderTimeline(); renderInspector(); },
      deselect: () => select(null), export: () => openExport(project, clip), keys: shortcutsModal,
    })[act]?.();
  }
  // every shortcut is listed and can be changed; a key taken from another action is shown as moved
  function shortcutsModal() {
    const list = h('div', { class: 'keys-list' });
    const draw = () => { const b = bindings(); list.replaceChildren(...KEY_ACTIONS.map(([id, l]) => h('div', { class: 'keys-row' }, h('span', {}, l),
      h('button', { class: 'kbd-btn', title: 'Click, then press the new keys', onclick: (ev) => capture(ev.currentTarget, id) }, b[id] ? keyLabel(b[id]) : 'Not set')))); };
    const capture = (btn, id) => {
      btn.textContent = 'Press keys…'; btn.classList.add('on');
      const k = async (e2) => { e2.preventDefault(); e2.stopPropagation(); const c = comboOf(e2); if (!c) return; removeEventListener('keydown', k, true);
        if (c === 'Escape') return draw();
        const moved = await rebind(id, c); if (moved) toast(`${keyLabel(c)} was used by “${KEY_ACTIONS.find((a) => a[0] === moved)[1]}” — that action is now unassigned`, 'info', 4200);
        draw(); renderTools(); };
      addEventListener('keydown', k, true);
    };
    draw();
    modal('Keyboard shortcuts', h('div', { class: 'stack' }, h('div', { class: 'muted small' }, 'Click a shortcut, then press the keys you want. Esc cancels.'), list),
      [{ label: 'Reset to defaults', onClick: async () => { await resetKeys(); draw(); renderTools(); return false; } }, { label: 'Done', primary: true }]);
  }
  document.addEventListener('keydown', onKey);

  function pickFiles(accept, cb) { const i = h('input', { type: 'file', accept, multiple: true }); i.onchange = () => i.files.length && cb([...i.files]); i.click(); }
  const dragData = (ev, m) => { ev.dataTransfer.setData('text/x-clipd', JSON.stringify(m)); ev.dataTransfer.effectAllowed = 'copy'; };
  function dragRow(m, name, meta, add, on) {
    return h('div', { class: `list-row drag-row ${on ? 'on' : ''}`, draggable: 'true', ondragstart: (ev) => dragData(ev, m), title: 'Drag onto the timeline' },
      h('div', { class: 'grow ellipsis' }, name), h('span', { class: 'muted small' }, meta), h('button', { class: 'icon-btn', title: 'Add at playhead', 'aria-label': `Add ${name}`, onclick: add }, icon('plus', 15)));
  }
  function mediaTile(m) {
    const th = h('div', { class: 'media-th' }, m.thumb ? h('img', { src: m.thumb, alt: '' }) : icon(m.kind === 'video' ? 'film' : 'image', 20));
    return h('div', { class: 'media-tile', draggable: 'true', ondragstart: (ev) => dragData(ev, m), title: m.name }, th,
      h('div', { class: 'media-meta' }, h('span', { class: 'ellipsis' }, m.name), m.dur ? h('span', { class: 'mono muted' }, fmtTime(m.dur)) : null),
      h('button', { class: 'media-add icon-btn', title: 'Add at playhead', 'aria-label': `Add ${m.name}`, onclick: () => dropMedia(m, player.t) }, icon('plus', 14)));
  }
  async function importMedia(files) {
    project.bin ||= [];
    for (const f of files) {
      const kind = f.type.startsWith('image/') ? 'image' : f.type.startsWith('video/') ? 'video' : null; if (!kind) continue;
      const key = (kind === 'image' ? 'i_' : 'b_') + uid(); await put('blobs', key, f);
      const u = URL.createObjectURL(f); let dur = 0, thumb = '';
      if (kind === 'video') { dur = await new Promise((r) => { const v = document.createElement('video'); v.preload = 'metadata'; v.onloadedmetadata = () => r(v.duration || 0); v.onerror = () => r(0); v.src = u; }); thumb = await grabThumb(u, Math.min(1, dur / 2), 160).catch(() => ''); }
      else thumb = await new Promise((r) => { const im = new Image(); im.onload = () => { const c = document.createElement('canvas'), k = 160 / Math.max(im.width, im.height); c.width = im.width * k; c.height = im.height * k; c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); r(c.toDataURL('image/jpeg', 0.7)); }; im.onerror = () => r(''); im.src = u; });
      URL.revokeObjectURL(u);
      if (kind === 'video' && !dur) { toast(`${f.name} can’t be played here — try an MP4`, 'error'); continue; }
      project.bin.push({ kind, key, name: f.name, dur, thumb });
    }
    save(); renderLeft();
  }
  function addBrollKey(m, t) {
    if (trk('overlay').lock) return toast('The overlay track is locked');
    const t1 = Math.min(player.duration, t + Math.min(m.dur || 4, 4));
    const o = { id: uid(), type: 'broll', key: m.key, t0: t, t1, in: 0, name: m.name, sound: false, duck: 0.25, volume: 1 };
    freeSpot(o, 'overlay');
    change('add video overlay', (ed) => ed.overlays.push(o), { noRetime: true }); select('overlay', o.id);
  }
  function pickFile(accept, cb) { const i = h('input', { type: 'file', accept }); i.onchange = () => i.files[0] && cb(i.files[0]); i.click(); }

  tlReady = true;
  renderTabs(); renderLeft(); renderTools(); if (FEATURES.autoEdit) renderChat(); else renderAI();
  // unsaved changes from a crash or forced quit: offer them back (never applied silently)
  let rec = null; try { rec = await get('kv', jKey()); } catch { /* unreadable journal */ }
  changed(); // opening is not a change (its journal entry is put back below when there is something to recover)
  try {
    if (rec?.edit && JSON.stringify(rec.edit) !== JSON.stringify(E())) {
      modal('Recover unsaved changes?', h('div', { class: 'stack' }, h('div', {}, `Clipd closed before your last changes to “${rec.title || clip.title}” were saved (${ago(rec.at)}).`), h('div', { class: 'muted small' }, 'Recovering keeps the saved version in Versions, so you can switch back.')),
        [{ label: 'Discard', onClick: () => { recPending = false; del('kv', jKey()).catch(() => {}); } },
          { label: 'Recover', primary: true, onClick: async () => { recPending = false; snapshotVersion('Before recovery'); begin(); clip.edit = rec.edit; commit('recover unsaved changes', { noRetime: true }); changed(true); await loadMusic(); toast('Unsaved changes recovered', 'ok'); } }],
        { onClose: () => { recPending = false; } }); // dismissed: later edits become the journal
      recPending = true; // the journal entry is kept until you choose
    }
  } catch { /* nothing to recover */ }
  requestAnimationFrame(() => fitTimeline()); // open with the whole edit in view
  undo = []; btnUndo.disabled = true; btnRedo.disabled = true;
  requestAnimationFrame(() => root2.classList.remove('enter'));

  return { destroy() { document.removeEventListener('keydown', onKey); if (saveT) flush(); player.destroy(); prevAudio?.pause(); }, acceptSubs: importSubs };
}
