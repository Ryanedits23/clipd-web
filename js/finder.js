// Viral Clip Finder: scans the whole source in overlapping chunks and ranks self-contained moments that have
// a quick hook, a clear setup, a turn and a payoff someone can see or hear (laughter, a reaction, a blunt reply,
// a pause that pays off, a visual gag). Loudness alone never makes a clip: every pick needs payoff evidence.
// Pure module (no DOM, no app imports) so scripts can test it directly.
//
// Every number here is an EDITORIAL RANKING of how clearly a moment shows hook → setup → turn → payoff.
// It is not a prediction of views or retention.

const BIN = 0.25; // seconds per analysis bin
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmt = (t) => { t = Math.max(0, t); const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${String(Math.floor(s)).padStart(2, '0')}`; };
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export const CHUNK = 90, OVERLAP = 30; // seconds
export const LIMITS = { minLen: 6, maxLen: 60, maxSetup: 35 };

// laughter written into captions, and short reaction lines ("no way", "bro what")
const LAUGH_TAG = /^\(?\[?(laugh(s|ter|ing)?|chuckles?|giggles?)\]?\)?$|^(ha){2,}h?!*$|^(he){2,}!*$|^lo+l!*$|^lmao!*$|^😂+$|^💀+$/i;
const REACT_LINE = /^(no way|oh my god|oh my gosh|omg|bro+|what+|wait+|yo+|dude|stop|nah+|bruh|are you serious|you're joking|hold on|excuse me|i'm crying|why)[\s?!.,]*(bro|man|dude|what|no|stop)?[?!.]*$/i;
const CONTRAST = /\b(but|actually|except|instead|wait|until|turns out|suddenly|then he|then she|and then|plot twist|not even|never)\b/i;
const PRONOUN_START = /^(and|so|but|because|that|this|it|he|she|they|which)\b/i;

/* ---------- transcript helpers ---------- */
// words → lines (pause > 0.6 s or sentence end)
export function linesOf(tr) {
  const words = (tr?.words || []).filter((w) => w && w.w && Number.isFinite(w.t0));
  const out = []; let cur = null;
  for (const w of words) {
    if (cur && (w.t0 - cur.t1 > 0.6 || /[.?!]$/.test(cur.text) || cur.n >= 16)) { out.push(cur); cur = null; }
    if (!cur) cur = { t0: w.t0, t1: w.t1, text: '', n: 0, sp: w.sp };
    cur.text += (cur.text ? ' ' : '') + w.w; cur.t1 = Math.max(cur.t1, w.t1); cur.n++;
  }
  if (cur) out.push(cur);
  return out;
}
const isLaughLine = (l) => l.text.split(/\s+/).every((x) => LAUGH_TAG.test(x.replace(/[,.]$/, '')));
const isReactLine = (l) => l.n <= 5 && (REACT_LINE.test(l.text.trim()) || isLaughLine(l));

/* ---------- signals on a common grid ---------- */
function grid(n) { return new Float32Array(n); }
function fromFrames(arr, fr, n) { // max-pool a per-frame array (fr frames/s) onto the bin grid
  const out = grid(n); if (!arr) return out;
  for (let i = 0; i < arr.length; i++) { const b = Math.floor(i / fr / BIN); if (b < n && arr[i] > out[b]) out[b] = arr[i]; }
  return out;
}
export function signals({ tr, D, A, V, duration, fr = 20 }) {
  const n = Math.max(1, Math.ceil(duration / BIN));
  const S = { n, duration, footage: !!(D || V), audio: !!D, visual: !!(V?.samples?.length) };
  S.laugh = fromFrames(D?.laugh, fr, n); S.crowd = fromFrames(D?.crowd, fr, n); S.excite = fromFrames(D?.excite, fr, n);
  S.active = fromFrames(D?.active, fr, n);
  S.loud = grid(n);
  if (A?.rms) { const r = fromFrames(A.rms.map ? Array.from(A.rms) : A.rms, fr, n), md = median(Array.from(r)); for (let i = 0; i < n; i++) S.loud[i] = clamp((r[i] - md) / 15, 0, 1); }
  else for (let i = 0; i < n; i++) S.loud[i] = S.excite[i];
  // visual: motion as a robust z-score, faces per bin
  S.motion = grid(n); S.faces = new Uint8Array(n); S.faceBox = new Array(n).fill(null);
  if (S.visual) {
    const ms = V.samples.map((s) => s.motion + s.diff), md = median(ms), mad = median(ms.map((x) => Math.abs(x - md))) || 1e-4;
    for (const s of V.samples) {
      const b = Math.floor(s.t / BIN); if (b < 0 || b >= n) continue;
      const z = ((s.motion + s.diff) - md) / (1.4826 * mad);
      const spread = Math.max(1, Math.round((V.step || 0.5) / BIN));
      for (let k = 0; k < spread && b + k < n; k++) { S.motion[b + k] = Math.max(S.motion[b + k], z); if (s.faces?.length) { S.faces[b + k] = s.faces.length; S.faceBox[b + k] = s.faces; } }
    }
  }
  // transcript: speech presence, reaction lines, laughter tags
  S.lines = linesOf(tr); S.speech = new Uint8Array(n); S.react = grid(n);
  for (const l of S.lines) {
    for (let b = Math.floor(l.t0 / BIN); b <= Math.min(n - 1, Math.floor(l.t1 / BIN)); b++) if (!isLaughLine(l)) S.speech[b] = 1;
    if (isReactLine(l)) { const v = isLaughLine(l) ? 0.85 : 0.6; for (let b = Math.floor(l.t0 / BIN); b <= Math.min(n - 1, Math.floor(l.t1 / BIN) + 2); b++) S.react[b] = Math.max(S.react[b], v); }
  }
  if (!S.audio) for (let i = 0; i < n; i++) S.active[i] = S.speech[i];
  // the reaction curve: laughter and crowd from the audio, reaction lines from the transcript
  S.reaction = grid(n);
  for (let i = 0; i < n; i++) S.reaction[i] = Math.max(clamp(S.laugh[i] * 1.6, 0, 1), S.crowd[i] * 0.8, S.react[i]);
  return S;
}

/* ---------- anchors: moments that pay off ---------- */
const at = (t) => Math.floor(t / BIN);
const tOf = (b) => b * BIN;
function maxIn(arr, t0, t1) { let m = 0, mi = at(t0); for (let b = Math.max(0, at(t0)); b <= Math.min(arr.length - 1, at(t1)); b++) if (arr[b] > m) { m = arr[b]; mi = b; } return [m, tOf(mi)]; }
function lenAbove(arr, t0, thr) { let b = at(t0), k = 0; while (b < arr.length && arr[b] >= thr) { b++; k++; } return k * BIN; }

// scans one chunk; returns raw anchors in absolute time
function scanChunk(S, c0, c1) {
  const out = [];
  // local reference so quiet sections still register their own reactions
  const loc = Array.from(S.reaction.slice(at(c0), at(c1)));
  const thr = Math.max(0.4, median(loc) + 0.25);
  // A. reactions (laughter / reaction line / crowd), held for at least half a second
  for (let b = at(c0); b < Math.min(S.n, at(c1)); b++) {
    if (S.reaction[b] < thr || (b > 0 && S.reaction[b - 1] >= thr)) continue;
    const R = tOf(b), held = lenAbove(S.reaction, R, thr * 0.8);
    if (held < 0.5) continue;
    // what caused it: a visual spike just before, else the last spoken line before the reaction
    const [mz, mt] = S.visual ? maxIn(S.motion, R - 4, R + 0.25) : [0, 0];
    const prev = [...S.lines].reverse().find((l) => l.t0 < R - 0.1 && !isReactLine(l) && l.t1 > R - 8);
    let kind = 'spoken', P = prev ? prev.t0 : R - 1.5, payLine = prev || null;
    if (mz >= 3 && (!prev || mt > prev.t1 - 0.3)) { kind = 'visual'; P = mt; payLine = null; }
    const pause = prev ? R - prev.t1 : 0;
    out.push({ kind, P, R, held, react: S.reaction[b], visualZ: mz, payLine, awkward: pause >= 1.2 && kind === 'spoken' });
  }
  // B. blunt reply: a question answered in ≤5 words, then a pause or a reaction
  for (let i = 0; i + 1 < S.lines.length; i++) {
    const q = S.lines[i], a = S.lines[i + 1];
    if (q.t0 < c0 || q.t0 >= c1 || !/\?$/.test(q.text) || a.n > 5 || a.t0 - q.t1 > 2.5 || isReactLine(a)) continue;
    const next = S.lines[i + 2], pause = next ? next.t0 - a.t1 : 2;
    const [rv, rt] = maxIn(S.reaction, a.t0, a.t1 + 3);
    if (pause < 0.8 && rv < 0.3) continue;
    out.push({ kind: 'reply', P: a.t0, R: rv >= 0.3 ? rt : a.t1 + Math.min(pause, 2), held: rv >= 0.3 ? lenAbove(S.reaction, rt, 0.25) : 0, react: rv, visualZ: 0, payLine: a, question: q, awkward: pause >= 1.2 });
  }
  return out;
}

/* ---------- from anchor to clip ---------- */
function shape(S, an) {
  const { P, R } = an;
  // setup: walk back over connected lines (gaps < 1.6 s), at most maxSetup before the payoff
  let start = Math.max(0, P - 8);
  const before = S.lines.filter((l) => l.t1 <= P + 0.05 && l.t0 >= P - LIMITS.maxSetup && !isReactLine(l));
  if (an.question) start = an.question.t0;
  else if (before.length) {
    let k = before.length - 1; start = before[k].t0;
    while (k > 0 && before[k].t0 - before[k - 1].t1 < 1.6 && P - before[k - 1].t0 <= 20) { k--; start = before[k].t0; if (/\?$/.test(before[k].text)) break; }
  } else if (an.kind === 'visual') start = Math.max(0, P - 5); // visual-only: a few seconds of build-up
  if (P - start < 1.2) start = Math.max(0, P - 3);
  // end: once the reaction settles, never long after the payoff
  const settle = an.held ? R + an.held : R;
  let end = clamp(settle + 0.8, P + 1.5, P + 10);
  const lastWord = S.lines.find((l) => l.t0 < end && l.t1 > end); if (lastWord && lastWord.t1 - end < 1.5) end = lastWord.t1 + 0.2;
  if (end - start < LIMITS.minLen) start = Math.max(0, end - LIMITS.minLen);
  if (end - start > LIMITS.maxLen) start = end - LIMITS.maxLen;
  end = Math.min(end, S.duration);
  return { start: +start.toFixed(2), end: +end.toFixed(2) };
}

function components(S, an, c) {
  const setupLen = an.P - c.start;
  const first = [c.start, c.start + 1];
  const opensOnSpeech = S.speech.slice(at(first[0]), at(first[1]) + 1).some(Boolean);
  const opensOnMotion = S.visual && maxIn(S.motion, ...first)[0] >= 1.5;
  const opensOnFace = S.visual && S.faces.slice(at(first[0]), at(first[1]) + 1).some(Boolean);
  const hook = clamp((opensOnSpeech ? 0.45 : 0) + (opensOnMotion ? 0.25 : 0) + (opensOnFace ? 0.15 : 0) + (an.kind === 'visual' && !S.speech[at(c.start)] ? 0.2 : 0), 0, 1) * 0.55
    + clamp(1 - (setupLen - 3) / 20, 0, 1) * 0.45;
  const setupLines = S.lines.filter((l) => l.t0 >= c.start - 0.05 && l.t1 <= an.P + 0.05 && !isReactLine(l));
  const setup = an.kind === 'visual' && !setupLines.length ? 0.55 : clamp(setupLines.length / 2, 0, 1) * (setupLen >= 1.2 && setupLen <= 22 ? 1 : 0.6);
  const turnText = an.payLine ? CONTRAST.test(an.payLine.text) || CONTRAST.test(setupLines.at(-1)?.text || '') : false;
  const turn = clamp((an.kind === 'visual' ? 0.7 : 0) + (an.kind === 'reply' ? 0.65 : 0) + (turnText ? 0.4 : 0) + (an.awkward ? 0.35 : 0) + (an.visualZ >= 3 ? 0.15 : 0), 0, 1);
  const payoff = clamp(an.react * 0.6 + clamp(an.held / 2.5, 0, 1) * 0.3 + (an.kind === 'visual' ? 0.1 : 0) + (an.kind === 'reply' && an.awkward ? 0.15 : 0), 0, 1);
  // loudness on its own earns nothing; a loud payoff with a real reaction gets a small nudge
  const [loud] = maxIn(S.loud, an.P, an.R + 1);
  const loudNudge = an.react >= 0.45 ? loud * 0.04 : 0;
  return { hook, setup, turn, payoff, loudNudge, setupLen, opensOnSpeech, opensOnMotion, opensOnFace, turnText };
}

const W = { payoff: 0.4, hook: 0.25, turn: 0.2, setup: 0.15 };
export function editorialScore(k) { return Math.round(100 * clamp(W.payoff * k.payoff + W.hook * k.hook + W.turn * k.turn + W.setup * k.setup + k.loudNudge, 0, 1)); }

/* ---------- hooks (editor-written on-screen text) ---------- */
const short = (s, n = 7) => { const w = String(s || '').replace(/["“”]/g, '').split(/\s+/).filter(Boolean); return w.length <= n ? w.join(' ') : w.slice(0, n).join(' ') + '…'; };
function hooksFor(an) {
  if (an.kind === 'reply') return [`${short(an.question.text.replace(/\?$/, ''))}?`, 'Wait for the answer 💀'];
  if (an.kind === 'visual') return ['Watch what happens next 😭', 'Nobody saw that coming'];
  if (an.awkward) return ['The silence after this 💀', `“${short(an.payLine?.text, 6)}”`];
  return [`“${short(an.payLine?.text, 6)}”`, 'Nobody expected this answer'];
}

/* ---------- flop risks ---------- */
function risks(S, an, c, k) {
  const r = [];
  if (k.setupLen > 15) r.push(`The payoff lands ${Math.round(k.setupLen)} s in — viewers may swipe before it arrives.`);
  if (!k.opensOnSpeech && !k.opensOnMotion) r.push('The first second is quiet and still; the opening frame has to carry the hook text on its own.');
  if (an.react < 0.55) r.push('The reaction is mild — it may read as a small moment rather than a payoff.');
  const firstLine = S.lines.find((l) => l.t0 >= c.start - 0.05);
  if (firstLine && PRONOUN_START.test(firstLine.text)) r.push(`It opens on “${short(firstLine.text, 5)}”, which may depend on context from before the clip.`);
  if (!S.visual) r.push('Transcript-only: the picture was not analysed, so a visual payoff or a cut-off face can’t be ruled out.');
  if (an.kind === 'visual' && !S.lines.some((l) => l.t0 >= c.start && l.t1 <= c.end)) r.push('No dialogue: it relies entirely on the picture reading clearly on a phone screen.');
  return r;
}

/* ---------- the whole video ---------- */
export function findClips({ tr, D, A, V, duration, transcriptSource = null, playbook = [], fr = 20 }) {
  const S = signals({ tr, D, A, V, duration, fr });
  const chunks = [];
  for (let c0 = 0; c0 < duration; c0 += CHUNK - OVERLAP) { chunks.push([c0, Math.min(duration, c0 + CHUNK)]); if (c0 + CHUNK >= duration) break; }
  const raw = chunks.flatMap(([a, b]) => scanChunk(S, a, b));
  // merge anchors found twice (in the overlap) or by both detectors
  raw.sort((a, b) => a.P - b.P);
  const anchors = [];
  for (const a of raw) { const d = anchors.find((x) => Math.abs(x.P - a.P) < 2.5); if (!d) anchors.push(a); else if (a.react + (a.kind === 'reply' ? 0.2 : 0) > d.react + (d.kind === 'reply' ? 0.2 : 0)) Object.assign(d, a); }
  // evidence gate: a clip needs a payoff someone can hear or see
  const real = anchors.filter((a) => a.react >= 0.45 || (a.kind === 'reply' && (a.awkward || a.react >= 0.3)) || (a.kind === 'visual' && a.react >= 0.35));
  const scored = real.map((an) => {
    const c = shape(S, an), k = components(S, an, c);
    const pb = playbookAdjust(playbook, an, c, k);
    const score = clamp(editorialScore(k) + pb.delta, 0, 100);
    const [hook, alt] = hooksFor(an);
    const openLine = S.lines.find((l) => l.t1 > c.start + 0.05 && l.t0 < c.start + 2.5);
    return {
      start: c.start, end: c.end, payoff: +an.P.toFixed(2), reaction: +an.R.toFixed(2), kind: an.kind,
      score, components: { hook: +k.hook.toFixed(2), setup: +k.setup.toFixed(2), turn: +k.turn.toFixed(2), payoff: +k.payoff.toFixed(2) },
      hook: { text: hook, source: 'editor' }, altHook: { text: alt, source: 'editor' },
      opening: openLine ? { kind: 'line', t: +openLine.t0.toFixed(2), text: openLine.text, source: transcriptSource || 'transcript' } : { kind: 'frame', t: c.start },
      payoffLine: an.payLine ? { t: +an.payLine.t0.toFixed(2), text: an.payLine.text, source: transcriptSource || 'transcript' } : null,
      why: whyText(an, k), risks: risks(S, an, c, k), playbook: pb.notes, transcriptOnly: !S.footage,
    };
  }).filter((c) => c.score >= 35);
  // dedupe similar cuts: overlapping ranges or the same payoff
  scored.sort((a, b) => b.score - a.score);
  const picks = [];
  for (const c of scored) {
    const dup = picks.find((p) => Math.abs(p.payoff - c.payoff) < 5 || overlap(p, c) > 0.45);
    if (!dup) picks.push(c);
  }
  picks.forEach((c, i) => { c.rank = i + 1; c.label = `${fmt(c.start)}–${fmt(c.end)}`; });
  const top = picks[0] || null;
  if (top) top.topReason = topReason(top, picks[1]);
  return {
    picks, top, chunks: chunks.length,
    analysed: { duration, transcript: !!S.lines.length, transcriptSource, audio: S.audio, visual: S.visual, transcriptOnly: !S.footage, chunk: CHUNK, overlap: OVERLAP },
    note: picks.length ? null : emptyNote(S, anchors.length),
    scoreLabel: 'Editorial ranking (how clearly each moment shows hook → setup → turn → payoff). Not a view prediction.',
  };
}
const overlap = (a, b) => { const i = Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start)); return i / Math.min(a.end - a.start, b.end - b.start); };

function whyText(an, k) {
  const p = [];
  if (an.kind === 'visual') p.push(`visual payoff at ${fmt(an.P)} (sharp movement on screen) followed by a reaction at ${fmt(an.R)}`);
  else if (an.kind === 'reply') p.push(`blunt ${an.payLine.n}-word answer at ${fmt(an.P)} to the question “${short(an.question.text, 8)}”`);
  else p.push(`spoken payoff at ${fmt(an.P)}${k.turnText ? ' with a turn in the line' : ''}`);
  if (an.awkward) p.push('a pause that pays off');
  if (an.react >= 0.45) p.push(`audible reaction for ${an.held.toFixed(1)} s`);
  return p.join(', ');
}
function topReason(a, b) {
  if (!b) return 'It is the only moment in this source with a clear setup and a payoff someone reacts to.';
  const r = [];
  const d = (k) => a.components[k] - b.components[k];
  if (d('payoff') > 0.05) r.push(`a clearer payoff/reaction (${Math.round(a.components.payoff * 100)} vs ${Math.round(b.components.payoff * 100)})`);
  if (a.payoff - a.start < b.payoff - b.start - 2) r.push(`it gets to the payoff faster (${Math.round(a.payoff - a.start)} s in vs ${Math.round(b.payoff - b.start)} s)`);
  if (d('hook') > 0.05) r.push('a stronger first second');
  if (d('turn') > 0.05) r.push(`a sharper turn${a.kind === 'visual' ? ' you can see' : ''}`);
  if (a.risks.length < b.risks.length) r.push(`fewer flop risks (${a.risks.length} vs ${b.risks.length})`);
  return `Ranked above #2 (${b.label}) for ${r.length ? r.join(', ') : 'a slightly higher editorial score overall'}.`;
}
function emptyNote(S, nAnchors) {
  if (!S.lines.length && !S.footage) return 'Nothing to analyse yet: add the original video or an SRT/VTT captions file.';
  if (!S.footage) return 'No clear payoff in the transcript alone (no laughter, reaction lines or blunt replies). Upload the original video so the picture and audio can be checked.';
  return nAnchors ? 'Some loud or busy moments were found, but none had a payoff anyone reacts to, so nothing was padded into the list.' : 'No moment with a clear setup and payoff was found in this source.';
}

/* ---------- approved playbook findings (shown, never silent) ---------- */
// A finding can carry a rank hint: { kind: 'maxSetup', value: 8 } | { kind: 'prefer', value: 'visual'|'reply'|'spoken' }
export function playbookAdjust(playbook, an, c, k) {
  let delta = 0; const notes = [];
  for (const f of playbook || []) {
    if (f.status !== 'approved' || !f.rankHint) continue;
    const h = f.rankHint;
    if (h.kind === 'maxSetup' && k.setupLen <= h.value) { delta += 4; notes.push(`+4 · playbook: “${f.title}” (payoff within ${h.value} s)`); }
    if (h.kind === 'maxSetup' && k.setupLen > h.value * 2) { delta -= 4; notes.push(`−4 · playbook: “${f.title}” (payoff takes ${Math.round(k.setupLen)} s)`); }
    if (h.kind === 'prefer' && an.kind === h.value) { delta += 3; notes.push(`+3 · playbook: “${f.title}”`); }
  }
  return { delta: clamp(delta, -8, 8), notes };
}
