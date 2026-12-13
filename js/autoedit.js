// Turns a detected moment into a non-destructive edit description (EDL).
import { FR, CLIP_MIN, CLIP_MAX } from './analysis.js';
import { pickTrack, wantsMusic } from './music.js';
import { uid, clamp } from './ui.js';
import { SPEAKER_COLORS } from './speakers.js';
import { autoSfx } from './sfx.js';
import { state } from './store.js';
import { localRantPlan, shoutedWords } from './rantprompt.js';

// Default transition: the one chosen in Settings, otherwise one that suits the editing style
export function autoTransition(style, pick) {
  const set = pick && pick !== 'auto' ? pick : state.settings?.transition;
  if (set && set !== 'auto') return set;
  return style === 'minimal' ? 'cut' : style === 'natural' ? 'crossfade' : 'zoom';
}

export const STYLES = {
  minimal: { label: 'Minimal', gap: 1.2, keepPause: 1.2, punch: 0, punchZoom: 1, captions: 'minimal' },
  natural: { label: 'Natural', gap: 0.55, keepPause: 0.75, punch: 1, punchZoom: 1.08, captions: 'clean' },
  viral: { label: 'Viral', gap: 0.38, keepPause: 0.65, punch: 2, punchZoom: 1.18, captions: 'bold' },
  energy: { label: 'High energy', gap: 0.3, keepPause: 0.5, punch: 3, punchZoom: 1.25, captions: 'word' },
  meme: { label: 'Meme style', gap: 0.35, keepPause: 0.8, punch: 3, punchZoom: 1.35, captions: 'meme' },
  rant: { label: 'Streamer rant', gap: 0.3, keepPause: 0.3, punch: 3, punchZoom: 1.45, captions: 'word' },
};

export function autoStyle(clip) {
  const c = clip.category || '', t = clip.type;
  if (t === 'hype' || t === 'action' || /rage|chaotic|fail/i.test(c)) return 'energy';
  if (/meme|unintentional|misunderstanding/i.test(c)) return 'meme';
  if (t === 'emotional' || t === 'insight' || t === 'story' || /awkward|sarcasm|relatable/i.test(c)) return 'natural';
  if ((clip.scores?.total ?? 0) >= 70) return 'viral';
  return 'natural';
}

export const ASPECTS = { '9:16': [1080, 1920], '16:9': [1920, 1080], '1:1': [1080, 1080], '4:5': [1080, 1350] };

export const FONTS = ['Montserrat', 'Poppins', 'Anton', 'Bebas Neue', 'Luckiest Guy', 'Bangers', 'Permanent Marker', 'Inter', 'Impact', 'Georgia'];
export const fontStack = (f) => f === 'Impact' ? 'Impact, "Arial Black", sans-serif' : f === 'Georgia' ? 'Georgia, serif' : `"${f}", Inter, system-ui, sans-serif`;

// Caption styles modelled on the viral references (stream highlights + ranking compilations).
// hotColor:false = the spoken word doesn't change colour (emphasised words do). tags = *LAUGHS*-style sound tags.
export const CAPTION_PRESETS = {
  // Manual editor default: bold white words, thick black outline, no box behind them
  outlineBold: { label: 'Bold outline', font: 'Montserrat', size: 84, weight: 900, color: '#FFFFFF', highlight: '#FFFFFF', outline: 12, shadow: 0, bg: 'none', anim: 'none', mode: 'chunk', upper: false, hotColor: false, maxWords: 3 },
  stream: { label: 'Stream pop', font: 'Anton', size: 92, weight: 400, color: '#FFFFFF', highlight: '#FFE500', outline: 7, shadow: 12, bg: 'none', anim: 'pop', mode: 'word', upper: true, hotColor: false, tags: true },
  streamBox: { label: 'Stream box', font: 'Anton', size: 86, weight: 400, color: '#FFE500', highlight: '#FFE500', outline: 0, shadow: 0, bg: 'box', bgColor: 'rgba(10,10,10,.92)', anim: 'pop', mode: 'word', upper: true, hotColor: false, tags: true },
  streamDuo: { label: 'Stream duo', font: 'Anton', size: 84, weight: 400, color: '#FFFFFF', highlight: '#FFE500', outline: 7, shadow: 12, bg: 'none', anim: 'pop', mode: 'chunk', upper: true, hotColor: false, tags: true, maxWords: 2 },
  bigWord: { label: 'Big word', font: 'Montserrat', size: 96, weight: 900, color: '#FFFFFF', highlight: '#FFE500', outline: 9, shadow: 16, bg: 'none', anim: 'zoom', mode: 'word', upper: true, hotColor: false },
  ranking: { label: 'Clean cyan', font: 'Montserrat', size: 62, weight: 700, color: '#FFFFFF', highlight: '#2EE6D6', outline: 0, shadow: 18, bg: 'none', anim: 'fade', mode: 'chunk', upper: false, hotColor: false },
  // Motivation / finance: small heavy uppercase lines with a soft glow; money in green, key words in colour
  financeBold: { label: 'Finance glow', font: 'Montserrat', size: 62, weight: 900, color: '#FFFFFF', highlight: '#3CFF6B', outline: 0, shadow: 22, bg: 'none', anim: 'blur', mode: 'chunk', maxWords: 4, upper: true, hotColor: false, keywords: true },
  // Finance value: easy-to-read advice — short bold lines, the word being said on a green pill, money and numbers in green
  financeValue: { label: 'Finance value', font: 'Montserrat', size: 70, weight: 800, color: '#FFFFFF', highlight: '#FFFFFF', wordBox: '#12A150', outline: 0, shadow: 16, bg: 'none', anim: 'pop', mode: 'chunk', maxWords: 3, upper: false, money: true },
  // Story headline: one italic word at a time, colours rotate, thick black outline
  storyWord: { label: 'Story word', font: 'Montserrat', size: 64, weight: 900, italic: true, color: '#FFFFFF', highlight: '#FFF000', outline: 10, shadow: 10, bg: 'none', anim: 'pop', mode: 'word', upper: false, hotColor: false, rotate: ['#FFF000', '#39E64B', '#FFFFFF', '#3DE0FF'], tags: true },
  // Streamer rant: 1-2 huge condensed words at chest height, white with a dark outline, quick 90% → 100% pop
  rant: { label: 'Rant', font: 'Anton', size: 132, weight: 400, color: '#FFFFFF', highlight: '#FFFFFF', outline: 9, shadow: 10, bg: 'none', anim: 'pop', popFrom: 0.9, popT: 0.1, mode: 'chunk', maxWords: 2, upper: true, hotColor: false },
  // Gaming: one small heavy word at a time, yellow with a thin black outline, low on the gameplay
  // measured from the gaming reference: Montserrat ExtraBold 50 px, lowercase, no outline, dense black halo,
  // colours green / yellow / white / cyan in turn, 10 px right of centre, baseline at 87% height, springy pop
  gameWord: { label: 'Gaming word', font: 'Montserrat', size: 50, weight: 800, color: '#FFFFFF', highlight: '#FFFFFF', outline: 0, shadow: 24, shadowCol: 'rgba(0,0,0,.95)', shadowY: 0, shadowPasses: 5, bg: 'none', anim: 'spring', mode: 'word', upper: false, hotColor: false, tags: false, rotate: ['#37FF00', '#00F5E6', '#FFFFFF', '#FFFF00'], offX: 0.0093, free: true },
  // Split reaction (measured from the reference): Bebas Neue 140 px caps, 1-2 words on the seam, white with a solid
  // 14 px black outline, opening line and key words in cyan, quick pop 80% -> 104% -> 100% in 0.1 s
  podWord: { label: 'Podcast clean', font: 'Inter', size: 69, weight: 700, color: '#FFFFFF', highlight: '#F9BA3A', outline: 0, shadow: 10, shadowCol: 'rgba(0,0,0,.45)', bg: 'none', anim: 'none', mode: 'chunk', maxWords: 4, upper: false, hotColor: false, emChunk: true, free: true },
  seamWord: { label: 'Seam caps', font: 'Bebas Neue', size: 137, weight: 400, color: '#FFFFFF', highlight: '#00FFF7', outline: 28, shadow: 6, shadowCol: 'rgba(0,0,0,1)', shadowY: 3, bg: 'none', anim: 'spring', popFrom: 0.8, springPeak: 1.04, springT: [0.066, 0.1], mode: 'chunk', maxWords: 2, upper: true, hotColor: false, ls: 0.03, introT: 1.6, free: true },
  names: { label: 'Name tags', font: 'Montserrat', size: 44, weight: 700, color: '#FFFFFF', highlight: '#FFFFFF', outline: 6, shadow: 6, bg: 'none', anim: 'fade', mode: 'line', upper: false, hotColor: false, nameTag: true, labelColor: '#FFE500' },
};
// Older saved style names → the closest new style
export const presetKey = (k) => (CAPTION_PRESETS[k] ? k : /box|red|boxed/.test(k || '') ? 'streamBox' : /clean|minimal|subtitle|podcast|cinematic|lowerthird|story/.test(k || '') ? 'names' : /neon|ice|sunset|animated|pastel|headline/.test(k || '') ? 'ranking' : /zoom|mega|cartoon/.test(k || '') ? 'bigWord' : 'stream');
// Best default caption style for each kind of moment
export const TYPE_CAPTIONS = { funny: 'stream', hype: 'bigWord', emotional: 'names', insight: 'ranking', story: 'streamDuo', hottake: 'streamBox', reaction: 'stream', action: 'bigWord' };

// Edit formats: the overall look of the finished clips
export const FORMATS = {
  simple: { label: 'Simple', desc: 'Captions, background music and a text hook — nothing else', caption: 'stream', style: 'natural', simple: true },
  auto: { label: 'Auto', desc: 'Picks pacing, zooms and captions per clip' },
  stream: { label: 'Stream highlight', desc: 'Speaker kept centred, cuts between people, word-pop captions, *LAUGHS* tags', caption: 'stream', style: 'viral' },
  split: { label: 'Two-person split', desc: 'Both people stacked top and bottom, captions on the seam', caption: 'streamDuo', style: 'natural' },
  ranking: { label: 'Top 5 ranking', desc: 'Every clip, plus a countdown compilation with a title and ranked list', caption: 'stream', style: 'viral' },
  clean: { label: 'Clean talk', desc: 'Calm pacing, slow push-ins, name-tag subtitles', caption: 'names', style: 'natural' },
  finance: { label: 'Finance cinematic', desc: 'Warm cinematic grade with glow, tight punch-ins, wide shots on a lit card, money words in green', caption: 'financeBold', style: 'viral', look: 'cinematic', layout: 'finance' },
  rant: { label: 'Streamer rant', desc: 'Full-screen facecam, hard punch zooms every 1–2 s, 1–2 word captions at chest height, colour flashes on key words', caption: 'rant', style: 'rant' },
  gaming: { label: 'Gaming', desc: 'Facecam on top, gameplay below, hook box on the seam, one-word yellow captions low on the gameplay', caption: 'gameWord', style: 'natural', layout: 'gaming' },
  react: { label: 'Split reaction', desc: 'Facecam top half, gameplay bottom half, 1–2 word captions on the seam, cyan opening line, white and red flashes', caption: 'seamWord', style: 'natural', layout: 'gaming', camH: 0.5, faceW: 0.22, capPos: 0.5073, noHook: true, flashes: true },
  podcast: { label: 'Podcast', desc: 'Both people stacked with a hook box for the opening, then full screen on whoever talks, clean captions with key lines in gold', caption: 'podWord', style: 'natural', layout: 'podcast' },
  headline: { label: 'Story headline', desc: 'Square video on black, headline on top, one-word colour captions, ring on the speaker', caption: 'storyWord', style: 'viral', look: 'warm', layout: 'band' },
};

// Headline for the "Story headline" format: the clip title, uppercase, with an emoji that fits the moment
const EMOJI = { funny: '💀', hype: '🔥', emotional: '🥺', insight: '💰', story: '👀', hottake: '😳', reaction: '😭', action: '🔥' };
export const headlineFor = (clip, tr) => payoffHook(clip, tr).toUpperCase();

// A title hook that points at this clip's payoff without giving it away. It quotes the clip's own words
// around the payoff when there's a transcript; every clip (and every variation) gets a different line.
const STOP = new Set('a an the and or but so to of in on at for with is are was were be been it its it’s this that i you he she they we me my your our um uh like just really very then oh yeah okay ok could would should can will did do does has have had if'.split(' '));
export function questionHook(q) {
  let w = String(q || '').replace(/["“”]/g, '').split(/\s+/).filter(Boolean);
  while (w.length > 3 && /^(so|and|but|okay|ok|like|um+|uh+|well|now|alright|right),?$/i.test(w[0])) w.shift();
  if (!w.length) return '';
  if (w.length > 11) w = [...w.slice(0, 10), '…'];
  let s = w.join(' ').replace(/\s…$/, '…');
  if (!/[?…]$/.test(s)) s += '?';
  return s[0].toUpperCase() + s.slice(1);
}
const QA_HOOKS = ['{q}', '{q} 👀', '{q} 🤔', 'Real question: {q}', '{q} 😳', 'Wait… {q}', '{q} 👇', 'So… {q}', '{q} 💭', 'Honest question: {q}'];
// Every hook is a question about what this clip is about; the clip's payoff is the answer.
// {t} = the clip's topic, taken from its own words. Lines without {t} are used when no clear topic is spoken.
const Q_HOOKS = {
  funny: ['What’s so funny about {t}?', 'What did they just say about {t}?', 'How did the {t} thing go so wrong?', 'Why is everyone laughing about {t}?', 'What really happened with {t}?'],
  hype: ['What just happened with {t}?', 'Why is everyone losing it over {t}?', 'How did {t} get this crazy?', 'What happens next with {t}?', 'Why is {t} such a big deal?'],
  reaction: ['How did they react to {t}?', 'Why did {t} shock them?', 'What’s their honest take on {t}?', 'What did they really think of {t}?', 'Why can’t they believe {t}?'],
  story: ['What happened with {t}?', 'How did the {t} story end?', 'What went wrong with {t}?', 'What happened next with {t}?', 'How did {t} change everything?'],
  insight: ['What’s the real truth about {t}?', 'Why does {t} matter so much?', 'What do most people get wrong about {t}?', 'How does {t} really work?', 'What’s the one rule for {t}?'],
  hottake: ['What’s their hot take on {t}?', 'What’s the truth about {t}?', 'Are they right about {t}?', 'Do you agree about {t}?', 'Who’s really to blame for {t}?'],
  emotional: ['Why does {t} hit this hard?', 'What does {t} really mean to them?', 'How did {t} change them?', 'What really happened with {t}?', 'Why is {t} so hard to talk about?'],
  action: ['How did they pull off {t}?', 'How is {t} even possible?', 'What happens after {t}?', 'Did {t} really work?', 'How did {t} end up like this?'],
};
const Q_PLAIN = {
  funny: ['What did they just say?', 'Why is everyone laughing?', 'How does this go so wrong?', 'Who was ready for this?', 'What’s the punchline?'],
  hype: ['What happens next?', 'How does this end?', 'Did that really just happen?', 'Why is everyone losing it?', 'Who saw this coming?'],
  reaction: ['How will they react?', 'What did they just hear?', 'Why are they so shocked?', 'What’s their honest reaction?', 'Did they see this coming?'],
  story: ['How does this story end?', 'What happened next?', 'What went wrong?', 'Why did they do it?', 'Where does this end up?'],
  insight: ['What’s the one thing that matters?', 'Why does nobody talk about this?', 'What are most people missing?', 'How does this really work?', 'What’s the real lesson here?'],
  hottake: ['Is this take right?', 'Why would they say that?', 'Who agrees with this?', 'What’s the real truth here?', 'Did they go too far?'],
  emotional: ['Why does this hit so hard?', 'What did they finally say?', 'How do they get through it?', 'What changed everything?', 'Why can’t they hold it together?'],
  action: ['How did they pull this off?', 'Will it actually work?', 'How is this possible?', 'What happens in the last second?', 'Who saw this coming?'],
};
const TOPIC_SKIP = new Set((`about after again also always another anything around back because been before being came come coming could didn didn’t didnt does doesn doing done dont don’t down even ever every everything first from gets give going gonna good got gotta guys have having here hers him his honestly into just kind know knew let like little look looking lot made make making many maybe mean means might more most much need never nothing okay only other people pretty probably put right said same saw say saying says see seen should something sort start still stuff sure take talk talking tell than thank thanks that’s thats their them then there these they they’re thing things think thinking this those though thought through time today told took tried truly try trying want wanted wanna was way well went were what when where which while who whole why will with without wow yeah yes you’re your youre actually really literally basically definitely totally exactly absolutely seriously obviously crazy insane great nice cool bad best better big biggest last next new old real whatever someone somebody anyone everybody everyone guy man bro dude girl ones one two three can't cannot won't i'm i’ve i've it's that's we're they've you've he's she's there's what's let's god gosh lord jesus omg lol haha hahaha wait stop serious seriously way yes yeah nah nope hello please sorry`).split(' '));
// The clip's subject in 1–2 words from its own transcript: repeated phrases and names win, filler never does
export function clipTopic(clip, tr) {
  const ws = (tr?.words || []).filter((w) => w.t0 >= clip.start - 0.05 && w.t1 <= clip.end + 0.05);
  if (ws.length < 6) return null;
  const tok = ws.map((w, i) => {
    const raw = String(w.w).replace(/^[^\p{L}\p{N}$]+|[^\p{L}\p{N}%]+$/gu, ''), lo = raw.toLowerCase().replace(/’/g, '\'');
    const name = /^\p{Lu}/u.test(raw) && i > 0 && !/[.!?…]["”']?$/.test(ws[i - 1].w) && lo !== 'i';
    const ok = lo.length >= 3 && !STOP.has(lo) && !TOPIC_SKIP.has(lo) && !TOPIC_SKIP.has(lo.replace(/'/g, '’')) && !FILLER.test(lo) && !/ly$/.test(lo) && !/^\d{1,2}$/.test(lo);
    return { raw, lo, ok, name };
  });
  const score = new Map(), show = new Map();
  const add = (k, v, disp) => { score.set(k, (score.get(k) || 0) + v); if (!show.has(k)) show.set(k, disp); };
  tok.forEach((t, i) => {
    if (!t.ok) return;
    add(t.lo, t.name ? 1.6 : 1, t.name ? t.raw : t.lo);
    const n = tok[i + 1];
    if (n?.ok) add(`${t.lo} ${n.lo}`, 1.9, `${t.name ? t.raw : t.lo} ${n.name ? n.raw : n.lo}`);
  });
  let best = null, bs = 1.9; // a word has to come up twice, or be a name said more than once
  for (const [k, v] of score) if (v > bs || (v === bs && best && k.length > best.length)) { best = k; bs = v; }
  const t = best && show.get(best);
  return t && t.length <= 22 ? t : null;
}
// ---------- Finance value: hook titles built from the clip's own advice ----------
// The money topic it covers (most specific phrase wins), any amount it names, and what kind of advice it is.
const FIN_TOPICS = [
  'emergency fund', 'credit card debt', 'credit score', 'credit cards?', 'student loans?', 'car loans?', 'personal loans?', 'mortgages?', 'index funds?', 'etfs?', 'compound interest', 'interest rates?',
  'dividends?', 'real estate', 'rental propert(y|ies)', 'side hustles?', 'passive income', 'net worth', 'retirement', 'pensions?', '401k', 'roth ira', 'tfsa', 'taxes', 'tax', 'inflation', 'crypto', 'bitcoin',
  'stocks?', 'savings account', 'savings', 'budget(ing)?', 'debt', 'loans?', 'interest', 'salary', 'income', 'investing', 'investments?', 'portfolio', 'cash ?flow', 'wealth', 'money',
];
const FIN_RX = new RegExp(`\\b(${FIN_TOPICS.join('|')})\\b`, 'gi');
const AMOUNT_RX = /\b(?:earn|make|making|earning|on|with|have|got)\s+((?:under|over|less than|more than|about|around)\s+)?((?:R|\$|£|€)\s?\d[\d,.]*\s?(?:k|m|million|thousand)?|\d[\d,.]*\s?(?:k|thousand|million)|(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|hundred)[\w-]*\s+(?:thousand|million|grand))\b(\s+(?:a|per)\s+(?:year|month))?/i;
const F_HOOKS = {
  mistake: ['Are you making this {t} mistake?', 'The {t} mistake costing you money?', 'Why is this {t} mistake so common?'],
  never: ['What should you never do with your {t}?', 'The {t} move you should avoid?', 'Why is this {t} move a trap?'],
  plan: ['What’s the smartest {t} plan?', 'How do you get your {t} right, step by step?', 'What’s the right order to sort out your {t}?'],
  cost: ['How much {is} {tp} really costing you?', 'What {do} {tp} actually cost you?', '{Is} {tp} quietly making you poorer?'],
  plain: ['What nobody tells you about {tp}?', 'How {do} {tp} really work?', 'What’s the one {t} rule to follow?', 'What do most people get wrong about {tp}?'],
};
const F_EMOJI = ['💰', '📈', '🧠'];
export function financeHook(clip, tr, k = 0) {
  const ws = (tr?.words || []).filter((w) => w.t0 >= clip.start - 0.05 && w.t1 <= clip.end + 0.05);
  const text = ws.length ? ws.map((w) => w.w).join(' ') : (tr?.segments || []).filter((g) => g.t1 > clip.start && g.t0 < clip.end).map((g) => g.text).join(' ');
  if (!text) return null;
  const count = new Map();
  for (const m of text.matchAll(FIN_RX)) { const t = m[1].toLowerCase(); count.set(t, (count.get(t) || 0) + 1); }
  // the most specific topic said, then the most repeated
  let topic = null, bs = -1;
  for (const [t, n] of count) { const sc = n + (FIN_TOPICS.findIndex((x) => new RegExp(`^(${x})$`, 'i').test(t)) < 25 ? 1.5 : 0) + t.split(' ').length * 0.5 - (/^(money|wealth|income)$/.test(t) ? 1.5 : 0); if (sc > bs) { bs = sc; topic = t; } }
  if (!topic) return null;
  const amt = text.match(AMOUNT_RX);
  const kind = /\bmistakes?\b/i.test(text) ? 'mistake' : /\b(never|don'?t ever|stop|avoid)\b/i.test(text) ? 'never'
    : /\b(interest|costs? you|fees?|losing|lose)\b/i.test(text) && /\d|percent|thousand/i.test(text) ? 'cost'
    : /\b(first|then|step|after that|next)\b/i.test(text) ? 'plan' : 'plain';
  let hsh = 0; for (const ch of String(clip.hookOf || clip.id || '')) hsh = (hsh * 31 + ch.charCodeAt(0)) >>> 0;
  // this clip's kind of advice first (rotated so clips differ), then the general lines; an amount it names leads
  const own = F_HOOKS[kind], rot = own.map((_, i) => own[(i + hsh) % own.length]);
  const list = [...(amt ? [`${/^(make|making)/i.test(amt[0]) ? 'Making' : 'Earning'} ${(amt[1] || '').toLowerCase()}${amt[2]}${amt[3] || ''}? Here’s what to do`] : []), ...rot, ...(kind === 'plain' ? [] : F_HOOKS.plain)];
  // countable topics read as plurals in a sentence (“about loans”), and as a singular before a noun (“loan mistake”)
  const one = topic === 'taxes' ? 'tax' : topic.replace(/ies$/, 'y').replace(/(?<!s)s$/, ''), countable = /\b(loan|card|stock|mortgage|dividend|etf|fund|pension|investment|property|hustle|share)$/.test(one);
  const tp = countable ? one.replace(/y$/, 'ie') + 's' : topic, pl = countable;
  const line = list[k % list.length].replace('{tp}', tp).replace(/your \{t\}/, `your ${topic === 'taxes' ? 'taxes' : countable ? one : topic}`).replace('{t}', countable || topic === 'taxes' ? one : topic).replace('{is}', pl ? 'are' : 'is').replace('{Is}', pl ? 'Are' : 'Is').replace('{do}', pl ? 'do' : 'does')
    .replace(/\b(etfs?|tfsa|ira|401k)\b/gi, (w) => w.toUpperCase().replace(/S$/, 's')).replace(/\broth\b/i, 'Roth')
    .replace(/^./, (c) => c.toUpperCase()).replace(/\s+/g, ' ').trim();
  return k % 2 ? `${line} ${F_EMOJI[(hsh + k) % F_EMOJI.length]}` : line;
}

export function payoffHook(clip, tr, k = clip.hookIdx || 0) {
  // the hook-caption writer's on-screen hooks: version 1 uses the best, versions 2 and 3 the other angles
  const sh = clip.seo?.hook?.options;
  if (sh?.length) return sh[k % sh.length];
  // the viral finder's title-bar options: version 1 uses the best, versions 2 and 3 the others
  const vt = clip.llm?.viral?.titles;
  if (vt?.length) return vt[k % vt.length];
  if (clip.genre === 'finance' && !(clip.shape === 'qa' && clip.question)) {
    if (!k && /\?\s*\S{0,3}$/.test(clip.llm?.hook || '')) return clip.llm.hook;
    const f = financeHook(clip, tr, k); if (f) return f;
  }
  if (clip.shape === 'qa' && clip.question) {
    if (!k && /\?\s*\S{0,3}$/.test(clip.llm?.hook || '')) return clip.llm.hook;
    const q = questionHook(clip.question);
    if (q) { const t = QA_HOOKS[k % QA_HOOKS.length]; return t.replace('{q}', /…\s\{q\}/.test(t) ? q[0].toLowerCase() + q.slice(1) : q); }
  }
  if (!k && /\?\s*\S{0,3}$/.test(clip.llm?.hook || '')) return clip.llm.hook;
  const type = Q_HOOKS[clip.type] ? clip.type : 'reaction', topic = clipTopic(clip, tr);
  // a different question for each clip: start from the clip's own id, then the variation number
  let hsh = clip.hookBase;
  if (hsh == null) { hsh = 0; for (const ch of String(clip.hookOf || clip.id || '')) hsh = (hsh * 31 + ch.charCodeAt(0)) >>> 0; }
  const list = topic ? Q_HOOKS[type] : Q_PLAIN[type], line = list[(hsh + k) % list.length].replace('{t}', topic || '');
  return (k % 2 ? `${line} ${EMOJI[clip.type] || '👀'}` : line).replace(/\s+/g, ' ').trim();
}
// Wide shots (several people, or no clear close face) inside a clip: shown on a lit inset card
function wideRanges(clip, V) {
  if (!V?.samples?.length) return [];
  const out = [];
  for (const s of V.samples) {
    if (s.t < clip.start || s.t > clip.end) continue;
    const big = s.faces.reduce((a, f) => Math.max(a, f.s), 0);
    const wide = !s.faces.length ? s.motion < 0.02 : big < 0.075 || s.faces.filter((f) => f.s > big * 0.6).length >= 3;
    const last = out[out.length - 1];
    if (wide) { if (last && s.t - last[1] <= 1.1) last[1] = s.t + 0.5; else out.push([s.t - 0.5, s.t + 0.5]); }
  }
  return out.filter((r) => r[1] - r[0] >= 1.4).map(([a, b]) => [+a.toFixed(2), +b.toFixed(2)]);
}

const EMPH = /^(no|what|why|never|literally|insane|crazy|dead|stop|bro|wait|seriously|actually|nothing|everything|again|huge|worst|best|haha+|lol|omg)$/i;
export const FILLER = /^(um+|uh+|erm+|uhm+|hmm+|ah+|eh+|mm+)$/i;
const bare = (w) => w.replace(/[^\p{L}\p{N}']/gu, '');

// Caption groups that read naturally: never across a sentence end, a pause or a change of speaker;
// sized by words and characters; no one-word orphans; long enough to read.
export function buildCaptions(words, start, end, mode, maxWords) {
  const ws = words.filter((w) => w.t0 >= start - 0.05 && w.t1 <= end + 0.3 && !FILLER.test(bare(w.w)));
  const maxW = mode === 'word' ? 1 : maxWords || (mode === 'line' ? 7 : 3), maxC = mode === 'line' ? 34 : 18;
  const groups = []; let g = [];
  for (const [i, w] of ws.entries()) {
    const prev = ws[i - 1];
    const chars = g.reduce((a, x) => a + x.w.length + 1, 0) + w.w.length;
    const brk = g.length && (g.length >= maxW || chars > maxC || w.t0 - prev.t1 > 0.35 || (w.sp ?? 0) !== (prev.sp ?? 0) || /[.?!…]["”']?$/.test(prev.w) || (mode === 'line' && /[,;:]$/.test(prev.w) && g.length >= 3));
    if (brk) { groups.push(g); g = []; }
    g.push(w);
  }
  if (g.length) groups.push(g);
  // merge a one-word orphan into the previous group when it belongs to the same sentence and speaker
  for (let i = groups.length - 1; i > 0; i--) {
    const a = groups[i - 1], b = groups[i];
    if (mode !== 'word' && !(maxWords <= 2) && b.length === 1 && a.length < maxW + 1 && (b[0].sp ?? 0) === (a.at(-1).sp ?? 0) && b[0].t0 - a.at(-1).t1 < 0.25 && !/[.?!]$/.test(a.at(-1).w)) { groups[i - 1] = a.concat(b); groups.splice(i, 1); }
  }
  const items = groups.map((g) => ({ id: uid(), s0: g[0].t0, s1: g.at(-1).t1, speaker: g[0].sp ?? null, words: g.map((w) => ({ w: w.w, s0: w.t0, s1: w.t1, em: EMPH.test(bare(w.w)) || /!$/.test(w.w) })) }));
  // keep each group on screen long enough to read (min 0.45 s, or until the next one starts)
  items.forEach((it, i) => { const nx = items[i + 1]; const want = Math.max(it.s1, it.s0 + (mode === 'word' ? 0.25 : 0.45)); it.s1 = nx ? Math.min(want, nx.s0 - 0.01) : want; it.s1 = Math.max(it.s1, it.words.at(-1).s1 - 0.01); });
  return items;
}

// Remove silent gaps while preserving the pause right before the punchline.
export function segmentsFor(clip, D, style, tr) {
  const st = STYLES[style];
  const sil = D ? D.silences.filter((s) => s[1] > clip.start && s[0] < clip.end && s[1] - s[0] >= st.gap) : [];
  // "um"/"uh" are cut only when word timing is exact (otherwise a real word could be clipped)
  if (tr?.wordLevel && st.punch >= 2) for (const w of tr.words) if (w.t0 > clip.start + 0.3 && w.t1 < clip.end - 0.3 && FILLER.test(bare(w.w)) && w.t1 - w.t0 >= 0.12) sil.push([w.t0 - 0.03, w.t1 + 0.03]);
  // rant style: every pause over 0.3 s goes, including gaps the transcript shows between words
  if (style === 'rant' && tr?.words?.length) for (let i = 1; i < tr.words.length; i++) { const a = tr.words[i - 1].t1, b = tr.words[i].t0; if (a > clip.start && b < clip.end && b - a >= 0.4) sil.push([a + 0.05, b - 0.05]); }
  sil.sort((a, b) => a[0] - b[0]);
  const segs = []; let cur = clip.start, left = clip.end - clip.start;
  for (const [a, b] of sil) {
    const nearPeak = b > clip.peak - 2.5 && a < clip.peak + 0.2;
    if (nearPeak && b - a <= st.keepPause * 1.8) continue; // comedic pause: keep
    const pad = b - a < 0.5 ? 0 : 0.12;
    const cutA = Math.max(cur, a + pad), cutB = Math.min(clip.end, b - pad);
    if (cutB - cutA < (pad ? 0.25 : 0.1)) continue;
    if (left - (cutB - cutA) < CLIP_MIN) continue; // tightening never takes a clip under the minimum length
    left -= cutB - cutA;
    if (cutA - cur > 0.3) segs.push({ id: uid(), src0: cur, src1: cutA, speed: 1 });
    cur = cutB;
  }
  if (clip.end - cur > 0.2) segs.push({ id: uid(), src0: cur, src1: clip.end, speed: 1 });
  return segs.length ? segs : [{ id: uid(), src0: clip.start, src1: clip.end, speed: 1 }];
}

export const segDur = (s) => s.freeze ?? (s.src1 - s.src0) / s.speed;
export const timelineDur = (edit) => (edit?.segments || []).reduce((a, s) => a + segDur(s), 0);

// Map a source time to timeline time (null if removed)
export function srcToTl(edit, t) {
  let acc = 0;
  for (const s of edit.segments) {
    if (!s.freeze && t >= s.src0 && t <= s.src1) return acc + (t - s.src0) / s.speed;
    acc += segDur(s);
  }
  return null;
}
export function tlToSrc(edit, t) {
  let acc = 0;
  for (let i = 0; i < edit.segments.length; i++) {
    const s = edit.segments[i], d = segDur(s);
    if (t < acc + d || i === edit.segments.length - 1) {
      const local = clamp(t - acc, 0, d);
      return { seg: s, index: i, local, src: s.freeze ? s.src0 : s.src0 + local * s.speed, segStart: acc };
    }
    acc += d;
  }
  return { seg: null, index: -1, local: 0, src: 0, segStart: 0 };
}

// Framing keyframes from tracked faces / motion, smoothed to avoid jerky movement.
// Was a face found for this clip (speaker camera, or faces in the visual scan for most of it)?
export function hasSubject(clip, V) {
  if (clip.camera?.length) return true;
  const ss = (V?.samples || []).filter((s) => s.t >= clip.start && s.t <= clip.end);
  return ss.length > 0 && ss.filter((s) => s.faces?.length).length >= ss.length * 0.4;
}
export function framingFor(clip, V, srcW, srcH, aspect) {
  // speaker camera from face tracking (keeps whoever is talking centred, cuts between people)
  if (clip.camera?.length) return clip.camera.filter((p) => p.src >= clip.start - 1 && p.src <= clip.end + 1).map(({ src, x, y, cut }) => ({ src, x, y, cut: !!cut }));
  if (!V) return [];
  const [tw, th] = ASPECTS[aspect];
  if (tw / th >= srcW / srcH - 0.01) return []; // no horizontal crop needed
  const pts = V.samples.filter((s) => s.t >= clip.start - 1 && s.t <= clip.end + 1).map((s) => {
    let x = 0.5, y = 0.42;
    if (s.faces.length) {
      // favour the largest face (likely the active speaker)
      const f = s.faces.reduce((a, b) => (b.s > a.s ? b : a)); x = f.x; y = f.y;
    } else if (s.motion > 0.004) x = 0.5 + (s.cx - 0.5) * 0.6;
    return { src: s.t, x, y };
  });
  if (!pts.length) return [];
  // exponential smoothing + dead-zone so the camera only moves for meaningful shifts
  const out = []; let cx = pts[0].x, cy = pts[0].y;
  for (const p of pts) {
    const nx = 0.82 * cx + 0.18 * p.x, ny = 0.82 * cy + 0.18 * p.y;
    if (!out.length || Math.abs(nx - out[out.length - 1].x) > 0.035 || Math.abs(ny - out[out.length - 1].y) > 0.05) out.push({ src: p.src, x: +nx.toFixed(3), y: +ny.toFixed(3) });
    cx = nx; cy = ny;
  }
  return out;
}

// Engagement editing: the "camera" changes on every new phrase, speaker or jump cut (hard zoom cuts),
// leans in slowly on calm talk (push-ins), and punches in on emphasised words and the payoff.
function engagementZooms(edit, clip, D, tr, style) {
  const st = STYLES[style], out = [], T = timelineDur(edit);
  if (!st.punch) return out;
  const tl = (src) => srcToTl(edit, src);
  // phrase starts (timeline seconds) from the transcript, else from jump cuts and pauses
  const starts = new Set();
  let acc = 0; for (const sg of edit.segments) { if (acc > 0.05) starts.add(+acc.toFixed(2)); acc += segDur(sg); }
  const ws = tr ? tr.words.filter((w) => w.t0 >= clip.start && w.t1 <= clip.end) : [];
  const spoke = new Map();
  ws.forEach((w, i) => {
    const p = ws[i - 1]; if (!p) return;
    const t = tl(w.t0); if (t == null) return;
    if ((w.sp ?? 0) !== (p.sp ?? 0)) { starts.add(+t.toFixed(2)); spoke.set(+t.toFixed(2), true); }
    else if (w.t0 - p.t1 > 0.3 || /[.?!]$/.test(p.w)) starts.add(+t.toFixed(2));
  });
  if (!ws.length && D) for (const [, e] of D.silences) { const t = tl(e); if (t != null) starts.add(+t.toFixed(2)); }
  let cuts = [...starts].filter((t) => t > 0.4 && t < T - 0.6).sort((a, b) => a - b);
  // keep shots between ~1.6 s and ~5 s: drop starts that come too soon, fill long gaps
  const minShot = style === 'viral' ? 2.2 : 1.6, maxShot = style === 'viral' ? 6 : 4.5;
  const kept = []; let last = 0;
  for (const t of cuts) if (t - last >= minShot || (spoke.get(t) && t - last >= 0.9)) { kept.push(t); last = t; }
  const filled = []; let prev = 0;
  for (const t of [...kept, T]) { while (t - prev > maxShot * 1.4) { prev += maxShot; filled.push(+prev.toFixed(2)); } if (t < T) filled.push(t); prev = t; }
  cuts = filled;
  if (style === 'natural') {
    // natural: slow push-in across each shot, reset on the cut (hidden by the cut itself)
    [0, ...cuts].forEach((t, i) => { const e = cuts[i] ?? T; if (e - t > 2.5) out.push({ id: uid(), t, dur: e - t, zoom: 1.06, kind: 'push' }); });
  } else {
    const levels = style === 'viral' ? [1, 1.12] : style === 'meme' ? [1, 1.22, 1.1] : [1, 1.16, 1.08, 1.24];
    let li = 0;
    [0, ...cuts].forEach((t, i) => {
      const e = cuts[i] ?? T; li = (li + 1) % levels.length;
      if (levels[li] > 1.001) out.push({ id: uid(), t, dur: Math.max(0.3, e - t), zoom: levels[li], kind: 'cut' });
      else if (e - t > 3) out.push({ id: uid(), t, dur: e - t, zoom: 1.05, kind: 'push' });
    });
  }
  // emphasis punch-ins: stressed words and loud onsets, at least 3 s apart, away from the payoff
  const tPeak = tl(clip.peak) ?? T * 0.6;
  const cand = [];
  ws.forEach((w) => { if (EMPH.test(bare(w.w)) || /!$/.test(w.w)) { const t = tl(w.t0); if (t != null) cand.push([t, 1]); } });
  if (D?.punch) for (let k = Math.floor(clip.start * FR); k < clip.end * FR; k++) if (D.punch[k] > 0.65 && !(D.punch[k - 1] > 0.65)) { const t = tl(k / FR); if (t != null) cand.push([t, 0.8]); }
  cand.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const picked = [tPeak], maxN = st.punch >= 3 ? 4 : st.punch === 2 ? 2 : 0;
  for (const [t] of cand) { if (picked.length > maxN) break; if (t > 0.5 && t < T - 0.8 && picked.every((p) => Math.abs(p - t) >= 3)) { picked.push(t); out.push({ id: uid(), t: Math.max(0, t - 0.06), dur: 0.75, zoom: st.punchZoom * 0.96, kind: 'punch' }); } }
  // the payoff punch
  out.push({ id: uid(), t: Math.max(0, tPeak - 0.15), dur: style === 'meme' ? 1.2 : style === 'natural' ? 2.4 : 2.2, zoom: st.punchZoom, kind: 'punch' });
  return out.sort((a, b) => a.t - b.t);
}

// Caption items for an edit: words inside the kept sections, grouped per the style, plus
// *LAUGHS*-style sound tags where laughter is heard and nobody is talking (styles with tags).
export function captionItems(tr, edit, style, D) {
  if (!tr) return [];
  const segs = edit.segments.filter((s) => !s.freeze);
  const lo = Math.min(...segs.map((s) => s.src0)), hi = Math.max(...segs.map((s) => s.src1));
  const inSeg = (t) => segs.some((s) => t >= s.src0 - 0.05 && t <= s.src1 + 0.05);
  const items = buildCaptions(tr.words, lo, hi, style.mode, style.maxWords).filter((it) => inSeg(it.s0));
  if (style.tags && D?.laugh) {
    for (const sg of segs) {
      for (let k = Math.floor(sg.src0 * FR); k < sg.src1 * FR; k++) {
        if (D.laugh[k] < 0.55) continue;
        const t = k / FR, busy = items.some((it) => t >= it.s0 - 0.3 && t <= it.s1 + 0.3);
        if (!busy) { items.push({ id: uid(), s0: t, s1: Math.min(sg.src1, t + 0.9), speaker: null, tag: true, words: [{ w: '*LAUGHS*', s0: t, s1: Math.min(sg.src1, t + 0.9), em: true }] }); k += FR * 2; }
      }
    }
    items.sort((a, b) => a.s0 - b.s0);
  }
  // the viral finder's key words (names, brands, numbers, years): emphasised, alternating yellow / green / cyan
  const hl = (edit.highlight || []).flatMap((x) => String(x).toLowerCase().split(/\s+/)).map((x) => bare(x)).filter((x) => x.length > 1 || /\d/.test(x));
  if (hl.length) {
    let n = 0;
    for (const it of items) if (!it.tag) for (const w of it.words) if (hl.includes(bare(w.w).toLowerCase())) { w.em = true; w.hc = HL_COLORS[n++ % HL_COLORS.length]; }
  }
  return items;
}
const HL_COLORS = ['#FFE500', '#3CFF6B', '#3DE0FF'];

export function buildEdit({ clip, project, A, D, V, tr, style }) {
  const su = project.setup || {};
  const fmt = FORMATS[project.editFormat] ? project.editFormat : 'auto';
  const F = FORMATS[fmt], asked = style;
  style = style || (fmt === 'auto' ? autoStyle(clip) : fmt === 'stream' || fmt === 'ranking' ? ((clip.scores?.total ?? 0) >= 72 || clip.type === 'hype' ? 'energy' : 'viral') : F.style);
  const st = STYLES[style];
  const aspect = project.settingsAspect || '9:16';
  // Streamer rant: an edit plan (Claude's, or the same rules on-device) sets the range, cold open, zooms and flashes
  // (a project in this format, unless a different pacing was asked for; or the style picked on its own in the editor)
  const rant = style === 'rant' || (fmt === 'rant' && !asked);
  if (rant) style = 'rant';
  const rp = clip.rantPlan;
  const plan = !rant ? null : rp && rp.clip.start >= clip.start - 0.5 && rp.clip.end <= clip.end + 0.5 ? rp
    : localRantPlan({ words: tr?.words, D, fr: FR, start: clip.start, end: clip.end, peak: clip.peak, coldOpen: clip.llm?.viral?.coldOpen });
  const segments = rant ? segmentsFor({ ...clip, start: plan.clip.start, end: plan.clip.end, peak: clamp(clip.peak ?? plan.clip.start, plan.clip.start, plan.clip.end) }, D, style, tr) : segmentsFor(clip, D, style, tr);
  if (plan?.clip.coldOpen) segments.unshift({ id: uid(), src0: plan.clip.coldOpen.start, src1: plan.clip.coldOpen.end, speed: 1, teaser: true });
  // Hook test "payoff first": the best 2 seconds play up front as a teaser, then the story starts from the top
  // the viral finder's cold open: its strongest later line plays first, then the story starts from the top
  const co = clip.llm?.viral?.coldOpen;
  if (rant) { /* cold open set by the plan */ } else if (co && clip.hookVariant !== 'cold' && co.end - co.start >= 1 && segments.reduce((t, s) => t + segDur(s), 0) + (co.end - co.start) <= CLIP_MAX) segments.unshift({ id: uid(), src0: co.start, src1: co.end, speed: 1, teaser: true });
  else if (clip.hookVariant === 'cold' && clip.peak != null) {
    const a = Math.max(clip.start, clip.peak - 0.7), b = Math.min(clip.end, a + 2.2);
    if (b - a > 1 && a > clip.start + 2 && segments.reduce((t, s) => t + segDur(s), 0) + (b - a) <= CLIP_MAX) segments.unshift({ id: uid(), src0: a, src1: b, speed: 1, teaser: true });
  }
  const chosen = project.captionPreset && project.captionPreset !== 'auto' ? presetKey(project.captionPreset) : null;
  const capPreset = chosen || (clip.genre === 'finance' && fmt !== 'finance' ? 'financeValue' : null) || F.caption || TYPE_CAPTIONS[clip.type] || 'stream';
  const multi = (tr?.speakers || 0) > 1 && project.speakerColors !== false;
  const people = (clip.people || []).slice(0, 2).sort((a, b) => a.x - b.x);
  const split = fmt === 'split' && people.length === 2 && aspect === '9:16';
  const edit = {
    pid: project.id,
    style, aspect, format: fmt,
    segments,
    ...(clip.llm?.viral?.highlight?.length ? { highlight: clip.llm.viral.highlight } : {}),
    reframe: { mode: 'auto', x: 0.5, y: 0.5, zoom: 1, track: framingFor(clip, V, project.width, project.height, aspect), layout: split ? 'split' : 'single', ...(split ? { splitA: people[0].x, splitB: people[1].x, splitY: (people[0].y + people[1].y) / 2 } : {}) },
    zooms: [],
    adjust: { brightness: 100, contrast: 100, saturation: 100 },
    transition: autoTransition(style, su.transition),
    captions: { enabled: !!tr, preset: capPreset, style: { ...CAPTION_PRESETS[capPreset] }, pos: split ? 0.5 : CAPTION_PRESETS[capPreset].nameTag ? 0.76 : CAPTION_PRESETS[capPreset].mode === 'word' ? 0.62 : 0.7, items: [],
      speakers: { enabled: multi, colors: SPEAKER_COLORS.slice(0, Math.max(2, tr?.speakers || 0)), names: (tr?.speakerNames || []).slice() } },
    music: null,
    sfx: [],
    overlays: [],
    audio: { dialogue: 1, normalize: true, denoise: true },
  };
  edit.captions.items = captionItems(tr, edit, edit.captions.style, D);
  edit.zooms = split || F.simple ? [] : engagementZooms(edit, clip, D, tr, style);
  if (F.simple) edit.transition = 'cut';
  // Never crop blind: if no face was found in this clip and the shape needs a crop, show the whole
  // picture (fitted over a blurred copy) instead of guessing — a guessed crop can cut the speaker out.
  const [tw, th] = ASPECTS[aspect];
  const needsCrop = project.width && project.height && tw / th < project.width / project.height - 0.01;
  const subject = hasSubject(clip, V);
  if (needsCrop && !subject && !split) {
    Object.assign(edit.reframe, { layout: 'fit', fitY: 0.5, track: [], noSubject: true });
    edit.zooms = [];
  }
  if (su.zoomStyle) edit.zoomStyle = su.zoomStyle;
  // gaming: facecam on top, gameplay below (facecam placed on the face that was found, if any)
  const gaming = (su.content === 'gaming' || F.layout === 'gaming') && aspect === '9:16' && !split;
  let seamY = 0.38;
  if (gaming) {
    const f = people[0];
    // facecam crop sized from the face: in the reference the face is ~15% of the panel width, ~60% down it
    // (split reaction: half-and-half, face ~22% of the panel width)
    const camH = F.camH ?? 0.38, W = project.width || 1920, H = project.height || 1080, camA = tw / (th * camH);
    const camZ = f?.s ? clamp((H * camA * (F.faceW ?? 0.15)) / (f.s * W), 1.2, 6) : 3.2;
    seamY = camH;
    if (f || F.layout !== 'gaming') Object.assign(edit.reframe, { layout: 'gaming', camH, camX: f ? f.x : 0.12, camY: f ? f.y ?? 0.15 : 0.15, camZ, camFy: f?.s ? 0.62 : 0.5 });
    else {
      // no facecam found: the whole gameplay frame, hook box sitting on its top edge
      Object.assign(edit.reframe, { layout: 'fit', fitY: 0.56, track: [], noSubject: true });
      const vh = project.width && project.height ? (th / tw) ** -1 * (project.height / project.width) : 0.32;
      seamY = Math.max(0.12, 0.56 - vh / 2);
    }
    // reference look: steady picture, captions low on the gameplay
    edit.zooms = [];
    edit.captions.pos = F.capPos ?? 0.8647;
    if (F.flashes) edit.flashes = seamFlashes(edit, clip);
  }
  // music: stream highlights keep the original audio clean unless the library has a strong match
  // a Simple setup keeps music on every version of every clip, whatever the version's own look
  const simpleAll = F.simple || su.editFormat === 'simple';
  if (su.music !== false && (simpleAll || wantsMusic(clip, style))) {
    // a well-fitting track, rotated so clips don't all share the same background
    const best = pickTrack(clip, { min: simpleAll ? 0 : fmt === 'stream' || gaming ? 0.5 : 0.25, key: style });
    // Simple: every clip gets a matching track from the library, kept low under the talking
    if (best) { edit.music = musicFor(best.track, edit, clip, best.why); if (simpleAll) edit.music.volume = 0.3; }
  }
  // Motivation / finance looks (9:16 only; other shapes keep the grade and captions)
  if (F.look) edit.look = F.look;
  if (F.layout === 'finance' && aspect === '9:16' && !split) {
    Object.assign(edit.reframe, { layout: 'finance', cards: edit.reframe.noSubject ? [[clip.start - 1, clip.end + 1]] : wideRanges(clip, V) });
    edit.captions.pos = 0.5;
  }
  if (F.layout === 'band' && aspect === '9:16' && !split) {
    Object.assign(edit.reframe, { layout: 'band', bandY: 0.5 });
    edit.captions.pos = 0.5;
    edit.overlays.push({ id: uid(), type: 'headline', text: headlineFor(clip, tr), t0: 0, t1: 1e6, y: 0.19 });
    // a ring on the speaker for the first emphasised word or two (where a face was found)
    if (clip.camera?.length || people.length) {
      let n = 0;
      for (const it of edit.captions.items) {
        const w = it.words.find((x) => x.em);
        if (!w || it.tag) continue;
        const t0 = srcToTl(edit, w.s0);
        if (t0 == null || edit.overlays.some((o) => o.type === 'ring' && Math.abs(o.t0 - t0) < 6)) continue;
        edit.overlays.push({ id: uid(), type: 'ring', t0, t1: t0 + 1.2 });
        if (++n >= 2) break;
      }
      const tp = srcToTl(edit, clip.peak ?? clip.start + 1);
      if (!n && tp != null) edit.overlays.push({ id: uid(), type: 'ring', t0: tp, t1: tp + 1.2 });
    }
  }
  // podcast (measured): both people stacked for the first 3.9 s with a white hook box just above the seam,
  // then full screen on whoever talks; no zooms, no progress bar
  const podcast = F.layout === 'podcast' && aspect === '9:16' && !split;
  let podOpen = 0;
  if (podcast) {
    const T = timelineDur(edit);
    podOpen = Math.min(3.9, Math.max(2, T * 0.25));
    if (people.length === 2 && edit.reframe.layout !== 'fit') Object.assign(edit.reframe, { layout: 'split', splitA: people[0].x, splitB: people[1].x, splitY: (people[0].y + people[1].y) / 2, splitUntil: podOpen });
    edit.zooms = [];
    edit.captions.pos = 0.6657;
  }
  // Hook test "text hook": a big question card over the first seconds
  if (clip.hookVariant === 'text') edit.overlays.push({ id: uid(), type: 'hook', text: clip.hookText || hookLine(clip, tr), t0: 0, t1: 2.6 });
  else if (podcast) edit.overlays.push({ id: uid(), type: 'hook', text: payoffHook(clip, tr), t0: 0, t1: podOpen, kind: 'pod', y: 0.4846 });
  else if (gaming && F.noHook) { /* split reaction: no title box */ }
  else if (gaming) edit.overlays.push({ id: uid(), type: 'hook', text: payoffHook(clip, tr), t0: 0, t1: 1e6, kind: 'seam', y: seamY });
  else if (!edit.overlays.some((o) => o.type === 'headline') && fmt !== 'ranking') edit.overlays.push({ id: uid(), type: 'hook', text: payoffHook(clip, tr), t0: 0, t1: clip.llm?.viral?.titles?.length || clip.seo?.hook?.options?.length ? 1e6 : 3.2, kind: 'title' });
  edit.progress = !F.simple && !gaming && !podcast && su.progress !== false;
  edit.sfx = su.sfx === false || F.simple ? [] : autoSfx(edit, { style, force: su.sfx === true });
  if (rant) applyRant(edit, clip, plan, { tr, D });
  return edit;
}

// Split reaction flashes (measured): ~1 every 3.5-4 s on key words, white then red in turn; each jumps to its
// peak (white 40%, red #FF0000 at 40%), holds 0.2 s and fades over 0.3 s
function seamFlashes(edit, clip) {
  const T = timelineDur(edit), out = [];
  const cand = [];
  for (const it of edit.captions.items) for (const w of it.words) if (w.em && !it.tag) { const t = srcToTl(edit, w.s0); if (t != null) cand.push(t); }
  const max = Math.max(1, Math.round(T / 3.7)), ok = (t) => t > 0.8 && t < T - 0.4;
  const add = (t) => { if (ok(t) && (!out.length || Math.abs(t - out.at(-1).t) >= 3.5) && out.length < max) out.push({ t, dur: 0.5, color: out.length % 2 ? 'red' : 'white', hold: 0.2, peak: 0.4, over: true }); };
  cand.sort((a, b) => a - b).forEach(add);
  // no usable key word: flash on the clip's peak moment
  if (!out.length && clip.peak != null) { const t = srcToTl(edit, clip.peak); if (t != null) add(t); }
  return out;
}

// Streamer rant: turns the plan (source times) into the edit — hard zoom cuts, fast punch-ins, shake,
// colour flashes, split-screen references, chest-height captions, bright grade, loud clean voice, no music.
function applyRant(edit, clip, plan, { tr, D }) {
  // timeline time of a source time in the main body (the cold open teaser is skipped; a cut pause maps to what follows)
  const tl = (src) => { let acc = 0; for (const s of edit.segments) { const d = segDur(s); if (!s.teaser && !s.freeze) { if (src < s.src0) return acc; if (src <= s.src1) return acc + (src - s.src0) / s.speed; } acc += d; } return null; };
  const T = timelineDur(edit), teaser = edit.segments[0]?.teaser ? segDur(edit.segments[0]) : 0;
  const zooms = [];
  if (teaser) zooms.push({ id: uid(), t: 0, dur: teaser, zoom: 1.4, kind: 'cut' });
  // hard cuts between scales, never closer than 0.9 s on screen
  const cuts = []; for (const k of plan.zooms.filter((z) => z.type === 'cut')) { const t = Math.max(teaser, tl(k.at) ?? T); if (t < T - 0.3 && (!cuts.length || t - cuts.at(-1).t >= 0.9)) cuts.push({ t, zoom: k.scale }); }
  if (!cuts.length || cuts[0].t > teaser + 0.05) cuts.unshift({ t: teaser, zoom: 1.15 });
  cuts.forEach((c, i) => { const e = cuts[i + 1]?.t ?? T; if (c.zoom > 1.001) zooms.push({ id: uid(), t: c.t, dur: e - c.t, zoom: c.zoom, kind: 'cut' }); });
  const shakes = [];
  for (const k of plan.zooms.filter((z) => z.type === 'punch_in')) {
    const t = tl(k.at); if (t == null || t >= T - 0.2) continue;
    zooms.push({ id: uid(), t: Math.max(0, t), dur: 0.42, zoom: Math.max(1.4, k.scale), kind: 'punch', fast: true });
    if (k.shake) shakes.push({ t: Math.max(0, t), dur: 0.17, px: 3 });
  }
  edit.zooms = zooms.sort((a, b) => a.t - b.t);
  edit.zoomStyle = 'snap';
  edit.shakes = shakes;
  edit.flashes = plan.flashes.map((f) => ({ t: tl(f.at), dur: f.frames / 30, color: f.color, word: f.word })).filter((f) => f.t != null && f.t < T);
  // full-screen facecam, face in the top third (when a face was tracked); no gameplay stack, no title bar
  if (edit.reframe.layout !== 'fit') { edit.reframe.layout = 'single'; if (clip.camera?.length) edit.reframe.faceY = 0.36; }
  edit.overlays = edit.overlays.filter((o) => o.type !== 'hook' && o.type !== 'headline' && o.type !== 'ring');
  for (const sp of plan.splits) { const t0 = tl(sp.start), t1 = tl(sp.end); if (t0 != null && t1 != null && t1 - t0 >= 0.8) edit.overlays.push({ id: uid(), type: 'ref', text: sp.reference, source: sp.source || '', t0, t1 }); }
  // captions: 1-2 words, chest height, shouted words get "!", words of a split without a picture are shown bigger
  edit.captions.preset = 'rant'; edit.captions.style = { ...CAPTION_PRESETS.rant }; edit.captions.pos = 0.5;
  // never more than 2 words on screen: longer groups are split in timed pairs
  edit.captions.items = captionItems(tr, edit, edit.captions.style, D).flatMap((it) => {
    if (it.tag || it.words.length <= 2) return [it];
    const out = []; for (let i = 0; i < it.words.length; i += 2) { const ws = it.words.slice(i, i + 2); out.push({ ...it, id: uid(), words: ws, s0: ws[0].s0, s1: it.words[i + 2] ? it.words[i + 2].s0 - 0.01 : it.s1 }); }
    return out;
  });
  const shout = shoutedWords(tr?.words, D, FR, plan.clip.start, plan.clip.end, plan.captionsShout || []);
  for (const it of edit.captions.items) for (const w of it.words) {
    if (it.tag) continue;
    w.w = w.w.replace(/[,.;:…]+$/, '');
    if (shout.has(w.s0) && !/[!?]$/.test(w.w)) w.w += '!';
    const ref = plan.splits.find((sp) => w.s0 >= sp.start && w.s0 <= sp.end && sp.reference.toLowerCase().split(/\s+/).includes(bare(w.w).toLowerCase()));
    if (ref) w.big = true;
  }
  edit.adjust = { brightness: 104, contrast: Math.round(100 + plan.grade.contrast * 100), saturation: Math.round(100 + plan.grade.saturation * 100), warmth: Math.round(plan.grade.warmth * 100) };
  edit.look = '';
  edit.audio = { ...edit.audio, normalize: true, denoise: true, loud: true };
  edit.music = null; edit.sfx = []; edit.transition = 'cut';
  const warn = [...plan.warnings];
  if (edit.reframe.layout === 'fit') warn.push('No face found in this clip — the whole picture is shown instead of a facecam crop.');
  if (plan.splits.length) warn.push(`No cleared visuals attached for ${plan.splits.map((s) => `"${s.reference}"`).join(', ')} — kept full-screen with a bigger caption. Add your own picture to a split in the editor to show it.`);
  warn.push('Stream overlays and chat are cropped out by the tight facecam where possible; check the corners before posting.');
  edit.rant = { ai: !!plan.ai, warnings: warn, postCaption: plan.postCaption || '' };
}

// The line for a text hook card: the payoff teased from the clip's own words
export const hookLine = (clip, tr) => payoffHook(clip, tr);

// "Top N" countdown compilation (worst → best), modelled on ranking videos: blurred backdrop,
// video in the middle band, a title with a highlighted word and a list that fills in as it plays.
export function buildRanking({ project, clips, D, tr }) {
  const picks = clips.filter((c) => c.edit && c.type !== 'compilation' && !c.hookOf).slice(0, 5);
  if (picks.length < 3) return null;
  const order = [...picks].reverse(); // #N first, #1 last
  const segments = [], marks = [];
  let t = 0;
  order.forEach((c, i) => {
    marks.push({ rank: picks.length - i, at: t, label: shortTitle(c.title) });
    for (const s of c.edit.segments) { segments.push({ ...s, id: uid() }); t += segDur(s); }
  });
  const who = (project.author || '').trim() || (project.title || '').split(/[|\-–—:(]/)[0].trim().split(/\s+/).slice(0, 3).join(' ');
  const kinds = new Set(picks.map((c) => c.type));
  const adj = kinds.size === 1 && kinds.has('funny') ? 'Funniest' : kinds.size === 1 && kinds.has('hype') ? 'Craziest' : 'Best';
  const style = { ...CAPTION_PRESETS.ranking, size: 46 };
  const edit = {
    pid: project.id,
    style: 'viral', aspect: '9:16', format: 'ranking',
    segments,
    reframe: { mode: 'auto', x: 0.5, y: 0.5, zoom: 1, track: [], layout: 'fit', fitY: 0.66 },
    zooms: [], adjust: { brightness: 100, contrast: 100, saturation: 100 }, transition: [project.setup?.transition, state.settings?.transition].find((x) => x && x !== 'auto') || 'whip',
    captions: { enabled: !!tr, preset: 'ranking', style, pos: 0.9, items: [], speakers: picks[0].edit.captions.speakers },
    music: null, sfx: [],
    overlays: [{ id: uid(), type: 'ranking', t0: 0, t1: t, title: `Ranking ${who ? who + '’s' : 'the'} ${adj} Moments`, hi: [who ? who + '’s' : '', adj].filter(Boolean), marks }],
    audio: { dialogue: 1, normalize: true, denoise: true },
  };
  edit.captions.items = captionItems(tr, edit, style, D);
  // a punch-in on each moment's payoff
  order.forEach((c, i) => { const p = srcToTl(edit, c.peak); if (p != null) edit.zooms.push({ id: uid(), t: Math.max(0, p - 0.1), dur: 1.4, zoom: 1.15, kind: 'punch' }); });
  if (project.setup?.zoomStyle) edit.zoomStyle = project.setup.zoomStyle;
  edit.sfx = project.setup?.sfx === false ? [] : autoSfx(edit, { style: 'viral', force: project.setup?.sfx === true });
  const sc = Object.fromEntries(Object.keys(picks[0].scores).map((k) => [k, Math.round(picks.reduce((a, c) => a + (c.scores[k] || 0), 0) / picks.length)]));
  return {
    id: uid(), type: 'compilation', title: `Top ${picks.length}: ${adj.toLowerCase()} moments`, category: `Top ${picks.length} ranking`,
    start: Math.min(...picks.map((c) => c.start)), end: Math.max(...picks.map((c) => c.end)), peak: picks[0].peak, scores: sc,
    reasons: ['Countdown compilation of the strongest clips: ranking videos keep viewers to the end to see #1.', `Order: ${marks.map((m) => `#${m.rank} ${m.label}`).join(' · ')}`],
    createdAt: Date.now(), edit, thumb: picks[0].thumb,
  };
}
const shortTitle = (s = '') => { const w = s.replace(/[“”"]/g, '').replace(/[.…!?]+$/, '').split(/\s+/); return w.slice(0, 4).join(' ') + (w.length > 4 ? '…' : ''); };

export function musicFor(track, edit, clip, why = '') {
  const tlPeak = clip ? srcToTl(edit, clip.peak) ?? 0 : 0;
  // align a beat of the track's strongest section with the punchline
  const beat = 60 / (track.bpm || 120);
  let offset = track.bestSection || 0;
  if (track.bpm) offset = Math.max(0, offset - (tlPeak % beat) + (track.beatOffset || 0));
  // start early enough that the song doesn't run out before the clip ends
  const len = edit ? timelineDur(edit) : 0;
  if (track.duration && len && offset + len > track.duration - 0.5) offset = Math.max(0, track.duration - len - 0.5);
  return { trackId: track.id, name: track.name, artist: track.artist, offset, start: 0, volume: 0.32, duck: 0.55, fadeIn: 0.6, fadeOut: 2, why };
}

// Duck music under dialogue using the analysed speech activity of the source.
export function dialogueActiveAt(D, src) { return D ? D.active[Math.floor(src * FR)] === 1 : false; }

// A clean starting point for editing by hand: one cut of the chosen range, centred, nothing automatic.
// Captions are prepared from the transcript but start switched off; everything else is added by the user.
export function blankEdit({ clip, project, tr, D, aspect = '9:16' }) {
  const [tw, th] = ASPECTS[aspect] || ASPECTS['9:16'];
  const wider = project.width && project.height && tw / th < project.width / project.height - 0.01;
  const edit = {
    pid: project.id, style: 'minimal', aspect, format: 'auto', manual: true,
    segments: [{ id: uid(), src0: clip.start, src1: clip.end, speed: 1 }],
    reframe: { mode: 'manual', x: 0.5, y: 0.5, zoom: 1, track: [], layout: wider ? 'fit' : 'single', fitY: 0.5 },
    zooms: [],
    adjust: { brightness: 100, contrast: 100, saturation: 100 },
    transition: 'cut',
    captions: { enabled: false, preset: 'outlineBold', style: { ...CAPTION_PRESETS.outlineBold }, pos: 0.7, items: [], speakers: { enabled: false, colors: SPEAKER_COLORS.slice(0, 2), names: [] } },
    music: null, sfx: [], overlays: [],
    audio: { dialogue: 1, normalize: false, denoise: false },
  };
  if (tr) edit.captions.items = captionItems(tr, edit, edit.captions.style, D);
  return edit;
}

// Up to 10 versions of one clip, each a different take on the same moment: opening, length, pacing,
// caption look, layout and hook line all change, so the same clip can be posted several ways.
export const VARIATIONS = [
  { label: 'Original' },
  { label: 'Question card', hookVariant: 'text', captionPreset: 'streamBox', style: 'viral' },
  { label: 'Text hook', hookVariant: 'text' },
  { label: 'Fast cut', style: 'energy', captionPreset: 'bigWord' },
  { label: 'Tight 20s', short: 20, style: 'viral' },
  { label: 'Big captions', captionPreset: 'bigWord' },
  { label: 'Story headline', editFormat: 'headline' },
  { label: 'Boxed captions', captionPreset: 'streamBox', style: 'viral' },
  { label: 'Two-word captions', captionPreset: 'streamDuo', style: 'natural' },
  { label: 'Loop ending', loop: true, style: 'viral' },
];
export function variationClip(c, k) {
  const spec = VARIATIONS[k];
  const v = { ...structuredClone({ ...c, edit: null, versions: null }), id: uid(), hookOf: c.id, hookIdx: k, hookLabel: `V${k + 1} · ${spec.label}`, variation: k, createdAt: Date.now() };
  if (spec.hookVariant) v.hookVariant = spec.hookVariant;
  const pay = c.story?.payoff ?? c.peak;
  if (spec.short && pay != null && c.end - c.start > spec.short + 2) { v.start = Math.max(c.start, Math.min(pay - spec.short + 3, c.end - spec.short)); v.end = Math.min(c.end, v.start + spec.short); }
  // ends just after the payoff, so the end runs straight back into the start
  if (spec.loop && pay != null && c.end - pay > 1.5 && pay + 1.1 - v.start >= CLIP_MIN) v.end = Math.min(c.end, pay + 1.1);
  return { v, spec };
}
