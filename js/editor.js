// Editing workspace: preview, multi-track timeline, contextual inspector, AI assistant.
import { h, $, $$, icon, fmtTime, fmtDur, clamp, uid, toast, modal, ago, ring } from './ui.js';
import { state, blobURL, saveProject, put, netFetch } from './store.js';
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
import { rankTracks, searchOnline, profileForClip, platformWorkflow, importTrack, AUDIO_EXT } from './music.js';
import { FR, grabThumb, CLIP_MIN, CLIP_MAX } from './analysis.js';
import { runCommand } from './assistant.js';
import { openExport } from './exportui.js';
import { BUILTIN, autoSfx } from './sfx.js';
import { viralPlan } from './viralui.js';

export async function openEditor(root, project, clipId, nav) {
  const an = (await loadAnalysis(project.id)) || {};
  const url = await blobURL(project.mediaKey);
  let clip = project.clips.find((c) => c.id === clipId) || project.clips[0];
  const E = () => clip.edit;
  let sel = null, pps = 60, leftTab = 'clips', undo = [], redo = [], saveT, snap = null;
  const chat = [];

  /* ---------- layout ---------- */
  const title = h('input', { class: 'title-input', value: clip.title, 'aria-label': 'Clip title', onchange: (e) => { clip.title = e.target.value; save(); } });
  const saveState = h('span', { class: 'save-state' }, h('i'), 'Saved');
  const btnUndo = h('button', { class: 'icon-btn', title: 'Undo (⌘Z)', onclick: () => doUndo() }, icon('undo'));
  const btnRedo = h('button', { class: 'icon-btn', title: 'Redo (⇧⌘Z)', onclick: () => doRedo() }, icon('redo'));
  const top = h('div', { class: 'ed-top' },
    h('div', { class: 'row gap-s' }, h('button', { class: 'icon-btn', title: 'Back to clips', onclick: () => nav.back() }, icon('back')), h('div', { class: 'crumbs' }, h('span', { class: 'muted' }, project.title), h('span', { class: 'sep' }, '/'), title), saveState),
    h('div', { class: 'row gap-s' }, btnUndo, btnRedo, h('button', { class: 'btn ghost sm', onclick: () => openSeo(project, clip) }, icon('type', 16), 'Title & tags'), h('button', { class: 'btn ghost sm', onclick: () => versionsModal() }, icon('history', 16), 'Versions'),
      h('button', { class: 'btn primary sm', 'data-magnetic': '', onclick: () => openExport(project, clip) }, icon('export', 16), 'Export')));

  const canvas = h('canvas', { class: 'preview' });
  const safe = h('div', { class: 'safe' }, h('i', { class: 'rail' }), h('i', { class: 'bottom' }), h('i', { class: 'topbar' }));
  const stageBox = h('div', { class: 'stage-box' }, canvas, safe);
  const tNow = h('span', { class: 'mono' }, '0:00.00'), tDur = h('span', { class: 'mono muted' }, '0:00.00');
  const playBtn = h('button', { class: 'play-btn', 'aria-label': 'Play', onclick: () => player.toggle() }, icon('play', 20));
  const transport = h('div', { class: 'transport' },
    h('div', { class: 'row gap-s' }, tNow, h('span', { class: 'muted' }, '/'), tDur),
    h('div', { class: 'row gap-s' }, h('button', { class: 'icon-btn', title: 'Back 1s', onclick: () => seek(player.t - 1) }, icon('back')), playBtn, h('button', { class: 'icon-btn', title: 'Forward 1s', onclick: () => seek(player.t + 1) }, icon('chevron'))),
    h('div', { class: 'row gap-s' }, h('button', { class: 'chip', title: 'Show platform safe zones', onclick: (e) => { safe.classList.toggle('on'); e.currentTarget.classList.toggle('on'); } }, 'Safe zones'), aspectMenu()));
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
  const right = h('aside', { class: 'ed-right' }, inspector, assistant);
  const resL = h('div', { class: 'resizer', 'data-side': 'l' }), resR = h('div', { class: 'resizer', 'data-side': 'r' });
  const body = h('div', { class: 'ed-body' }, left, resL, stage, resR, right);

  const tlTools = h('div', { class: 'tl-tools' });
  const tlScroll = h('div', { class: 'tl-scroll' });
  const timeline = h('div', { class: 'ed-timeline' }, tlTools, tlScroll);
  const root2 = h('div', { class: 'editor enter' }, top, body, timeline);
  root.replaceChildren(root2);

  const playhead = h('div', { class: 'playhead' }, h('i'));
  /* ---------- player ---------- */
  const player = new Player({ url, D: an.D, canvas, getEdit: E, onTime: (t) => { const s2 = fmtTime(t, true); if (tNow.textContent !== s2) tNow.textContent = s2; movePlayhead(t); } });
  // drags and sliders fire faster than the screen refreshes: redraw at most once per frame
  let liveQ = 0;
  const live = () => { if (!liveQ) liveQ = requestAnimationFrame(() => { liveQ = 0; renderTimeline(); player.draw(); }); };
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
  sizeCanvas(); await ensureFonts(); await player.ready; await loadMusic(); player.seek(0);

  /* ---------- history ---------- */
  function begin() { snap = structuredClone(E()); }
  function commit(label) { if (!snap) return; if (JSON.stringify(snap.segments) !== JSON.stringify(E().segments)) retime(snap, E()); undo.push({ edit: snap, label }); if (undo.length > 120) undo.shift(); redo = []; snap = null; changed(); }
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
  function change(label, fn) { begin(); fn(E()); commit(label); }
  function doUndo() { const u = undo.pop(); if (!u) return; redo.push({ edit: structuredClone(E()), label: u.label }); clip.edit = u.edit; changed(true); toast(`Undid ${u.label}`); }
  function doRedo() { const r = redo.pop(); if (!r) return; undo.push({ edit: structuredClone(E()), label: r.label }); clip.edit = r.edit; changed(true); toast(`Redid ${r.label}`); }
  function changed(full) {
    btnUndo.disabled = !undo.length; btnRedo.disabled = !redo.length;
    if (sel && !findSel()) sel = null;
    sizeCanvas(); player.applyAudio(); if (player.t > player.duration) player.seek(player.duration);
    tDur.textContent = fmtTime(player.duration, true);
    const out = player.duration < CLIP_MIN - 0.05 || player.duration > CLIP_MAX + 0.05;
    tDur.classList.toggle('len-warn', out); tDur.title = out ? `Clips are meant to be ${CLIP_MIN}–${CLIP_MAX} seconds` : '';
    renderTimeline(); renderInspector(); if (full) renderLeft(); player.draw(); save();
  }
  function save() {
    saveState.className = 'save-state saving'; saveState.lastChild.textContent = 'Saving…';
    clearTimeout(saveT);
    saveT = setTimeout(async () => { await saveProject(project); saveState.className = 'save-state'; saveState.lastChild.textContent = 'Saved'; }, 500);
  }
  function snapshotVersion(label) { clip.versions.unshift({ id: uid(), label, at: Date.now(), edit: structuredClone(E()) }); clip.versions = clip.versions.slice(0, 40); }

  /* ---------- left sidebar ---------- */
  const TABS = [['clips', 'film', 'Clips'], ['media', 'image', 'Media'], ['captions', 'captions', 'Captions'], ['music', 'music', 'Music'], ['effects', 'wand', 'Effects']];
  function renderTabs() {
    leftTabs.replaceChildren(...TABS.map(([id, ic, l]) => h('button', { class: `ltab ${leftTab === id ? 'on' : ''}`, onclick: () => { leftTab = id; renderTabs(); renderLeft(); } }, icon(ic, 18), h('span', {}, l))));
  }
  function section(t, ...kids) { return h('div', { class: 'psec' }, t ? h('div', { class: 'psec-title' }, t) : null, ...kids); }
  function slider(label, val, min, max, step, on, fmt = (v) => v) {
    const out = h('span', { class: 'mono muted' }, fmt(val));
    const inp = h('input', { type: 'range', min, max, step, value: val });
    inp.addEventListener('pointerdown', begin);
    inp.addEventListener('input', () => { on(+inp.value); out.textContent = fmt(+inp.value); player.applyAudio(); live(); });
    inp.addEventListener('change', () => commit(label));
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
      const sfx = state.music.filter((t) => t.kind === 'sfx');
      c = [
        section('Overlays', h('div', { class: 'grid2' },
          h('button', { class: 'tile', onclick: () => pickFile('image/*', async (f) => { const key = 'i_' + uid(); await put('blobs', key, f); change('add image', (ed) => ed.overlays.push({ id: uid(), type: 'image', key, t0: player.t, t1: Math.min(player.duration, player.t + 3), x: 0.5, y: 0.3, w: 0.4, name: f.name })); }) }, icon('image', 20), 'Image'),
          h('button', { class: 'tile', title: 'A video shown over the clip — the clip keeps playing underneath', onclick: () => pickFile('video/*', addBroll) }, icon('film', 20), 'B-roll'),
          h('button', { class: 'tile', onclick: () => change('add text', (ed) => ed.overlays.push({ id: uid(), type: 'text', text: 'Text', t0: player.t, t1: Math.min(player.duration, player.t + 2.5), x: 0.5, y: 0.2, w: 0.5 })) }, h('span', { class: 'tile-t' }, 'Aa'), 'Text'))),
        section('Sound effects', h('button', { class: 'btn ghost sm full', onclick: () => pickFile('audio/*', async (f) => { if (!AUDIO_EXT.test(f.name)) return toast('Unsupported audio format', 'error'); toast('Analysing sound effect…'); await importTrack(f, { kind: 'sfx' }); renderLeft(); }) }, icon('upload', 16), 'Upload SFX'),
          sfx.length ? h('div', { class: 'list' }, sfx.map((t) => h('div', { class: 'list-row' }, h('div', { class: 'grow ellipsis' }, t.name), h('span', { class: 'muted small' }, fmtDur(t.duration)),
            h('button', { class: 'btn ghost xs', onclick: () => change('add sound effect', (ed) => ed.sfx.push({ id: uid(), key: t.blobKey, trackId: t.id, name: t.name, t: player.t, dur: t.duration, volume: 0.8 })) }, 'Add at playhead'))))
            : null,
          h('div', { class: 'muted small' }, 'Built in'),
          h('div', { class: 'row wrap gap-s' }, Object.entries(BUILTIN).map(([k, n]) => h('button', { class: 'chip', title: 'Add at playhead', onclick: () => change('add sound effect', (ed) => ed.sfx.push({ id: uid(), key: 'sfx:' + k, name: n, t: player.t, dur: 1, volume: 0.4 })) }, n))),
          h('div', { class: 'row gap-s' },
            h('button', { class: 'btn ghost sm grow', onclick: () => change('auto sound effects', (ed) => { ed.sfx = [...ed.sfx.filter((x) => !x.auto), ...autoSfx(ed, { style: ed.style, force: true })]; }) }, icon('wand', 14), 'Auto-place effects'),
            h('button', { class: 'btn ghost sm', onclick: () => change('clear sound effects', (ed) => { ed.sfx = []; }) }, 'Clear'))),
        section('Source', h('div', { class: 'muted small' }, `${project.fileName || project.title} · ${fmtTime(project.duration)} · ${project.width}×${project.height}`)),
      ];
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
    } else if (leftTab === 'music') {
      const cur = e.music, ranked = rankTracks(clip), prof = profileForClip(clip);
      c = [
        section('Current', cur ? h('div', { class: 'now-track' }, h('div', { class: 'eq' }, h('i'), h('i'), h('i')), h('div', { class: 'grow' }, h('div', {}, cur.name), h('div', { class: 'muted small' }, cur.why || cur.artist)), h('button', { class: 'icon-btn', title: 'Remove music', onclick: () => { change('remove music', (ed) => { ed.music = null; }); loadMusic(); renderLeft(); } }, icon('x', 16)))
          : h('div', { class: 'empty-s' }, e.platformSound ? `Platform sound: “${e.platformSound.name}” by ${e.platformSound.artist}` : 'No music — original audio only.'),
          cur ? [slider('Volume', cur.volume, 0, 1, 0.01, (v) => (cur.volume = v), (v) => `${Math.round(v * 100)}%`), slider('Duck under dialogue', cur.duck, 0, 1, 0.01, (v) => (cur.duck = v), (v) => `${Math.round(v * 100)}%`),
            slider('Fade in', cur.fadeIn, 0, 4, 0.1, (v) => (cur.fadeIn = v), (v) => `${v.toFixed(1)}s`), slider('Fade out', cur.fadeOut, 0, 4, 0.1, (v) => (cur.fadeOut = v), (v) => `${v.toFixed(1)}s`),
            slider('Song section', cur.offset, 0, Math.max(1, (state.music.find((t) => t.id === cur.trackId)?.duration || 60) - 5), 0.1, (v) => (cur.offset = v), (v) => fmtTime(v))] : null),
        section('From your library', ranked.length ? h('div', { class: 'list' }, ranked.slice(0, 8).map((r) => h('div', { class: `list-row ${cur?.trackId === r.track.id ? 'on' : ''}` },
          h('div', { class: 'grow' }, h('div', { class: 'ellipsis' }, r.track.name), h('div', { class: 'muted small ellipsis' }, r.why)), h('span', { class: 'match' }, `${Math.round(r.score * 100)}%`),
          h('button', { class: 'btn ghost xs', onclick: async () => { change('change music', (ed) => { ed.music = musicFor(r.track, ed, clip, r.why); delete ed.platformSound; r.track.lastUsed = Date.now(); }); await loadMusic(); renderLeft(); } }, 'Use'))))
          : h('div', { class: 'empty-s' }, 'Upload tracks in the Music Library for automatic matching.'), h('button', { class: 'btn ghost sm full', onclick: () => pickFile('audio/*', async (f) => { toast('Analysing track…'); await importTrack(f); renderLeft(); }) }, icon('upload', 16), 'Upload track')),
        section('Online suggestions', h('div', { class: 'muted small' }, `Looking for: ${prof.moods.join(', ')}. Trending data is not provided by the catalogue, so none is shown.`), onlineBox(prof.moods[0])),
      ];
    } else {
      const r = e.reframe;
      c = [
        section('Styles', h('div', { class: 'style-grid' }, EDIT_STYLES.map((s) => h('button', { class: `style-btn ${e.editStyle === s.id ? 'on' : ''}`, title: s.hint, onclick: () => applyStyle(s) }, s.label))),
          h('div', { class: 'muted small' }, 'One click sets the pace, captions, zooms, transitions and colour. Your previous edit is kept in Versions.')),
        section('Editing intensity', h('div', { class: 'style-grid' }, [['auto', 'Auto'], ...Object.entries(STYLES).map(([k, s]) => [k, s.label])].map(([k, l]) =>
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
      const j = await r.json(); const arr = JSON.parse((j.content?.[0]?.text || '').match(/\[[\s\S]*\]/)[0]);
      change('translate captions', () => items.forEach((it, i) => setCaptionText(it, arr[i] || '')));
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
    clip = project.clips.find((c) => c.id === id); title.value = clip.title; undo = []; redo = []; sel = null;
    $('.aspect-sel', root2).value = clip.edit.aspect;
    await loadMusic(); player.seek(0); changed(true); stageBox.classList.remove('swap'); void stageBox.offsetWidth; stageBox.classList.add('swap');
  }

  /* ---------- selection & inspector ---------- */
  function select(type, id) { sel = type ? { type, id } : null; renderTimeline(); renderInspector(); if (leftTab === 'captions') renderLeft(); }
  function findSel() {
    if (!sel) return null; const e = E();
    const map = { seg: e.segments, zoom: e.zooms, caption: e.captions.items, sfx: e.sfx, overlay: e.overlays };
    if (sel.type === 'music') return e.music;
    return map[sel.type]?.find((x) => x.id === sel.id);
  }
  function renderInspector() {
    const e = E(), item = findSel(); let c;
    const del = (label, arrName) => h('button', { class: 'btn ghost sm danger', onclick: () => { change(label, (ed) => { if (arrName === 'music') ed.music = null; else if (arrName === 'caption') ed.captions.items = ed.captions.items.filter((x) => x.id !== sel.id); else ed[arrName] = ed[arrName].filter((x) => x.id !== sel.id); }); sel = null; renderInspector(); if (arrName === 'music') loadMusic(); } }, icon('trash', 15), 'Delete');
    if (!item && clip.manual) {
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
    } else if (sel.type === 'seg') {
      const i = e.segments.indexOf(item);
      c = [h('div', { class: 'panel-title' }, icon('film', 15), item.freeze ? 'Freeze frame' : `Section ${i + 1}`),
        h('div', { class: 'muted small' }, item.freeze ? `Holds ${fmtTime(item.src0, true)} for ${item.freeze.toFixed(2)}s` : `Source ${fmtTime(item.src0, true)} → ${fmtTime(item.src1, true)}`),
        item.freeze ? slider('Hold', item.freeze, 0.2, 4, 0.05, (v) => (item.freeze = v), (v) => `${v.toFixed(2)}s`) : slider('Speed', item.speed, 0.25, 3, 0.05, (v) => (item.speed = v), (v) => `${v.toFixed(2)}×`),
        !item.freeze ? h('div', { class: 'row gap-s wrap' },
          h('button', { class: 'btn ghost sm', onclick: () => change('extend start', () => (item.src0 = Math.max(0, item.src0 - 1))) }, '← 1s earlier'),
          h('button', { class: 'btn ghost sm', onclick: () => change('extend end', () => (item.src1 = Math.min(project.duration, item.src1 + 1))) }, '1s later →')) : null,
        h('div', { class: 'row gap-s wrap' }, h('button', { class: 'btn ghost sm', onclick: splitAtPlayhead }, icon('scissors', 15), 'Split'), h('button', { class: 'btn ghost sm', onclick: freezeAtPlayhead }, icon('freeze', 15), 'Freeze'), e.segments.length > 1 ? del('delete section', 'segments') : null)];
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
        h('div', { class: 'muted small' }, `${fmtTime(item.s0, true)} → ${fmtTime(item.s1, true)} (source) · drag on the timeline to retime`), del('delete caption', 'caption')];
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
      c = [h('div', { class: 'panel-title' }, icon(wordy ? 'edit' : 'image', 15), item.type === 'hook' ? 'Hook text' : item.type === 'text' ? 'Text overlay' : item.name || 'Image'), txt,
        ...(item.type === 'hook' ? [] : [slider('X', item.x, 0, 1, 0.01, (v) => (item.x = v)), slider('Y', item.y, 0, 1, 0.01, (v) => (item.y = v))]), item.type === 'image' ? slider('Size', item.w, 0.05, 1, 0.01, (v) => (item.w = v)) : null, del('delete overlay', 'overlays')];
    }
    inspector.replaceChildren(h('div', { class: 'panel-in fade-in' }, c));
  }
  function scoreBars(s) {
    return h('div', { class: 'bars' }, [['Payoff', s.payoff ?? s.comedy], ['Hook', s.hook], ['Retention', s.retention], ['Shareability', s.share], ['Replayability', s.replay]].map(([l, v], i) =>
      h('div', { class: 'bar-row' }, h('span', {}, l), h('div', { class: 'bar' }, h('i', { style: { '--v': `${v}%`, '--d': `${i * 60}ms` } })), h('span', { class: 'mono' }, v))));
  }

  /* ---------- editing ops ---------- */
  function splitAtPlayhead() {
    const m = tlToSrc(E(), player.t);
    if (!m.seg || m.seg.freeze || m.local < 0.1 || segDur(m.seg) - m.local < 0.1) return toast('Move the playhead inside a section to split');
    change('split', (ed) => { const s = ed.segments[m.index]; const b = { ...s, id: uid(), src0: m.src }; s.src1 = m.src; ed.segments.splice(m.index + 1, 0, b); });
    toast('Split');
  }
  function freezeAtPlayhead() {
    const m = tlToSrc(E(), player.t); if (!m.seg) return;
    change('freeze frame', (ed) => {
      const s = ed.segments[m.index];
      if (s.freeze) return;
      const after = { ...s, id: uid(), src0: m.src }; const fr = { id: uid(), src0: m.src, src1: m.src + 0.04, speed: 1, freeze: 1 };
      s.src1 = m.src; ed.segments.splice(m.index + 1, 0, fr, after);
      ed.segments = ed.segments.filter((x) => x.freeze || x.src1 - x.src0 > 0.05);
    });
  }
  function deleteSelection() {
    if (!sel) return;
    const arr = { seg: 'segments', zoom: 'zooms', sfx: 'sfx', overlay: 'overlays' }[sel.type];
    if (sel.type === 'seg' && E().segments.length < 2) return toast('A clip needs at least one section');
    change(`delete ${sel.type}`, (ed) => {
      if (sel.type === 'caption') ed.captions.items = ed.captions.items.filter((x) => x.id !== sel.id);
      else if (sel.type === 'music') ed.music = null;
      else ed[arr] = ed[arr].filter((x) => x.id !== sel.id);
    });
    if (sel.type === 'music') loadMusic();
    sel = null; renderInspector();
  }

  /* ---------- timeline ---------- */
  function renderTools() {
    const zoomIn = h('input', { type: 'range', min: 15, max: 260, value: pps, 'aria-label': 'Timeline zoom', oninput: (e) => { pps = +e.target.value; renderTimeline(); } });
    tlTools.replaceChildren(
      h('div', { class: 'row gap-xs' },
        tool('scissors', 'Split (S)', splitAtPlayhead), tool('trash', 'Delete (⌫)', deleteSelection), tool('freeze', 'Freeze frame (F)', freezeAtPlayhead),
        tool('zoom', 'Add zoom at playhead (Z)', () => change('add zoom', (ed) => ed.zooms.push({ id: uid(), t: player.t, dur: 1.6, zoom: 1.2 }))),
        tool('speed', 'Speed 1.5× on section', () => { const m = tlToSrc(E(), player.t); if (m.seg) change('speed', () => (m.seg.speed = m.seg.speed === 1 ? 1.5 : 1)); }),
        h('span', { class: 'divider' }),
        tool('captions', 'Add caption at playhead', () => { const m = tlToSrc(E(), player.t); change('add caption', (ed) => { const it = { id: uid(), s0: m.src, s1: m.src + 1.5, words: [] }; setCaptionText(it, 'New caption'); ed.captions.items.push(it); ed.captions.items.sort((a, b) => a.s0 - b.s0); ed.captions.enabled = true; select('caption', it.id); }); })),
      h('div', { class: 'row gap-s muted small' }, icon('search', 14), zoomIn));
  }
  function tool(ic, t, fn) { return h('button', { class: 'icon-btn', title: t, 'aria-label': t, onclick: fn }, icon(ic, 17)); }

  const LANES = [['video', 'Video', 'film'], ['zoom', 'Zoom', 'zoom'], ['dialogue', 'Imported sound', 'wave'], ['sfx', 'Sound effects', 'volume'], ['music', 'Background music', 'music'], ['captions', 'Captions', 'captions'], ['overlays', 'Overlays', 'layers'], ['broll', 'B-roll', 'film']];
  function renderTimeline() {
    const e = E(), dur = timelineDur(e), W = Math.max(dur * pps + 240, tlScroll.clientWidth - 100);
    const x = (t) => `${t * pps}px`, w = (d) => `${Math.max(4, d * pps)}px`;
    const lanes = {};
    const ruler = h('div', { class: 'ruler', style: { width: `${W}px` } });
    const stepS = pps > 120 ? 0.5 : pps > 50 ? 1 : pps > 25 ? 2 : 5;
    for (let t = 0; t <= dur + 4; t += stepS) ruler.append(h('span', { class: Math.abs(t % (stepS * 2)) < 1e-6 ? 'maj' : '', style: { left: x(t) } }, Math.abs(t % (stepS * 2)) < 1e-6 ? fmtTime(t) : ''));
    ruler.addEventListener('pointerdown', (ev) => scrub(ev));
    for (const [id] of LANES) lanes[id] = h('div', { class: `lane lane-${id}`, style: { width: `${W}px` }, onpointerdown: (ev) => { if (ev.target === ev.currentTarget) { select(null); scrub(ev); } } });
    // video segments
    let acc = 0;
    e.segments.forEach((s, i) => {
      const d = segDur(s);
      const b = h('div', { class: `blk video ${s.freeze ? 'freeze' : ''} ${sel?.id === s.id ? 'sel' : ''}`, style: { left: x(acc), width: w(d) } },
        h('span', { class: 'blk-l' }, s.freeze ? '❄ Freeze' : `${fmtTime(s.src0)}${s.speed !== 1 ? ` · ${s.speed}×` : ''}`), h('i', { class: 'hl' }), h('i', { class: 'hr' }));
      dragify(b, 'seg', s, i, acc);
      lanes.video.append(b); acc += d;
    });
    e.zooms.forEach((z) => { const b = h('div', { class: `blk zoom ${sel?.id === z.id ? 'sel' : ''}`, style: { left: x(z.t), width: w(z.dur) } }, h('span', { class: 'blk-l' }, `${z.kind === 'cut' ? '▮ ' : z.kind === 'push' ? '↗ ' : ''}${z.zoom.toFixed(2)}×`), h('i', { class: 'hr' })); dragify(b, 'zoom', z); lanes.zoom.append(b); });
    // dialogue waveform
    const wc = h('canvas', { class: 'wave', width: Math.min(16000, Math.ceil(dur * pps)), height: 40, style: { width: x(dur) } });
    lanes.dialogue.append(wc); drawWave(wc, dur, e);
    if (e.music) {
      const t = state.music.find((k) => k.id === e.music.trackId);
      const len = Math.min(dur - e.music.start, t ? t.duration - e.music.offset : dur);
      const b = h('div', { class: `blk music ${sel?.type === 'music' ? 'sel' : ''}`, style: { left: x(e.music.start), width: w(Math.max(0.5, len)) } }, h('span', { class: 'blk-l' }, `♪ ${e.music.name}`));
      if (t?.waveform) { const mw = h('canvas', { class: 'mwave', width: 400, height: 24 }); b.append(mw); drawMini(mw, t, e.music.offset, len); }
      dragify(b, 'music', e.music); lanes.music.append(b);
    } else if (e.platformSound) lanes.music.append(h('div', { class: 'lane-note' }, `Platform sound: ${e.platformSound.name} (added on upload)`));
    e.sfx.forEach((s) => { const b = h('div', { class: `blk sfx ${sel?.id === s.id ? 'sel' : ''}`, style: { left: x(s.t), width: w(Math.min(s.dur || 1, 3)) } }, h('span', { class: 'blk-l' }, s.name)); dragify(b, 'sfx', s); lanes.sfx.append(b); });
    e.captions.items.forEach((c) => {
      const a = srcToTl(e, c.s0), z = srcToTl(e, c.s1); if (a == null && z == null) return;
      const t0 = a ?? (z - (c.s1 - c.s0)), t1 = z ?? (a + (c.s1 - c.s0));
      const b = h('div', { class: `blk cap ${sel?.id === c.id ? 'sel' : ''} ${e.captions.enabled ? '' : 'off'}`, style: { left: x(t0), width: w(t1 - t0) } }, h('span', { class: 'blk-l' }, c.words.map((q) => q.w).join(' ')), h('i', { class: 'hr' }));
      dragify(b, 'caption', c); lanes.captions.append(b);
    });
    e.overlays.forEach((o) => { const b = h('div', { class: `blk ov ${sel?.id === o.id ? 'sel' : ''}`, style: { left: x(o.t0), width: w(o.t1 - o.t0) } }, h('span', { class: 'blk-l' }, o.type === 'text' ? `“${o.text}”` : o.type === 'hook' ? `Hook · “${o.text}”` : o.type === 'ranking' ? 'Ranking list' : o.type === 'headline' ? 'Headline' : o.type === 'ring' ? 'Face ring' : o.type === 'broll' ? `B-roll · ${o.name || 'video'}` : o.type === 'ref' ? `Split · ${o.text}${o.key ? '' : ' (no picture)'}` : o.name || 'Image'), h('i', { class: 'hl' }), h('i', { class: 'hr' })); dragify(b, 'overlay', o); (o.type === 'broll' ? lanes.broll : lanes.overlays).append(b); });

    const labels = h('div', { class: 'tl-labels' }, h('div', { class: 'ruler-pad' }), LANES.map(([id, l, ic]) => h('div', { class: `tl-label lab-${id}` }, icon(ic, 14), l)));
    const area = h('div', { class: 'tl-area', style: { width: `${W}px` } }, ruler, ...LANES.map(([id]) => lanes[id]), playhead);
    const sl = $('.tl-canvas', tlScroll)?.scrollLeft || 0;
    const cv = h('div', { class: 'tl-canvas' }, area);
    tlScroll.replaceChildren(labels, cv); tlCanvas = cv;
    cv.scrollLeft = sl; movePlayhead(player.t);
    playhead.onpointerdown = (ev) => scrub(ev);
  }
  let tlCanvas = null;
  function movePlayhead(t) {
    playhead.style.transform = `translateX(${t * pps}px)`;
    if (player.playing) { const c = tlCanvas; if (c) { const px = t * pps - c.scrollLeft; if (px > c.clientWidth - 80) c.scrollLeft = t * pps - 120; } }
  }
  // the waveform only changes when the cut or zoom does: reuse the last one otherwise
  let waveKey = '', waveImg = null;
  function drawWave(c, dur, e) {
    const g = c.getContext('2d'); if (!an.A) return;
    const key = `${c.width}|${dur.toFixed(3)}|${e.segments.map((s) => `${s.src0},${s.src1},${s.speed},${s.freeze || 0}`).join(';')}`;
    if (key === waveKey && waveImg) { g.drawImage(waveImg, 0, 0); return; }
    g.fillStyle = 'rgba(183,156,255,.55)';
    for (let px = 0; px < c.width; px++) {
      const t = (px / c.width) * dur, m = tlToSrc(e, t);
      const v = an.A.rms[Math.floor(m.src * FR)] ?? -90;
      const amp = clamp((v - (an.D.floor - 3)) / 45, 0, 1) * 18;
      g.fillRect(px, 20 - amp, 1, amp * 2 || 1);
    }
    waveKey = key; waveImg = document.createElement('canvas'); waveImg.width = c.width; waveImg.height = c.height; waveImg.getContext('2d').drawImage(c, 0, 0);
  }
  function drawMini(c, t, off, len) {
    const g = c.getContext('2d'), wf = t.waveform, mx = Math.max(...wf) || 1;
    g.fillStyle = 'rgba(255,255,255,.35)';
    for (let px = 0; px < c.width; px++) { const i = Math.floor(((off + (px / c.width) * len) / t.duration) * wf.length); const a = ((wf[i] || 0) / mx) * 11; g.fillRect(px, 12 - a, 1, a * 2); }
  }
  function scrub(ev) {
    const area = $('.tl-area', tlScroll); if (!area) return;
    const r = area.getBoundingClientRect(); let x = ev.clientX, q = 0;
    const go = () => { q = 0; seek((x - r.left) / pps); };
    go();
    const mv = (e2) => { x = e2.clientX; if (!q) q = requestAnimationFrame(go); }, up = () => { cancelAnimationFrame(q); go(); removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  }
  function snapT(t) { return Math.abs(t - player.t) * pps < 7 ? player.t : t; }
  function dragify(el, type, item, index, segStart) {
    el.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation(); select(type, item.id ?? 'music');
      const mode = ev.target.classList.contains('hl') ? 'l' : ev.target.classList.contains('hr') ? 'r' : 'move';
      const x0 = ev.clientX, o = structuredClone(item); begin(); let moved = false;
      const mv = (e2) => {
        const dt = (e2.clientX - x0) / pps; if (Math.abs(e2.clientX - x0) > 2) moved = true; if (!moved) return;
        if (type === 'seg') {
          if (mode === 'l' && !item.freeze) item.src0 = clamp(o.src0 + dt * item.speed, 0, item.src1 - 0.15);
          else if (mode === 'r') { if (item.freeze) item.freeze = clamp(o.freeze + dt, 0.15, 6); else item.src1 = clamp(o.src1 + dt * item.speed, item.src0 + 0.15, project.duration); }
          else { el.style.transform = `translateX(${e2.clientX - x0}px)`; el.classList.add('dragging'); return; }
        } else if (type === 'zoom') { if (mode === 'r') item.dur = Math.max(0.2, o.dur + dt); else item.t = Math.max(0, snapT(o.t + dt)); }
        else if (type === 'music') item.start = Math.max(0, snapT(o.start + dt));
        else if (type === 'sfx') item.t = Math.max(0, snapT(o.t + dt));
        else if (type === 'overlay') { if (mode === 'l') item.t0 = clamp(o.t0 + dt, 0, item.t1 - 0.2); else if (mode === 'r') item.t1 = Math.max(item.t0 + 0.2, o.t1 + dt); else { item.t0 = Math.max(0, snapT(o.t0 + dt)); item.t1 = item.t0 + (o.t1 - o.t0); } }
        else if (type === 'caption') {
          const seg = tlToSrc(E(), player.t).seg; const k = seg?.speed || 1;
          if (mode === 'r') { const ns1 = Math.max(o.s0 + 0.2, o.s1 + dt * k); const sc = (ns1 - o.s0) / (o.s1 - o.s0); item.s1 = ns1; item.words.forEach((w, i) => { w.s0 = o.s0 + (o.words[i].s0 - o.s0) * sc; w.s1 = o.s0 + (o.words[i].s1 - o.s0) * sc; }); }
          else { item.s0 = o.s0 + dt * k; item.s1 = o.s1 + dt * k; item.words.forEach((w, i) => { w.s0 = o.words[i].s0 + dt * k; w.s1 = o.words[i].s1 + dt * k; }); }
        }
        live();
      };
      const up = (e2) => {
        removeEventListener('pointermove', mv); removeEventListener('pointerup', up);
        if (!moved) { snap = null; if (type === 'seg') seek(segStart + 0.001); return; }
        if (type === 'seg' && mode === 'move') {
          // reorder by drop position
          const segs = E().segments, dropT = segStart + segDur(item) / 2 + (e2.clientX - x0) / pps;
          segs.splice(index, 1); let acc = 0, ni = segs.length;
          for (let i = 0; i < segs.length; i++) { if (dropT < acc + segDur(segs[i]) / 2) { ni = i; break; } acc += segDur(segs[i]); }
          segs.splice(ni, 0, item);
        }
        commit(type === 'seg' ? (mode === 'move' ? 'reorder' : 'trim') : `move ${type}`);
      };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    });
  }
  // ctrl/cmd + wheel zooms the timeline
  tlScroll.addEventListener('wheel', (ev) => { if (ev.ctrlKey || ev.metaKey) { ev.preventDefault(); pps = clamp(pps * (ev.deltaY < 0 ? 1.12 : 0.89), 15, 260); renderTools(); renderTimeline(); } }, { passive: false });

  /* ---------- preview drag-to-reframe ---------- */
  canvas.addEventListener('pointerdown', (ev) => {
    const r = E().reframe; const x0 = ev.clientX, y0 = ev.clientY, ox = r.x, oy = r.y; begin();
    const rect = canvas.getBoundingClientRect(); canvas.setPointerCapture(ev.pointerId); canvas.classList.add('grab');
    const [tw, th] = ASPECTS[E().aspect]; const frac = Math.min(1, (project.height * (tw / th)) / project.width);
    const mv = (e2) => { r.mode = 'manual'; r.x = clamp(ox - ((e2.clientX - x0) / rect.width) * frac, 0, 1); r.y = clamp(oy - (e2.clientY - y0) / rect.height * 0.5, 0, 1); player.draw(); };
    const up = () => { canvas.removeEventListener('pointermove', mv); canvas.removeEventListener('pointerup', up); canvas.classList.remove('grab'); if (r.x !== ox || r.y !== oy) { commit('reframe'); if (leftTab === 'effects') renderLeft(); } else snap = null; };
    canvas.addEventListener('pointermove', mv); canvas.addEventListener('pointerup', up);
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
    if (!document.body.contains(root2) || ev.target.closest('input,textarea,select,[contenteditable]')) return;
    const mod = ev.metaKey || ev.ctrlKey;
    if (ev.code === 'Space') { ev.preventDefault(); player.toggle(); }
    else if (mod && ev.key.toLowerCase() === 'z') { ev.preventDefault(); ev.shiftKey ? doRedo() : doUndo(); }
    else if (mod && ev.key.toLowerCase() === 'y') { ev.preventDefault(); doRedo(); }
    else if (mod && ev.key.toLowerCase() === 'e') { ev.preventDefault(); openExport(project, clip); }
    else if (ev.key === 's' && !mod) splitAtPlayhead();
    else if (ev.key === 'f' && !mod) freezeAtPlayhead();
    else if (ev.key === 'z' && !mod) change('add zoom', (ed) => ed.zooms.push({ id: uid(), t: player.t, dur: 1.6, zoom: 1.2 }));
    else if (ev.key === 'Backspace' || ev.key === 'Delete') deleteSelection();
    else if (ev.key === 'ArrowLeft') seek(player.t - (ev.shiftKey ? 1 : 1 / 30));
    else if (ev.key === 'ArrowRight') seek(player.t + (ev.shiftKey ? 1 : 1 / 30));
    else if (ev.key === 'Home') seek(0);
    else if (ev.key === 'End') seek(player.duration);
    else if (ev.key === 'Escape') select(null);
  }
  document.addEventListener('keydown', onKey);

  async function addBroll(f) {
    const key = 'b_' + uid(); await put('blobs', key, f);
    const url = URL.createObjectURL(f), v = document.createElement('video'); v.preload = 'metadata';
    const dur = await new Promise((r) => { v.onloadedmetadata = () => r(v.duration || 4); v.onerror = () => r(0); v.src = url; });
    URL.revokeObjectURL(url);
    if (!dur) return toast('That video can’t be played here — try an MP4', 'error');
    const t0 = player.t, t1 = Math.min(player.duration, t0 + Math.min(dur, 4));
    const o = { id: uid(), type: 'broll', key, t0, t1, in: 0, name: f.name, sound: false, duck: 0.25, volume: 1 };
    change('add b-roll', (ed) => ed.overlays.push(o));
    select('overlay', o.id); toast('B-roll added — drag its ends on the B-roll lane', 'ok');
  }
  function pickFile(accept, cb) { const i = h('input', { type: 'file', accept }); i.onchange = () => i.files[0] && cb(i.files[0]); i.click(); }

  renderTabs(); renderLeft(); renderTools(); renderChat(); changed();
  undo = []; btnUndo.disabled = true; btnRedo.disabled = true;
  requestAnimationFrame(() => root2.classList.remove('enter'));

  return { destroy() { document.removeEventListener('keydown', onKey); player.destroy(); prevAudio?.pause(); }, acceptSubs: importSubs };
}
