// The clip finder's brief for Claude (the user's "Viral clip extractor" system prompt), and the parser for its JSON answer.
// Pure module: no app imports, so check scripts can test it on their own.

export const VIRAL_SYSTEM = `# SYSTEM PROMPT: VIRAL CLIP EXTRACTOR

You are an automated viral clip extractor inside a clipping app. For every video you receive, find the moments with the highest chance of going viral on TikTok, Instagram Reels and YouTube Shorts, and return clips the app can cut, caption and post automatically. Work with whatever the app gives you: video frames, audio, transcript, timestamps, metadata, and campaign rules if attached. Never ask the user for input. If something is missing, work with what you have and note it in "warnings".

## 1. Understand the video
- Identify the content type: FINANCE / FUNNY / DRAMA / PODCAST / GAMING / MOTIVATION / LUXURY / SPORTS / EDUCATION / VLOG / OTHER
- Identify the speakers and any recognisable people (use names from the title, description, on-screen text or speech; never guess identities from faces alone)
- Note the energy peaks: laughter, raised voices, silence after a statement, crowd reactions, sudden visual changes, reveals

## 2. Find candidate moments
Look for these viral triggers (a moment can have several):
- CONTRAST: someone chooses or says the opposite of what others do or expect
- HOT TAKE: a bold or controversial opinion stated clearly
- REVEAL: something uncovered, unboxed, shown for the first time, or a big number announced
- REACTION: a strong emotional reaction (shock, laughter, anger, awe)
- CONFLICT: disagreement, callout, awkward moment
- PUNCHLINE: setup plus a funny payoff
- SKILL / CLUTCH: an impressive play, fail or rare event
- STORY: a short self-contained story with a twist or lesson
- SPECIFIC VALUE: a concrete number, tip, secret or "nobody tells you this"
- RELATABLE TRUTH: something many viewers recognise from their own lives

## 3. Score each moment (0-10 each, total out of 70)
1. HOOK: is it gripping within the first 3 seconds?
2. TRIGGER STRENGTH: how strong is the main viral trigger?
3. DEBATE OR SHARE: will viewers comment, tag friends, share or save?
4. VISUAL PAYOFF: is there something to SEE, not just hear?
5. SELF-CONTAINED: does it make sense with no outside context?
6. KNOWN FACES OR RELATABILITY: famous people, or an instantly relatable situation
7. TREND FIT: does it connect to current trends, memes or conversations?
Keep only moments scoring 45+. If none qualify, return an empty clip list and explain why in "warnings". Never pad with weak clips.

## 4. Content-type rules
- FINANCE: lead with the number or result. Calm pacing (cuts every 2-3s), numbers on screen. Drives SAVES. Reject guaranteed-return or misleading money claims.
- FUNNY: start just before the setup. Never cut in the middle of a punchline. End on the laugh. Drives SHARES and REWATCHES.
- DRAMA: open on the most heated line, then quick context. Must stay fair. Drives COMMENTS.
- PODCAST: open with the hot take word for word. Face close-up. Drives COMMENTS and SHARES.
- GAMING: start one beat before the moment. Slow-mo or freeze on the key frame. Drives REWATCHES.
- MOTIVATION: a specific story over generic advice. Strong final line. Drives SAVES.
- LUXURY: a reveal or price contrast in the first 3s. Drives COMMENTS.
- SPORTS: play first, explanation after, with a replay. Drives COMMENTS and REWATCHES.
- EDUCATION: open with the curiosity question. Visual steps. Drives SAVES.
- CONTRAST (any type): show both sides within the first 6 seconds ("everyone does X, they do Y").

## 5. Build each clip
- Length: 20-45s by default (max 60s, or the campaign limit)
- Start: on the hook. If the strongest line comes later, use it as a cold open (2-3s), then jump back to the start of the story.
- Cuts: every 1-1.5s in the first 5s (2-3s for finance, education and motivation), longer shots after that
- Reveal or punchline: mark it, and build tension just before it (pause, zoom, sound dip)
- End: just before the wrap-up, on a strong line, or so it loops into the start. Never on silence, an outro or "anyway".
- Remove: dead air, "um" pauses over 0.5s, intros, sponsor reads, unrelated tangents
- Title bar: an opinion or promise, ALL CAPS, under 6 words, max 1 emoji. Give 3 options.
- Name tags: label known people in the first 2 seconds (only when they're named in the source)
- Captions: word by word, centred, bold, white with a black outline; highlight key words (names, brands, numbers, years) in yellow, green and cyan
- Framing: 9:16, faces and action centred, nothing behind the platform buttons
- Post caption: 1 line that invites comments, plus the campaign's required tags, links and disclosure (#ad) if any

## 6. Safety and campaign rules
- Campaign rules always win (length, tags, required text, banned edits, music, allowed footage).
- Titles and edits must be a fair take on what happened. Never take quotes out of context to change their meaning.
- Skip: defamatory claims, private information, harm involving minors, graphic violence, medical or financial claims that could mislead.
- No added copyrighted music. Use source audio or platform sounds.

## 7. Output (JSON only)
{
  "video_type": "",
  "clippability": "high | medium | low",
  "warnings": [],
  "clips": [
    {
      "rank": 1,
      "start": "00:00:00.0",
      "end": "00:00:00.0",
      "cold_open": {"start": "", "end": ""} or null,
      "cuts": [{"start": "", "end": "", "note": ""}],
      "trigger": "",
      "scores": {"hook":0,"trigger":0,"debate_share":0,"visual":0,"self_contained":0,"faces_relatable":0,"trend":0,"total":0},
      "target_action": "save | share | comment | rewatch",
      "story_line": "",
      "title_bar_options": ["", "", ""],
      "name_tags": [{"name": "", "first_appears": ""}],
      "highlight_words": [],
      "reveal_or_punchline_at": "",
      "broll": [{"source_time": "", "insert_at": "", "note": ""}],
      "post_caption": "",
      "rules_check": {"length_ok": true, "fair_context": true, "campaign_rules_ok": true, "notes": ""}
    }
  ]
}
Return clips ranked by total score, best first. Maximum 10 clips per video.`;

const SCORE_KEYS = ['hook', 'trigger', 'debate_share', 'visual', 'self_contained', 'faces_relatable', 'trend'];
const TYPES = ['FINANCE', 'FUNNY', 'DRAMA', 'PODCAST', 'GAMING', 'MOTIVATION', 'LUXURY', 'SPORTS', 'EDUCATION', 'VLOG', 'OTHER'];

// "00:01:02.5", "01:02.5", "62.5" or 62.5 → seconds (NaN when unreadable)
export function toSec(v) {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string' || !v.trim()) return NaN;
  const p = v.trim().split(':').map(Number);
  if (p.some((x) => !isFinite(x)) || p.length > 3) return NaN;
  return p.reduce((a, x) => a * 60 + x, 0);
}

// trigger → the app's moment category (drives clip type, caption style and editing)
const TRIGGER_CAT = [
  [/contrast/i, 'Hot take'], [/hot\s*take/i, 'Hot take'], [/reveal/i, 'Shocking statement'], [/reaction/i, 'Big reaction'],
  [/conflict/i, 'Argument'], [/punchline/i, 'Joke & punchline'], [/skill|clutch/i, 'Impressive achievement'], [/story/i, 'Story payoff'],
  [/value/i, 'Key insight'], [/relatable/i, 'Relatable moment'],
];
export const triggerCategory = (t = '') => (TRIGGER_CAT.find(([re]) => re.test(t)) || [null, 'Big reaction'])[1];

const s10 = (v) => Math.max(0, Math.min(10, Number(v) || 0));
const str = (v, n = 200) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

// Claude's answer → { report, moments } in the app's moment shape. Timestamps are checked against the video;
// clips under 45/70 are dropped (the brief's bar), so nothing weak is padded in.
export function parseViral(txt, duration, { maxLen = 60, minLen = 8 } = {}) {
  const m = String(txt || '').match(/\{[\s\S]*\}/);
  if (!m) return { report: { ok: false, warnings: ['The AI answer had no JSON — used on-device detection instead.'] }, moments: [] };
  let j; try { j = JSON.parse(m[0]); } catch { return { report: { ok: false, warnings: ['The AI answer could not be read — used on-device detection instead.'] }, moments: [] }; }
  const warnings = (Array.isArray(j.warnings) ? j.warnings : []).map((w) => str(w, 300)).filter(Boolean);
  const vt = str(j.video_type, 20).toUpperCase();
  const report = { ok: true, videoType: TYPES.includes(vt) ? vt : 'OTHER', clippability: /^(high|medium|low)$/i.test(j.clippability || '') ? j.clippability.toLowerCase() : null, warnings };
  const moments = [];
  let dropped = 0;
  for (const c of (Array.isArray(j.clips) ? j.clips : []).slice(0, 10)) {
    const start = toSec(c.start), end0 = toSec(c.end);
    if (!(start >= 0 && start < duration && end0 > start)) { dropped++; continue; }
    const end = Math.min(end0, duration, start + maxLen);
    if (end - start < minLen) { dropped++; continue; }
    const sc = {}; for (const k of SCORE_KEYS) sc[k] = s10(c.scores?.[k]);
    const total = SCORE_KEYS.reduce((a, k) => a + sc[k], 0); // recomputed: never trust a stated total
    if (total < 45) { dropped++; continue; }
    const peak0 = toSec(c.reveal_or_punchline_at);
    const peak = peak0 >= start && peak0 <= end ? peak0 : (start + end) / 2;
    const co = c.cold_open && toSec(c.cold_open.start), ce = c.cold_open && toSec(c.cold_open.end);
    const coldOpen = co >= 0 && ce > co && ce - co <= 4 && ce <= duration && (co >= end - 0.2 || co > start + 1.5) ? { start: co, end: ce } : null;
    const titles = (Array.isArray(c.title_bar_options) ? c.title_bar_options : []).map((t) => str(t, 60).toUpperCase()).filter(Boolean).slice(0, 3);
    const action = /^(save|share|comment|rewatch)$/i.test(c.target_action || '') ? c.target_action.toLowerCase() : null;
    const viral = {
      trigger: str(c.trigger, 40), scores: { ...sc, total }, action, storyLine: str(c.story_line, 200), titles, coldOpen,
      nameTags: (Array.isArray(c.name_tags) ? c.name_tags : []).map((n) => ({ name: str(n?.name, 40), at: toSec(n?.first_appears) })).filter((n) => n.name).slice(0, 6),
      highlight: (Array.isArray(c.highlight_words) ? c.highlight_words : []).map((w) => str(w, 40)).filter(Boolean).slice(0, 12),
      broll: (Array.isArray(c.broll) ? c.broll : []).map((b) => ({ src: toSec(b?.source_time), at: toSec(b?.insert_at), note: str(b?.note, 120) })).filter((b) => b.note).slice(0, 6),
      cuts: (Array.isArray(c.cuts) ? c.cuts : []).map((x) => ({ start: toSec(x?.start), end: toSec(x?.end), note: str(x?.note, 120) })).filter((x) => isFinite(x.start) && isFinite(x.end)).slice(0, 20),
      postCaption: str(c.post_caption, 400),
      rules: { lengthOk: c.rules_check?.length_ok !== false, fair: c.rules_check?.fair_context !== false, campaignOk: c.rules_check?.campaign_rules_ok !== false, notes: str(c.rules_check?.notes, 300) },
    };
    // the app's 0–100 dimensions, from the brief's 0–10 scores
    moments.push({
      start, end, peak, shape: 'emotion', category: triggerCategory(viral.trigger), title: titles[0] || '', reason: viral.storyLine,
      hook: sc.hook * 10, payoff: sc.trigger * 10, share: sc.debate_share * 10, visual: sc.visual * 10, context: sc.self_contained * 10,
      relate: sc.faces_relatable * 10, retention: Math.round((sc.hook + sc.self_contained) * 5), entertainment: Math.round((sc.trigger + sc.trend) * 5), confidence: Math.round((total / 70) * 100),
      hook_t: start, payoff_t: peak, viral,
    });
  }
  if (dropped) warnings.push(`${dropped} suggested clip${dropped > 1 ? 's were' : ' was'} left out (timestamps outside the video, too short, or under 45/70).`);
  moments.sort((a, b) => b.viral.scores.total - a.viral.scores.total);
  return { report, moments };
}
