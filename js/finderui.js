// Viral Clip Finder results: one "Post this first" pick, then every other distinct moment.
// Ranges are editable; "Open in Manual Editor" loads the source range only (no hook, crop, effects or captions).
import { h, icon, fmtTime, toast } from './ui.js';
import { saveProject, blobURL } from './store.js';
import { blankEdit } from './autoedit.js';
import { loadAnalysis } from './pipeline.js';

const parseT = (s) => { const p = String(s).trim().split(':').map(Number); if (p.some((x) => !Number.isFinite(x))) return NaN; return p.reduce((a, x) => a * 60 + x, 0); };
const t1 = (t) => fmtTime(t, true).replace(/(\.\d)\d$/, '$1');

export function finderView(p, { go }) {
  const f = p.finder || {}, a = f.analysed || {};
  const clips = p.clips.filter((c) => c.finder).sort((x, y) => x.finder.rank - y.finder.rank);
  const yt = p.source?.ytId;
  const jump = (t) => {
    if (yt && window.native?.yt?.watch) return window.native.yt.watch(yt, false, t);
    if (yt) return open(`https://www.youtube.com/watch?v=${yt}&t=${Math.floor(t)}s`);
    if (p.mediaKey) previewAt(p, t);
  };
  const ts = (t, label) => h('button', { class: 'fd-ts mono', title: yt ? 'Open on YouTube at this moment' : 'Preview this moment', onclick: () => jump(t) }, label ? `${label} ${t1(t)}` : t1(t));

  const what = [
    `${fmtTime(a.duration || p.duration || 0)} scanned in ${f.chunks || 0} overlapping ${a.chunk || 90} s chunks`,
    a.transcript ? `transcript: ${a.transcriptSource === 'file' ? 'your captions file' : a.transcriptSource === 'local' ? 'on-device speech-to-text' : a.transcriptSource === 'api' ? 'speech-to-text' : a.transcriptSource || 'yes'}` : 'no transcript',
    a.audio ? 'audio analysed' : 'no audio',
    a.visual ? 'picture analysed (motion, faces, cuts)' : 'picture not analysed',
  ];
  const head = h('div', { class: 'fd-head rise' },
    h('div', {}, h('div', { class: 'eyebrow' }, h('span', { class: 'dot' }), 'Viral Clip Finder'), h('h1', {}, p.title),
      h('div', { class: 'muted small fd-what' }, 'Analysed: ', what.join(' · ')),
      a.transcriptOnly ? h('div', { class: 'fd-flag' }, icon('info', 14), 'Transcript-only: the picture and sound were not checked, so visual jokes can’t be found and every result needs the original video before it can be edited or exported.') : null),
    h('div', { class: 'row gap-s' }, h('button', { class: 'btn ghost sm', onclick: () => go('editor', { id: p.id, clip: blankClip(p).id }) }, icon('edit', 15), 'Start blank')));
  const label = h('div', { class: 'disclaimer muted small rise' }, icon('info', 14), f.scoreLabel || 'Editorial ranking, not a view prediction.');

  if (!clips.length) {
    return h('div', { class: 'fd' }, head, h('div', { class: 'empty rise' }, icon('search', 28), h('h3', {}, 'Nothing worth clipping found'), h('p', { class: 'muted' }, f.note || 'No moment had a clear setup and payoff.'),
      p.mediaKey ? null : h('p', { class: 'muted small' }, 'Add the original video file on the project page to analyse the picture and sound too.')));
  }

  const card = (c, top) => {
    const d = c.finder;
    const startI = h('input', { class: 'fd-time mono', value: t1(c.start), 'aria-label': 'Start' });
    const endI = h('input', { class: 'fd-time mono', value: t1(c.end), 'aria-label': 'End' });
    const len = h('span', { class: 'muted small' }, `${Math.round(c.end - c.start)} s`);
    const commit = async () => {
      const s = parseT(startI.value), e = parseT(endI.value), max = p.duration || Infinity;
      if (!(s >= 0 && e > s + 1 && e <= max + 0.01)) { toast('Use m:ss, with the end after the start', 'error'); startI.value = t1(c.start); endI.value = t1(c.end); return; }
      c.start = s; c.end = e; len.textContent = `${Math.round(e - s)} s`;
      const an = await loadAnalysis(p.id);
      c.edit = blankEdit({ clip: c, project: p, tr: an?.tr, D: an?.D, aspect: '9:16' });
      await saveProject(p); toast('Range updated', 'ok');
    };
    startI.addEventListener('change', commit); endI.addEventListener('change', commit);
    const canEdit = !!p.mediaKey;
    const thumb = h('div', { class: 'fd-thumb' }, c.thumb ? h('img', { src: c.thumb, alt: '' }) : h('div', { class: 'thumb-ph' }, icon('film', 22)),
      h('span', { class: 'fd-rank' }, `#${d.rank}`), h('span', { class: 'fd-score', title: f.scoreLabel }, `${d.score}`, h('small', {}, 'editorial')));
    return h('article', { class: `fd-card ${top ? 'top' : ''} rise` },
      top ? h('div', { class: 'fd-top-l' }, icon('sparkle', 14), 'Post this first') : null,
      h('div', { class: 'fd-grid' }, thumb,
        h('div', { class: 'fd-main' },
          h('div', { class: 'fd-range' }, startI, h('span', { class: 'muted' }, '→'), endI, len, h('span', { class: 'fd-kind' }, { visual: 'Visual payoff', reply: 'Blunt reply', spoken: 'Spoken payoff' }[d.kind] || d.kind), d.transcriptOnly ? h('span', { class: 'fd-kind warn' }, 'Transcript-only') : null),
          top && d.topReason ? h('p', { class: 'fd-why-top' }, d.topReason) : null,
          h('div', { class: 'fd-hooks' },
            h('div', {}, h('span', { class: 'fd-lbl' }, 'First-second hook'), h('b', {}, d.hook.text), h('span', { class: 'fd-src' }, 'editor-written')),
            h('div', {}, h('span', { class: 'fd-lbl' }, 'Alternate'), h('span', {}, d.altHook.text), h('span', { class: 'fd-src' }, 'editor-written'))),
          h('div', { class: 'fd-facts' },
            h('div', {}, h('span', { class: 'fd-lbl' }, 'Opening'), d.opening.kind === 'line' ? h('span', {}, `“${d.opening.text}”`, h('span', { class: 'fd-src' }, `dialogue · ${d.opening.source}`)) : h('span', {}, 'Opening frame (left)', h('span', { class: 'fd-src' }, 'no line in the first 2.5 s'))),
            d.payoffLine ? h('div', {}, h('span', { class: 'fd-lbl' }, 'Payoff line'), h('span', {}, `“${d.payoffLine.text}”`, h('span', { class: 'fd-src' }, `dialogue · ${d.payoffLine.source}`))) : null,
            h('div', { class: 'row gap-s wrap' }, ts(d.payoff, 'Payoff'), ts(d.reaction, 'Reaction'), ts(c.start, 'Start'))),
          h('p', { class: 'muted small' }, `Why: ${d.why}.`),
          d.playbook?.length ? h('div', { class: 'fd-pb small' }, icon('check', 13), d.playbook.join(' · ')) : null,
          d.risks.length ? h('details', { class: 'fd-risk' }, h('summary', {}, `Why it might flop (${d.risks.length})`), h('ul', {}, d.risks.map((r) => h('li', {}, r)))) : h('div', { class: 'muted small' }, 'No obvious flop risks found.'),
          h('div', { class: 'row gap-s' },
            h('button', { class: 'btn primary sm', disabled: !canEdit, title: canEdit ? 'Loads this source range only — hook, crop, effects and captions are up to you' : 'Add the original video file first', onclick: () => go('editor', { id: p.id, clip: c.id }) }, icon('edit', 15), 'Open in Manual Editor'),
            canEdit ? null : h('span', { class: 'muted small' }, 'Needs the original video to edit and export.')))));
  };
  return h('div', { class: 'fd' }, head, label, card(clips[0], true), clips.length > 1 ? h('h3', { class: 'fd-sub' }, `${clips.length - 1} other distinct moment${clips.length > 2 ? 's' : ''}`) : null, ...clips.slice(1).map((c) => card(c, false)));
}

// "Start blank": a manual clip on the first 20 s of the source, nothing applied
export function blankClip(p) {
  const c = { id: Math.random().toString(36).slice(2, 10), title: 'Blank edit', category: 'Made by you', type: 'manual', manual: true, start: 0, end: Math.min(p.duration || 20, 20), peak: 0, scores: { total: 0 }, reasons: [], createdAt: Date.now() };
  c.edit = blankEdit({ clip: c, project: p, tr: null, D: null, aspect: '9:16' });
  c.versions = [{ id: c.id + 'v', label: 'Blank', at: Date.now(), edit: structuredClone(c.edit) }];
  p.clips.push(c); saveProject(p);
  return c;
}

async function previewAt(p, t) {
  const url = await blobURL(p.mediaKey);
  const v = h('video', { src: url, controls: true, autoplay: true, class: 'fd-prev' });
  v.addEventListener('loadedmetadata', () => { v.currentTime = Math.max(0, t - 2); }, { once: true });
  const { modal } = await import('./ui.js');
  modal(`Preview at ${t1(t)}`, v, [], { onClose: () => { v.pause(); v.removeAttribute('src'); v.load(); } });
}
