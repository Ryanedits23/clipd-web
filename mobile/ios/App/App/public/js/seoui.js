// "Title & hashtags" picker: choose the title and exactly the 3 hashtags you want for a clip.
import { h, icon, modal, toast } from './ui.js';
import { saveProject } from './store.js';
import { seoText } from './seo.js';

const MAX = 3;
const norm = (t) => '#' + String(t || '').toLowerCase().replace(/^#+/, '').replace(/[^a-z0-9_]+/g, '');

export function openSeo(project, clip, onDone) {
  const seo = clip.seo || { title: clip.title, alts: [], tags: [], picked: [] };
  let picked = [...(seo.picked || [])].slice(0, MAX);
  const tags = [...(seo.tags || [])];

  const titleIn = h('input', { class: 'seo-title', value: seo.title || clip.title, maxlength: 100, 'aria-label': 'Clip title', oninput: () => count() });
  const counter = h('span', { class: 'mono small' });
  const count = () => { const n = titleIn.value.trim().length; counter.textContent = `${n} characters`; counter.className = `mono small ${n >= 35 && n <= 60 ? 'ok' : 'muted'}`; };
  count();
  const alts = (seo.alts || []).length ? h('div', { class: 'seo-alts' }, seo.alts.map((a) => h('button', { class: 'seo-alt', onclick: () => { const cur = titleIn.value; titleIn.value = a; count(); seo.alts = seo.alts.map((x) => (x === a ? cur : x)); drawAlts(); } }, a))) : null;
  const drawAlts = () => alts?.replaceChildren(...seo.alts.map((a) => h('button', { class: 'seo-alt', onclick: () => { const cur = titleIn.value; titleIn.value = a; count(); seo.alts = seo.alts.map((x) => (x === a ? cur : x)); drawAlts(); } }, a)));

  const pickedRow = h('div', { class: 'seo-picked' });
  const chips = h('div', { class: 'seo-chips' });
  const pickLbl = h('span', { class: 'muted small' });
  const draw = () => {
    pickedRow.replaceChildren(...Array.from({ length: MAX }, (_, i) => picked[i]
      ? h('button', { class: 'seo-slot on', title: 'Remove', onclick: () => { picked.splice(i, 1); draw(); } }, picked[i], icon('x', 12))
      : h('span', { class: 'seo-slot' }, `Hashtag ${i + 1}`)));
    chips.replaceChildren(...tags.map((t) => h('button', { class: `chip ${picked.includes(t.tag) ? 'on' : ''}`, title: t.why || '', onclick: () => toggle(t.tag) }, t.tag)));
    pickLbl.textContent = `${picked.length} of ${MAX} chosen`;
  };
  const toggle = (tag) => {
    if (picked.includes(tag)) picked = picked.filter((x) => x !== tag);
    else if (picked.length >= MAX) return toast(`You can choose ${MAX} hashtags — remove one first`, 'info');
    else picked.push(tag);
    draw();
  };
  const custom = h('input', { placeholder: 'Add your own, e.g. #porsche', 'aria-label': 'Add your own hashtag', onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } } });
  const addCustom = () => {
    const t = norm(custom.value); if (t.length < 2) return;
    if (!tags.some((x) => x.tag === t)) tags.unshift({ tag: t, why: 'added by you' });
    custom.value = '';
    if (!picked.includes(t)) { if (picked.length >= MAX) { toast(`Added to suggestions — remove a hashtag to use it`, 'info'); } else picked.push(t); }
    draw();
  };
  const descIn = h('textarea', { rows: 2, class: 'seo-desc', 'aria-label': 'Description' }, seo.description || '');
  draw();

  const commit = () => {
    const t = titleIn.value.trim() || clip.title;
    clip.seo = { ...seo, tags, picked: [...picked], title: t, custom: t !== seo.title || seo.custom, description: descIn.value.trim() };
  };
  const body = h('div', { class: 'stack seo' },
    h('div', { class: 'field' }, h('div', { class: 'row between' }, h('label', {}, 'Title'), counter), titleIn,
      alts ? h('div', { class: 'muted small' }, 'Other options — click to swap') : null, alts),
    h('div', { class: 'field' }, h('div', { class: 'row between' }, h('label', {}, 'Your 3 hashtags'), pickLbl), pickedRow,
      h('div', { class: 'muted small' }, 'Suggestions, most relevant first — hover one to see why it was suggested'), chips,
      h('div', { class: 'row gap-s' }, custom, h('button', { class: 'btn ghost sm', onclick: addCustom }, icon('plus', 14), 'Add'))),
    h('div', { class: 'field' }, h('label', {}, 'Description'), descIn),
    h('div', { class: 'note' }, icon('info', 16), h('span', {}, `${seo.source === 'claude' ? 'Written by Claude from what’s said in the clip.' : 'Built on this device from what’s said in the clip and the video title.'} Hashtags are picked for relevance — clipd has no trending data, so none are claimed to be trending.`)));

  const m = modal('Title & hashtags', body, [
    { label: 'Copy', onClick: async () => { commit(); await navigator.clipboard.writeText(seoText(clip)).then(() => toast('Title, description and hashtags copied', 'ok')).catch(() => toast('Couldn’t copy', 'error')); return false; } },
    { label: 'Use hashtags on all clips', onClick: async () => {
      commit();
      for (const c of project.clips) { if (!c.seo) continue; for (const t of picked) if (!c.seo.tags.some((x) => x.tag === t)) c.seo.tags.unshift({ tag: t, why: 'your choice' }); c.seo.picked = [...picked]; }
      await saveProject(project); toast(`${picked.join(' ')} set on all ${project.clips.length} clips`, 'ok'); onDone?.(true); } },
    { label: 'Save', primary: true, onClick: async () => { commit(); await saveProject(project); toast('Title & hashtags saved', 'ok'); onDone?.(); } },
  ]);
  m.el.querySelector('.modal')?.classList.add('wide');
  setTimeout(() => titleIn.focus(), 50);
  return m;
}
