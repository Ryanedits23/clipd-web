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
  const desc = [Q && `“${Q}”`, vt.length > 4 && `From “${fit(vt, 60)}”${project?.source?.author ? ` by ${project.source.author}` : ''}.`].filter(Boolean).join(' — ');
  return { title: titles[0] || clip.title, alts: titles.slice(1, 4), description: desc, tags: tags.slice(0, 14), source: 'local' };
}

// Claude: one request for all clips of a video.
export async function claudeSeo(clips, { project, tr, settings }) {
  const items = clips.map((c, i) => `#${i} [${c.type}] ${(tr?.segments || []).filter((s) => s.t1 > c.start && s.t0 < c.end).map((s) => s.text).join(' ').slice(0, 1500)}`).join('\n\n');
  const prompt = `You write titles and hashtags for short vertical clips (TikTok, Reels, YouTube Shorts) cut from the video "${project.title}"${project.source?.author ? ` by ${project.source.author}` : ''}.
For each clip below, write:
- "title": the best search-optimised title — main keyword (who/what) in the first 30 characters, 35–60 characters, a hook that makes people want to watch, honest (no claims the clip doesn't support), no ALL CAPS, at most one emoji.
- "alts": 3 alternative titles in different styles (quote, question, statement).
- "description": one or two sentences with the main keywords, for the caption box.
- "tags": 12 hashtags ranked by relevance to THIS clip: specific (people, topics, things named) first, then niche, then broad. Lowercase, no spaces. Do not claim anything is trending.
Clips:
${items}
Return ONLY JSON: {"clips":[{"i":0,"title":"","alts":["","",""],"description":"","tags":["#..."]}]}`;
  const r = await netFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': settings.claudeKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: settings.claudeModel || 'claude-opus-5-5', max_tokens: 4000, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!r.ok) throw new Error(`Claude request failed (${r.status})`);
  const j = await r.json();
  const m = (j.content?.map((c) => c.text || '').join('') || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('No titles returned');
  return JSON.parse(m[0]).clips || [];
}

// Fills clip.seo for every clip (Claude when a key is set, on-device otherwise). Keeps the user's picks.
export async function seoForClips(clips, { project, tr, settings }, onLog) {
  for (const c of clips) {
    const prev = c.seo;
    c.seo = localSeo(c, { project, tr });
    if (prev?.picked?.length) c.seo.picked = prev.picked;
    if (prev?.custom) { c.seo.title = prev.title; c.seo.custom = true; }
  }
  if (settings?.claudeKey && tr) {
    try {
      const out = await claudeSeo(clips, { project, tr, settings });
      for (const o of out) {
        const c = clips[o.i]; if (!c || !o.title) continue;
        const tags = (o.tags || []).map((t) => tagify(t)).filter((t) => t.length > 2).map((tag) => ({ tag, why: 'chosen by Claude for this clip' }));
        Object.assign(c.seo, { title: c.seo.custom ? c.seo.title : fit(o.title, 70), alts: (o.alts || []).slice(0, 3), description: o.description || c.seo.description, tags: [...tags, ...c.seo.tags.filter((x) => !tags.some((y) => y.tag === x.tag))].slice(0, 16), source: 'claude' });
      }
    } catch (e) { onLog?.(`Titles: ${e.message} — using on-device titles`); }
  }
  // the viral finder already wrote a comment-inviting post caption for this clip: use it as the description
  for (const c of clips) if (c.llm?.viral?.postCaption && !c.seo.customDesc) c.seo.description = c.llm.viral.postCaption;
  for (const c of clips) if (!c.seo.picked?.length) c.seo.picked = c.seo.tags.slice(0, 3).map((t) => t.tag);
}

export const seoTitle = (c) => c.seo?.title || c.title;
export const seoText = (c) => [seoTitle(c), c.seo?.description, (c.seo?.picked || []).join(' ')].filter(Boolean).join('\n\n');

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
