// Natural-language editing assistant. Deterministic intents first; optional Claude fallback.
import { STYLES, segmentsFor, srcToTl, timelineDur, captionItems, CAPTION_PRESETS, musicFor, segDur } from './autoedit.js';
import { rankTracks } from './music.js';
import { FR, detectMoments } from './analysis.js';
import { netFetch } from './store.js';
import { uid, clamp, fmtTime } from './ui.js';

const ORDER = ['minimal', 'natural', 'viral', 'energy', 'meme'];
const num = (s) => { const m = s.match(/(\d+(\.\d+)?)/); return m ? +m[1] : null; };
const WORDN = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

function laughPeak(clip, D) {
  let best = clip.peak, bv = -1;
  for (let f = Math.floor(clip.start * FR); f < clip.end * FR; f++) if (D.laugh[f] > bv) { bv = D.laugh[f]; best = f / FR; }
  return { t: best, v: bv };
}

function restyle(edit, clip, an, style, { keepContext = false } = {}) {
  const segs = segmentsFor({ ...clip, start: edit.segments[0].src0, end: edit.segments[edit.segments.length - 1].src1 }, an.D, style);
  edit.segments = keepContext ? segs.map((s) => ({ ...s })) : segs;
  edit.style = style;
  const st = STYLES[style];
  edit.zooms = [];
  if (st.punch) { const t = srcToTl(edit, clip.peak); if (t != null) edit.zooms.push({ id: uid(), t: Math.max(0, t - 0.15), dur: style === 'meme' ? 1.2 : 2.2, zoom: st.punchZoom }); }
  edit.transition = style === 'minimal' ? 'cut' : 'fade';
}

function trimTo(edit, clip, target) {
  const cur = timelineDur(edit);
  if (cur <= target) {
    // extend using original video around the clip
    const need = target - cur, first = edit.segments[0], last = edit.segments[edit.segments.length - 1];
    const back = Math.min(first.src0, need * 0.4);
    first.src0 -= back; last.src1 += need - back;
    return;
  }
  let excess = cur - target;
  // trim from the start (keep ≥3s of buildup before the peak) then from the end (keep ≥1.5s aftermath)
  const first = edit.segments[0];
  const maxHead = Math.max(0, Math.min(first.src1 - 0.5, clip.peak - 3) - first.src0);
  const head = Math.min(excess * 0.6, maxHead);
  first.src0 += head; excess -= head / first.speed;
  while (excess > 0.05 && edit.segments.length) {
    const last = edit.segments[edit.segments.length - 1], d = segDur(last);
    const minEnd = Math.max(last.src0 + 0.4, clip.peak + 1.5);
    const can = last.freeze ? d : Math.max(0, (last.src1 - minEnd) / last.speed);
    if (can <= 0.05) break;
    const cut = Math.min(excess, can);
    if (last.freeze) edit.segments.pop(); else last.src1 -= cut * last.speed;
    excess -= cut;
  }
  if (excess > 0.05) edit.segments.forEach((s) => { if (!s.freeze) s.speed = +(s.speed * (timelineDur(edit) / target)).toFixed(2); });
}

export async function runCommand(text, ctx, allowLLM = true) {
  const { clip, an, project, settings } = ctx; const e = clip.edit; const q = text.toLowerCase();
  const done = [];
  const order = ORDER.indexOf(e.style);

  if (/funnier|more funny|meme/.test(q)) {
    const next = ORDER[Math.min(ORDER.length - 1, Math.max(order + 1, 2))];
    restyle(e, clip, an, next);
    const lp = laughPeak(clip, an.D); const t = srcToTl(e, lp.t);
    if (t != null && lp.v > 0.2 && !e.zooms.some((z) => Math.abs(z.t - t) < 1.5)) e.zooms.push({ id: uid(), t, dur: 1.4, zoom: 1.28 });
    e.captions.items.forEach((it) => it.words.forEach((w) => { if (w.s0 >= clip.peak - 1.2 && w.s0 <= clip.peak + 0.6) w.em = true; }));
    done.push(`Switched to ${STYLES[next].label} pacing, tightened pauses, punched in on the payoff and emphasised the punchline words.`);
  }
  if (/boring|tighter|dead air|faster pac|cut the (fluff|slow)/.test(q)) {
    const before = timelineDur(e);
    const next = ORDER[Math.max(order, 3)] === 'meme' ? 'energy' : ORDER[Math.max(order, 3)];
    restyle(e, clip, an, next === 'meme' ? 'energy' : next);
    // drop low-energy stretches longer than 1.5s away from the punchline
    const thr = an.D.thr + 2;
    e.segments = e.segments.flatMap((s) => {
      if (s.freeze || s.src1 - s.src0 < 3 || (clip.peak > s.src0 - 2 && clip.peak < s.src1 + 2)) return [s];
      let low = 0; for (let f = s.src0 * FR; f < s.src1 * FR; f++) if (an.A.rms[Math.floor(f)] < thr) low++;
      return low / ((s.src1 - s.src0) * FR) > 0.75 ? [] : [s];
    });
    if (!e.segments.length) restyle(e, clip, an, 'energy');
    done.push(`Removed ${(before - timelineDur(e)).toFixed(1)}s of slow or silent material.`);
  }
  if (/(better|different|another|new|change( the)?) (song|music|track)/.test(q)) {
    const ranked = rankTracks(clip);
    if (!ranked.length) done.push('Your library has no tracks yet — open the Music tab to upload tracks or browse online suggestions with a platform workflow.');
    else {
      const idx = ranked.findIndex((r) => r.track.id === e.music?.trackId);
      const pick = ranked[(idx + 1) % ranked.length];
      e.music = musicFor(pick.track, e, clip, pick.why);
      ctx.reloadMusic = true;
      done.push(`Now using “${pick.track.name}” — ${pick.why}.`);
    }
  }
  if (/(remove|no|without|drop) (the )?music|silence (works|is better)/.test(q)) { e.music = null; ctx.reloadMusic = true; done.push('Removed background music — the clip relies on the original audio.'); }
  if (/music.*(less distracting|quieter|lower|softer|too loud)/.test(q) && e.music) { e.music.volume = +(e.music.volume * 0.6).toFixed(2); e.music.duck = 0.18; done.push(`Music lowered to ${Math.round(e.music.volume * 100)}% and ducks harder under dialogue.`); }
  if (/music.*(louder|more|up)/.test(q) && e.music && !/less/.test(q)) { e.music.volume = clamp(e.music.volume * 1.4, 0, 1); done.push(`Music raised to ${Math.round(e.music.volume * 100)}%.`); }
  if (/ending.*(dramatic|epic|impact)|dramatic ending/.test(q)) {
    const d = timelineDur(e), last = e.segments[e.segments.length - 1];
    e.segments.push({ id: uid(), src0: last.src1 - 0.04, src1: last.src1, speed: 1, freeze: 0.9 });
    e.zooms.push({ id: uid(), t: Math.max(0, d - 2.4), dur: 3.3, zoom: 1.3 });
    if (e.music) e.music.fadeOut = 2;
    done.push('Added a slow push-in into the final moment and a 0.9s freeze-frame hold.');
  }
  if (/more (of the )?(original )?(conversation|context)|keep more|less cut/.test(q)) {
    restyle(e, clip, an, order <= 1 ? 'minimal' : 'natural');
    e.segments[0].src0 = Math.max(0, e.segments[0].src0 - 4);
    done.push('Restored more of the original conversation and added 4s of extra lead-in context.');
  }
  const secM = q.match(/(\d+)\s*(s\b|sec|second)/);
  if (secM && /(make|cut|trim|shorten|length|long)/.test(q)) {
    trimTo(e, clip, +secM[1]);
    done.push(`Clip is now ${timelineDur(e).toFixed(1)}s (target ${secM[1]}s), keeping the buildup and punchline.`);
  }
  if (/zoom.*(laugh)/.test(q)) {
    const lp = laughPeak(clip, an.D); const t = srcToTl(e, lp.t);
    if (t != null) { e.zooms.push({ id: uid(), t: Math.max(0, t - 0.1), dur: 1.8, zoom: 1.25 }); done.push(`Added a zoom at ${fmtTime(t, true)} where the laughter peaks.`); }
    else done.push('The laughter peak is in a removed section — extend the clip first.');
  } else if (/zoom in/.test(q)) { const t = ctx.player.t; e.zooms.push({ id: uid(), t, dur: 1.8, zoom: 1.22 }); done.push(`Added a zoom at the playhead (${fmtTime(t, true)}).`); }
  const moreM = q.match(/find (\w+)? ?more (funny )?(moments|clips)/);
  if (moreM) {
    const n = num(moreM[1] || '') || WORDN[moreM[1]] || 5;
    const found = detectMoments({ ...an, duration: project.duration, max: 40 })
      .filter((m) => !project.clips.some((c) => Math.max(0, Math.min(c.end, m.end) - Math.max(c.start, m.start)) > 3)).slice(0, n);
    ctx.addMoments = found;
    done.push(found.length ? `Found ${found.length} more moment${found.length > 1 ? 's' : ''} — added to the Clips list.` : 'No additional non-overlapping moments met the quality bar.');
  }
  if (/caption.*(cleaner|clean|simpler|minimal)/.test(q)) { e.captions.preset = 'names'; e.captions.style = { ...CAPTION_PRESETS.names }; done.push('Captions switched to the Name tags style.'); }
  if (/caption.*bigger|bigger caption/.test(q)) { e.captions.style.size = Math.round(e.captions.style.size * 1.15); done.push('Captions enlarged.'); }
  if (/caption.*smaller|smaller caption/.test(q)) { e.captions.style.size = Math.round(e.captions.style.size * 0.87); done.push('Captions reduced.'); }
  if (/word.by.word/.test(q) && an.tr) { e.captions.preset = 'stream'; e.captions.style = { ...CAPTION_PRESETS.stream }; e.captions.items = captionItems(an.tr, e, e.captions.style, an.D); done.push('Captions now appear word by word.'); }
  if (/more natural|less edited|subtle/.test(q)) {
    restyle(e, clip, an, 'natural'); e.zooms = e.zooms.slice(0, 1).map((z) => ({ ...z, zoom: 1.08 })); e.transition = 'cut';
    if (/stream|bigWord/.test(e.captions.preset)) { e.captions.preset = 'names'; e.captions.style = { ...CAPTION_PRESETS.names }; }
    done.push('Toned the edit down: natural pauses, a single subtle zoom, hard cuts and cleaner captions.');
  }
  if (/slow(er)? (down|motion)/.test(q)) { const s = ctx.selSegment || e.segments; [].concat(s).forEach((x) => (x.speed = 0.6)); done.push('Slowed to 0.6×.'); }
  if (/speed up|faster/.test(q) && !/pac/.test(q)) { [].concat(ctx.selSegment || e.segments).forEach((x) => (x.speed = 1.25)); done.push('Sped up to 1.25×.'); }
  if (/vertical|9:16|tiktok|reels|shorts/.test(q)) { e.aspect = '9:16'; done.push('Format set to 9:16.'); }
  if (/square|1:1/.test(q)) { e.aspect = '1:1'; done.push('Format set to 1:1.'); }
  if (/landscape|16:9|horizontal/.test(q)) { e.aspect = '16:9'; done.push('Format set to 16:9.'); }
  if (/brighter/.test(q)) { e.adjust.brightness = Math.min(150, e.adjust.brightness + 10); done.push('Brightness +10.'); }
  if (/(more )?saturat|vibrant|colou?rful/.test(q)) { e.adjust.saturation = Math.min(180, e.adjust.saturation + 15); done.push('Saturation +15.'); }

  if (!done.length && allowLLM && settings.claudeKey) return claudeCommand(text, ctx);
  if (!done.length) return { ok: false, msg: 'I couldn’t map that to an edit. Try “make this 30 seconds”, “remove the boring parts”, “find a better song” or “zoom in when he starts laughing”. Add a Claude key in Settings for open-ended requests.' };
  return { ok: true, msg: done.join(' ') };
}

async function claudeCommand(text, ctx) {
  const { clip, settings } = ctx;
  const summary = { duration: +timelineDur(clip.edit).toFixed(1), style: clip.edit.style, category: clip.category, title: clip.title, music: clip.edit.music?.name || null, captionPreset: clip.edit.captions.preset, zooms: clip.edit.zooms.length };
  const prompt = `You control a short-form video editor. Clip state: ${JSON.stringify(summary)}.
User request: "${text}".
Translate the request into one or more of these exact commands (one per line), choosing only from:
make it funnier | remove the boring parts | find a better song | remove music | make the music less distracting | make the music louder | make the ending more dramatic | keep more of the original conversation | make this clip N seconds | zoom in when they start laughing | zoom in | find N more funny moments | make the captions cleaner | bigger captions | smaller captions | word by word captions | make this feel more natural | slow down | speed up | vertical | square | landscape | brighter | more saturated
Return ONLY JSON: {"commands":["..."],"explanation":"short sentence"}.`;
  const r = await netFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': settings.claudeKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: settings.claudeModel || 'claude-opus-5-5', max_tokens: 400, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!r.ok) return { ok: false, msg: `Assistant request failed (${r.status}).` };
  const j = await r.json(); const m = (j.content?.[0]?.text || '').match(/\{[\s\S]*\}/);
  if (!m) return { ok: false, msg: 'The assistant could not interpret that request.' };
  let plan; try { plan = JSON.parse(m[0]); } catch { return { ok: false, msg: 'The assistant’s reply was garbled — try again.' }; }
  const msgs = [];
  for (const c of plan.commands || []) { const res = await runCommand(c, ctx, false); if (res.ok) msgs.push(res.msg); }
  return msgs.length ? { ok: true, msg: (plan.explanation ? plan.explanation + ' ' : '') + msgs.join(' ') } : { ok: false, msg: 'Nothing to change for that request.' };
}
