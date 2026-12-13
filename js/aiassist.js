// AI Assist for the Manual Editor. Each tool returns suggestions; nothing changes until the user applies one.
// A suggestion is { id, tool, title, detail, apply(edit) } where apply mutates only the edit it is given,
// so previewing works on a copy and applying one suggestion never applies another.
// Pure module: timeline helpers are passed in by the editor (ctx.lib), so it can be tested without a window.

let n = 0;
const sid = (tool) => `${tool}-${Date.now().toString(36)}-${(n++).toString(36)}`;
const fmt = (t) => { t = Math.max(0, t); const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`; };
const range = (e) => ({ a: Math.min(...e.segments.map((s) => s.src0)), b: Math.max(...e.segments.map((s) => s.src1)) });
const short = (s, k = 7) => { const w = String(s || '').replace(/["“”]/g, '').split(/\s+/).filter(Boolean); return w.length <= k ? w.join(' ') : w.slice(0, k).join(' ') + '…'; };

export const TOOLS = [
  { id: 'hooks', label: 'Hooks', hint: 'On-screen text for the first second' },
  { id: 'captions', label: 'Captions', hint: 'Time-synced from the transcript' },
  { id: 'reframe', label: 'Reframe', hint: 'Keep the speaker’s head in frame' },
  { id: 'pacing', label: 'Pacing', hint: 'Dead space, where to open and end' },
  { id: 'sound', label: 'Sound', hint: 'Effect, music drop or silence' },
];

export function suggest(tool, ctx) {
  const f = { hooks, captions, reframe, pacing, sound }[tool];
  return f ? f(ctx) : { items: [], notes: [] };
}

/* ---------- hooks: editor-written text, never presented as dialogue ---------- */
function hooks({ clip, edit, an }) {
  const items = [], notes = [];
  const add = (text, why) => text && items.push({ id: sid('hooks'), tool: 'hooks', title: /^[“"]/.test(text) ? text : `“${text}”`, detail: `${why} · editor-written text, not dialogue`, text,
    apply: (e) => { e.overlays = e.overlays.filter((o) => !(o.type === 'hook' && o.assist)); e.overlays.push({ id: sid('ov'), type: 'hook', kind: 'title', text, t0: 0, t1: 2.5, assist: true }); } });
  const fd = clip.finder;
  if (fd) { add(fd.hook?.text, 'Finder’s first-second hook'); add(fd.altHook?.text, 'Alternate hook'); }
  // a line actually said in the clip can be quoted, and is labelled as a quote
  const { a, b } = range(edit);
  const line = (an.tr?.segments || []).filter((s) => s.t0 >= a && s.t1 <= b && s.text.split(/\s+/).length <= 9).sort((x, y) => Math.abs((fd?.payoff ?? b) - x.t0) - Math.abs((fd?.payoff ?? b) - y.t0))[0];
  if (line) items.push({ id: sid('hooks'), tool: 'hooks', title: `“${short(line.text, 8)}”`, detail: `Quote of the line said at ${fmt(line.t0)} (from the transcript) · shown as on-screen text`, text: short(line.text, 8),
    apply: (e) => { e.overlays = e.overlays.filter((o) => !(o.type === 'hook' && o.assist)); e.overlays.push({ id: sid('ov'), type: 'hook', kind: 'title', text: `“${short(line.text, 8)}”`, t0: 0, t1: 2.5, assist: true }); } });
  if (!items.length) notes.push('No hook ideas: this clip has no finder result or transcript line to work from. Type your own with Text in the Media tab.');
  return { items, notes };
}

/* ---------- captions: only words in the transcript; unclear words flagged, never invented ---------- */
function captions({ edit, an, lib }) {
  const items = [], notes = [];
  if (!an.tr?.words?.length) return { items, notes: ['No transcript for this source. Import your own SRT/VTT in the Captions tab, or add captions by hand.'] };
  const style = { ...lib.CAPTION_PRESETS.outlineBold };
  const built = lib.captionItems(an.tr, edit, style, an.D);
  if (!built.length) return { items, notes: ['The transcript has no words inside this clip’s range.'] };
  const unclear = built.filter((it) => it.words.some((w) => w.p != null && w.p < 0.5)).length;
  items.push({ id: sid('captions'), tool: 'captions', title: `${built.length} caption lines · bold, black outline`, detail: `From the ${an.tr.source === 'file' ? 'imported captions file' : 'transcript'}; every line stays editable and retimable.${unclear ? ` ${unclear} line${unclear > 1 ? 's have' : ' has'} low-confidence words, marked (?) for you to check.` : ''}`,
    apply: (e) => {
      const its = lib.captionItems(an.tr, e, style, an.D).map((it) => (it.words.some((w) => w.p != null && w.p < 0.5) ? { ...it, unclear: true } : it));
      e.captions = { ...e.captions, enabled: true, preset: 'outlineBold', style: { ...style }, items: its };
    } });
  return { items, notes };
}

/* ---------- reframe: full head of the active speaker; wide/split for quick exchanges ---------- */
export function headCut(V, a, b) {
  // a face whose top edge (centre − ~0.75 × size) is above the frame: the source itself cuts off the head
  const xs = (V?.samples || []).filter((s) => s.t >= a && s.t <= b && s.faces?.length);
  if (!xs.length) return null;
  const cut = xs.filter((s) => s.faces.some((f) => f.y - f.s * 0.75 < 0));
  return cut.length / xs.length > 0.4 ? { share: cut.length / xs.length } : null;
}
function turns(tr, a, b) {
  const ws = (tr?.words || []).filter((w) => w.t0 >= a && w.t1 <= b && w.sp != null);
  let k = 0; for (let i = 1; i < ws.length; i++) if (ws[i].sp !== ws[i - 1].sp) k++;
  return k / Math.max(1, b - a);
}
function reframe({ clip, edit, an, project, lib }) {
  const items = [], notes = [];
  const { a, b } = range(edit);
  const cut = headCut(an.V, a, b);
  if (cut) notes.push(`The source already cuts off the top of a head in ${Math.round(cut.share * 100)}% of sampled frames here. No crop can fix that, so try another range (use the Finder’s other picks or move the start).`);
  const track = lib.framingFor({ ...clip, start: a, end: b }, an.V, project.width, project.height, edit.aspect);
  if (track.length) {
    // keep headroom: centre a little below the face so the whole head fits
    items.push({ id: sid('reframe'), tool: 'reframe', title: 'Follow the active speaker', detail: `${clip.camera?.length ? 'Face tracking' : 'Faces and motion'} keep whoever is talking in frame, centred slightly below the face so the full head fits.`,
      apply: (e) => { e.reframe = { ...e.reframe, mode: 'auto', layout: 'single', track: track.map((p) => ({ ...p })), faceY: 0.45 }; delete e.reframe.splitUntil; } });
  }
  const people = (clip.people || []).slice(0, 2).sort((x, y) => x.x - y.x);
  const rate = turns(an.tr, a, b);
  if (people.length === 2 && edit.aspect === '9:16') {
    items.push({ id: sid('reframe'), tool: 'reframe', title: 'Split screen (both people)', detail: rate > 0.25 ? `Quick back-and-forth (${(rate * 60).toFixed(0)} speaker changes a minute): both faces stay visible instead of cutting every line.` : 'Both people stacked, top and bottom.',
      apply: (e) => { e.reframe = { ...e.reframe, layout: 'split', splitA: people[0].x, splitB: people[1].x, splitY: (people[0].y + people[1].y) / 2 }; delete e.reframe.splitUntil; } });
  }
  if (rate > 0.25 || !track.length) {
    items.push({ id: sid('reframe'), tool: 'reframe', title: 'Wide (whole frame, blurred fill)', detail: rate > 0.25 ? 'Quick exchanges: keep everyone in shot.' : 'No face found to follow: show the full picture.',
      apply: (e) => { e.reframe = { ...e.reframe, layout: 'fit', fitY: 0.5 }; delete e.reframe.splitUntil; } });
  }
  if (!items.length && !notes.length) notes.push('The framing already fits: the source is no wider than 9:16.');
  return { items, notes };
}

/* ---------- pacing: dead space (each gap its own suggestion), opening and ending ---------- */
function pacing({ clip, edit, an }) {
  const items = [], notes = [];
  const sil = an.D?.silences || [];
  for (const [s0, s1] of sil) {
    const seg = edit.segments.find((s) => !s.freeze && s0 >= s.src0 + 0.3 && s1 <= s.src1 - 0.3);
    if (!seg || s1 - s0 < 0.9) continue;
    // keep 0.2 s either side so words aren't clipped; leave pauses before a payoff (they're part of the joke)
    const pay = clip.finder?.payoff;
    if (pay != null && s1 >= pay - 0.4 && s1 <= pay + 0.6) { notes.push(`Kept the ${(s1 - s0).toFixed(1)} s pause before the payoff at ${fmt(pay)}: it is part of the timing.`); continue; }
    const a = s0 + 0.2, b = s1 - 0.2;
    items.push({ id: sid('pacing'), tool: 'pacing', title: `Cut ${(b - a).toFixed(1)} s of dead air at ${fmt(a)}`, detail: 'Silence with no reaction. Keeps 0.2 s either side so no word is clipped.', at: a,
      apply: (e) => { const i = e.segments.findIndex((s) => !s.freeze && a > s.src0 && b < s.src1); if (i < 0) return; const s = e.segments[i]; e.segments.splice(i, 1, { ...s, src1: a }, { ...s, id: sid('seg'), src0: b }); } });
  }
  const fd = clip.finder, { a, b } = range(edit);
  if (fd) {
    const open = fd.opening?.kind === 'line' ? fd.opening.t : fd.start;
    if (Math.abs(open - a) > 0.3) items.push({ id: sid('pacing'), tool: 'pacing', title: `Open at ${fmt(open)}`, detail: fd.opening?.kind === 'line' ? `Starts on the line “${short(fd.opening.text, 8)}”` : 'Starts on the finder’s opening frame', apply: (e) => { e.segments[0].src0 = Math.min(open, e.segments[0].src1 - 0.5); } });
    const end = Math.max(fd.reaction, fd.payoff) + 1.2;
    if (Math.abs(end - b) > 0.4) items.push({ id: sid('pacing'), tool: 'pacing', title: `End at ${fmt(end)}`, detail: `1.2 s after the reaction at ${fmt(fd.reaction)}, so it ends on the laugh, not after it.`, apply: (e) => { const l = e.segments.at(-1); l.src1 = Math.max(l.src0 + 0.5, end); } });
  }
  if (!items.length) notes.push(sil.length ? 'No dead space worth cutting in this range.' : 'No audio analysis for this source, so pauses can’t be measured.');
  return { items, notes };
}

/* ---------- sound: built-in effects, the user's own tracks, or silence; dialogue kept clear ---------- */
function sound({ clip, edit, music = [], lib }) {
  const items = [], notes = [];
  const fd = clip.finder;
  const payTl = fd ? lib.srcToTl(edit, fd.payoff) : null;
  if (payTl != null) {
    items.push({ id: sid('sound'), tool: 'sound', title: `Silence before the payoff (${fmt(payTl)})`, detail: 'Drops any music for 0.6 s before the payoff so the line lands. Dialogue untouched.',
      apply: (e) => { e.musicGaps = [...(e.musicGaps || []).filter((g) => !g.assist), { t0: Math.max(0, payTl - 0.6), t1: payTl + 0.2, assist: true }]; } });
    items.push({ id: sid('sound'), tool: 'sound', title: `Record scratch at the payoff`, detail: 'Built-in Clipd effect, quiet (35%) so dialogue stays clear.',
      apply: (e) => { e.sfx = e.sfx.filter((s) => !s.assist); e.sfx.push({ id: sid('sfx'), key: 'sfx:scratch', name: 'Record scratch', t: Math.max(0, payTl - 0.05), dur: 0.42, volume: 0.35, assist: true }); } });
  }
  const own = music.filter((t) => t.kind !== 'sfx');
  if (own.length && payTl != null) {
    const t = own[0];
    items.push({ id: sid('sound'), tool: 'sound', title: `Music drop on “${t.name}” at the payoff`, detail: 'Your own library track, starting at the payoff and ducked under speech (dialogue stays clear).',
      apply: (e) => { e.music = { trackId: t.id, name: t.name, start: payTl, offset: 0, volume: 0.35, duck: 0.85, why: 'Drop at the payoff (AI Assist)' }; } });
  } else if (payTl != null) notes.push('Add your own track (Music tab) to get a music-drop suggestion. Clipd never generates music.');
  if (!items.length) notes.push('No payoff marked for this clip, so there is no sound cue to suggest.');
  return { items, notes };
}
