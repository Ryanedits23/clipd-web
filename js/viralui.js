// What the viral clip finder said: a report card for the video and a plan for each clip.
import { h, icon, toast, fmtTime } from './ui.js';

const ACTION = { save: 'Saves', share: 'Shares', comment: 'Comments', rewatch: 'Rewatches' };
const SCORE_LABEL = [['hook', 'Hook'], ['trigger', 'Trigger'], ['debate_share', 'Debate / share'], ['visual', 'Visual payoff'], ['self_contained', 'Self-contained'], ['faces_relatable', 'Faces / relatable'], ['trend', 'Trend fit']];
const copy = async (text, what) => { try { await navigator.clipboard.writeText(text); toast(`${what} copied`, 'ok'); } catch { toast('Copy failed — select the text and copy it', 'error'); } };

// Video-level verdict from the finder: type, clippability, warnings (always shown when there are any)
export function aiReportCard(p) {
  const r = p.aiReport;
  if (!r?.ok) return null;
  const warn = r.warnings || [];
  return h('div', { class: 'vr-card rise', style: { '--d': '40ms' } },
    h('div', { class: 'vr-head' }, icon('sparkle', 15), h('b', {}, 'Viral clip finder'),
      h('span', { class: 'vr-pill' }, (r.videoType || 'OTHER').toLowerCase()),
      r.clippability ? h('span', { class: `vr-pill c-${r.clippability}` }, `${r.clippability[0].toUpperCase()}${r.clippability.slice(1)} clippability`) : null,
      h('span', { class: 'muted small' }, `${p.clips.filter((c) => c.llm?.viral && !c.hookOf).length} clip${p.clips.filter((c) => c.llm?.viral && !c.hookOf).length === 1 ? '' : 's'} at 45+/70`)),
    warn.length ? h('ul', { class: 'vr-warn' }, warn.map((w) => h('li', {}, w))) : null);
}

export const viralEmpty = (p) => p.aiReport?.ok && !p.clips.length
  ? h('div', { class: 'empty' }, icon('smile', 28), h('h3', {}, 'No moment scored 45/70'),
    h('p', { class: 'muted' }, 'The finder doesn’t pad with weak clips. A video with clear hot takes, reveals, stories or reactions will do better.'))
  : null;

// Per-clip plan, shown in the editor's “Why this clip” panel
export function viralPlan(clip, { onTitle } = {}) {
  const v = clip.llm?.viral;
  if (!v) return null;
  const sc = v.scores;
  return h('div', { class: 'vr-plan' },
    h('div', { class: 'vr-total' }, h('b', {}, `${sc.total}`), h('span', { class: 'muted' }, '/70'),
      v.trigger ? h('span', { class: 'vr-pill' }, v.trigger.toLowerCase()) : null,
      v.action ? h('span', { class: 'vr-pill acc' }, `Built for ${ACTION[v.action] || v.action}`) : null),
    h('div', { class: 'vr-bars' }, SCORE_LABEL.map(([k, l]) => h('div', { class: 'vr-bar' }, h('span', {}, l), h('i', {}, h('u', { style: { transform: `scaleX(${(sc[k] || 0) / 10})` } })), h('em', {}, sc[k] ?? 0)))),
    v.storyLine ? h('p', { class: 'vr-story' }, v.storyLine) : null,
    v.titles?.length ? h('div', { class: 'vr-sec' }, h('div', { class: 'vr-lbl' }, 'Title bar'),
      h('div', { class: 'vr-titles' }, v.titles.map((t) => h('button', { class: 'chip', title: 'Use this title bar', onclick: () => onTitle?.(t) }, t)))) : null,
    v.nameTags?.length ? h('div', { class: 'vr-sec' }, h('div', { class: 'vr-lbl' }, 'Name tags'),
      h('div', { class: 'muted small' }, v.nameTags.map((n) => `${n.name}${isFinite(n.at) ? ` (${fmtTime(n.at)})` : ''}`).join(' · '))) : null,
    v.coldOpen ? h('div', { class: 'vr-sec' }, h('div', { class: 'vr-lbl' }, 'Cold open'), h('div', { class: 'muted small' }, `${fmtTime(v.coldOpen.start)} – ${fmtTime(v.coldOpen.end)} plays first`)) : null,
    v.broll?.length ? h('div', { class: 'vr-sec' }, h('div', { class: 'vr-lbl' }, 'B-roll ideas'),
      h('ul', { class: 'vr-list' }, v.broll.map((b) => h('li', {}, `${isFinite(b.src) ? `${fmtTime(b.src)} → ` : ''}${b.note}`)))) : null,
    v.postCaption ? h('div', { class: 'vr-sec' }, h('div', { class: 'vr-lbl' }, 'Post caption'),
      h('div', { class: 'vr-cap' }, h('span', {}, v.postCaption), h('button', { class: 'link-btn', onclick: () => copy(v.postCaption, 'Caption') }, 'Copy'))) : null,
    h('div', { class: 'vr-sec' }, h('div', { class: 'vr-lbl' }, 'Rules check'),
      h('div', { class: 'vr-checks' }, [['Length', v.rules.lengthOk], ['Fair context', v.rules.fair], ['Campaign rules', v.rules.campaignOk]].map(([l, ok]) => h('span', { class: ok ? 'ok' : 'bad' }, `${ok ? '✓' : '✕'} ${l}`))),
      v.rules.notes ? h('div', { class: 'muted small' }, v.rules.notes) : null));
}
