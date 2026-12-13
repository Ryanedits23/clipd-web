// On-device screenshot reading (Tesseract, Apache-2.0): works without any API key. The engine is bundled; the 2.9 MB
// English model is downloaded once from Clipd's own site on first use and then cached on this device.
// Only numbers printed next to a recognised label are taken; everything is shown for review before saving.
import Tesseract from '../vendor/tesseract/tesseract.esm.min.js';
import { parseNumber } from './analytics.js';

const base = new URL('../vendor/tesseract/', import.meta.url).href;
const MODEL = 'https://ryanedits23.github.io/clipd-web/ocr';
let worker = null;
async function getWorker() {
  worker ||= Tesseract.createWorker('eng', 1, {
    workerPath: base + 'worker.min.js', corePath: base + 'core/tesseract-core-simd-lstm.wasm.js', langPath: MODEL,
    workerBlobURL: false, gzip: true, cacheMethod: 'write',
  }).catch((e) => { worker = null; throw e; });
  return worker;
}

// label words → metric key (checked longest first). Platform words decide which keys apply.
const LABELS = [
  ['stayedToWatch', /stayed to watch|^viewed$/], ['engagedViews', /engaged views/], ['avgPctViewed', /average percentage viewed|avg\.? percentage/],
  ['avgViewDuration', /average view duration|avg\.? view duration/], ['avgWatchTime', /average watch time|avg\.? watch time/],
  ['watchedFull', /watched (the )?full video|completion rate|watched full/], ['skipRate', /skip rate/], ['reach', /accounts reached|^reach$|people reached/],
  ['newFollowers', /new followers/], ['subscribers', /subscribers( gained)?|^subs$/], ['follows', /^follows$|^followers gained|^follows /],
  ['impressions', /^impressions$/], ['watchTime', /watch time \(hours\)|total (play|watch) time|^watch time$/],
  ['views', /^(video )?views$|^plays$|^views /], ['likes', /^likes$|^reactions$|^likes /], ['comments', /^comments$|^comments /],
  ['shares', /^shares$|^shares /], ['saves', /^saves$|^saves /],
];
const MAP = { tiktok: { avgViewDuration: 'avgWatchTime', newFollowers: 'newFollowers', follows: 'newFollowers', subscribers: 'newFollowers' },
  instagram: { avgViewDuration: 'avgWatchTime', newFollowers: 'follows', subscribers: 'follows' },
  youtube: { avgWatchTime: 'avgViewDuration', newFollowers: 'subscribers', follows: 'subscribers' },
  other: { avgViewDuration: 'avgWatchTime', newFollowers: 'follows', subscribers: 'follows' } };

export function detectPlatform(text) {
  const t = text.toLowerCase();
  const score = {
    youtube: /youtube|studio|stayed to watch|engaged views|subscribers|swiped away|average percentage viewed/g,
    tiktok: /tiktok|watched full video|new followers|for you|traffic source|total play time/g,
    instagram: /instagram|accounts reached|skip rate|reels?\b|interactions|non-followers/g,
    facebook: /facebook|reactions|3-second|1-minute views|people reached/g,
  };
  const best = Object.entries(score).map(([k, re]) => [k, (t.match(re) || []).length]).sort((a, b) => b[1] - a[1])[0];
  return best[1] ? best[0] : 'other';
}
const NUM = /^[-+]?(\d[\d,.\s]*\d|\d)(\.\d+)?\s?([kmb]|%|s|sec|min|h)?$|^\d{1,2}:\d{2}(:\d{2})?$|^(\d+h\s?:?\s?)?\d+m(in)?\s?(\d+s)?$/i;
const isNum = (s) => NUM.test(s.trim());
const clean = (s) => s.replace(/[|•·]/g, ' ').replace(/\s+/g, ' ').trim();

// Layout matching on OCR words: words are grouped into phrases (split at wide gaps), then every label is paired
// with the closest unused number on its row to the right, else just below it, else just above it.
const LBL = (t) => /[a-z]{3}/i.test(t) && !isNum(t);
export function phrasesFromLines(lines) {
  const out = [];
  for (const ln of lines) {
    const ws = (ln.words || []).filter((w) => w.text?.trim());
    if (!ws.length) { if (ln.text?.trim()) out.push({ text: clean(ln.text), b: ln.bbox }); continue; }
    const lh = Math.max(8, ln.bbox.y1 - ln.bbox.y0);
    let cur = null;
    for (const w of ws) {
      if (cur && w.bbox.x0 - cur.b.x1 < 0.9 * lh) { cur.text += ' ' + w.text; cur.b = { x0: cur.b.x0, y0: Math.min(cur.b.y0, w.bbox.y0), x1: w.bbox.x1, y1: Math.max(cur.b.y1, w.bbox.y1) }; }
      else { if (cur) out.push(cur); cur = { text: w.text, b: { ...w.bbox } }; }
    }
    if (cur) out.push(cur);
  }
  return out.map((p) => ({ ...p, text: clean(p.text) })).filter((p) => p.text);
}
export function pairsFromLines(lines) {
  const P = [];
  for (const p of phrasesFromLines(lines)) {
    // "Likes 640" inside one phrase: split it
    const m = p.text.match(/^(.*?[a-z%)\]][^\d]*?)\s+([-+]?\d[\d,.]*\s?[kmb%]?|\d{1,2}:\d{2}(?::\d{2})?|[\d.]+\s?(?:s|sec|min|h))$/i);
    if (m && LBL(m[1])) P.push({ text: m[1].trim(), b: p.b, num: false, inline: m[2].trim() });
    else P.push({ ...p, num: isNum(p.text.replace(/^\+/, '')) });
  }
  const nums = P.filter((p) => p.num), used = new Set(), out = [];
  const h = (b) => b.y1 - b.y0, cx = (b) => (b.x0 + b.x1) / 2;
  const overlapY = (a, b) => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0.5 * Math.min(h(a), h(b));
  const overlapX = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > -0.25 * (a.x1 - a.x0) || Math.abs(cx(a) - cx(b)) < 0.6 * (a.x1 - a.x0);
  // known metric labels claim their numbers first, so a subtitle can't take a metric's value
  const known = (t) => LABELS.some(([, re]) => re.test(t.toLowerCase().replace(/[:()]+$/, '').trim()));
  for (const l of P.filter((p) => !p.num && LBL(p.text) && p.text.length <= 48).sort((a, b) => known(b.text) - known(a.text))) {
    if (l.inline) { out.push({ label: l.text, raw: l.inline }); continue; }
    const free = nums.filter((n) => !used.has(n));
    const right = free.filter((n) => overlapY(l.b, n.b) && n.b.x0 >= l.b.x1 - 2).sort((a, b) => a.b.x0 - b.b.x0)[0];
    const between = right && P.some((q) => q !== l && q !== right && !q.num && overlapY(l.b, q.b) && q.b.x0 > l.b.x1 && q.b.x1 < right.b.x0);
    const below = free.filter((n) => n.b.y0 >= l.b.y1 - 3 && n.b.y0 - l.b.y1 < 3 * h(l.b) + 10 && overlapX(l.b, n.b)).sort((a, b) => a.b.y0 - b.b.y0)[0];
    const above = free.filter((n) => n.b.y1 <= l.b.y0 + 3 && l.b.y0 - n.b.y1 < 2 * h(l.b) + 8 && overlapX(l.b, n.b)).sort((a, b) => b.b.y1 - a.b.y1)[0];
    const pick = right && !between ? right : below || above;
    if (pick) { used.add(pick); out.push({ label: l.text, raw: pick.text.replace(/^\+/, '') }); }
  }
  return out;
}

export function toExtraction(text, pairs) {
  const platform = detectPlatform(text);
  const target = platform === 'facebook' ? 'other' : platform;
  const metrics = {}, extra = [];
  for (const p of pairs) {
    const lab = p.label.toLowerCase().replace(/[:()]+$/, '').trim();
    const hit = LABELS.find(([, re]) => re.test(lab));
    let key = hit?.[0];
    if (key) key = MAP[target]?.[key] || key;
    if (key && !metrics[key]) metrics[key] = { raw: p.raw, unclear: parseNumber(p.raw) == null };
    else if (!key && extra.length < 12 && !extra.some((e) => e.label === p.label)) extra.push({ label: p.label, raw: p.raw });
  }
  return { platform: target, platformName: platform === 'facebook' ? 'Facebook' : platform === 'other' ? '' : undefined, kind: /audience retention|retention rate/i.test(text) ? 'retention' : /channel analytics|account overview|last (7|28|60|90|365) days|your channel|profile views/i.test(text) && !/video (analytics|views)|short analytics|reel insights|post insights|average watch time|watched full|stayed to watch|average view duration|average percentage viewed|skip rate/i.test(text) ? 'overview' : 'post', metrics, extra, notes: 'Read on this device — check each number against the screenshot.' };
}

// OCR reads dark text on light best: grey, inverted when the app screen is dark, small screens scaled up
function prep(src) {
  const k = src.width < 1200 ? 2 : 1, c = document.createElement('canvas'); c.width = src.width * k; c.height = src.height * k;
  const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, c.width, c.height);
  const im = x.getImageData(0, 0, c.width, c.height), d = im.data;
  let sum = 0; for (let i = 0; i < d.length; i += 4 * 16) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const dark = sum / (d.length / 64) < 110;
  for (let i = 0; i < d.length; i += 4) { let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; if (dark) g = 255 - g; d[i] = d[i + 1] = d[i + 2] = g; }
  x.putImageData(im, 0, 0);
  return c;
}
// canvas/blob → extraction in the same shape the Claude reader returns
export async function readScreenshot(img, onProgress) {
  const w = await getWorker();
  const { data } = await w.recognize(prep(img), {}, { blocks: true, text: true });
  const lines = (data.blocks || []).flatMap((b) => (b.paragraphs || []).flatMap((p) => p.lines || [])); // each line keeps its words
  onProgress?.(1);
  return toExtraction(data.text || '', pairsFromLines(lines));
}
