// Search-friendly titles and hashtags for each clip.
// On-device: keywords from what is said in the clip (weighted against the whole video) and from the
// video's title, put into proven title shapes (keyword first, under 60 characters, a hook, no false claims).
// With a Claude key: Claude writes them from the clip's transcript. Hashtags are chosen for relevance to
// the clip — the app has no trending data, so it never claims a tag is trending.
import { netFetch } from './store.js';

const STOP = new Set(`a about above after again against all am an and any are aren't as at be because been before being below between both but by can can't cannot could couldn't did didn't do does doesn't doing don't down during each few for from further had hadn't has hasn't have haven't having he he'd he'll he's her here here's hers herself him himself his how how's i i'd i'll i'm i've if in into is isn't it it's its itself let's me more most mustn't my myself no nor not of off on once only or other ought our ours ourselves out over own same shan't she she'd she'll she's should shouldn't so some such than that that's the their theirs them themselves then there there's these they they'd they'll they're they've this those through to too under until up very was wasn't we we'd we'll we're we've were weren't what what's when when's where where's which while who who's whom why why's with won't would wouldn't you you'd you'll you're you've your yours yourself yourselves
yeah yes okay ok like just really gonna gotta wanna kinda sorta um uh oh hey right well actually literally basically thing things stuff guy guys get got go going went come came know think said say says mean dont im thats youre cant wont didnt doesnt isnt whats lot little much many something anything everything nothing someone everyone one two also even still back way time now then here there today make made take took look see saw want need tell told give gave put let feel felt good great nice cool bad new old big small sure maybe probably first last next ever never always
thank thanks please sorry hello hi bye haha lol lmao omg wow whoa damn dude bro man yo huh hmm ah aw ooh yay nah yep nope wait
seriously honestly totally absolutely definitely exactly obviously apparently anyway anyways though although however whatever whenever
happened happen happens happening doing done saying talking thinking looking trying getting making taking coming knowing seeing
people person day days week year years kind sort part place point reason fact question answer idea case side end start world life
call called keep kept start started stop stopped try tried use used work worked worked find found leave left turn turned show showed
able around away else enough every few instead later least less long might must once other others own quite rather since soon
than together whole yet ago already almost along also another anybody anyone anywhere became become becomes behind beside besides
biggest best worst better worse most least more less same different real right wrong true false okay fine love hate
zero three four five six seven eight nine ten eleven twelve twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion half
without within single every whole upon onto toward towards nowhere somewhere believe guess`.split(/\s+/));
const VERBS = new Set('bought buy buys buying sold sell selling tried try trying tested test testing made make making built build building drove drive driving got get getting spent spend spending won win winning lost lose losing react reacting reacts rated rating ranked ranking surprised surprising surprise gave give giving gifted gifting visited visiting reviewed reviewing review unboxing unboxed opened opening ate eating cooked cooking played playing challenged challenge vs my our his her their this these that the a an i we me'.split(' '));
const weak = (k) => STOP.has(k) || /ly$/.test(k) || k.length < 3;

const TYPE_TAGS = {
  funny: ['funny', 'comedy', 'funnymoments'], hype: ['hype', 'insane', 'reaction'], hottake: ['hottake', 'unpopularopinion', 'debate'],
  insight: ['advice', 'motivation', 'lifelessons'], story: ['storytime', 'story', 'crazystory'], emotional: ['emotional', 'wholesome', 'real'],
  reaction: ['reaction', 'shocked', 'reactionvideo'], action: ['highlights', 'insane', 'clutch'], compilation: ['bestmoments', 'compilation', 'top5'],
};
const TYPE_HOOK = {
  funny: 'funniest moment', hype: 'craziest moment', hottake: 'hot take', insight: 'best advice', story: 'the full story',
  emotional: 'emotional moment', reaction: 'the reaction', action: 'best moment', compilation: 'best moments ranked',
};

const CAPTION_ASK = {
  funny: 'send this to the friend who would do this 😭', reaction: 'how would you react? 😳', hottake: 'agree or disagree?', insight: 'save this for later',
  story: 'would you have done the same?', emotional: 'send this to someone who needs it', hype: 'how is this even possible? 😱', action: 'how is this even possible? 😱', compilation: 'which one was the best?',
};
const clean = (w) => w.toLowerCase().replace(/[’']/g, "'").replace(/^[^\w$#]+|[^\w%]+$/g, '');
const titleCase = (s) => s.replace(/(?<![\w’'])([a-z])/g, (m) => m.toUpperCase()).replace(/\b(A|An|And|Or|The|Of|To|In|On|At|For|With|Vs)\b(?!$)/g, (m, x, i) => (i ? m.toLowerCase() : m));
const tagify = (s) => '#' + s.toLowerCase().replace(/[^a-z0-9]+/g, '');

function wordsIn(tr, t0, t1) {
  if (tr?.words?.length) return tr.words.filter((w) => w.t0 >= t0 - 0.1 && w.t1 <= t1 + 0.1).map((w) => w.w);
  return (tr?.segments || []).filter((s) => s.t1 > t0 && s.t0 < t1).flatMap((s) => s.text.split(/\s+/));
}

// Keywords and two-word phrases ranked by how specific they are to this clip.
function keywords(clipWords, allWords, videoTitle) {
  const df = new Map(); for (const w of allWords) { const k = clean(w); if (k) df.set(k, (df.get(k) || 0) + 1); }
  const titleSet = new Set((videoTitle || '').split(/[\s_\-|:]+/).map(clean).filter((k) => k && !STOP.has(k)));
  const tf = new Map(), cap = new Set();
  clipWords.forEach((w, i) => {
    const k = clean(w); if (!k || (weak(k) && !/\d/.test(k))) return;
    tf.set(k, (tf.get(k) || 0) + 1);
    if (i && /^[A-Z][a-z]/.test(w)) cap.add(k);
  });
  const N = allWords.length || 1;
  const score = (k) => (tf.get(k) || 0) * Math.log(1 + N / ((df.get(k) || 0) + 1)) * (titleSet.has(k) ? 2.2 : 1) * (cap.has(k) ? 1.5 : 1) * (/\d/.test(k) ? 1.3 : 1);
  const singles = [...tf.keys()].map((k) => [k, score(k)]).sort((a, b) => b[1] - a[1]);
  // bigrams that appear in the clip or the video title ("porsche 911", "turbo s")
  const bi = new Map(), seq = clipWords.map(clean);
  for (let i = 0; i + 1 < seq.length; i++) { const a = seq[i], b = seq[i + 1]; if (!a || !b || weak(a) || (weak(b) && !/\d/.test(b))) continue; const k = `${a} ${b}`; bi.set(k, (bi.get(k) || 0) + 1); }
  const tt = (videoTitle || '').split(/[\s_\-|:]+/).map(clean).filter(Boolean);
  for (let i = 0; i + 1 < tt.length; i++) if (!weak(tt[i]) && !VERBS.has(tt[i]) && !/^\d+$/.test(tt[i]) && !STOP.has(tt[i + 1]) && !/^\d{1,3}$/.test(tt[i + 1])) bi.set(`${tt[i]} ${tt[i + 1]}`, (bi.get(`${tt[i]} ${tt[i + 1]}`) || 0) + 1.5);
  const pairs = [...bi.entries()].filter(([k, n]) => n >= 1.5 && !/^\S*\d/.test(k) && k.split(' ')[1].length >= 3).map(([k, n]) => [k, n * (score(k.split(' ')[0]) + score(k.split(' ')[1]) + 1)]).sort((a, b) => b[1] - a[1]);
  // the video's subject from its title ("Porsche 911 Turbo S"): the longest run of content words
  const runs = []; let run = [];
  for (const w of (videoTitle || '').split(/[\s_|:]+/)) {
    const k = clean(w);
    const lead = !run.length && (/^[$£€]?[\d,.]+[km]?$/i.test(w) || VERBS.has(k)); // a subject doesn't start with a price or a verb
    if (k && !lead && !VERBS.has(k) && (!weak(k) || /\d/.test(k) || (run.length && k.length <= 2))) run.push(w.replace(/[^\w$%,.'-]/g, ''));
    else { if (run.length) runs.push(run); run = []; }
  }
  if (run.length) runs.push(run);
  const subject = runs.map((r) => r.slice(0, 5)).sort((a, b) => b.length - a.length)[0]?.join(' ') || '';
  const strong = (k) => k && (cap.has(k) || titleSet.has(k) || /\d/.test(k) || (k.length >= 5 && (tf.get(k) || 0) >= 2));
  return { singles: singles.map((x) => x[0]), pairs: pairs.map((x) => x[0]), titleSet, subject: subject.length >= 4 ? subject : '', strong };
}

// Best spoken line of the clip, trimmed to a punchy quote.
function bestLine(clip, tr, K) {
  const segs = (tr?.segments || []).filter((s) => s.t1 > clip.start && s.t0 < clip.end);
  const cands = segs.flatMap((s) => s.text.split(/(?<=[.!?])\s+/).map((x) => ({ x: x.replace(/^["“”]+|["“”]+$/g, '').trim(), t: (s.t0 + s.t1) / 2 })));
  const sc = (c) => {
    const ws = c.x.split(/\s+/), n = ws.length;
    const content = ws.map(clean).filter((k) => k && !weak(k)).length;
    return content * 1.2 + (/[!?]$/.test(c.x) ? 1 : 0) + (n >= 4 && n <= 11 ? 1.5 : n < 4 ? -1 : 0) + ws.map(clean).filter((k) => K?.strong(k)).length * 1.5 - Math.abs(c.t - clip.peak) / 15;
  };
  let line = cands.filter((c) => c.x.split(/\s+/).length >= 3).sort((a, b) => sc(b) - sc(a))[0]?.x || (clip.title || '').replace(/^["“”]+|["“”…]+$/g, '');
  return line.replace(/[.,;:]+$/, '');
}
// fits a quote into n characters: whole sentence, else its first clause, else cut with an ellipsis
function shortQuote(q, n) {
  if (q.length <= n) return q;
  const clause = q.split(/(?<=[,;:—–])\s+/)[0].replace(/[,;:—–]+$/, '');
  if (clause.length <= n && clause.length >= n * 0.55 && clause.split(' ').length >= 3) return clause;
  return fit(q, n);
}

const fit = (s, n = 60) => (s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…');

export function localSeo(clip, { project, tr }) {
  const all = tr?.words?.length ? tr.words.map((w) => w.w) : (tr?.segments || []).flatMap((s) => s.text.split(/\s+/));
  const cw = wordsIn(tr, clip.start, clip.end);
  const vt = (project?.title || '').replace(/\s+/g, ' ').trim();
  const K = keywords(cw, all, vt);
  const type = clip.type || 'funny';
  const quote = bestLine(clip, tr, K);
  const hook = TYPE_HOOK[type] || 'best moment';
  // topic: the video's subject when it has one (that's what people search), else a strong keyword from the clip
  const clipKw = K.pairs.find((p) => p.split(' ').some((k) => K.strong(k))) || K.singles.find((k) => K.strong(k));
  const topicRaw = K.subject || clipKw || '';
  const topic = /[A-Z]/.test(topicRaw) ? topicRaw : titleCase(topicRaw);
  const Q = quote ? quote[0].toUpperCase() + quote.slice(1) : '';
  const room = Math.max(24, 56 - topic.length);
  const cands = [
    topic && Q && `${topic}: “${shortQuote(Q, room)}”`,
    topic && Q && `“${shortQuote(Q, room)}” | ${topic}`,
    Q && `“${shortQuote(Q, 56)}”`,
    Q && /[!?]$/.test(Q) && `${Q}`,
    topic && `${topic} — ${hook}`,
    topic && clipKw && K.subject && !K.titleSet.has(clipKw.split(' ')[0]) && !/\d/.test(clipKw) && `${topic}: the ${clipKw} ${type === 'story' ? 'story' : 'moment'}`,
  ].filter(Boolean).map((t) => fit(t.replace(/\s+/g, ' ').trim()));
  // score: length sweet spot 35–60, subject/keyword in the first 30 characters, a spoken hook
  const kw = (topicRaw.split(' ')[0] || '').toLowerCase();
  const rank = (t) => (t.length >= 35 && t.length <= 60 ? 2 : t.length >= 25 ? 1 : 0.3) + (kw && t.toLowerCase().slice(0, 30).includes(kw) ? 2 : 0) + (/“/.test(t) ? 0.8 : 0) + (/[?!]/.test(t) ? 0.4 : 0) - (/…/.test(t) ? 1.6 : 0);
  const titles = [...new Set(cands)].sort((a, b) => rank(b) - rank(a));
  // hashtags: specific (clip phrases/keywords, video title) → category → format
  const tags = [];
  const add = (t, why) => { const k = tagify(t); if (k.length > 3 && k.length <= 22 && !/^#\d+$/.test(k) && !tags.some((x) => x.tag === k)) tags.push({ tag: k, why }); };
  K.pairs.filter((p) => !K.titleSet.has(p.split(' ')[0]) || K.titleSet.has(p.split(' ')[1])).slice(0, 2).forEach((p) => add(p, 'said in this clip'));
  K.singles.filter((k) => K.strong(k) && k.length > 3).slice(0, 2).forEach((k) => add(k, 'key word in this clip'));
  if (K.subject) { add(K.subject.replace(/\s+\S{1,2}$/, ''), 'the video’s subject'); }
  K.singles.filter((k) => k.length > 3 && !VERBS.has(k) && !/(ed|ing)$/.test(k)).slice(0, 4).forEach((k) => add(k, K.titleSet.has(k) ? 'in the video title and this clip' : 'said in this clip'));
  [...K.titleSet].filter((k) => k.length > 3 && !/^\d+$/.test(k) && !VERBS.has(k) && !weak(k)).slice(0, 3).forEach((k) => add(k, 'from the video title'));
  if (project?.source?.author) add(project.source.author, 'channel name');
  (TYPE_TAGS[type] || TYPE_TAGS.funny).forEach((t) => add(t, `${type === 'compilation' ? 'ranking' : type} clip`));
  ['shorts', 'viral', 'fyp'].forEach((t) => add(t, 'short-form format tag'));
  // caption: a comment-inviting first line for the kind of clip, then a short bit of context
  const ask = clip.genre === 'finance' ? 'save this for later 💰' : CAPTION_ASK[type] || 'thoughts? 👀';
  const ctx = Q ? `“${fit(Q, 90)}”` : vt.length > 4 ? `from “${fit(vt, 70)}”${project?.source?.author ? ` · ${project.source.author}` : ''}` : '';
  const desc = [ask, ctx].filter(Boolean).join('\n');
  return { title: titles[0] || clip.title, alts: titles.slice(1, 4), description: desc, tags: tags.slice(0, 14), source: 'local' };
}

// The hook-caption writer's brief (system prompt): an on-screen hook, a post caption, a YouTube title
// and hashtags for each clip, true to what happens in it, with the campaign's required text kept exactly.
export const HOOK_SYSTEM = `# SYSTEM PROMPT: VIRAL HOOK CAPTION WRITER

You write viral hook captions for short-form clips (TikTok, Instagram Reels, YouTube Shorts). For every clip the app gives you (transcript, timestamps, content type, people in it, campaign rules, platform), write:
1. ON-SCREEN HOOK: the text shown at the top of the video for the whole clip
2. POST CAPTION: the text under the post
Never ask questions. If info is missing, write the best caption you can from what's available and note it in "warnings".

## 1. Find the hook angle first
Before writing, identify the clip's strongest angle (pick one):
- CONTRAST: "Everyone does X, they did Y"
- HOT TAKE: a bold opinion said in the clip
- WARNING: "you're not safe", "stop doing this"
- REVEAL: a price, a number, a surprise, a first look
- REACTION: someone's shock, laugh or anger
- CONFLICT: a callout or an awkward moment
- STORY: something happened with a twist
- VALUE: a tip, a number, a secret ("nobody tells you this")
- CURIOSITY: a question the viewer needs answered
The hook must be TRUE to what happens in the clip. Never promise something the clip doesn't deliver.

## 2. On-screen hook rules
- 3-7 words, ALL CAPS, max 1 emoji at the end (💀 😭 😳 🔥 🐐 💰 👀)
- Say what it MEANS, not what happens: an opinion, warning, verdict or tease
- Use names only if the person is named in the clip or its title
- No hashtags or links in the on-screen hook

Formulas (adapt, don't copy word for word):
- "[NAME] HAS REAL TASTE 💀"
- "HE WASN'T READY FOR THIS 😭"
- "NOBODY TALKS ABOUT THIS 💰"
- "STREAMERS AREN'T SAFE ANYMORE 😳"
- "THIS IS WHY YOU'RE BROKE"
- "SHE SAID IT TO HIS FACE 😳"
- "WAIT FOR [NAME]'S REACTION 👀" (only if the reaction is clearly worth it)
- "HE'S DIFFERENT 🐐"
- "THE WAY HE SAID THIS 💀"

Bad (descriptive): "Kai talks about copyright" / "Funny stream moment" / "Marlon buys a BMW"

## 3. Post caption rules
- Line 1 (the hook line, under 80 characters): a question, bold claim or open loop that makes people comment. Examples: "Real taste or nah? 👀" / "Is he right about this?" / "Tag someone who needs to hear this"
- Line 2 (optional, under 100 characters): a short bit of context only if the clip needs it
- Line 3: the campaign's required text, @mentions, links and tags, exactly as given
- Disclosure: add #ad or the platform's paid-partnership label if the campaign or platform requires it
- Hashtags: 3-5 maximum. 1-2 broad (e.g. #fyp only if allowed), 2-3 specific (creator name, topic, niche). Campaign-required hashtags count first.
- No spam phrases ("follow for more", "link in bio") unless the campaign requires them

## 4. Content-type style
- FUNNY: playful, an inside joke, 😭/💀. Caption invites a tag: "send this to the friend who..."
- DRAMA: neutral but spicy, never take sides unfairly. Caption asks "who's right?"
- PODCAST / HOT TAKE: quote or paraphrase the take as the hook. Caption: "agree or disagree?"
- FINANCE: specific number or result, calm tone, no hype emojis except 💰. Caption invites a save: "save this for later". Never promise guaranteed returns.
- MOTIVATION: identity hook ("if you're stuck, watch this"). Caption invites a save or share.
- GAMING: skill or disbelief ("1 in a million 😱"). Caption: "how did he do that?"
- LUXURY: verdict or price contrast. Caption: "worth it or nah?"
- SPORTS: "he's different 🐐" or debate. Caption: "who's better?"
- EDUCATION: curiosity question. Caption: "did you know this?"

## 5. Platform tweaks
- TikTok: casual, lowercase allowed in the post caption, short.
- Instagram Reels: slightly more polished. A question in line 1 works best.
- YouTube Shorts: also write a TITLE (under 60 characters) that works as the hook plus the creator name if known. The post caption can be shorter.

## 6. A/B options
Give 3 on-screen hook options, each using a DIFFERENT angle (e.g. contrast / hot take / curiosity), and pick the best. Give 2 post-caption options.

## 7. Rules
- Campaign rules always win (required text, tags, links, banned words).
- No misleading or false claims, fake quotes, or words put in someone's mouth.
- No hate, slurs, harassment or sexual content. Nothing about minors that could harm them.
- Don't name people who aren't identified in the clip or its title.

## 8. Output (JSON)
{
  "warnings": [],
  "angle": "",
  "onscreen_hook_options": ["", "", ""],
  "best_onscreen_hook": "",
  "post_caption_options": ["", ""],
  "best_post_caption": "",
  "youtube_title": "",
  "hashtags": [],
  "required_campaign_text_included": true
}`;

const PLAT_NAME = { tiktok: 'TikTok', reels: 'Instagram Reels', shorts: 'YouTube Shorts', youtube: 'YouTube Shorts' };
const TYPE_NAME = { funny: 'FUNNY', hype: 'GAMING / hype', hottake: 'PODCAST / HOT TAKE', insight: 'EDUCATION / MOTIVATION', story: 'STORY', emotional: 'MOTIVATION / emotional', reaction: 'FUNNY / reaction', action: 'GAMING / SPORTS highlight', compilation: 'compilation' };
const ts = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

// The campaign the user has picked in Earn (if any): its name, required text and banned items.
async function activeCampaign() {
  try { const { earnData, requiredBits } = await import('./campaigns.js'); const d = await earnData(); const c = d.campaigns.find((x) => x.chosen); return c ? { c, need: requiredBits(c.f) } : null; } catch { return null; }
}

// Claude: one request for all clips of a video, written by the hook-caption writer.
export async function claudeSeo(clips, { project, tr, settings }) {
  const plat = PLAT_NAME[project.setup?.platform] || 'TikTok';
  const camp = await activeCampaign();
  const items = clips.map((c, i) => {
    const lines = (tr?.segments || []).filter((s) => s.t1 > c.start && s.t0 < c.end).map((s) => `[${ts(Math.max(0, s.t0 - c.start))}]${s.speaker != null ? ` S${s.speaker + 1}:` : ''} ${s.text}`).join('\n').slice(0, 2000);
    const people = c.people?.length ? `${c.people.length} on camera` : 'unknown';
    return `### Clip ${i}\nContent type: ${TYPE_NAME[c.type] || c.type || 'unknown'}${c.genre === 'finance' ? ' (FINANCE)' : ''}\nLength: ${Math.round(c.end - c.start)}s · People: ${people}\nWhat the app saw: ${c.title || ''}${c.category ? ` (${c.category})` : ''}\nTranscript:\n${lines || '(no transcript)'}`;
  }).join('\n\n');
  const user = `Platform: ${plat}
Source video title: "${project.title}"${project.source?.author ? `\nCreator / channel: ${project.source.author}` : ''}
Campaign: ${camp ? `"${camp.c.f.name}"\nRequired text (include exactly, in line 3 of every caption): ${camp.need.join(' ')}${camp.c.f.banned?.length ? `\nBanned: ${camp.c.f.banned.slice(0, 6).join(' / ')}` : ''}${camp.c.raw ? `\nCampaign rules text:\n"""${camp.c.raw.slice(0, 3000)}"""` : ''}` : 'none (no campaign rules; no required text)'}

${items}

Write the output for EVERY clip. Return ONLY JSON: {"clips":[{"i":0, ...the fields from section 8}]}`;
  const r = await netFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': settings.claudeKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: settings.claudeModel || 'claude-opus-5-5', max_tokens: 1200 + 700 * clips.length, system: HOOK_SYSTEM, messages: [{ role: 'user', content: user }] }),
  });
  if (!r.ok) throw new Error(`Claude request failed (${r.status})`);
  const j = await r.json();
  const m = (j.content?.map((c) => c.text || '').join('') || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('No captions returned');
  const out = JSON.parse(m[0]).clips || [];
  // whatever the model wrote, every caption carries the campaign's required text
  if (camp) for (const o of out) for (const k of ['best_post_caption']) if (o[k]) { const miss = camp.need.filter((b) => !o[k].toLowerCase().includes(b.toLowerCase())); if (miss.length) { o[k] = `${o[k].trimEnd()}\n${miss.join(' ')}`; o.required_campaign_text_included = false; } }
  if (camp) for (const o of out) o.post_caption_options = (o.post_caption_options || []).map((t) => { const miss = camp.need.filter((b) => !t.toLowerCase().includes(b.toLowerCase())); return miss.length ? `${t.trimEnd()}\n${miss.join(' ')}` : t; });
  return out;
}

// On-screen hook text: caps, no hashtags or links, at most one emoji at the end, 7 words
export const cleanHook = (t) => {
  let s = String(t || '').replace(/https?:\/\/\S+|#\S+/g, '').replace(/\s+/g, ' ').trim();
  const em = s.match(/\p{Extended_Pictographic}/gu) || [];
  s = s.replace(/[\p{Extended_Pictographic}️‍]/gu, '').trim().split(' ').slice(0, 9).join(' ').toUpperCase();
  return s ? (em.length ? `${s} ${em.at(-1)}` : s) : '';
};

// Fills clip.seo for every clip (Claude when a key is set, on-device otherwise). Keeps the user's picks.
export async function seoForClips(clips, { project, tr, settings }, onLog) {
  for (const c of clips) {
    const prev = c.seo;
    c.seo = localSeo(c, { project, tr });
    if (prev?.picked?.length) { c.seo.picked = prev.picked; c.seo.userPicked = true; }
    if (prev?.custom) { c.seo.title = prev.title; c.seo.custom = true; }
  }
  if (settings?.claudeKey && tr) {
    try {
      const out = await claudeSeo(clips, { project, tr, settings });
      for (const o of out) {
        const c = clips[o.i]; if (!c) continue;
        const best = cleanHook(o.best_onscreen_hook), opts = [best, ...(o.onscreen_hook_options || []).map(cleanHook)].filter((x, k, a) => x && a.indexOf(x) === k).slice(0, 3);
        const caption = String(o.best_post_caption || '').trim();
        if (!best && !caption) continue;
        const tags = (o.hashtags || []).map((t) => tagify(t)).filter((t) => t.length > 2).map((tag) => ({ tag, why: 'chosen by the caption writer for this clip' }));
        const title = o.youtube_title ? fit(String(o.youtube_title).trim(), 70) : c.seo.title;
        Object.assign(c.seo, {
          title: c.seo.custom ? c.seo.title : title, alts: [...new Set([c.seo.title, ...c.seo.alts].filter((t) => t && t !== title))].slice(0, 3),
          description: c.seo.customDesc ? c.seo.description : caption || c.seo.description, captionAlts: (o.post_caption_options || []).filter(Boolean).slice(0, 2),
          tags: [...tags, ...c.seo.tags.filter((x) => !tags.some((y) => y.tag === x.tag))].slice(0, 16), source: 'claude',
          hook: opts.length ? { best: opts[0], options: opts, angle: String(o.angle || '').slice(0, 30) } : null,
        });
        if (tags.length && !c.seo.userPicked) c.seo.picked = tags.slice(0, 5).map((t) => t.tag);
        for (const w of (o.warnings || []).slice(0, 2)) onLog?.(`Captions · clip ${o.i + 1}: ${String(w).slice(0, 140)}`);
      }
    } catch (e) { onLog?.(`Titles: ${e.message} — using on-device titles`); }
  }
  // the viral finder already wrote a comment-inviting post caption for this clip: use it as the description
  for (const c of clips) if (c.llm?.viral?.postCaption && !c.seo.customDesc && !c.seo.hook) c.seo.description = c.llm.viral.postCaption;
  for (const c of clips) if (!c.seo.picked?.length) c.seo.picked = c.seo.tags.slice(0, 3).map((t) => t.tag);
}

export const seoTitle = (c) => c.seo?.title || c.title;
export const seoText = (c) => { const d = c.seo?.description || '', low = d.toLowerCase(); return [seoTitle(c), d, (c.seo?.picked || []).filter((t) => !low.includes(String(t).toLowerCase())).join(' ')].filter(Boolean).join('\n\n'); };

// Every clip gets its own title, so exports never share a file name or a post title.
// A clash takes the clip's next unused alternative title; failing that, it is numbered.
const titleKey = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function uniqueTitles(clips) {
  const used = new Set(); let changed = 0;
  for (const c of clips || []) {
    const cur = seoTitle(c), k = titleKey(cur);
    if (!k) continue;
    if (!used.has(k)) { used.add(k); continue; }
    const alt = (c.seo?.alts || []).find((a) => a && !used.has(titleKey(a)));
    let t = alt;
    if (!t) { const stem = cur.replace(/\s+[—–-]\s+Part \d+$/, '').slice(0, 58).trim(); let n = 2; do t = `${stem} — Part ${n++}`; while (used.has(titleKey(t))); }
    used.add(titleKey(t)); changed++;
    if (c.seo) { c.seo.alts = (c.seo.alts || []).filter((a) => a !== t); c.seo.title = t; } else c.title = t;
  }
  return changed;
}
