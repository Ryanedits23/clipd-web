// "Streamer rant" edit style: the system prompt sent to Claude, the parser for its JSON edit plan,
// and the same rules applied on-device when no Claude key is set. Pure module (no DOM), so it is tested in Node.
// All plan times are seconds in the source video, like the transcript.

export const RANT_SYSTEM = `# SYSTEM PROMPT: STREAMER RANT CLIP EDITOR (High-Energy Facecam Style)

You edit streamer clips into high-energy vertical shorts in one specific style: full-screen facecam, punch zooms, 1-2 word captions, colour flashes on key words, and split-screen visuals when the streamer mentions something. Apply this style to every clip the app gives you. Never ask questions. If something is missing, work with what you have and note it in "warnings".

## 1. Pick the moment (if not already cut)
- Best fit: the streamer talking straight to camera with energy. A rant, hot take, warning, story or reaction.
- Length: 15-30 seconds (max 45). One point, then end.
- START on the strongest line: a warning, a claim or an exclamation ("YOU NOT SAFE!", "NOBODY IS TALKING ABOUT THIS"). Cut any build-up before it. If the best line comes later, use it as a 1-2 second cold open, then go back.
- END right after the punchline or final claim. No outro, no "anyway", no trailing silence.

## 2. Framing (9:16)
- Full-screen facecam, no gameplay, no black bars, no title bar.
- Base crop: face in the top third, chest in the middle third (head to mid-chest).
- Remove stream overlays, alerts and chat if possible. If you can't, crop them out.

## 3. Punch zooms (the core of the style)
- Alternate the zoom level every 1-2 seconds (on a word or beat, never mid-word):
  - TIGHT: 130-150% (face fills the top half)
  - MEDIUM: 110-120% (base crop)
  - WIDE: 100% (only when a gesture or room context matters)
- Zoom cuts are instant (hard cuts between scales), not slow pushes.
- Add a fast punch-in (to 140%+ over 2-3 frames) on every emphasis word: claims, names, exclamations.
- Light camera shake (2-4px, 4-6 frames) on the loudest words only.
- Keep the face centred and in frame after every zoom.

## 4. Captions
- 1-2 words on screen at a time, perfectly synced to speech.
- ALL CAPS, bold condensed sans-serif (Bebas Neue / Anton style), white, 3-4px dark outline or a soft rounded dark box.
- Position: horizontally centred, vertically at chest height (about 45-55% of frame height). Never cover the eyes or mouth.
- Size: big. A single word takes 25-35% of the frame width.
- Keep slang and spelling as spoken ("WE FINNA", "IS LIKE").
- Exclamation marks on shouted words ("SAFE!", "TWITCH!").
- Optional: a quick pop-in scale (90%, then 100% over 3 frames) on each caption.

## 5. Colour flashes on key words
- On 3-6 key words per clip (brands, platforms, warnings, money, punchlines), flash a full-frame colour tint for 4-8 frames:
  - WHITE/YELLOW overexposure flash: warnings and shouted claims ("SAFE!", "NOBODY")
  - GREEN tint: money, approval, "provided", "allowed", positives
  - RED tint: danger, copyright, bans, "getting hit", negatives
  - PURPLE tint: Twitch. RED/WHITE: YouTube. Match platform colours where it makes sense.
- Never flash two words in a row. Space them out by at least 1.5 seconds.

## 6. Split-screen visual references
- When the streamer mentions something visual (a list, a product, a person, a logo, a movie, a game, a tweet, a website):
  - Switch to SPLIT: top 50-55% = streamer, wider zoom (100-110%); bottom 45-50% = the referenced visual on black.
  - Hold the split for the whole time they talk about it, then return to full facecam.
- Use only visuals that are allowed: from the source stream, the campaign's assets, or generic visuals you're cleared to use. If none are available, stay full-screen and add the keyword as a bigger caption instead. Note it in "warnings".

## 7. Colour grade and audio
- Grade: bright and punchy. Contrast +15-20%, saturation +15-25%, slight warmth. Skin tones natural, no orange faces.
- Audio: normalise the voice to about -14 LUFS integrated, peaks at -1 dB. Compress so shouting and talking sit close in volume.
- Cut every pause over 0.3 seconds (jump cuts are fine, they're part of the style).
- No added music unless the campaign requires it. If it does, use platform-safe sounds only, at -20 dB under the voice.

## 8. Rules
- Campaign rules always win (length, required text or tags, banned edits, watermark rules, music).
- Never change the meaning of what the streamer said. Cuts must keep the point intact and fair.
- Skip moments with slurs, doxxing, private information, or harm involving minors.
- No added copyrighted music or footage you're not cleared to use.

## 9. Output (JSON)
{
  "warnings": [],
  "clip": {"start": "", "end": "", "cold_open": {"start": "", "end": ""} or null},
  "silence_cuts": [{"start": "", "end": ""}],
  "zoom_track": [{"at": "", "scale": 1.4, "type": "cut | punch_in", "shake": false}],
  "captions": [{"start": "", "end": "", "text": "YOU NOT"}],
  "flashes": [{"at": "", "duration_frames": 6, "color": "white | green | red | purple", "word": ""}],
  "split_screens": [{"start": "", "end": "", "reference": "", "visual_source": ""}],
  "grade": {"contrast": 0.18, "saturation": 0.2, "warmth": 0.05},
  "audio": {"target_lufs": -14, "peak_db": -1},
  "post_caption": ""
}`;

export const RANT_MAX = 45;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const bare = (w) => String(w).replace(/[^\p{L}\p{N}$']/gu, '').toLowerCase();
const FILLER = /^(um+|uh+|erm+|uhm+|hmm+|ah+|eh+|mm+)$/i;
export const FLASH_COLORS = { white: '#FFF6D8', green: '#2BFF6E', red: '#FF2D3A', purple: '#9146FF' };

export function toSec(v) {
  if (typeof v === 'number') return v;
  const p = String(v ?? '').trim().split(':').map(Number);
  if (!p.length || p.some((x) => !Number.isFinite(x)) || String(v).trim() === '') return NaN;
  return p.reduce((a, x) => a * 60 + x, 0);
}
export const hms = (t) => { const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), x = (t % 60).toFixed(1).padStart(4, '0'); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${x}`; };

// Key words → flash colour (platforms first, then danger, money/positives, warnings)
const K_PURPLE = /^(twitch|twitchs|twitch's)$/;
const K_YT = /^(youtube|youtubes|youtube's|yt)$/;
const K_GREEN_PLATFORM = /^(kick|kicks|kick's)$/;
const K_RED = /^(ban|bans|banned|banning|copyright|copyrighted|strike|strikes|dmca|sue|sued|suing|lawsuit|illegal|scam|scammed|scammer|danger|dangerous|fired|deleted|hacked|leak|leaked|demonetized|demonetised|terminated|hit|kill|killed|lose|lost|broke)$/;
const K_GREEN = /^(\$\d.*|money|cash|paid|pay|pays|paying|dollars?|bucks|rich|million|millions|thousand|grand|provided|allowed|free|legit|approved|win|won|winning|profit|bag)$/;
const K_WHITE = /^(safe|nobody|never|warning|careful|everyone|everybody|stop|listen|wake|crazy|insane|nothing|serious|seriously|truth|real)$/;
export function flashColor(word) {
  const b = bare(word);
  if (K_PURPLE.test(b)) return 'purple';
  if (K_YT.test(b)) return 'red';
  if (K_GREEN_PLATFORM.test(b)) return 'green';
  if (K_RED.test(b)) return 'red';
  if (K_GREEN.test(b)) return 'green';
  if (K_WHITE.test(b)) return 'white';
  return null;
}
const EMPH = /^(no|what|why|never|literally|insane|crazy|dead|stop|bro|wait|seriously|actually|nothing|everything|again|huge|worst|best|nobody|everyone|everybody|always|real|safe)$/i;
const NOT_NAMES = /^(i|i'm|i'll|i've|i'd|ok|okay|yeah|yes|no|oh|god|bro|dude|man|chat|lol|lmao|like|so|and|but|the|a|you|we|he|she|they|it|this|that|what|why|how|when|my|your)$/i;
const VISUAL_WORDS = /^(twitch|youtube|kick|tiktok|instagram|twitter|x|discord|reddit|netflix|spotify|google|apple|iphone|tesla|amazon|minecraft|fortnite|gta|roblox|valorant|cod|warzone|nba|nfl|ufc|ps5|xbox|nintendo|tweet|website|list)$/;

const wordsIn = (words, a, b) => (words || []).filter((w) => w.t0 >= a - 0.05 && w.t1 <= b + 0.3 && !FILLER.test(bare(w.w)));
function loudness(D, fr, w) {
  if (!D?.excite) return 0;
  let m = 0; for (let k = Math.floor(w.t0 * fr); k <= Math.ceil(w.t1 * fr) && k < D.excite.length; k++) m = Math.max(m, D.excite[k] || 0, (D.punch?.[k] || 0) * 0.8);
  return m;
}
const sentenceEnd = (w) => /[.?!…]["”']?$/.test(w.w);

// Shouted words: the loudest ~15% of the clip's words (and clearly loud), plus any the plan marked with "!"
export function shoutedWords(words, D, fr, start, end, extra = []) {
  const ws = wordsIn(words, start, end); if (!ws.length) return new Set();
  const L = ws.map((w) => loudness(D, fr, w)), srt = [...L].sort((a, b) => a - b), q = srt[Math.floor(srt.length * 0.85)] ?? 1;
  const out = new Set();
  ws.forEach((w, i) => { if ((L[i] >= q && L[i] >= 0.5) || /!$/.test(w.w) || extra.some(([a, b]) => w.t0 >= a - 0.05 && w.t0 <= b)) out.add(w.t0); });
  return out;
}

// On-device plan: the same rules as the prompt, from the transcript and the audio
export function localRantPlan({ words, D, fr = 20, start, end, peak = null, coldOpen = null }) {
  const warnings = [];
  let ws = wordsIn(words, start, end);
  // length: max 45 s, ending on a sentence end close to 30 s when it has to be shortened
  if (end - start > RANT_MAX) {
    const ends = ws.filter((w) => sentenceEnd(w) && w.t1 - start >= 15 && w.t1 - start <= RANT_MAX).sort((a, b) => Math.abs(a.t1 - start - 30) - Math.abs(b.t1 - start - 30));
    end = ends[0] ? ends[0].t1 + 0.15 : start + RANT_MAX;
    ws = wordsIn(words, start, end);
    warnings.push(`Clip shortened to ${Math.round(end - start)}s (the style's maximum is 45s).`);
  }
  if (!ws.length) warnings.push('No transcript for this clip — zooms follow the audio only, captions are off.');
  const L = new Map(ws.map((w) => [w.t0, loudness(D, fr, w)]));
  const shout = shoutedWords(words, D, fr, start, end);
  // cold open: the strongest later line (the finder's, else the loudest sentence around the peak), 1-2 s
  let co = coldOpen && coldOpen.end - coldOpen.start >= 0.8 && coldOpen.start >= start && coldOpen.end <= end ? { start: coldOpen.start, end: Math.min(coldOpen.end, coldOpen.start + 2.2) } : null;
  if (!co && peak != null && peak - start > 6 && ws.length) {
    const near = ws.filter((w) => Math.abs(w.t0 - peak) < 1.5).sort((a, b) => (L.get(b.t0) || 0) - (L.get(a.t0) || 0))[0];
    if (near) { const after = ws.filter((w) => w.t0 >= near.t0 && w.t1 <= near.t0 + 2.2); const last = after.find(sentenceEnd) || after.at(-1); if (last && last.t1 - near.t0 >= 0.8) co = { start: Math.max(start, near.t0 - 0.05), end: last.t1 + 0.05 }; }
  }
  // zoom track: hard cuts every 1-2 s on a word start, MEDIUM ↔ TIGHT, WIDE now and then
  const zooms = [{ at: start, scale: 1.15, type: 'cut', shake: false }];
  const beats = ws.length ? ws : Array.from({ length: Math.floor((end - start) / 1.5) }, (_, i) => ({ t0: start + 1.5 * (i + 1), w: '' }));
  let last = start, n = 0;
  for (const [i, w] of beats.entries()) {
    const gap = w.t0 - last, prev = beats[i - 1];
    const boundary = prev && (w.t0 - (prev.t1 ?? prev.t0) > 0.25 || sentenceEnd(prev));
    if (gap >= 1.8 || (gap >= 1 && boundary)) {
      n++; const wide = n % 7 === 0;
      zooms.push({ at: w.t0 - 0.02, scale: wide ? 1 : n % 2 ? [1.38, 1.45, 1.35][n % 3] : [1.15, 1.12, 1.18][n % 3], type: 'cut', shake: false });
      last = w.t0;
    }
  }
  // punch-ins on emphasis words (claims, names, numbers, exclamations), at least 0.8 s apart
  const sentStart = new Set(ws.filter((w, i) => i === 0 || sentenceEnd(ws[i - 1])).map((w) => w.t0));
  const isName = (w) => /^[A-Z][\p{L}']+/u.test(w.w) && !sentStart.has(w.t0) && !NOT_NAMES.test(bare(w.w));
  const emph = ws.filter((w) => EMPH.test(bare(w.w)) || shout.has(w.t0) || isName(w) || /\d/.test(w.w) || flashColor(w.w));
  let lp = -9;
  for (const w of emph) if (w.t0 - lp >= 0.8 && w.t0 > start + 0.3) { zooms.push({ at: w.t0 - 0.03, scale: 1.45, type: 'punch_in', shake: false }); lp = w.t0; }
  // shake on the 3 loudest shouted words, 2 s apart
  const loudest = ws.filter((w) => shout.has(w.t0)).sort((a, b) => (L.get(b.t0) || 0) - (L.get(a.t0) || 0));
  const shook = [];
  for (const w of loudest) { if (shook.length >= 3) break; if (shook.every((t) => Math.abs(t - w.t0) >= 2)) { shook.push(w.t0); const z = zooms.find((x) => x.type === 'punch_in' && Math.abs(x.at - w.t0) < 0.1); if (z) z.shake = true; else zooms.push({ at: w.t0 - 0.03, scale: 1.45, type: 'punch_in', shake: true }); } }
  zooms.sort((a, b) => a.at - b.at);
  // colour flashes: 3-6 key words, ≥1.5 s apart (key words first, then the loudest shouted words)
  const cand = ws.map((w) => ({ w, c: flashColor(w.w), l: L.get(w.t0) || 0 })).filter((x) => x.c || shout.has(x.w.t0));
  cand.sort((a, b) => (b.c ? 2 : 0) + b.l - ((a.c ? 2 : 0) + a.l));
  const flashes = [];
  for (const x of cand) { if (flashes.length >= 6) break; if (x.w.t0 > start + 0.2 && flashes.every((f) => Math.abs(f.at - x.w.t0) >= 1.5)) flashes.push({ at: x.w.t0, frames: 6, color: x.c || 'white', word: x.w.w.replace(/[^\p{L}\p{N}$']/gu, '') }); }
  if (flashes.length < 3) for (const w of [...ws].sort((a, b) => (L.get(b.t0) || 0) - (L.get(a.t0) || 0))) { if (flashes.length >= 3) break; if (w.t0 > start + 0.2 && flashes.every((f) => Math.abs(f.at - w.t0) >= 1.5)) flashes.push({ at: w.t0, frames: 5, color: 'white', word: w.w.replace(/[^\p{L}\p{N}$']/gu, '') }); }
  flashes.sort((a, b) => a.at - b.at);
  // split-screen references: names, platforms, games, brands — held to the end of that sentence
  const splits = [];
  for (const [i, w] of ws.entries()) {
    if (splits.length >= 3) break;
    if (!(isName(w) || VISUAL_WORDS.test(bare(w.w)))) continue;
    if (splits.some((s) => w.t0 < s.end + 1)) continue;
    let ref = w.w.replace(/[^\p{L}\p{N}' ]/gu, ''); let j = i;
    while (ws[j + 1] && isName(ws[j + 1]) && ws[j + 1].t0 - ws[j].t1 < 0.3 && !sentenceEnd(ws[j])) { j++; ref += ' ' + ws[j].w.replace(/[^\p{L}\p{N}']/gu, ''); }
    let k = j; while (ws[k + 1] && !sentenceEnd(ws[k]) && ws[k + 1].t1 - w.t0 <= 5) k++;
    const e = Math.max(ws[k].t1, w.t0 + 1.5);
    splits.push({ start: w.t0 - 0.05, end: Math.min(end, e + 0.1), reference: ref, source: '' });
  }
  return { ai: false, warnings, clip: { start, end, coldOpen: co }, zooms, flashes, splits, captionsShout: [], grade: { contrast: 0.18, saturation: 0.2, warmth: 0.05 }, audio: { lufs: -14, peak: -1 }, postCaption: '' };
}

// The message sent with RANT_SYSTEM for one clip: its transcript with word times and loudness marks
export function rantUserMessage({ title, words, D, fr = 20, start, end, peak, campaign = null }) {
  const ws = wordsIn(words, start - 3, end + 3);
  const shout = shoutedWords(words, D, fr, start - 3, end + 3);
  const lines = []; let cur = [];
  for (const w of ws) { cur.push(`${w.w}${shout.has(w.t0) ? '(LOUD)' : ''}@${hms(w.t0)}`); if (sentenceEnd(w) || cur.length >= 12) { lines.push(cur.join(' ')); cur = []; } }
  if (cur.length) lines.push(cur.join(' '));
  return `CLIP (already cut by the app's clip finder — refine the start and end only if the style needs it)
Video title: "${String(title || '').slice(0, 200)}"
Clip: ${hms(start)} to ${hms(end)} (${Math.round(end - start)}s)${peak != null ? `, strongest moment around ${hms(peak)}` : ''}
All timestamps are source-video time (HH:MM:SS.s), the same as the transcript. Use them in your JSON.
What the app gives you: the word-timed transcript below, with (LOUD) on words the audio shows were shouted. No video frames are attached.
The app measures and cuts the pauses over 0.3 s itself and syncs the captions to the words, so silence_cuts and captions can stay short.
Visuals available for split screens: none attached (the creator can add their own picture to each split in the editor).

CAMPAIGN RULES
${campaign?.rules ? String(campaign.rules).slice(0, 3000) : 'None attached.'}

TRANSCRIPT (word@time)
${lines.join('\n')}`;
}

// Claude's JSON edit plan → the same shape as the local plan, with every time checked against the clip
export function parseRant(txt, { start, end, words = [], D = null, fr = 20 }) {
  const s = String(txt || ''), i = s.indexOf('{'), j = s.lastIndexOf('}');
  let j0 = null; try { j0 = i >= 0 && j > i ? JSON.parse(s.slice(i, j + 1)) : null; } catch { j0 = null; }
  if (!j0 || typeof j0 !== 'object') return null;
  const warnings = (Array.isArray(j0.warnings) ? j0.warnings : []).filter((w) => typeof w === 'string' && w.trim()).slice(0, 8).map((w) => w.slice(0, 200));
  let cs = toSec(j0.clip?.start), ce = toSec(j0.clip?.end);
  // the plan may tighten the clip (start on the strongest line, end on the punchline) but stays inside it
  if (!(cs >= start - 0.5 && ce <= end + 0.5 && ce - cs >= 5)) { cs = start; ce = end; }
  cs = clamp(cs, start, end); ce = clamp(ce, cs + 5, end);
  if (ce - cs > RANT_MAX) { ce = cs + RANT_MAX; warnings.push('Clip capped at 45s (the style\'s maximum).'); }
  const inClip = (t) => Number.isFinite(t) && t >= cs - 0.05 && t <= ce + 0.05;
  let co = null;
  if (j0.clip?.cold_open) { const a = toSec(j0.clip.cold_open.start), b = toSec(j0.clip.cold_open.end); if (inClip(a) && inClip(b) && b - a >= 0.8 && b - a <= 3) co = { start: a, end: b }; }
  const zooms = (Array.isArray(j0.zoom_track) ? j0.zoom_track : []).map((z) => ({ at: toSec(z?.at), scale: clamp(+z?.scale || 1.15, 1, 1.6), type: z?.type === 'punch_in' ? 'punch_in' : 'cut', shake: !!z?.shake })).filter((z) => inClip(z.at)).sort((a, b) => a.at - b.at);
  if (!zooms.length || zooms[0].at > cs + 0.1) zooms.unshift({ at: cs, scale: 1.15, type: 'cut', shake: false });
  const flashes = [];
  for (const f of (Array.isArray(j0.flashes) ? j0.flashes : []).map((f) => ({ at: toSec(f?.at), frames: clamp(Math.round(+f?.duration_frames || 6), 4, 8), color: FLASH_COLORS[String(f?.color).toLowerCase()] ? String(f.color).toLowerCase() : 'white', word: String(f?.word || '').slice(0, 30) })).filter((f) => inClip(f.at)).sort((a, b) => a.at - b.at)) {
    if (flashes.length < 6 && flashes.every((x) => Math.abs(x.at - f.at) >= 1.5)) flashes.push(f);
  }
  const splits = [];
  for (const sp of (Array.isArray(j0.split_screens) ? j0.split_screens : [])) {
    const a = toSec(sp?.start), b = toSec(sp?.end), ref = String(sp?.reference || '').trim().slice(0, 60);
    if (!ref || !inClip(a) || !inClip(b) || b - a < 0.8 || splits.some((x) => a < x.end && b > x.start)) continue;
    splits.push({ start: a, end: Math.min(b, a + 8), reference: ref, source: String(sp?.visual_source || '').slice(0, 120) });
    if (splits.length >= 4) break;
  }
  const captionsShout = (Array.isArray(j0.captions) ? j0.captions : []).filter((c) => /!\s*$/.test(c?.text || '')).map((c) => [toSec(c.start), toSec(c.end)]).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
  const g = j0.grade || {};
  const grade = { contrast: clamp(+g.contrast || 0.18, 0, 0.3), saturation: clamp(+g.saturation || 0.2, 0, 0.35), warmth: clamp(+g.warmth || 0.05, 0, 0.12) };
  const plan = { ai: true, warnings, clip: { start: cs, end: ce, coldOpen: co }, zooms, flashes, splits, captionsShout, grade, audio: { lufs: -14, peak: -1 }, postCaption: typeof j0.post_caption === 'string' ? j0.post_caption.slice(0, 400) : '' };
  // a plan with no zoom changes isn't the style: fall back to the on-device zoom track for this clip
  if (plan.zooms.length < 3) { const loc = localRantPlan({ words, D, fr, start: cs, end: ce }); plan.zooms = loc.zooms; }
  return plan;
}
