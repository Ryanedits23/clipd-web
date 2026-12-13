// Orchestrates analysis with real, per-stage progress.
import * as AN from './analysis.js';
import { buildEdit, buildRanking, VARIATIONS, variationClip, CAPTION_PRESETS, financeHook } from './autoedit.js';
export const MIX_STYLES = ['stream', 'streamBox', 'bigWord', 'streamDuo', 'storyWord'];
import { put, get, del, saveProject, blobURL } from './store.js';
import { mp4Audio16k } from './mp4audio.js';
import { uid, fmtTime } from './ui.js';
import { FEATURES } from './features.js';
import { findClips } from './finder.js';
import { blankEdit } from './autoedit.js';

// Bumped when face finding / framing improves: older projects get their framing re-checked once.
export const FRAMING_V = 2;

// Re-finds faces in every clip of a finished project and refreshes only the framing (camera path,
// layout, punch-ins). Captions, music, trims and other edits are kept.
export async function refreshFraming(project, settings, onP) {
  const url = await blobURL(project.mediaKey);
  if (!url || !project.clips?.length) return 0;
  const an = await loadAnalysis(project.id);
  const { trackSpeakers } = await import('./faces.js');
  const clips = project.clips.filter((c) => c.type !== 'compilation' && !c.manual && c.edit);
  const cams = await trackSpeakers(url, clips, { tr: an?.tr, D: an?.D, fuse: false }, onP);
  let changed = 0;
  const proj = { ...project, settingsAspect: settings.defaultAspect, captionPreset: project.captionPreset || settings.captionPreset, editFormat: project.editFormat || settings.editFormat };
  for (const c of clips) {
    const r = cams.get(c.id), before = JSON.stringify(c.edit.reframe);
    if (r) { c.camera = r.path; c.people = r.people; } else { delete c.camera; delete c.people; }
    const fresh = buildEdit({ clip: c, project: proj, A: an?.A, D: an?.D, V: an?.V, tr: an?.tr });
    // keep the clip's own trims: framing is rebuilt for the same segments
    if (JSON.stringify(fresh.segments.map((x) => [x.src0, x.src1])) !== JSON.stringify(c.edit.segments.map((x) => [x.src0, x.src1]))) fresh.zooms = fresh.reframe.noSubject ? [] : c.edit.zooms;
    c.edit.reframe = fresh.reframe;
    c.edit.zooms = fresh.zooms;
    if (JSON.stringify(c.edit.reframe) !== before) changed++;
  }
  project.framingV = FRAMING_V;
  await saveProject(project);
  return changed;
}

export const STAGES = [
  { id: 'import', label: 'Importing video', w: 0.06 },
  { id: 'context', label: 'Understanding context', w: 0.34 },
  { id: 'transcribe', label: 'Transcribing dialogue', w: 0.2 },
  { id: 'detect', label: 'Detecting funny moments', w: 0.12 },
  { id: 'score', label: 'Evaluating viral potential', w: 0.04 },
  { id: 'edit', label: 'Creating edits', w: 0.06 },
  { id: 'music', label: 'Finding suitable music', w: 0.04 },
  { id: 'preview', label: 'Preparing previews', w: 0.14 },
];

// Readable title from a file name: drops the extension, downloader prefixes/suffixes and separators.
export function titleFromFile(name) {
  let t = (name || 'Untitled').replace(/\.[^.]+$/, '');
  t = t.replace(/^(?:[\w-]+\.(?:com|net|org|io|cc|to|app)[_ -]+)?(?:youtube[_ -]+)?(?:media[_ -]+)?(?:[A-Za-z0-9_-]{11}[_ ]+)?(?=\S)/i, (m) => (/youtube|\.(com|net|org|io|cc|to|app)/i.test(m) ? '' : m));
  t = t.replace(/[_ ]+\d{3}[_ ]+\d{3,4}p$|[_ -]+\(?\d{3,4}p\)?$/i, '').replace(/[_]+/g, ' ').replace(/(?<=\w)-(?=\w)/g, (m, i, str) => (/\s/.test(str) ? m : ' ')).replace(/\s+/g, ' ').trim().replace(/\b(\d{1,3}) (\d{3})\b(?! \d)/g, '$1,$2');
  if (t.length > 6 && t === t.toUpperCase()) t = t.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());
  return t || 'Untitled';
}
export async function loadAnalysis(projectId) { return get('kv', 'an_' + projectId); }

function mediaMeta(url) {
  return new Promise((res, rej) => {
    const v = document.createElement('video'); v.preload = 'metadata'; v.src = url;
    v.onloadedmetadata = () => { res({ duration: v.duration, width: v.videoWidth, height: v.videoHeight }); v.removeAttribute('src'); v.load(); };
    v.onerror = () => rej(new Error('This file could not be read. Try MP4 (H.264), MOV, MKV or WebM.'));
  });
}

export async function runPipeline(project, { file, subtitleFile, settings, onStage, onLog, signal }) {
  // choices made on the "Set up your clips" screen win over the app-wide defaults
  const su = project.setup || {};
  settings = { ...settings, ...(su.aspect ? { defaultAspect: su.aspect } : {}), ...(typeof su.speakerCamera === 'boolean' ? { speakerCamera: su.speakerCamera } : {}) };
  const cloud = AN.sttConfig(settings);
  const status = Object.fromEntries(STAGES.map((s) => [s.id, { p: 0, state: 'wait', note: '' }]));
  // once stopped, work still winding down in the background changes nothing on screen or on disk
  const set = (id, p, note, state = 'run') => { if (signal?.aborted) return; Object.assign(status[id], { p, state, ...(note != null ? { note } : {}) }); onStage?.(status); };
  const done = (id, note) => set(id, 1, note, 'done');
  const check = () => { if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError'); };

  // 1. Import
  set('import', 0.1, 'Storing source in your local library');
  if (file) { project.mediaKey = 'v_' + project.id; await put('blobs', project.mediaKey, file); project.fileName = file.name; project.fileSize = file.size; }
  const url = await blobURL(project.mediaKey);
  const meta = await mediaMeta(url);
  Object.assign(project, meta);
  if (!project.thumb) project.thumb = await AN.grabThumb(url, Math.min(meta.duration * 0.2, 30), 640);
  if (!project.title || project.title === 'Untitled' || (project.title === 'YouTube video' && file)) project.title = titleFromFile(file?.name);
  project.status = 'analysing'; await saveProject(project);
  done('import', `${fmtTime(meta.duration)} · ${meta.width}×${meta.height}`);
  check();

  // Checkpoints: each finished stage (and each transcribed part) is saved, so a restart — after a crash,
  // shutdown or closing the app — continues from where it stopped instead of starting over
  const ckKey = 'ck_' + project.id, ck = (await get('kv', ckKey)) || {};
  const saveCk = (patch) => { if (signal?.aborted) return Promise.resolve(); Object.assign(ck, patch); return put('kv', ckKey, ck).catch((e) => console.error('checkpoint not saved:', e?.message || e)); };
  const resumed = !!(ck.A || ck.V || ck.tr || ck.trPart);
  if (resumed) onLog?.('Resuming from the last saved point');

  // 2. Context: audio features + visual scan
  set('context', 0.02, 'Decoding audio');
  let A, D, audioBuf = null, pcm16 = null;
  const blob = await get('blobs', project.mediaKey);
  // long videos: audio is streamed out of the file at 16 kHz (fast, little memory) instead of decoded whole
  const LONG = blob.size > 900 * 1024 * 1024 || meta.duration > 40 * 60;
  const stream16 = async (onP) => { try { return (await mp4Audio16k(blob, meta.duration, onP, signal))?.pcm || null; } catch (e) { if (e?.name === 'AbortError') throw e; onLog?.(`Streaming decode unavailable: ${e.message}`); return null; } };
  if (ck.A) A = ck.A;
  else {
    if (LONG) {
      pcm16 = await stream16((p) => set('context', p * 0.2, 'Decoding audio'));
      if (pcm16) A = await AN.audioFeatures(pcm16, 16000, (p) => set('context', 0.2 + p * 0.15, 'Measuring loudness, pauses and laughter patterns'));
    }
    if (!A) {
      try {
        if (blob.size > 900 * 1024 * 1024) throw new Error('large');
        audioBuf = await AN.decodeAudio(blob, (p, n) => set('context', p * 0.2, n));
        A = await AN.audioFeatures(AN.monoOf(audioBuf), audioBuf.sampleRate, (p) => set('context', 0.2 + p * 0.15, 'Measuring loudness, pauses and laughter patterns'));
      } catch (e) {
        onLog?.(e.message === 'large' ? 'Large file in a format that can’t be streamed: sampling audio while playing (slower, no transcript).' : 'In-memory decode failed; streaming audio instead.');
        A = await AN.audioFeaturesRealtime(url, meta.duration, (p) => set('context', p * 0.35, 'Streaming audio analysis'));
        ck.noPcm = true;
      }
    }
    await saveCk({ A, noPcm: !!ck.noPcm });
  }
  D = AN.deriveAudio(A);
  check();
  // The visual scan runs alongside transcription (speech recognition works in a background thread)
  let V = ck.V || null;
  const scan = (V ? Promise.resolve() : AN.visualScan(url, meta.duration, (p) => set('context', 0.35 + p * 0.65, 'Detecting scenes, motion and faces'), signal, { lanes: cloud || settings.localTranscription === false ? 4 : 2 })
    .then((r) => { V = r; saveCk({ V }); }, (e) => { if (e?.name === 'AbortError') throw e; onLog?.(`Visual scan skipped: ${e.message}`); }))
    .then(() => done('context', `${D.silences.length} pauses · ${V?.cuts.length ?? 0} scene changes · faces ${V?.faceDetection ? 'tracked' : 'unavailable (motion tracking used)'}`));
  scan.catch(() => {}); // awaited below; avoids an unhandled rejection if transcription fails first

  // 3. Transcript
  let tr = ck.tr || null, pcm = null;
  // 16 kHz speech audio, decoded again after a restart (decoding is quick; the transcript is the slow part)
  const pcm16k = async () => {
    if (pcm16) return pcm16;
    if (audioBuf) return (pcm16 = await AN.resample16k(audioBuf));
    if (ck.noPcm) return null;
    set('transcribe', 0.01, 'Decoding audio');
    if (LONG) return (pcm16 = await stream16((p) => set('transcribe', p * 0.02, 'Decoding audio')));
    audioBuf = await AN.decodeAudio(blob);
    return (pcm16 = await AN.resample16k(audioBuf));
  };
  const speech = async () => { if (!pcm) { const p16 = await pcm16k(); if (p16) pcm = AN.prepSpeech(p16); } return pcm; };
  if (tr) set('transcribe', 0.95, 'Restored from the last saved point');
  else if (subtitleFile) {
    tr = AN.parseSubtitles(await subtitleFile.text(), D);
    set('transcribe', 0.6, `${tr.segments.length} lines imported from ${subtitleFile.name}`);
  } else if (cloud || settings.localTranscription !== false) {
    try {
      const sp = await speech();
      if (sp && cloud) {
        const note = `Transcribing with ${cloud.name}`;
        set('transcribe', 0.05, note);
        try { tr = await AN.transcribe(sp, settings, (p) => set('transcribe', 0.1 + p * 0.7, note), D, { signal, onLog }); }
        catch (e) {
          if (e?.name === 'AbortError' || settings.localTranscription === false) throw e;
          onLog?.(`${e.message} — transcribing on this computer instead`);
        }
      }
      if (sp && !tr && (!cloud || settings.localTranscription !== false)) {
        set('transcribe', 0.02, 'Preparing audio');
        if (!cloud) onLog?.('Tip: transcribing on this computer can take a while on long videos. For a transcript in seconds, pick Groq in Settings → Speech-to-text (free key).');
        tr = await AN.transcribeLocal(new Float32Array(sp), D, { quality: settings.transcriptionQuality, language: settings.speechLanguage, resume: ck.trPart, onBlock: (part) => saveCk({ trPart: part }), signal }, (p, n) => set('transcribe', p * 0.8, n), onLog);
      }
    } catch (e) { if (e?.name === 'AbortError') throw e; onLog?.(cloud ? e.message : `On-device transcription unavailable: ${e.message}`); }
  }
  check();
  if (tr && !ck.tr && !(tr.speakers > 1) && settings.speakerDetect !== false) {
    try {
      const sp = await speech();
      if (sp) { set('transcribe', 0.82, 'Recognising who is speaking'); await AN.diarize(tr, sp, (p) => set('transcribe', 0.82 + p * 0.18, 'Recognising who is speaking')); }
    } catch (e) { onLog?.(`Speaker recognition skipped: ${e.message}`); }
  }
  if (tr && !ck.tr) await saveCk({ tr, trPart: null });
  if (tr) {
    const src = { file: `from ${subtitleFile?.name}`, api: cloud?.name || 'speech-to-text', local: 'on-device' }[tr.source];
    done('transcribe', `${tr.words.length} words · ${src}${tr.wordLevel ? ' · word timing' : ''}${tr.speakers > 1 ? ` · ${tr.speakers} speakers` : ''}`);
  } else if (subtitleFile || cloud || settings.localTranscription !== false) set('transcribe', 1, 'Unavailable — captions can be added from an SRT/VTT file', 'skip');
  else set('transcribe', 1, 'Skipped — import an SRT/VTT for captions', 'skip');
  audioBuf = null; pcm = null; pcm16 = null;
  check();
  // 4a. Claude only needs the transcript: it reads it while the video scan is still running
  // “Finance value” setup: always look for advice and useful information, whatever the detector thinks
  const forced = su.content === 'value' ? { id: 'finance', label: AN.GENRES.finance.label, confidence: 100, forced: true } : null;
  const genre0 = forced || AN.detectGenre({ A, D, V, tr, duration: meta.duration });
  const llmP = FEATURES.autoEdit && tr && settings.claudeKey
    ? AN.llmMoments({ tr, D, V, duration: meta.duration, title: project.title, settings, focus: su.focus, length: su.length, genre: genre0.id }).catch((e) => { onLog?.(e.message); return []; })
    : Promise.resolve([]);
  await scan;
  check();

  if (!FEATURES.autoEdit) return finderFinish(project, { url, meta, A, D, V, tr, set, done, check, onLog, settings, signal, ckKey });
  // 4. Detect
  set('detect', 0.1, 'Scoring every second for laughs, hype, hooks, stories and reactions');
  if (tr && settings.claudeKey) set('detect', 0.3, 'Claude is reading the conversation for the best moments');
  const llm = await llmP;
  check();
  if (llm.report) {
    project.aiReport = { ...llm.report, at: Date.now() };
    onLog?.(`Viral finder: ${llm.report.videoType || 'video'}${llm.report.clippability ? `, ${llm.report.clippability} clippability` : ''} · ${llm.length} clip${llm.length === 1 ? '' : 's'} at 45+/70`);
    for (const w of llm.report.warnings || []) onLog?.(`Note: ${w}`);
  }
  // the picture is in now: settle the kind of video with motion and cuts included
  const genre = forced || AN.detectGenre({ A, D, V, tr, duration: meta.duration });
  project.genre = genre;
  onLog?.(genre.forced ? 'Finance value: looking for advice and useful information' : `Content type: ${genre.label} (${genre.confidence}% sure) — moments are chosen and weighted for it`);
  const moments = AN.detectMoments({ A, D, V, tr, duration: meta.duration, llmMoments: llm, max: +su.count || undefined, length: su.length, focus: su.focus, genre, prefs: settings.prefs });
  const kinds = {}; moments.forEach((m) => (kinds[m.type] = (kinds[m.type] || 0) + 1));
  done('detect', `${moments.length} moments · ${Object.entries(kinds).map(([k, n]) => `${n} ${AN.TYPES[k]?.label.toLowerCase() || k}`).join(', ')}${llm.length ? ' · language model used' : ''}`);

  // 5. Score (already computed in detectMoments; finalize ranking)
  set('score', 0.5);
  moments.sort((a, b) => b.scores.total - a.scores.total);
  done('score', moments.length ? `Top estimate ${moments[0].scores.total}/100` : 'No strong moments found');

  // 6-7. Edits + music
  const clips = moments.map((m) => ({ id: uid(), title: m.title, category: m.category, type: m.type, start: m.start, end: m.end, peak: m.peak, story: m.story, scores: m.scores, reasons: m.reasons, shape: m.shape, question: m.question, hookAt: m.hookAt, payoffAt: m.payoffAt, dupKey: m.dupKey, ...(m.genre === 'finance' ? { genre: 'finance' } : {}), ...(m.llm ? { llm: { hook: m.llm.hook, ai: true, ...(m.llm.viral ? { viral: m.llm.viral } : {}) } } : {}), createdAt: Date.now() }));
  // finance value: the clip's title is its hook — the advice topic in the viewer's terms
  for (const c of clips) if (c.genre === 'finance') { const t = (/\?\s*\S{0,3}$/.test(c.llm?.hook || '') && c.llm.hook) || financeHook(c, tr, 0); if (t) c.title = t; }
  // Thumbnails are grabbed alongside face tracking (a second video decoder), one per distinct moment
  const peaks = [...new Set(clips.map((c) => c.peak))].sort((a, b) => a - b);
  const thumbsP = peaks.length ? AN.grabThumb(url, peaks, 360).catch((e) => { onLog?.(`Thumbnails skipped: ${e.message}`); return []; }) : Promise.resolve([]);
  // Titles & hashtags (Claude, when connected) are written while faces are tracked — for the original
  // clips only: their extra versions share the original's title and tags
  const seoP = su.seo !== false && clips.length
    ? import('./seo.js').then(({ seoForClips }) => seoForClips([...clips], { project, tr, settings }, onLog)).catch((e) => onLog?.(`Titles skipped: ${e.message}`))
    : null;
  // AI camera: find faces and lip movement so the person talking stays centred
  if (clips.length && settings.speakerCamera !== false) {
    set('edit', 0.02, 'Tracking faces and who is speaking');
    try {
      const { trackSpeakers } = await import('./faces.js');
      const cams = await trackSpeakers(url, clips, { tr, D, fuse: settings.speakerDetect !== false, signal, lanes: Math.max(2, Math.min(3, Math.floor((navigator.hardwareConcurrency || 4) / 2) + 1)) }, (p) => set('edit', 0.02 + p * 0.78, 'Tracking faces and who is speaking'), onLog);
      let rescored = 0;
      clips.forEach((c) => { const r = cams.get(c.id); if (r) { if (r.path?.length) { c.camera = r.path; c.people = r.people; } if (AN.applyExpressions(c, r.expr, genre.id)) rescored++; } });
      if (rescored) { clips.sort((a, b) => b.scores.total - a.scores.total); onLog?.(`Facial reactions checked in ${rescored} clip${rescored > 1 ? 's' : ''} — scores updated`); }
      project.framingV = FRAMING_V;
      const n = clips.filter((c) => c.camera).length;
      onLog?.(n ? `Speaker camera: faces tracked in ${n} of ${clips.length} clips` : 'Speaker camera: no faces found — framing follows motion instead');
    } catch (e) { if (e?.name === 'AbortError') throw e; onLog?.(`Face tracking skipped: ${e.message}`); }
    check();
  }
  // Streamer rant format: Claude plans each clip's edit (3 at a time); a clip without a plan uses the same rules on-device
  if ((project.editFormat || settings.editFormat) === 'rant' && settings.claudeKey && tr?.words?.length) {
    set('edit', 0.8, 'Planning rant edits');
    const q = clips.filter((c) => c.type !== 'compilation'); let done = 0, failed = 0;
    await Promise.all([0, 1, 2].map(async () => { for (let c; (c = q.shift());) { try { c.rantPlan = await AN.rantPlan({ clip: c, tr, D, title: project.title, settings }); } catch (e) { failed++; if (failed === 1) onLog?.(`Rant edit plan: ${e.message}`); } done++; } }));
    check();
    onLog?.(`Rant edits planned by Claude for ${done - failed} of ${done} clip${done === 1 ? '' : 's'}${failed ? ' — the rest use the on-device rules' : ''}`);
  }
  // Mix styles: clips from one video rotate through several caption looks so a batch doesn't all look the same
  const mix = su.mix && (!project.captionPreset || project.captionPreset === 'auto');
  for (const [i, clip] of clips.entries()) {
    clip.hookBase = i; // each clip opens on a different hook line
    const cp = mix ? MIX_STYLES[i % MIX_STYLES.length] : project.captionPreset || settings.captionPreset;
    if (mix) clip.styleName = CAPTION_PRESETS[cp]?.label;
    clip.edit = buildEdit({ clip, project: { ...project, settingsAspect: settings.defaultAspect, captionPreset: cp, editFormat: project.editFormat || settings.editFormat }, A, D, V, tr });
    clip.versions = [{ id: uid(), label: 'AI edit', at: Date.now(), edit: structuredClone(clip.edit) }];
    set('edit', 0.8 + 0.2 * (i + 1) / clips.length, `${i + 1} of ${clips.length}`);
  }
  // Variations: each clip also comes in up to 9 other versions (opening, length, pacing, captions, layout, hook)
  const nVar = Math.max(1, Math.min(VARIATIONS.length, +su.variations || (su.hooks ? 3 : 1)));
  if (nVar > 1) {
    const out = [];
    const base = { ...project, settingsAspect: settings.defaultAspect, captionPreset: project.captionPreset || settings.captionPreset, editFormat: project.editFormat || settings.editFormat };
    for (const c of clips) {
      out.push(c);
      if (c.type === 'compilation') continue;
      for (let k = 1; k < nVar; k++) {
        const { v, spec } = variationClip(c, k);
        v.edit = buildEdit({ clip: v, project: { ...base, ...(spec.captionPreset ? { captionPreset: spec.captionPreset } : {}), ...(spec.editFormat ? { editFormat: spec.editFormat } : {}) }, A, D, V, tr, style: spec.style });
        v.versions = [{ id: uid(), label: v.hookLabel, at: Date.now(), edit: structuredClone(v.edit) }];
        out.push(v);
      }
      c.hookLabel = 'V1 · Original';
    }
    clips.splice(0, clips.length, ...out);
  }
  if (seoP) {
    set('edit', 0.99, 'Writing titles & hashtags');
    await seoP;
    for (const c of clips) if (c.rantPlan?.postCaption && c.seo && !c.seo.customDesc) c.seo.description = c.rantPlan.postCaption;
    // hook versions share the original's title and hashtags so the test compares only the opening
    for (const v of clips) if (v.hookOf) { const o = clips.find((c) => c.id === v.hookOf); if (o?.seo) v.seo = structuredClone(o.seo); }
    // the caption writer's on-screen hook goes in the title bar, shown for the whole clip
    for (const c of clips) {
      const hk = c.seo?.hook?.options; if (!hk?.length || c.hookVariant === 'text') continue;
      const text = hk[(c.hookIdx || 0) % hk.length];
      for (const e of [c.edit, ...(c.versions || []).map((v) => v.edit)]) { const o = e?.overlays?.find((x) => x.type === 'hook' && x.kind === 'title'); if (o) Object.assign(o, { text, t1: 1e6 }); }
    }
  }
  done('edit', `${clips.length} edits${su.seo !== false ? ' · titles & hashtags written' : ''}`);
  const withMusic = clips.filter((c) => c.edit.music).length;
  done('music', withMusic ? `${withMusic} clips matched from your library` : 'Add tracks to your library for automatic matching; online suggestions available in the editor');

  // 8. Previews
  set('preview', 0.1, `${clips.length} thumbnails`);
  const thumbs = await thumbsP;
  check();
  clips.forEach((c) => (c.thumb = thumbs[peaks.indexOf(c.peak)] || null));
  done('preview');

  // "Top 5 ranking" format: add the countdown compilation in front
  if ((project.editFormat || settings.editFormat) === 'ranking') {
    const comp = buildRanking({ project, clips, D, tr });
    if (comp) { comp.versions = [{ id: uid(), label: 'AI edit', at: Date.now(), edit: structuredClone(comp.edit) }]; clips.unshift(comp); }
  }
  check();
  // every clip leaves with its own title (hook versions included) so exports never clash
  try { (await import('./seo.js')).uniqueTitles(clips); } catch { /* titles stay as written */ }
  project.clips = clips;
  project.status = 'ready';
  project.transcriptSource = tr?.source || null;
  project.language = tr?.language || null;
  await put('kv', 'an_' + project.id, { A, D, V, tr });
  await del('kv', ckKey).catch(() => {});
  await saveProject(project);
  return project;
}

// Viral Clip Finder: rank distinct moments across the whole source and hand them to the Manual Editor
// as plain source ranges. No hook text, captions, crop or effects are applied: the editor decides those.
export function finderClips(project, res, { tr, D }) {
  return res.picks.map((pk) => {
    const clip = { id: uid(), title: `#${pk.rank} · ${pk.label}`, category: 'Finder', type: 'finder', start: pk.start, end: pk.end, peak: pk.payoff, payoffAt: pk.payoff, scores: { total: pk.score }, finder: pk, createdAt: Date.now() };
    clip.edit = blankEdit({ clip, project, tr, D, aspect: '9:16' });
    clip.versions = [{ id: uid(), label: 'Source range', at: Date.now(), edit: structuredClone(clip.edit) }];
    return clip;
  });
}
function finderSummary(res) {
  return { at: Date.now(), analysed: res.analysed, chunks: res.chunks, note: res.note, scoreLabel: res.scoreLabel, topReason: res.top?.topReason || null };
}
async function playbookFor() {
  try { return (await get('kv', 'playbook'))?.findings?.filter((f) => f.status === 'approved') || []; } catch { return []; }
}
async function finderFinish(project, { url, meta, A, D, V, tr, set, done, check, onLog, settings, signal, ckKey }) {
  set('detect', 0.2, 'Scanning the whole video in overlapping 90 s chunks');
  const res = findClips({ tr, D, A, V, duration: meta.duration, transcriptSource: tr?.source || null, playbook: await playbookFor() });
  done('detect', `${res.picks.length} distinct moment${res.picks.length === 1 ? '' : 's'} · ${res.chunks} chunks scanned`);
  done('score', res.top ? `Post this first: ${res.top.label}` : 'No clear payoff found');
  const clips = finderClips(project, res, { tr, D });
  // speaker positions are tracked so the editor can suggest framing; nothing is applied
  if (clips.length && settings.speakerCamera !== false) {
    set('edit', 0.05, 'Tracking faces for framing suggestions');
    try {
      const { trackSpeakers } = await import('./faces.js');
      const cams = await trackSpeakers(url, clips, { tr, D, fuse: settings.speakerDetect !== false, signal, lanes: 2 }, (p) => set('edit', 0.05 + p * 0.9, 'Tracking faces for framing suggestions'), onLog);
      clips.forEach((c) => { const r = cams.get(c.id); if (r?.path?.length) { c.camera = r.path; c.people = r.people; } });
      project.framingV = FRAMING_V;
    } catch (e) { if (e?.name === 'AbortError') throw e; onLog?.(`Face tracking skipped: ${e.message}`); }
    check();
  }
  done('edit', `${clips.length} source range${clips.length === 1 ? '' : 's'} ready for the Manual Editor`);
  done('music', 'Sound is chosen in the editor');
  const peaks = clips.map((c) => c.finder.opening.t);
  const thumbs = peaks.length ? await AN.grabThumb(url, peaks, 360).catch(() => []) : [];
  clips.forEach((c, i) => (c.thumb = thumbs[i] || null));
  done('preview');
  check();
  project.clips = clips;
  project.finder = finderSummary(res);
  project.status = 'ready';
  project.transcriptSource = tr?.source || null;
  project.language = tr?.language || null;
  await put('kv', 'an_' + project.id, { A, D, V, tr });
  await del('kv', ckKey).catch(() => {});
  await saveProject(project);
  return project;
}

// A YouTube link with the user's own SRT/VTT but no original file: the transcript is analysed on its own
// and every result is labelled transcript-only. Export needs the original, so the clips wait for it.
export async function runTranscriptOnly(project, subtitleText, fileName = 'captions') {
  const duration = project.duration || project.source?.duration || 0;
  const tr = AN.parseSubtitles(subtitleText, null);
  tr.source = 'file';
  const dur = duration || Math.ceil(tr.segments.at(-1)?.t1 ?? tr.words.at(-1)?.t1 ?? 0);
  const res = findClips({ tr, duration: dur, transcriptSource: `captions file (${fileName})`, playbook: await playbookFor() });
  project.clips = finderClips({ ...project, width: 1920, height: 1080 }, res, { tr, D: null });
  project.finder = finderSummary(res);
  project.transcriptSource = 'file';
  project.duration = project.duration || dur;
  await put('kv', 'an_' + project.id, { A: null, D: null, V: null, tr });
  await saveProject(project);
  return project;
}
