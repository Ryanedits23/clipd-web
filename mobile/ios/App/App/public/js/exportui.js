import { exportEdit } from './render.js';
import { blobURL, saveFile, state, saveProject } from './store.js';
import { h, icon, modal, toast } from './ui.js';
import { ASPECTS } from './autoedit.js';
import { loadAnalysis } from './pipeline.js';
import { seoTitle, seoText, uniqueTitles } from './seo.js';
const fileSafe = (t) => t.replace(/[“”"]/g, '').replace(/[<>:/\\|?*\x00-\x1f#]+/g, '').replace(/[—–]/g, '-').replace(/…/g, '').replace(/\s+/g, ' ').trim().slice(0, 64).replace(/[. ]+$/, '') || 'clip';

// Where a project's clips are filed: Clips for <channel>/<video>  or  Clips for <video>
export function clipFolder(project) {
  const ch = project.source?.author, title = project.title || 'Untitled';
  return ch ? [`Clips for ${ch}`, title] : [`Clips for ${title}`];
}
export const folderLabel = (project) => clipFolder(project).join(' / ');

// Automatic category folders: By category/<Funny moments|Hype|…>/<video> – <clip>.mp4
export const CATEGORY_ROOT = 'By category';
const CATEGORY_FOLDERS = { funny: 'Funny moments', hype: 'Hype', hottake: 'Hot takes', insight: 'Insights', story: 'Stories', emotional: 'Emotional', reaction: 'Reactions', action: 'Action', compilation: 'Rankings & compilations' };
export const categoryFolder = (clip) => [CATEGORY_ROOT, CATEGORY_FOLDERS[clip.type] || 'Other'];

// Background export jobs keyed by project, so progress survives page changes.
const jobs = new Map();
export const exportJob = (id) => jobs.get(id);
export function watchExport(id, fn) {
  const j = jobs.get(id); if (!j) return () => {};
  j.subs.add(fn); fn(j);
  return () => j.subs.delete(fn);
}

export function exportAll(project, { auto = false } = {}) {
  if (jobs.has(project.id) && !jobs.get(project.id).done) return jobs.get(project.id).promise;
  const job = { frac: 0, text: 'Preparing export…', done: false, ok: false, subs: new Set() };
  const emit = () => job.subs.forEach((f) => f(job));
  jobs.set(project.id, job);
  job.promise = (async () => {
    const an = await loadAnalysis(project.id);
    const url = await blobURL(project.mediaKey);
    const folder = clipFolder(project);
    if (uniqueTitles(project.clips)) await saveProject(project);
    const clips = [...project.clips].sort((a, b) => b.scores.total - a.scores.total);
    try {
      // Rendering is real time, so several clips are recorded at once
      const cores = navigator.hardwareConcurrency || 4;
      const par = Math.max(1, Math.min(clips.length, cores >= 12 ? 3 : cores >= 8 ? 2 : 1)); // more at once only where the CPU keeps every recording smooth
      const prog = clips.map(() => 0), failed = [];
      let next = 0, saved = 0;
      const show = () => { job.frac = prog.reduce((a, b) => a + b, 0) / clips.length; job.text = `Saving clips · ${saved} of ${clips.length} done · ${Math.round(job.frac * 100)}%`; emit(); };
      const one = async (i) => {
        const clip = clips[i];
        const edit = structuredClone(clip.edit);
        const track = edit.music && state.music.find((t) => t.id === edit.music.trackId);
        const musicURL = track ? await blobURL(track.blobKey) : null;
        const { blob, ext } = await exportEdit({ url, D: an?.D, edit, musicURL, includeMusic: !!track, onP: (p) => { prog[i] = p; show(); } });
        const base = `${String(i + 1).padStart(2, '0')} ${fileSafe(seoTitle(clip))}`, name = `${base}.${ext}`;
        if (window.native) {
          const out = await window.native.writeClip(folder, name, new Uint8Array(await blob.arrayBuffer()));
          // title, description and chosen hashtags next to the clip, ready to paste when uploading
          if (clip.seo) await window.native.writeClip(folder, `${base}.txt`, new TextEncoder().encode(seoText(clip) + '\n'));
          if (state.settings.categoryFolders !== false && out && window.native.fileClip) {
            try { await window.native.fileClip(out, categoryFolder(clip), `${(project.title || 'Untitled').slice(0, 40)} – ${name}`); } catch { /* category copy is a convenience */ }
          }
        }
        else await saveFile(name, blob);
        clip.exportedAt = Date.now();
      };
      await Promise.all(Array.from({ length: par }, async () => {
        while (next < clips.length) {
          const i = next++;
          try { await one(i); } catch (e) { failed.push(`${seoTitle(clips[i])}: ${e.message}`); }
          prog[i] = 1; saved++; show();
        }
      }));
      if (failed.length === clips.length) throw new Error(failed[0]);
      if (failed.length) toast(`${failed.length} clip${failed.length > 1 ? 's' : ''} couldn’t be saved — ${failed[0]}`, 'error', 7000);
      project.exportedAt = Date.now(); project.exportFolder = folderLabel(project);
      await saveProject(project);
      Object.assign(job, { frac: 1, done: true, ok: true, text: clips.length === 1 ? `Clip saved to ${folderLabel(project)}` : `${failed.length ? `${clips.length - failed.length} of ${clips.length}` : `All ${clips.length}`} clips saved to ${folderLabel(project)}` }); emit();
      toast(`${clips.length - failed.length} clip${clips.length - failed.length === 1 ? "" : "s"} saved ${window.native?.web ? 'to your downloads' : window.native?.mobile ? 'to your gallery and Files › clipd' : `to “${folder[0]}”`}`, 'ok', 4500);
      if (!auto) window.native?.openClips(folder);
      return true;
    } catch (e) {
      Object.assign(job, { done: true, ok: false, text: `Export stopped: ${e.message}` }); emit();
      toast(`Export failed: ${e.message}`, 'error', 6000);
      return false;
    }
  })();
  return job.promise;
}

export async function openExport(project, clip) {
  if (uniqueTitles(project.clips)) await saveProject(project);
  const an = await loadAnalysis(project.id);
  const url = await blobURL(project.mediaKey);
  const edit = structuredClone(clip.edit);
  const track = edit.music && state.music.find((t) => t.id === edit.music.trackId);
  let aspect = edit.aspect, quality = 'high', includeMusic = !!track;
  const seg = (opts, cur, on) => h('div', { class: 'seg' }, opts.map(([v, l]) => h('button', { class: v === cur ? 'on' : '', onclick: (e) => { e.currentTarget.parentNode.querySelectorAll('button').forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); on(v); } }, l)));
  const bar = h('div', { class: 'progress' }, h('i'));
  const label = h('div', { class: 'muted small' }, 'Rendering happens in real time on this device — keep this window open.');
  const body = h('div', { class: 'stack' },
    h('div', { class: 'field' }, h('label', {}, 'Format'), seg(Object.keys(ASPECTS).map((a) => [a, a]), aspect, (v) => (aspect = v))),
    h('div', { class: 'field' }, h('label', {}, 'Quality'), seg([['high', '1080p · High'], ['standard', '1080p · Smaller file']], quality, (v) => (quality = v))),
    h('div', { class: 'field' }, h('label', {}, 'Background music'),
      track ? h('label', { class: 'switch-row' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => (includeMusic = e.target.checked) }), h('span', { class: 'switch' }), `Include “${track.name}” (your library)`)
        : h('div', { class: 'muted small' }, edit.platformSound ? `Platform sound: “${edit.platformSound.name}” — add it inside the app after upload (not embedded, licensing).` : 'No background music in this edit.')),
    h('div', { class: 'note' }, icon('info', 16), h('span', {}, 'Output is MP4 when your system supports it, otherwise WebM. Imported sound, sound effects and background music are mixed from separate tracks; levels are in Effects › Sound.')),
    bar, label);
  let busy = false;
  const m = modal(`Export “${clip.title.replace(/^["“”'‘’]+|["“”'‘’]+$/g, '').trim()}”`, body, [
    { label: 'Cancel' },
    {
      label: 'Export', primary: true, onClick: async () => {
        if (busy) return false; busy = true;
        edit.aspect = aspect; bar.classList.add('run');
        try {
          const musicURL = includeMusic && track ? await blobURL(track.blobKey) : null;
          const { blob, ext } = await exportEdit({ url, D: an?.D, edit, musicURL, includeMusic, quality, onP: (p) => { bar.firstChild.style.width = `${Math.round(p * 100)}%`; label.textContent = `Rendering ${Math.round(p * 100)}%`; } });
          const name = `${fileSafe(seoTitle(clip))} ${aspect.replace(':', 'x')}.${ext}`;
          label.textContent = 'Choose where to save the clip…';
          const saved = await saveFile(name, blob);
          label.textContent = saved ? 'Saved' : 'Not saved — press Export to render and save again';
          if (saved) { toast('Export complete', 'ok'); clip.exportedAt = Date.now(); await saveProject(project); }
          return true;
        } catch (e) { toast(`Export failed: ${e.message}`, 'error', 5000); busy = false; bar.classList.remove('run'); return false; }
      },
    },
  ]);
  return m;
}
