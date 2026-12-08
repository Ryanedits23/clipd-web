// Earn: a helper for Content Rewards (contentrewards.com) and clipping campaigns on Whop (paid per 1,000 views). Scores pasted campaigns, plans clips
// from videos analysed in clipd, builds a rules checklist and reviews daily stats.
// Nothing is invented: a rule or number that isn't in the pasted campaign text shows as "Check the campaign page".
import { h, icon, toast, uid, clamp, modal } from './ui.js';
import { get, put, state, netFetch } from './store.js';
import { loadAnalysis } from './pipeline.js';
import { payoffHook } from './autoedit.js';
import { pie, meters, bars, SERIES, OTHER } from './charts.js';

const KEY = 'earn_v1';
const CHECK = 'Check the campaign page';
export const PLAT = { tiktok: 'TikTok', reels: 'Instagram Reels', shorts: 'YouTube Shorts', x: 'X' };
const ANGLES = { story: 'Story', controversy: 'Controversy', lesson: 'Lesson', reaction: 'Reaction', result: 'Result' };
const ANGLE_OF = { story: 'story', hottake: 'controversy', insight: 'lesson', funny: 'reaction', reaction: 'reaction', emotional: 'reaction', hype: 'result', action: 'result' };
const today = () => new Date().toISOString().slice(0, 10);
const money = (v, cur = '$') => (v == null || !isFinite(v) ? '—' : `${cur}${v >= 100 ? Math.round(v).toLocaleString() : v.toFixed(2)}`);
const fmtN = (v) => (v == null ? '—' : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : String(Math.round(v)));
const words = (s) => String(s || '').split(/\s+/).filter(Boolean);
const cap8 = (s) => { const w = words(s); return w.length <= 8 ? w.join(' ') : w.slice(0, 8).join(' ').replace(/[,;:]$/, '') + '…'; };

/* ---------------- data ---------------- */
let data = null;
// Campaigns you joined, exactly as your Content Rewards cards showed them on 7 Dec 2026. Rules aren't on the cards,
// so they stay "Check the campaign page" until clipd finds the campaign on Content Rewards or you add them.
const JOINED_V1 = [
  { name: 'TJR $100,000 Clipping Campaign', org: 'Reach', paid: 20595, budget: 100000, clippers: 491, rate: 0.65, platforms: ['tiktok', 'reels', 'shorts'] },
  { name: '$2,500 Marlon Clipping Campaign', org: 'Reach', paid: 198, budget: 2500, clippers: 3, rate: 2, platforms: ['shorts'] },
  { name: '$9,000 Jason Pool Campaign', org: 'Reach', paid: null, budget: 9000, clippers: 366, rate: null, type: 'pool', platforms: ['tiktok', 'reels', 'shorts', 'x'] },
  { name: 'Alpha Futures Clipping Campaign', org: 'Click Culture', paid: 49, budget: 4000, clippers: 3, rate: 0.8, platforms: ['shorts', 'tiktok', 'reels'] },
  { name: 'Daddy Wellness Public', org: 'Click Culture', paid: 367, budget: 2000, clippers: 2, rate: 0.1, platforms: ['tiktok', 'reels', 'shorts'] },
  { name: 'Fundingpips Clipping', org: 'FundingPips', paid: 2460, budget: 4000, clippers: 2300, rate: 6, platforms: ['reels', 'tiktok', 'shorts'] },
];
function seedJoined(d) {
  if (d.joinedV1) return;
  for (const j of JOINED_V1) {
    if (d.campaigns.some((c) => c.f.name.toLowerCase() === j.name.toLowerCase())) continue;
    const raw = [j.name, `By ${j.org}`, j.paid != null ? `$${j.paid} / $${j.budget}` : `$${j.budget} pool`, j.rate != null ? `$${j.rate} per 1,000 views` : 'Pool campaign', `${j.clippers} clippers joined`].join('\n');
    const f = parseCampaign(raw, { name: j.name });
    Object.assign(f, { rate: j.rate, budget: j.budget, paid: j.paid, leftPct: j.paid != null ? Math.round(100 - (j.paid / j.budget) * 100) : null, clippers: j.clippers, platforms: j.platforms, org: j.org, type: j.type || 'cpm', status: 'active' });
    d.campaigns.push({ id: uid(), raw, base: f, f, createdAt: Date.now() + d.campaigns.length, joined: true, chosen: true, fromShot: true, budgetLog: f.leftPct != null ? [[Date.now(), f.leftPct]] : [] });
  }
  d.joinedV1 = 1;
}
async function load() {
  data ||= (await get('kv', KEY).catch(() => null)) || {};
  data.profile ||= { platforms: ['tiktok'], hours: 3, followers: {}, payout: '', killRate: 50, zar: null };
  data.profile.fee ??= 10;
  data.campaigns ||= []; data.posts ||= []; data.hours ||= {};
  if (!data.joinedV1) { seedJoined(data); await put('kv', KEY, data).catch(() => {}); }
  return data;
}
const save = () => put('kv', KEY, data);

/* ---------------- parsing pasted campaign text ---------------- */
const num = (s) => { if (s == null) return null; s = String(s).replace(/[,\s$]/g, '').toLowerCase(); const v = parseFloat(s); if (!isFinite(v)) return null; return v * (s.endsWith('k') ? 1e3 : s.endsWith('m') ? 1e6 : 1); };
const sentencesOf = (t) => t.split(/\n+|(?<=[.!?])\s+(?=[A-Z#@])/).map((x) => x.trim().replace(/^[-•*·▪>]+\s*|^\d+[.)]\s+/, '')).filter((x) => x.length > 2);
const MONEY = '\\$\\s?([\\d.,]+\\s?[km]?)';
export function parseCampaign(raw, { name, link } = {}) {
  const t = String(raw || '').replace(/ /g, ' '), S = sentencesOf(t), f = {};
  const m = (re) => t.match(re);
  let x = m(new RegExp(`${MONEY}\\s*(?:usd\\s*)?(?:\\/|per|for every|every|a)\\s*(?:1[,.]?000|1\\s?k|thousand|k)\\b`, 'i')) || m(new RegExp(`(?:cpm|rate)[^$\\n]{0,20}${MONEY}`, 'i')) || m(new RegExp(`${MONEY}\\s*cpm`, 'i'));
  f.rate = x ? num(x[1]) : null;
  x = m(new RegExp(`min(?:imum)?\\.?\\s*(?:payout|pay|earning)s?[^$\\n]{0,25}${MONEY}`, 'i')); f.minPay = x ? num(x[1]) : null;
  x = m(new RegExp(`(?:max(?:imum)?\\.?\\s*(?:payout|pay|earning)s?|capped at|cap of)[^$\\n]{0,25}${MONEY}`, 'i')); f.maxPay = x ? num(x[1]) : null;
  // budget: "$X of $Y paid out" / "$X / $Y" / "budget $Y" / "N% left" / "N% used"
  x = m(new RegExp(`${MONEY}\\s*(?:\\/|of|out of)\\s*${MONEY}([^\\n]{0,24})`, 'i'));
  if (x && !/views/i.test(x[3])) { f.budget = num(x[2]); const v = num(x[1]); if (/left|remain/i.test(x[3])) f.left = v; else f.paid = v; }
  if (f.budget == null) { x = m(new RegExp(`(?:total\\s+)?budget[^$\\n]{0,20}${MONEY}`, 'i')); if (x) f.budget = num(x[1]); }
  if (f.left == null) { x = m(new RegExp(`${MONEY}\\s*(?:left|remaining)`, 'i')) || m(new RegExp(`(?:left|remaining)[^$\\n]{0,15}${MONEY}`, 'i')); if (x) f.left = num(x[1]); }
  x = m(/(\d{1,3}(?:\.\d+)?)\s?%\s*(?:of (?:the )?budget\s*)?(left|remaining)/i); const y = m(/(\d{1,3}(?:\.\d+)?)\s?%\s*(?:of (?:the )?budget\s*)?(used|paid|spent|claimed|complete)/i);
  f.leftPct = x ? +x[1] : y ? 100 - +y[1] : f.budget && f.left != null ? (f.left / f.budget) * 100 : f.budget && f.paid != null ? 100 - (f.paid / f.budget) * 100 : null;
  if (f.leftPct != null) f.leftPct = Math.round(clamp(f.leftPct, 0, 100));
  const L = t.toLowerCase();
  f.platforms = [/tik ?tok/.test(L) && 'tiktok', /instagram|\breels?\b|\big\b/.test(L) && 'reels', /youtube|\bshorts\b|\byt\b/.test(L) && 'shorts', /twitter|\bx\.com\b|\bon x\b|\bx \(/.test(L) && 'x'].filter(Boolean);
  f.tags = [...new Set(t.match(/#[\p{L}\p{N}_]+/gu) || [])].filter((s) => !/^#\d+$/.test(s));
  f.mentions = [...new Set((t.match(/(?<![\w.@])@[A-Za-z0-9_.]{2,30}/g) || []).map((s) => s.replace(/\.$/, '')))];
  const urls = [...new Set((t.match(/https?:\/\/[^\s)<>"']+/g) || []).map((u) => u.replace(/[.,;]$/, '')))];
  const urlSent = (u) => S.find((s) => s.includes(u)) || '';
  f.reqLinks = urls.filter((u) => /caption|bio|description|include|add|put|link in/i.test(urlSent(u)) && !/source|footage|content|drive|folder|download|watch/i.test(urlSent(u)));
  f.source = link || urls.find((u) => !f.reqLinks.includes(u)) || null;
  x = m(/(\d+)\s*(?:-|–|to)\s*(\d+)\s*(?:s|secs?|seconds)\b/i);
  const mn = m(/(?:at least|minimum(?: of)?|min\.?|longer than|over)\s*(\d+)\s*(?:s|secs?|seconds)\b/i);
  f.minLen = x ? +x[1] : mn ? +mn[1] : null;
  const mx = m(/(\d+)\s*(?:-|–|to)\s*(\d+)\s*(?:s|secs?|seconds)\b/i) || m(/(?:under|max(?:imum)?(?: of)?|no longer than|less than|up to|shorter than)\s*(\d+)\s*(s|secs?|seconds|min(?:ute)?s?)\b/i);
  f.maxLen = mx ? (mx[2] && /^\d+$/.test(mx[2]) ? +mx[2] : +mx[1] * (/^min/i.test(mx[2] || '') ? 60 : 1)) : null;
  x = m(/([\d.,]+\s?k?)\s*\+?\s*followers/i); f.minFollowers = x ? num(x[1]) : null;
  x = m(/([\d,]+)\s*(?:clippers|creators|submissions|participants|people (?:have )?joined)/i); f.clippers = x ? num(x[1]) : null;
  f.disclosure = /#ad\b|paid partnership|sponsored|disclos|branded content/i.test(t);
  f.watermark = S.filter((s) => /watermark/i.test(s));
  f.banned = S.filter((s) => /\b(no|don'?t|do not|not allowed|banned|prohibited|never|avoid|forbidden)\b/i.test(s) && !/watermark/i.test(s));
  f.rules = S.filter((s) => /\b(must|required?|need(?:s)? to|have to|include|tag|mention|hashtag|caption|only|link|length|seconds|disclos|watermark|no|don'?t|do not|not allowed|banned|prohibited)\b/i.test(s));
  f.countries = S.filter((s) => /countr|worldwide|global|region|international|united states|tier ?1|south africa|\b(us|usa|uk|eu|canada|australia)\b[^.\n]{0,25}\bonly\b|\bonly\b[^.\n]{0,25}\b(us|usa|uk|eu|canada|australia)\b/i.test(s));
  f.audience = S.filter((s) => /\baudiences?\b/i.test(s) && /\d+\s?%|\b(us|usa|uk|au|eu|ca|tier ?1)\b|united states|australia|canada|english/i.test(s));
  f.saOK = /south africa|worldwide|global|all countries|any country|international|everywhere/i.test(t) ? true : f.countries.length ? false : null;
  f.payTerms = S.filter((s) => /payout|payment|paid (?:out|weekly|monthly|every|within)|pay(?:s)? (?:out|weekly|monthly|every)|within \d+ days|net ?\d+|paypal|crypto|stripe|bank|usdc|wise/i.test(s) && !/per\s*(1[,.]?000|1k|k)\b/i.test(s));
  f.verify = S.filter((s) => /verif|screenshot|insights|analytics|tracked|tracking/i.test(s));
  f.verifyUnclear = f.verify.some((s) => /verif/i.test(s)) && !f.verify.some((s) => /screenshot|insights|analytics|api|connect|link your|tracked automatically|automatic/i.test(s));
  f.name = name || (t.split('\n').map((s) => s.trim()).find((s) => s && s.length < 70) || 'Untitled campaign');
  return f;
}

/* ---------------- Content Rewards (contentrewards.com) ----------------
   Public pages only: the Discover list and each campaign's page, which anyone can open without signing in
   (robots.txt allows them). Rules that a campaign shows only after you join stay "Check the campaign page".
   Joining, submitting and your earnings need your Content Rewards login, which clipd never asks for. */
const CR = 'https://contentrewards.com';
export const crId = (s) => (String(s || '').match(/contentrewards\.com\/(?:c\/)?campaigns\/([0-9a-f-]{36})/i) || [])[1] || null;
async function crPage(url) {
  const r = await netFetch(url, { headers: { accept: 'text/html' } });
  if (!r.ok) throw new Error(r.status === 404 ? 'That campaign wasn’t found — it may have ended' : `Content Rewards didn’t answer (${r.status || 'offline'})`);
  return r.text();
}
// Next.js streams its data in self.__next_f.push([1,"…"]) chunks: join them back into text
function rscText(html) {
  let out = '';
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)) { try { out += JSON.parse(`"${m[1]}"`); } catch { /* skip a chunk that isn't plain text */ } }
  return out;
}
function objectAt(t, start) {
  let d = 0, q = false;
  for (let j = start; j < t.length; j++) {
    const c = t[j];
    if (q) { if (c === '\\') j++; else if (c === '"') q = false; continue; }
    if (c === '"') q = true; else if (c === '{') d++; else if (c === '}' && --d === 0) return JSON.parse(t.slice(start, j + 1));
  }
  return null;
}
export function crParse(html, id) {
  const t = rscText(html), key = `"queryKey":["campaigns","detail","${id}"]`;
  let i = t.indexOf(key); if (i < 0) i = t.indexOf('"payoutModel"');
  const k = '"state":{"data":', s = i < 0 ? -1 : t.lastIndexOf(k, i);
  const o = s < 0 ? null : objectAt(t, s + k.length);
  if (!o?.name) throw new Error('Couldn’t read this campaign page — paste its details instead');
  return o;
}
const CR_PLAT = { tiktok: 'tiktok', instagram: 'reels', youtube: 'shorts', twitter: 'x', x: 'x' };
const usd = (c) => (c == null ? null : c / 100);
// A campaign from its page: the structured numbers, plus the brief run through the same reader as a paste
export function crCampaign(o) {
  const pm = o.configuration?.payoutModel || [], rates = pm.map((p) => usd(p.rate)).filter((v) => v != null);
  const plats = [...new Set(pm.map((p) => CR_PLAT[String(p.platform).toLowerCase()]).filter(Boolean))];
  const lines = [o.name, ...pm.map((p) => `${p.platform}: $${usd(p.rate)} per 1k views, min payout $${usd(p.minPayout)}, max payout $${usd(p.maxPayout)}`), o.description || ''];
  const raw = lines.join('\n'), f = parseCampaign(raw, { name: o.name });
  const budget = usd(o.configuration?.budget), spent = usd(o.metrics?.budgetSpentCents);
  Object.assign(f, {
    rate: rates.length ? Math.max(...rates) : f.rate, rateMin: rates.length ? Math.min(...rates) : null,
    minPay: pm.length ? usd(Math.min(...pm.map((p) => p.minPayout ?? Infinity))) : f.minPay,
    maxPay: pm.length ? usd(Math.max(...pm.map((p) => p.maxPayout ?? 0))) || null : f.maxPay,
    budget, paid: spent, leftPct: o.metrics?.budgetProgressBps != null ? Math.round(clamp(100 - o.metrics.budgetProgressBps / 100, 0, 100)) : budget && spent != null ? Math.round(100 - (spent / budget) * 100) : f.leftPct,
    clippers: o.metrics?.creatorCount ?? f.clippers, platforms: plats.length ? plats : f.platforms,
    type: o.type, status: o.status, apply: !!o.requiresApplication, lockedRules: (o.briefCounts?.contentRules || 0) + (o.briefCounts?.creatorRequirements || 0),
    views: o.metrics?.totalViews ?? null, launched: o.launchDate || null, org: o.organization?.name || null, category: o.configuration?.content?.contentCategories?.map((x) => x.name).join(', ') || null,
    payout: pm.map((p) => ({ platform: CR_PLAT[String(p.platform).toLowerCase()] || String(p.platform), rate: usd(p.rate), min: usd(p.minPayout), max: usd(p.maxPayout) })),
    desc: o.description || '', banner: o.banner || null, logo: o.organization?.logoUrl || null, verified: !!o.organization?.verified,
    approved: o.metrics?.approvedSubmissionCount ?? null, paidOut: usd(o.metrics?.paidOutCents), refs: o.briefCounts?.references || 0,
    preApproval: !!o.configuration?.requirement?.preApproval, contentTypes: o.configuration?.content?.contentTypes?.map((x) => x.name).join(', ') || null,
  });
  if (!f.payTerms.length && f.type === 'cpm') f.payTerms = ['Content Rewards pays per-1k-view campaigns in rounds: 7 days of earning, then a 3-day hold, less a 10% creator fee; withdraw through Whop.'];
  if (f.type && f.type !== 'cpm') f.rate = null; // per post, retainer and pool campaigns aren't paid per 1k views
  return { raw, f };
}
export async function crImport(link) {
  const id = crId(link); if (!id) throw new Error('Not a Content Rewards campaign link');
  const o = crParse(await crPage(`${CR}/c/campaigns/${id}`), id);
  return { id, url: `${CR}/c/campaigns/${id}`, ...crCampaign(o) };
}
// Discover: the live list (names and links), read from the page's own structured data
export async function crDiscover(kind = 'clipping') {
  const html = await crPage(`${CR}/c/discover${kind ? `/${kind}` : ''}`), out = [];
  for (const m of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    // the list sits anywhere in the page's schema.org data (often inside @graph): collect every ListItem with a campaign link
    const walk = (o) => { if (Array.isArray(o)) return o.forEach(walk); if (!o || typeof o !== 'object') return; const id = o['@type'] === 'ListItem' && crId(o.url || o.item?.url || o.item); if (id && !out.some((x) => x.id === id)) out.push({ id, name: o.name || o.item?.name || null, url: `${CR}/c/campaigns/${id}` }); Object.values(o).forEach(walk); };
    try { walk(JSON.parse(m[1])); } catch { /* not JSON */ }
  }
  if (!out.length) for (const m of html.matchAll(/\/c\/campaigns\/([0-9a-f-]{36})/g)) if (!out.some((x) => x.id === m[1])) out.push({ id: m[1], name: null, url: `${CR}/c/campaigns/${m[1]}` });
  return out;
}

/* ---------------- Whop (whop.com) ----------------
   Content Rewards posts every new campaign in its public hub on Whop (whop.com/contentrewards), and clipping
   agencies run their own campaigns on Whop pages. Public pages only (Whop's robots.txt allows them). Joining,
   submitting and payouts happen on Whop with your own login, which clipd never asks for. */
const WHOP = 'https://whop.com';
export const isWhop = (s) => { try { const u = new URL(String(s).trim()); return u.protocol === 'https:' && /^(www\.)?whop\.com$/.test(u.hostname); } catch { return false; } };
// drops referral codes (?a=…) and tracking, so nobody else is credited when you join
export const whopClean = (s) => { const u = new URL(String(s).trim()); u.hostname = 'whop.com'; u.search = ''; u.hash = ''; return u.href; };
async function whopHtml(url) {
  const r = await netFetch(url, { headers: { accept: 'text/html' } });
  if (!r.ok) throw new Error(r.status === 404 ? 'That Whop page wasn’t found' : `Whop didn’t answer (${r.status || 'offline'})`);
  return r.text();
}
const PAY_RX = /\$\s?[\d.,]+\s*(?:usd\s*)?(?:\/|per)\s*(?:1[,.]?000|1\s?k)\b|\bcpm\b/i;
// The hub's feed: only posts by Content Rewards' own account (@contentrewardsbot) — anyone else's posts are skipped
export function whopHubParse(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html'), out = [];
  for (const a of doc.querySelectorAll('a[href*="contentrewards.com/c/campaigns/"]')) {
    const id = crId(a.getAttribute('href')); if (!id || out.some((x) => x.id === id)) continue;
    let p = a.parentElement, post = null;
    for (let k = 0; p && k < 16; k++, p = p.parentElement) {
      const hs = p.querySelectorAll('h1');
      if (hs.length > 1) break; // reached a container holding several posts
      if (hs.length === 1 && /@contentrewardsbot\b/.test(p.textContent)) { post = p; break; }
    }
    if (post) out.push({ id, name: post.querySelector('h1').textContent.trim() || null, url: `${CR}/c/campaigns/${id}`, via: 'whop' });
  }
  return out;
}
export const whopDiscover = async () => whopHubParse(await whopHtml(`${WHOP}/contentrewards/`));
// A campaign link on Whop: one that points to a Content Rewards campaign is read from Content Rewards;
// otherwise the post on the page that states the pay is read like a paste (nothing is filled in that it doesn't say)
export async function whopImport(link) {
  if (!isWhop(link)) throw new Error('Not a Whop link');
  const url = whopClean(link);
  if (/^https:\/\/whop\.com\/(contentrewards|join-content-rewards-hub)\/?$/.test(url)) throw new Error('That’s the Content Rewards hub on Whop — press “Browse live campaigns” to see its new campaigns');
  const doc = new DOMParser().parseFromString(await whopHtml(url), 'text/html');
  const ids = [...new Set([...doc.querySelectorAll('a[href*="contentrewards.com/c/campaigns/"]')].map((a) => crId(a.getAttribute('href'))).filter(Boolean))];
  if (ids.length === 1) return { cr: await crImport(`${CR}/c/campaigns/${ids[0]}`) };
  doc.querySelectorAll('script,style,noscript,svg,template').forEach((n) => n.remove());
  const page = (doc.querySelector('meta[property="og:title"]')?.getAttribute('content') || doc.title || '').replace(/\s*\|\s*Whop\s*$/i, '').trim() || 'Whop campaign';
  const lines = (n) => [...n.querySelectorAll(':scope > h1, :scope > h2, :scope > h3, :scope > p, :scope > ul > li, :scope > ol > li')].map((p) => p.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const post = [...doc.querySelectorAll('div')].find((n) => n.querySelector(':scope > p') && PAY_RX.test(lines(n).join('\n')));
  if (!post) throw new Error('clipd couldn’t find a campaign with a pay rate on that Whop page — open it, copy the campaign text and paste it below');
  const ls = lines(post), head = ls[0].replace(/[^\p{L}\p{N}$&'’.,:\-+ ]/gu, '').replace(/\s+/g, ' ').trim();
  const name = head && head.length <= 70 && !PAY_RX.test(head) && !/^budget\b/i.test(head) ? head.replace(/\b([A-Z]{2,})\b/g, (w) => w[0] + w.slice(1).toLowerCase()) : page;
  const raw = ls.join('\n'), f = parseCampaign(raw, { name });
  f.org = page;
  return { whop: { url, raw, f } };
}

/* ---------------- channel setup ---------------- */
// Per-platform setup, built from the campaign's own rules plus each platform's published rules.
const PLAT_RX = { tiktok: /tik ?tok/i, reels: /instagram|\breels?\b|\big\b/i, shorts: /youtube|\bshorts?\b|\byt\b/i, x: /twitter|\bx\.com\b|\bon x\b|\bx \(/i };
const PLAT_RULES = {
  shorts: {
    account: [
      ['name', 'Channel name and handle are your own', 'No “Real” or “Official”, and nothing that looks or sounds like the creator’s channel — YouTube treats that as impersonation.'],
      ['phone', 'Phone number verified', 'YouTube Studio › Settings › Channel › Feature eligibility. One phone number can verify at most 2 channels — only use a number that’s yours.'],
    ],
    post: [['label', 'Paid promotion turned on', 'Video details › Paid promotion. YouTube then shows a disclosure label at the start of the Short.']],
    never: 'If YouTube terminates one of your channels you can’t create or use another one.',
  },
  tiktok: {
    account: [['public', 'Account is public', 'Content Rewards reads views from public accounts only.']],
    post: [['label', 'Content disclosure turned on', 'Post settings › Content disclosure. Undisclosed paid posts can be pulled from For You.']],
    never: 'Only post footage you made or have the right to share.',
  },
  reels: {
    account: [['biz', 'Switched to a Business account', 'Settings › Account type and tools. Content Rewards only connects Instagram Business accounts.']],
    post: [['label', 'Paid partnership label added', 'Anyone paid in any form for a post must add it.']],
    never: null,
  },
  x: {
    account: [['public', 'Account is public', 'Content Rewards reads views from the post itself.']],
    post: [['label', 'Paid post disclosed', 'X requires paid content to be disclosed.']],
    never: 'Don’t work around X’s phone-number limits on making accounts.',
  },
};
export function channelSetup(c, prof, save) {
  const f = c.f, onCR = !(c.whopUrl && !c.crId), site = onCR ? 'Content Rewards' : 'Whop';
  const plats = (f.platforms.length ? f.platforms : Object.keys(PLAT)).filter((p) => PLAT_RULES[p]);
  let cur = plats.includes('shorts') ? 'shorts' : plats[0];
  const lines = [...new Set([...(f.rules || []), ...(c.rulesFound || []), ...String(c.extra || '').split('\n')].map((x) => x.trim()).filter(Boolean))];
  const need = requiredBits(f).join(' ') || '#ad';
  const box = h('section', { class: 'earn-card earn-setup' });
  const items = (p) => {
    const r = PLAT_RULES[p], pay = (f.payout || []).find((x) => x.platform === p) || (f.rate != null ? { rate: f.rate, min: f.minPay, max: f.maxPay } : null);
    const mine = lines.filter((x) => PLAT_RX[p].test(x));
    const have = prof.followers?.[p];
    const acct = [
      ...r.account,
      ['followers', f.minFollowers ? `${fmtN(f.minFollowers)}+ followers` : 'No follower minimum stated', f.minFollowers ? (have != null ? `You have ${fmtN(have)} — ${have >= f.minFollowers ? 'you qualify' : 'below the minimum'}.` : 'Add your count in Earn › Settings to check.') : 'Content Rewards sets none of its own — the campaign can still ask you to apply.', 'campaign'],
      ['country', f.countries.length ? 'Country allowed' : 'Country not stated', f.countries.length ? f.countries.join(' ') : 'Check South Africa is allowed before you post.', 'campaign'],
      ...(f.apply ? [['apply', 'Applied and approved', 'This campaign makes you apply first.', 'campaign']] : []),
      ['connect', `Connected in ${site}`, onCR ? 'Settings › Connected accounts — sign in on the platform and approve. Only connected, verified accounts can submit.' : 'Follow the campaign page’s steps to link the account.'],
    ];
    const post = [
      ...r.post,
      ['caption', 'Caption includes the required text', need, 'campaign'],
      ['length', f.minLen || f.maxLen ? `Clip is ${f.minLen ?? '?'}–${f.maxLen ?? '?'} seconds` : 'Length not stated', f.minLen || f.maxLen ? 'From the campaign rules.' : 'clipd makes 20–50s clips — check the campaign page.', 'campaign'],
      ['source', 'Only the campaign’s footage', f.source ? 'Use the source content the campaign links to.' : 'Use only footage the campaign gives or allows.', 'campaign'],
      ...mine.map((x, i) => [`rule${i}`, x, `Campaign rule for ${PLAT[p]}`, 'campaign']),
      ...(onCR ? [['submit', 'Submit the link within 30 minutes', 'Content Rewards refuses posts older than that.']] : []),
    ];
    return { acct, post, pay, never: r.never };
  };
  const draw = () => {
    c.setup ||= {};
    const done = (p) => { const { acct, post } = items(p); const all = [...acct, ...post]; return [all.filter(([k]) => c.setup[`${p}:${k}`]).length, all.length]; };
    const { acct, post, pay, never } = items(cur);
    const row = ([k, t, sub, tag]) => {
      const id = `${cur}:${k}`, on = !!c.setup[id];
      return h('button', { class: `earn-chk${on ? ' on' : ''}`, role: 'checkbox', 'aria-checked': String(on), onclick: async () => { c.setup[id] = !on; if (!c.setup[id]) delete c.setup[id]; draw(); await save(); } },
        h('span', { class: 'earn-chk-box' }, on ? icon('check', 13) : null),
        h('span', { class: 'earn-chk-t' }, h('span', {}, t, tag ? h('span', { class: 'earn-tag' }, 'Campaign') : null), sub ? h('span', { class: 'muted small' }, sub) : null));
    };
    const [n, of] = done(cur);
    box.replaceChildren(...[
      h('div', { class: 'earn-card-h' }, h('h3', {}, 'Set up your channel'), h('span', { class: 'muted small' }, `${n} of ${of} done`)),
      plats.length > 1 ? h('div', { class: 'seg' }, plats.map((p) => { const [a, b] = done(p); return h('button', { class: p === cur ? 'on' : '', onclick: () => { cur = p; draw(); } }, `${PLAT[p]}${a ? ` · ${a}/${b}` : ''}`); })) : null,
      !f.platforms.length ? h('div', { class: 'note' }, icon('info', 16), h('span', {}, 'The campaign doesn’t say which platforms count — check the campaign page.')) : null,
      pay ? h('div', { class: 'muted small' }, `${PLAT[cur]} pays ${money(pay.rate)} per 1K views${pay.min != null ? ` · min ${money(pay.min)}` : ''}${pay.max != null ? ` · max ${money(pay.max)}` : ''}${pay.min != null || pay.max != null ? ' per clip' : ''}`) : null,
      h('div', { class: 'earn-chk-h muted small' }, 'Account'), ...acct.map(row),
      h('div', { class: 'earn-chk-h muted small' }, 'Every post'), ...post.map(row),
      h('div', { class: 'earn-chk-h muted small' }, 'Never'),
      h('ul', { class: 'earn-never' },
        h('li', {}, 'Buy or bot views, likes or followers — Content Rewards bans permanently.'),
        h('li', {}, 'Run look-alike accounts — related accounts can be judged and banned together.'),
        never ? h('li', {}, never) : null),
      h('div', { class: 'muted small' }, 'Platform rules from TikTok, Instagram, YouTube and X help pages; campaign rules from this campaign. Rules change — check the campaign page.')].filter(Boolean));
  };
  draw();
  return box;
}

/* ---------------- scoring ---------------- */
async function sourceQuality(c) {
  const p = c.projectId && state.projects.find((x) => x.id === c.projectId && x.status === 'ready');
  if (!p?.clips?.length) return null;
  const top = p.clips.filter((x) => !x.hookOf && x.scores).map((x) => x.scores.total).sort((a, b) => b - a).slice(0, 5);
  return top.length ? top.reduce((a, b) => a + b, 0) / top.length : null;
}
export function scoreCampaign(c, prof, quality) {
  const f = c.f, parts = [], flags = [];
  const add = (k, v, max, note) => parts.push({ k, v: clamp(v, 0, max), max, note });
  const r = f.rate;
  add('Pay', r == null ? 0 : (r / 3) * 3, 3, r == null ? 'No rate found' : `$${r}/1k`);
  const lp = f.leftPct;
  add('Budget', lp == null ? 1 : lp >= 50 ? 2 : lp >= 20 ? 1 + (lp - 20) / 30 : r >= 2 ? 0.5 : 0, 2, lp == null ? CHECK : `${lp}% left`);
  add('Source', quality == null ? 1 : ((quality - 40) / 45) * 2, 2, quality == null ? 'Link the source video' : `clips avg ${Math.round(quality)}/100`);
  const req = f.tags.length + f.mentions.length + f.reqLinks.length + (f.disclosure ? 1 : 0) + f.banned.length + f.watermark.length + (f.minLen || f.maxLen ? 1 : 0);
  add('Rules', f.rules.length ? 1.5 - req * 0.12 : 0.75, 1.5, f.rules.length ? `${req} requirement${req === 1 ? '' : 's'}` : CHECK);
  const mine = prof.platforms || [], ok = f.platforms.filter((p) => mine.includes(p));
  let fit = !f.platforms.length ? 0.5 : ok.length ? 1 : 0;
  if (f.minFollowers && ok.length && ok.every((p) => (prof.followers?.[p] ?? 0) < f.minFollowers)) { fit *= 0.3; flags.push(`Needs ${fmtN(f.minFollowers)}+ followers — your accounts are below that`); }
  add('Platforms', fit, 1, !f.platforms.length ? CHECK : ok.length ? ok.map((p) => PLAT[p]).join(', ') : 'None of yours');
  const n = f.clippers;
  add('Competition', n == null ? 0.25 : n < 50 ? 0.5 : n < 200 ? 0.35 : n < 1000 ? 0.2 : 0.1, 0.5, n == null ? 'Not shown' : `${fmtN(n)} clippers`);
  if (r == null) flags.push('No pay rate in the text');
  if (!f.rules.length) flags.push('No rules found in what you pasted');
  if (!f.payTerms.length) flags.push('No payment terms — when and how you get paid');
  if (f.verifyUnclear) flags.push('“Views must be verified” with no method given');
  if (lp != null && lp < 20) flags.push(lp < 20 && r >= 2 ? `Only ${lp}% budget left (rate is high)` : `Only ${lp}% budget left — skip`);
  if (f.platforms.length && !ok.length) flags.push('None of your platforms are allowed');
  if (f.lockedRules) flags.push(`${f.lockedRules} more rule${f.lockedRules === 1 ? '' : 's'} shown only after you join — add them before posting`);
  if (f.apply) flags.push('You have to apply and be accepted first');
  if (f.status && f.status !== 'active') flags.push(`Campaign is ${f.status} — not accepting clips`);
  if (f.type && f.type !== 'cpm') flags.push(`Pays ${f.type === 'pool' ? 'from a pool' : f.type === 'retainer' ? 'a retainer' : 'per post'}, not per 1k views — the per-hour maths here assumes per 1k views`);
  if (f.saOK === false) flags.push('Countries are limited and South Africa isn’t listed');
  else if (f.saOK == null) flags.push('Countries not stated — check South Africa is allowed');
  if (f.audience?.length) flags.push(`Audience rule: “${f.audience[0].slice(0, 90)}” — check your account’s audience fits`);
  let total = parts.reduce((a, p) => a + p.v, 0);
  total -= 0.5 * flags.filter((x) => !/^Countries not stated|^Only|shown only after you join/.test(x)).length;
  if (f.saOK === false) total -= 3;
  const skip = (lp != null && lp < 20 && !(r >= 2)) || f.saOK === false || (f.platforms.length && !ok.length) || (f.status && f.status !== 'active');
  return { score: Math.round(clamp(total, 0, 10) * 10) / 10, parts, flags, skip };
}
function whyLine(s) {
  const best = [...s.parts].sort((a, b) => b.v / b.max - a.v / a.max).slice(0, 2).map((p) => `${p.k.toLowerCase()} (${p.note})`);
  return `Strongest on ${best.join(' and ')}.`;
}

/* ---------------- clip plan ---------------- */
// Pull rule-like lines out of a rules page: bullets, numbered lines, and sentences that state a requirement
const RULE_RX = /\b(must|should|need(s|ed)? to|required?|requirements?|mandatory|don[’']?t|do not|never|no |not allowed|only|avoid|include|tag|caption|hashtag|mention|watermark|logo|seconds?|minutes?|length|audience|followers?|disclos|#ad|paid partnership|music|sound|original|reupload|repost|minimum|maximum|at least|at most|allowed|banned|prohibited|forbidden|submit|approv|reject|verif|countr|language|english|link in bio|cpm|per 1,?000|views?)\b|[#@]\w/i;
export function rulesFrom(text) {
  const out = [], seen = new Set();
  for (let line of String(text || '').split(/\r?\n|(?<=[.!?])\s+(?=[A-Z0-9“"])/)) {
    const bullet = /^\s*([-*•●▪◦–—✅❌✔✖☑🚫⛔]|\d{1,2}[.)]|[a-z][.)])\s+/u.test(line);
    line = line.replace(/^\s*([-*•●▪◦–—✅❌✔✖☑🚫⛔]|\d{1,2}[.)]|[a-z][.)])\s+/u, '').replace(/\s+/g, ' ').trim();
    if (line.length < 8 || line.length > 300 || (line.split(' ').length < 3 && !/[#@]\w/.test(line)) || (!bullet && !RULE_RX.test(line)) || /^(sign in|log ?in|cookie|accept|privacy policy|terms of service|©)/i.test(line)) continue;
    const k = line.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k); out.push(line);
    if (out.length >= 80) break;
  }
  return out;
}

async function moments(c) {
  const p = c.projectId && state.projects.find((x) => x.id === c.projectId);
  if (!p?.clips?.length) return null;
  const an = await loadAnalysis(p.id).catch(() => null), tr = an?.tr;
  const base = p.clips.filter((x) => !x.hookOf && x.type !== 'compilation').sort((a, b) => (b.scores?.total || 0) - (a.scores?.total || 0));
  // five moments, spread across angles where the video allows
  const out = [], used = new Set();
  for (const pass of [0, 1]) for (const cl of base) {
    if (out.length >= 5 || out.includes(cl)) continue;
    const ang = cl.shape === 'qa' ? (cl.type === 'story' ? 'story' : 'lesson') : ANGLE_OF[cl.type] || 'reaction';
    if (pass === 0 && used.has(ang)) continue;
    used.add(ang); out.push(cl); cl._angle = ang;
  }
  return out.map((cl) => {
    const ws = (tr?.words || []).filter((w) => w.t0 >= cl.start - 0.05 && w.t1 <= cl.end + 0.05);
    const e = ws.findIndex((w) => /[.!?…]["”']?$/.test(w.w));
    return { clip: cl, angle: cl._angle, opening: cap8(ws.slice(0, e >= 0 && e < 8 ? e + 1 : 12).map((w) => w.w).join(' ')), text: ws.map((w) => w.w).join(' ').slice(0, 600) };
  });
}
// Two question hooks per moment, about what that moment is about; the moment's payoff answers them
function localHooks(ms, an) {
  const out = [];
  ms.forEach((m, i) => out.push({ moment: i, text: payoffHook(m.clip, an?.tr, 0), spoken: m.opening }, { moment: i, text: payoffHook(m.clip, an?.tr, 2), spoken: m.opening }));
  return out.slice(0, 10);
}
const CAPTION_LINES = ['{h} 👀', 'Wait for the end 😭', '{t}', 'Agree or disagree? 👇', 'Watch till the end 🔥'];
export function requiredBits(f) {
  const seen = new Set(), bits = [...f.mentions, ...f.tags, ...f.reqLinks].filter((x) => !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
  if (!seen.has('#ad')) bits.push('#ad');
  return bits;
}
function localCaptions(c, ms, hooks) {
  return CAPTION_LINES.map((line, i) => {
    const m = ms[i % ms.length], hk = hooks.find((x) => x.moment === i % ms.length);
    const t = String(m?.clip.title || '').replace(/^“|”$/g, '');
    return `${line.replace('{h}', hk?.text || '').replace('{t}', t || 'You have to see this')} ${requiredBits(c.f).join(' ')}`.replace(/\s+/g, ' ').trim();
  });
}
async function claudePlan(c, ms) {
  const s = state.settings;
  const prompt = `You write hooks and captions for short clips posted to a Content Rewards campaign (paid per 1,000 views).
Campaign text (the only source of its rules — do not invent any rule, tag, link or claim):
"""${c.raw.slice(0, 6000)}"""
The 5 moments (transcript of each clip):
${ms.map((m, i) => `${i + 1}. [${ANGLES[m.angle]}] ${m.text}`).join('\n')}
Return ONLY JSON: {"hooks":[{"moment":1-5,"text":"on-screen text: a question ending in ? about what that moment is about, max 8 words, answered by the moment's payoff","spoken":"the line said in the first 1–2 seconds, max 8 words, taken from that moment's transcript"}] (exactly 10, two per moment, matched to the campaign's audience), "captions":["5 caption variations; each must contain every hashtag, @mention, link and disclosure the campaign text requires, plus #ad"]}`;
  const r = await netFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': s.claudeKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: s.claudeModel || 'claude-opus-5-5', max_tokens: 2500, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!r.ok) throw new Error(`Claude request failed (${r.status})`);
  const j = await r.json(), txt = j.content?.map((x) => x.text || '').join('') || '', mm = txt.match(/\{[\s\S]*\}/);
  if (!mm) throw new Error('No plan in the reply');
  const o = JSON.parse(mm[0]), need = requiredBits(c.f);
  const hooks = (o.hooks || []).slice(0, 10).map((x) => ({ moment: clamp((+x.moment || 1) - 1, 0, ms.length - 1), text: cap8(x.text), spoken: cap8(x.spoken) }));
  // whatever the model wrote, every required tag, mention and link is in every caption
  const captions = (o.captions || []).slice(0, 5).map((cp) => [cp, ...need.filter((b) => !String(cp).toLowerCase().includes(b.toLowerCase()))].join(' ').trim());
  return { hooks, captions };
}
const LEN = { tiktok: [21, 45], reels: [15, 30], shorts: [20, 45], x: [15, 45] };
function lengths(f, plats) {
  return plats.map((p) => { let [a, b] = LEN[p]; if (f.minLen) a = Math.max(a, f.minLen); if (f.maxLen) b = Math.min(b, f.maxLen); if (a > b) a = f.minLen || b; return [PLAT[p], `${a}–${b}s`, f.minLen || f.maxLen ? 'campaign limit applied' : 'suggested']; });
}
function schedule(prof, plats, f, raw) {
  const n = plats.length || 1, total = Math.max(1, Math.round((prof.hours || 1) * 2));
  const capOf = (p) => ((prof.followers?.[p] ?? 0) < 1000 ? 2 : { tiktok: 3, reels: 2, shorts: 3, x: 3 }[p]);
  const us = /\b(us|usa|united states|american)\b/i.test(raw), sa = /south africa|\bsa\b|mzansi/i.test(raw);
  const times = us ? ['14:00', '18:00', '23:00'] : sa ? ['07:00', '12:30', '19:00'] : ['12:00', '18:00', '21:00'];
  return plats.map((p) => { const k = Math.min(capOf(p), Math.max(1, Math.round(total / n))); return [PLAT[p], `${k} a day`, times.slice(0, k).join(', ') + ' SAST']; }).concat([['', '', us ? 'Timed for a US audience' : sa ? 'Timed for a South African audience' : 'Starting points — Review switches to your own best hours after 10+ posts']]);
}

/* ---------------- review ---------------- */
function earned(post, c) {
  if (!c?.f.rate) return 0;
  let v = (post.views / 1000) * c.f.rate;
  if (c.f.maxPay) v = Math.min(v, c.f.maxPay);
  if (c.f.minPay && v < c.f.minPay) v = 0;
  return c.whopUrl && !c.crId ? v : v * (1 - (data?.profile?.fee ?? 10) / 100); // a Whop agency's own fee isn't known: estimated before fees
}
function review(d) {
  const zar = +d.profile.zar || null, cur = zar ? 'R' : '$', fx = zar || 1;
  const byC = d.campaigns.map((c) => {
    const ps = d.posts.filter((p) => p.campaignId === c.id);
    const hrs = Object.values(d.hours).reduce((a, day) => a + (+day[c.id] || 0), 0);
    const days = Object.keys(d.hours).filter((k) => +d.hours[k][c.id] > 0);
    const firstDay = [...days, ...ps.map((p) => p.date)].sort()[0];
    const daysOn = firstDay ? Math.floor((Date.now() - new Date(firstDay)) / 864e5) + 1 : 0;
    const usd = ps.reduce((a, p) => a + earned(p, c), 0);
    return { c, ps, hrs, usd, perHour: hrs ? (usd * fx) / hrs : null, daysOn, views: ps.reduce((a, p) => a + (p.views || 0), 0) };
  }).filter((x) => x.ps.length || x.hrs);
  const kill = byC.filter((x) => (x.daysOn >= 3 && x.perHour != null && x.perHour < (+d.profile.killRate || 0) && zar) || (x.c.f.leftPct != null && x.c.f.leftPct < 10));
  const group = (key) => { const g = {}; d.posts.forEach((p) => { const k = p[key]; if (!k) return; (g[k] ||= []).push(p.views || 0); }); return Object.entries(g).map(([k, v]) => ({ k, n: v.length, avg: v.reduce((a, b) => a + b, 0) / v.length })).sort((a, b) => b.avg - a.avg); };
  const hours = (() => { if (d.posts.filter((p) => p.hour != null).length < 10) return null; const g = {}; d.posts.forEach((p) => { if (p.hour != null) (g[p.hour] ||= []).push(p.views || 0); }); return Object.entries(g).map(([k, v]) => [k, v.reduce((a, b) => a + b, 0) / v.length]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => `${String(k).padStart(2, '0')}:00`); })();
  const angles = group('angle'), hooks = group('hook');
  const keep = byC.filter((x) => !kill.includes(x)).sort((a, b) => (b.perHour ?? b.usd) - (a.perHour ?? a.usd));
  const plan = [];
  if (keep[0]) plan.push(`Put most of tomorrow into ${keep[0].c.f.name}${keep[0].perHour != null ? ` (${money(keep[0].perHour, cur)}/hour so far)` : ''}.`);
  else plan.push('Pick a campaign from the Campaigns tab and post your first clips.');
  if (angles[0]) plan.push(`Make more ${ANGLES[angles[0].k] || angles[0].k} clips${hooks[0] ? ` — reuse the hook style of “${hooks[0].k}”` : ''} (${fmtN(angles[0].avg)} views on average).`);
  else plan.push('Tag each post with its angle and hook so the review can see what works.');
  const logged = byC.some((x) => x.hrs > 0);
  plan.push(kill.length ? `Drop ${kill.map((x) => x.c.f.name).join(', ')} and test a new campaign instead.` : hours ? `Post at your best hours: ${hours.join(', ')} SAST.` : logged ? `Post at the times in the clip plan; your own best hours show here after 10 posts (${d.posts.length} so far).` : 'Log your hours each day so earnings per hour can be worked out.');
  return { byC, kill, angles, hooks, hours, plan, cur, fx, zar };
}
// "link, views" lines (any order, views like 12,345 or 12.3k), one post per line
export function parseStats(text) {
  return String(text || '').split('\n').map((line) => {
    const url = (line.match(/https?:\/\/\S+/) || [])[0];
    const rest = line.replace(url || '', ' ');
    const nums = [...rest.matchAll(/(\d[\d,.]*\s?[km]?)\b/gi)].map((x) => num(x[1])).filter((v) => v != null);
    if (!url || !nums.length) return null;
    const platform = /tiktok/.test(url) ? 'tiktok' : /instagram/.test(url) ? 'reels' : /youtu/.test(url) ? 'shorts' : /twitter|x\.com/.test(url) ? 'x' : null;
    return { url: url.replace(/[,;]$/, ''), views: Math.max(...nums), platform };
  }).filter(Boolean);
}

/* ---------------- shared with the Post window ---------------- */
export const earnData = () => load();
export const angleOf = (clip) => (clip.shape === 'qa' ? 'lesson' : ANGLE_OF[clip.type] || 'reaction');
export function platformOf(url) { return /tiktok/.test(url) ? 'tiktok' : /instagram/.test(url) ? 'reels' : /youtu/.test(url) ? 'shorts' : /twitter|x\.com/.test(url) ? 'x' : null; }
export async function savePost({ campaignId, url, hook, angle, clipId }) {
  await load();
  let p = data.posts.find((x) => x.url === url);
  if (!p) { p = { id: uid(), url, platform: platformOf(url), views: 0, date: today(), hour: new Date().getHours() }; data.posts.push(p); }
  Object.assign(p, { campaignId: campaignId || p.campaignId || null, hook: hook ?? p.hook ?? '', angle: angle ?? p.angle ?? '', clipId: clipId || p.clipId });
  await save(); return p;
}
// Content Rewards opens in its own clipd window; you sign in and press Submit yourself
export async function submitOnCR(c, link) {
  if (link) { try { await navigator.clipboard.writeText(link); } catch { /* clipboard blocked: the link is still on screen */ } }
  const url = c?.url || `${CR}/c/discover`;
  if (window.native?.openContentRewards) await window.native.openContentRewards(url); else window.open(url, '_blank');
  toast(link ? 'Post link copied — on the campaign page, press Submit and paste it' : `Opening ${isWhop(url) ? 'Whop' : 'Content Rewards'}`, 'ok', 6000);
}
// where a campaign lives, for button labels
export const siteOf = (c) => (c?.whopUrl && !c.crId ? 'Whop' : 'Content Rewards');
function upsertWhop(d, r) {
  let c = d.campaigns.find((x) => x.whopUrl === r.url);
  if (!c) { c = { id: uid(), whopUrl: r.url, createdAt: Date.now(), budgetLog: [] }; d.campaigns.push(c); }
  Object.assign(c, { url: r.url, raw: r.raw, base: r.f, fetchedAt: Date.now() });
  recompute(c);
  if (r.f.leftPct != null) (c.budgetLog ||= []).push([Date.now(), r.f.leftPct]);
  return c;
}
// Rules you add after joining a campaign are read like a paste and merged in; fields you corrected by hand are kept
function withExtra(base, extra) {
  const f = structuredClone(base);
  if (!extra?.trim()) return f;
  const e = parseCampaign(extra, { name: f.name }), u = (a, b) => [...new Set([...(a || []), ...(b || [])])];
  for (const k of ['tags', 'mentions', 'reqLinks', 'rules', 'banned', 'watermark', 'countries', 'audience', 'payTerms', 'verify']) f[k] = u(f[k], e[k]);
  for (const k of ['minLen', 'maxLen', 'minFollowers']) if (e[k] != null) f[k] = e[k];
  if (e.saOK != null) f.saOK = e.saOK;
  f.disclosure ||= e.disclosure; f.verifyUnclear = f.verify.some((s) => /verif/i.test(s)) && e.verifyUnclear;
  f.lockedRules = 0;
  return f;
}
function recompute(c) {
  const nf = withExtra(c.base || c.f, c.extra);
  for (const k of Object.keys(c.edited || {})) nf[k] = c.f[k];
  c.f = nf;
}
function upsertCR(d, r) {
  let c = d.campaigns.find((x) => x.crId === r.id);
  if (!c) { c = { id: uid(), crId: r.id, createdAt: Date.now(), budgetLog: [] }; d.campaigns.push(c); }
  Object.assign(c, { url: r.url, raw: r.raw, base: r.f, fetchedAt: Date.now() });
  recompute(c);
  if (r.f.leftPct != null) (c.budgetLog ||= []).push([Date.now(), r.f.leftPct]);
  return c;
}

/* ---------------- live join status (from the Content Rewards window) ---------------- */
let redraw = null;
window.native?.onCRJoined?.(async ({ id, joined, url }) => {
  const d = await load();
  let c = d.campaigns.find((x) => x.crId === id);
  if (!c && !joined) return;
  if (!c) { try { c = upsertCR(d, await crImport(url)); } catch { return; } } // joined one clipd didn't have yet → add it
  if (c.joined === joined) return;
  c.joined = joined; if (joined) c.chosen = true;
  await save(); redraw?.();
  toast(`${joined ? 'Joined' : 'Left'} ${c.f.name}`, joined ? 'ok' : undefined, 3000);
});

/* ---------------- page ---------------- */
let tab = 'home', sel = null;
export async function earnPage(page) {
  const d = await load();
  const wrap = h('div', { class: 'earn rise' }); page.append(wrap);
  const quals = new Map(await Promise.all(d.campaigns.map(async (c) => [c.id, await sourceQuality(c)])));
  const scored = () => d.campaigns.map((c) => ({ c, s: scoreCampaign(c, d.profile, quals.get(c.id)) })).sort((a, b) => b.s.score - a.s.score);
  const go = (t, id) => { tab = t; if (id) sel = id; draw(); wrap.closest('.page, main')?.scrollTo?.({ top: 0 }); window.scrollTo?.({ top: 0 }); };
  const draw = () => {
    if (tab === 'detail' && !d.campaigns.some((c) => c.id === sel)) tab = 'home';
    const cur = d.campaigns.find((c) => c.id === sel);
    const back = (to, label) => h('button', { class: 'earn-back', onclick: () => go(to) }, icon('back', 15), label);
    const head = tab === 'home'
      ? h('div', { class: 'earn-head' }, h('div', {}, h('h1', {}, 'Earn'), h('div', { class: 'muted small' }, 'Paste a Content Rewards or Whop campaign link — clipd reads the whole campaign and tells you if it’s worth it.')),
        h('div', { class: 'row gap-s' }, h('button', { class: 'btn sm ghost', onclick: () => go('stats') }, icon('sliders', 15), 'Stats'), h('button', { class: 'icon-btn', title: 'Settings', 'aria-label': 'Earn settings', onclick: () => go('settings') }, icon('settings', 17))))
      : h('div', { class: 'earn-head' }, back(['plan', 'check'].includes(tab) && cur ? 'detail' : 'home', ['plan', 'check'].includes(tab) && cur ? cur.f.name : 'All campaigns'),
        h('h1', {}, { stats: 'Stats', settings: 'Settings', plan: 'Clip ideas', check: 'Check a post', detail: '' }[tab] || ''));
    const body = { home, detail, stats: () => h('div', { class: 'earn-stack' }, dashboard(), reviewTab()), settings: profile, plan, check }[tab]();
    wrap.replaceChildren(head, body);
  };
  const persist = async () => { await save(); draw(); };
  redraw = () => { if (wrap.isConnected) draw(); };
  const chosen = () => d.campaigns;
  const pickC = (list) => { if (!list.find((c) => c.id === sel)) sel = list[0]?.id || null; return list.find((c) => c.id === sel); };
  const picker = () => null; // clip ideas and post checks open from a campaign's own page
  const tbl = (head, rows, cls = '') => h('table', { class: `earn-tbl ${cls}` }, h('thead', {}, h('tr', {}, head.map((x) => h('th', {}, x)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((x) => h('td', {}, x ?? '—'))))));
  const copyBtn = (text) => h('button', { class: 'icon-btn sm', title: 'Copy', 'aria-label': 'Copy', onclick: () => { navigator.clipboard.writeText(text); toast('Copied', 'ok', 1500); } }, icon('layers', 14));
  const card = (title, sub, ...kids) => h('section', { class: 'earn-card' }, h('div', { class: 'earn-card-h' }, h('h3', {}, title), sub ? h('span', { class: 'muted small' }, sub) : null), ...kids);

  const verdict = (s) => (s.skip ? ['Skip', 'bad'] : s.score >= 7 ? ['Good pick', 'good'] : s.score >= 5 ? ['Worth a try', ''] : ['Weak', 'bad']);
  const leftOf = (f) => (f.budget != null && f.paid != null ? Math.max(0, f.budget - f.paid) : f.budget != null && f.leftPct != null ? (f.budget * f.leftPct) / 100 : null);
  async function analyse(v, btn) {
    v = v.trim();
    if (!v) return toast('Paste a campaign link first', 'error');
    btn?.classList.add('loading');
    try {
      let c;
      if (crId(v)) c = upsertCR(d, await crImport(v));
      else if (isWhop(v)) { const r = await whopImport(v); c = r.cr ? upsertCR(d, r.cr) : upsertWhop(d, r.whop); }
      else if (v.length >= 20) { const f = parseCampaign(v, {}); c = d.campaigns.find((x) => x.f.name.toLowerCase() === f.name.toLowerCase()); if (c) { c.raw = v; c.base = f; recompute(c); } else { c = { id: uid(), raw: v, base: f, f, createdAt: Date.now(), budgetLog: f.leftPct != null ? [[Date.now(), f.leftPct]] : [] }; d.campaigns.push(c); } }
      else throw new Error('That isn’t a campaign link — use a contentrewards.com/c/campaigns/… or whop.com link');
      quals.set(c.id, await sourceQuality(c)); await save(); go('detail', c.id);
    } catch (e) { toast(e.message, 'error', 6000); btn?.classList.remove('loading'); }
  }
  function home() {
    const link = h('input', { type: 'url', class: 'earn-link-in', placeholder: 'Content Rewards or Whop campaign link', 'aria-label': 'Campaign link', onkeydown: (e) => { if (e.key === 'Enter') analyse(link.value, go1); } });
    const go1 = h('button', { class: 'btn primary', onclick: () => analyse(link.value, go1) }, icon('sparkle', 15), 'Analyse');
    const text = h('textarea', { rows: 5, placeholder: 'No link? Paste everything from the campaign page here instead' });
    const alt = h('details', { class: 'earn-alt' }, h('summary', { class: 'muted small' }, 'No link? Paste the campaign text'), text, h('div', {}, h('button', { class: 'btn sm ghost', onclick: (e) => analyse(text.value, e.currentTarget) }, 'Analyse text')));
    const list = scored();
    const tile = ({ c, s }) => {
      const f = c.f, [vw, vc] = verdict(s), left = leftOf(f);
      return h('button', { class: 'earn-tile', onclick: () => go('detail', c.id) },
        f.banner ? h('img', { class: 'earn-tile-img', src: f.banner, alt: '', loading: 'lazy', onerror: (e) => e.target.remove() }) : null,
        h('div', { class: 'earn-tile-b' },
          h('div', { class: 'earn-tile-top' }, h('span', { class: 'muted small ellipsis' }, f.org || (c.crId ? 'Content Rewards' : c.whopUrl ? 'Whop' : 'Pasted campaign')), c.joined ? h('span', { class: 'earn-tag good' }, 'Joined') : null),
          h('div', { class: 'earn-tile-name' }, f.name),
          h('div', { class: 'earn-tile-chips' },
            h('span', { class: 'earn-chip pay' }, f.rate != null ? `${money(f.rate)}/1K` : f.type === 'pool' ? 'Pool' : 'Rate: check'),
            f.clippers != null ? h('span', { class: 'earn-chip' }, `${fmtN(f.clippers)} clippers`) : null,
            h('span', { class: `earn-chip v ${vc}` }, `${s.score.toFixed(1)} · ${vw}`)),
          h('div', { class: 'earn-tile-bar' }, h('i', { style: { width: `${f.leftPct ?? 0}%` } })),
          h('div', { class: 'muted small' }, f.leftPct != null ? `${f.leftPct}% budget left${left != null ? ` · ${money(left)}` : ''}` : 'Budget: check the campaign page')));
    };
    const usd = d.posts.reduce((a, p) => a + earned(p, d.campaigns.find((c) => c.id === p.campaignId)), 0);
    return h('div', { class: 'earn-stack' },
      h('div', { class: 'earn-hero' }, h('div', { class: 'earn-hero-row' }, link, go1), alt,
        h('div', { class: 'row gap-s' }, h('button', { class: 'btn xs ghost', onclick: browse }, icon('search', 13), 'Browse live campaigns'), h('button', { class: 'btn xs ghost', onclick: () => submitOnCR(null) }, icon('external', 13), 'Open Content Rewards'), h('button', { class: 'btn xs ghost', onclick: () => submitOnCR({ url: `${WHOP}/contentrewards/` }) }, icon('external', 13), 'Open Whop'))),
      list.length ? h('div', { class: 'earn-mini' }, [['Joined', `${list.filter((x) => x.c.joined).length} of ${list.length}`], ['Budget left', money(list.reduce((a, x) => a + (leftOf(x.c.f) || 0), 0))], ['Earned (est.)', money(usd)]].map(([k, v]) => h('div', {}, h('span', { class: 'muted small' }, k), h('strong', {}, v)))) : null,
      list.length ? h('div', { class: 'earn-tiles' }, list.map(tile))
        : h('div', { class: 'empty' }, icon('bolt', 26), h('h3', {}, 'No campaigns yet'), h('p', { class: 'muted' }, 'Paste a campaign link above to see everything about it.')));
  }
  function detail() {
    const c = d.campaigns.find((x) => x.id === sel), f = c.f, s = scoreCampaign(c, d.profile, quals.get(c.id)), [vw, vc] = verdict(s), left = leftOf(f);
    const fact = (k, v) => h('div', { class: 'earn-fact' }, h('span', { class: 'muted small' }, k), h('strong', {}, v ?? '—'));
    const date = (x) => (x ? new Date(x).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : null);
    const need = requiredBits(f), caption = need.join(' ');
    const pay = f.payout?.length ? f.payout : f.rate != null ? [{ platform: f.platforms.length === 1 ? f.platforms[0] : 'all', rate: f.rate, min: f.minPay, max: f.maxPay }] : [];
    const extra = h('textarea', { rows: 4, placeholder: 'Paste the rules here after you join — they’re added to your caption and checklist' }); extra.value = c.extra || '';
    const rulesIn = h('input', { type: 'url', class: 'grow', value: c.rulesUrl || '', placeholder: 'Link to the rules — Google Doc, Notion, website…', onkeydown: (e) => e.key === 'Enter' && getRules(e.target.nextSibling) });
    async function getRules(btn) {
      const u = rulesIn.value.trim();
      if (!/^https?:\/\//i.test(u)) { toast('Paste a full link starting with https://', 'error'); return rulesIn.focus(); }
      if (!window.native?.readRules) return toast('Update clipd to read rules from links', 'error');
      btn.classList.add('loading');
      try {
        const r = await window.native.readRules(u);
        if (!r?.ok) throw new Error(r?.error || 'Couldn’t read that page');
        const found = rulesFrom(r.text);
        Object.assign(c, { rulesUrl: u, rulesTitle: r.title || new URL(r.url || u).hostname, rulesText: r.text.slice(0, 20000), rulesFound: found, rulesAt: Date.now() });
        const have = new Set((c.extra || '').split('\n').map((x) => x.trim().toLowerCase()).filter(Boolean));
        const add = (found.length ? found : [r.text.slice(0, 4000)]).filter((x) => !have.has(x.toLowerCase()));
        c.extra = [c.extra?.trim(), ...add].filter(Boolean).join('\n');
        recompute(c); await persist();
        toast(found.length ? `${found.length} rule${found.length === 1 ? '' : 's'} found` : 'No rule lines spotted — the page text was added instead', found.length ? 'ok' : undefined, 4000);
      } catch (err) { toast(err.message, 'error', 6000); btn.classList.remove('loading'); }
    }
    const myPosts = d.posts.filter((p) => p.campaignId === c.id), myViews = myPosts.reduce((a, p) => a + (p.views || 0), 0), myUsd = myPosts.reduce((a, p) => a + earned(p, c), 0);
    return h('div', { class: 'earn-stack' },
      h('section', { class: 'earn-card earn-top' },
        f.banner ? h('img', { class: 'earn-banner', src: f.banner, alt: '', onerror: (e) => e.target.remove() }) : null,
        h('div', { class: 'earn-top-b' },
          h('div', { class: 'muted small' }, [f.org && `${f.org}${f.verified ? ' ✓' : ''}`, f.category, f.launched && `launched ${date(f.launched)}`].filter(Boolean).join(' · ') || 'Campaign'),
          h('h2', {}, f.name),
          h('div', { class: 'earn-tile-chips' },
            f.status ? h('span', { class: `earn-chip ${f.status === 'active' ? 'good' : 'bad'}` }, f.status === 'active' ? 'Active' : f.status) : null,
            h('span', { class: 'earn-chip' }, f.type === 'pool' ? 'Pool' : f.type && f.type !== 'cpm' ? f.type : 'Paid per 1K views'),
            f.apply ? h('span', { class: 'earn-chip bad' }, 'Must apply') : null, c.joined ? h('span', { class: 'earn-chip good' }, 'Joined') : null),
          h('div', { class: 'row gap-s wrap' },
            h('button', { class: 'btn primary sm', onclick: () => submitOnCR(c) }, icon('external', 14), `${c.joined ? 'Open' : 'Join'} on ${siteOf(c)}`),
            c.joined ? null : h('button', { class: 'btn ghost sm', onclick: async () => { c.joined = true; await persist(); toast(`Joined ${f.name}`, 'ok', 2500); } }, 'I’ve joined'),
            h('button', { class: 'btn ghost sm', onclick: () => go('plan', c.id) }, icon('wand', 14), 'Clip ideas'),
            h('button', { class: 'btn ghost sm', onclick: () => go('check', c.id) }, icon('check', 14), 'Check a post')))),
      h('section', { class: `earn-card earn-verdict ${vc}` },
        h('div', { class: 'earn-verdict-h' }, h('span', { class: `earn-score big ${vc}` }, s.score.toFixed(1)), h('div', {}, h('h3', {}, vw), h('div', { class: 'muted small' }, whyLine(s) || 'Score out of 10 for you — an estimate, not a guarantee.'))),
        s.flags.length ? h('ul', { class: 'earn-flags' }, s.flags.map((x) => h('li', {}, x))) : null),
      h('div', { class: 'earn-facts' },
        fact('Budget', f.budget != null ? money(f.budget) : CHECK), fact('Paid so far', f.paid != null ? money(f.paid) : '—'), fact('Left', f.leftPct != null ? `${f.leftPct}%${left != null ? ` · ${money(left)}` : ''}` : '—'),
        fact('Clippers', f.clippers != null ? fmtN(f.clippers) : '—'), fact('Total views', f.views != null ? fmtN(f.views) : '—'), fact('Approved clips', f.approved != null ? fmtN(f.approved) : '—')),
      f.leftPct != null ? h('div', { class: 'earn-tile-bar big' }, h('i', { style: { width: `${f.leftPct}%` } })) : null,
      card('Pay', f.type === 'pool' ? 'Paid from a shared pool — check the campaign page for how it’s split' : c.whopUrl && !c.crId ? 'Per 1,000 views, as the campaign states — any fees: check the campaign page' : `Per 1,000 views, before the ${d.profile.fee}% creator fee`,
        pay.length ? tbl(['Platform', 'Per 1K views', 'Min per clip', 'Max per clip'], pay.map((p) => [PLAT[p.platform] || (p.platform === 'all' ? 'All' : p.platform), money(p.rate), p.min != null ? money(p.min) : '—', p.max != null ? money(p.max) : '—'])) : h('div', { class: 'muted small' }, CHECK),
        f.payTerms.length ? h('div', { class: 'muted small' }, f.payTerms.join(' ')) : null),
      card('The brief', 'Word for word from the campaign', f.desc || c.raw ? h('div', { class: 'earn-brief' }, f.desc || c.raw) : h('div', { class: 'muted small' }, CHECK),
        f.lockedRules || f.refs ? h('div', { class: 'note' }, icon('info', 16), h('span', {}, `${[f.lockedRules ? `${f.lockedRules} more rule${f.lockedRules === 1 ? '' : 's'}` : null, f.refs ? `${f.refs} reference${f.refs === 1 ? '' : 's'}` : null].filter(Boolean).join(' and ')} — Content Rewards only shows ${f.lockedRules + f.refs === 1 ? 'it' : 'them'} after you join. Paste the rules below once you have.`)) : null),
      card('Before you post', null,
        h('div', { class: 'earn-need' }, h('div', {}, h('span', { class: 'muted small' }, 'Caption must include'), h('div', { class: 'earn-code' }, caption || '#ad'), h('div', { class: 'muted small' }, 'Plus anything else the brief asks for in the caption')), copyBtn(caption || '#ad')),
        tbl(['', ''], [
          ['Platforms', f.platforms.map((p) => PLAT[p]).join(', ') || CHECK],
          ['Length', f.minLen || f.maxLen ? `${f.minLen ?? '?'}–${f.maxLen ?? '?'} seconds` : 'Not stated — clipd makes 20–50s clips'],
          ['Disclosure', `#ad plus the platform’s paid-promotion label${typeof f.disclosure === 'string' ? ` — ${f.disclosure}` : ''}`],
          ['Countries', f.countries.length ? f.countries.join(' ') : 'Not stated — check South Africa is allowed'],
          ...(f.audience?.length ? [['Audience', f.audience.join(' ')]] : []),
          ['Followers', f.minFollowers ? `${fmtN(f.minFollowers)}+` : 'No minimum stated'],
          ['Source content', f.source ? h('a', { href: f.source, onclick: (e) => { e.preventDefault(); window.native?.openExternal?.(f.source); } }, 'Open') : 'Check the campaign page']], 'earn-kv'),
        h('div', { class: 'field' }, h('label', {}, 'Rules on a website? Paste the link'), h('div', { class: 'row gap-s' }, rulesIn, h('button', { class: 'btn sm primary', onclick: (e) => getRules(e.currentTarget) }, icon('link', 14), c.rulesAt ? 'Read again' : 'Get rules')),
          h('div', { class: 'muted small' }, 'Pages behind a login and PDFs can’t be read — copy their text into the box below. Google Docs must be shared “Anyone with the link”.')),
        c.rulesFound ? h('div', { class: 'field' }, h('label', {}, `From ${c.rulesTitle || 'the rules page'} · ${c.rulesFound.length} rule${c.rulesFound.length === 1 ? '' : 's'}`),
          c.rulesFound.length ? h('ul', { class: 'earn-quote' }, c.rulesFound.map((x) => h('li', {}, x))) : h('div', { class: 'muted small' }, 'No rule lines spotted — the page text was added to the box below. Check the campaign page.'),
          c.rulesText ? h('details', { class: 'earn-more' }, h('summary', { class: 'muted small' }, 'Full page text'), h('div', { class: 'earn-brief' }, c.rulesText)) : null) : null,
        h('div', { class: 'field' }, h('label', {}, 'Rules from the campaign (after joining)'), extra),
        h('div', { class: 'row gap-s' }, h('button', { class: 'btn sm ghost', onclick: async () => { c.extra = extra.value; recompute(c); await persist(); toast('Rules added', 'ok'); } }, 'Save rules'),
          h('button', { class: 'btn sm ghost', onclick: () => editCampaign(c) }, 'Edit details'))),
      channelSetup(c, d.profile, save),
      c.joined ? h('section', { class: 'earn-card earn-leave' },
        h('div', { class: 'earn-leave-b' },
          h('div', {}, h('h3', {}, 'Leave this campaign'), h('div', { class: 'muted small' }, c.whopUrl && !c.crId
            ? 'Leave it on its Whop page, then mark it here. What happens to clips you’ve already submitted: check the campaign page.'
            : c.crId
            ? 'Press Leave on the campaign page in Content Rewards — clipd updates here as soon as you do. What happens to clips you’ve already submitted: check the campaign page.'
            : 'This one isn’t linked to its Content Rewards page, so find it there, press Leave, then mark it here. What happens to clips you’ve already submitted: check the campaign page.')),
          h('div', { class: 'row gap-s' },
            h('button', { class: 'btn sm danger-ghost', onclick: () => submitOnCR(c) }, icon('external', 14), `Leave on ${siteOf(c)}`),
            h('button', { class: 'btn sm ghost', onclick: async () => { c.joined = false; await persist(); toast(`Left ${f.name}`, undefined, 2500); } }, 'Mark as left')))) : null,
      myPosts.length ? card('Your results', null, h('div', { class: 'earn-facts' }, fact('Posts', String(myPosts.length)), fact('Views', fmtN(myViews)), fact('Earned (est.)', money(myUsd)))) : null,
      h('div', { class: 'row gap-s' },
        c.crId ? h('button', { class: 'btn xs ghost', onclick: async (e) => { e.currentTarget.classList.add('loading'); try { upsertCR(d, await crImport(c.url)); await persist(); toast('Up to date', 'ok'); } catch (err) { toast(err.message, 'error'); draw(); } } }, icon('history', 13), `Refresh${c.fetchedAt ? ` · updated ${new Date(c.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}`) : null,
        h('button', { class: 'btn xs ghost danger', onclick: async () => { d.campaigns = d.campaigns.filter((x) => x !== c); await save(); go('home'); toast('Campaign removed'); } }, icon('trash', 13), 'Remove')));
  }
  function dashboard() {
    const zar = +d.profile.zar || null, cur = zar ? 'R' : '$', fx = zar || 1, $ = (v) => money(v * fx, cur);
    const list = [...d.campaigns].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const color = new Map(list.map((c, i) => [c.id, SERIES[i] || OTHER])); // fixed per campaign, by when it was added
    const PCOL = { tiktok: SERIES[0], reels: SERIES[4], shorts: SERIES[1], x: SERIES[2] };
    const short = (c) => c.f.name.replace(/\s*(clipping\s*)?campaign$/i, '').trim() || c.f.name;
    const per = list.map((c) => {
      const ps = d.posts.filter((p) => p.campaignId === c.id), views = ps.reduce((a, p) => a + (p.views || 0), 0);
      const left = c.f.budget != null && c.f.paid != null ? Math.max(0, c.f.budget - c.f.paid) : c.f.budget != null && c.f.leftPct != null ? (c.f.budget * c.f.leftPct) / 100 : null;
      return { c, ps, views, usd: ps.reduce((a, p) => a + earned(p, c), 0), left, s: scoreCampaign(c, d.profile, quals.get(c.id)) };
    });
    const joined = list.filter((c) => c.joined).length, views = per.reduce((a, x) => a + x.views, 0), usd = per.reduce((a, x) => a + x.usd, 0);
    const budget = list.reduce((a, c) => a + (c.f.budget || 0), 0), leftAll = per.reduce((a, x) => a + (x.left || 0), 0);
    const byPlat = {}; for (const p of d.posts) if (p.platform) byPlat[p.platform] = (byPlat[p.platform] || 0) + (p.views || 0);
    const byDay = {}; for (const x of per) for (const p of x.ps) byDay[p.date] = (byDay[p.date] || 0) + earned(p, x.c);
    const days = Object.keys(byDay).sort().slice(-14);
    if (!list.length) return h('div', { class: 'earn-stack' }, card('No campaigns yet', null, h('div', { class: 'muted small' }, 'Add one in Campaigns — paste a Content Rewards link or browse live campaigns.')));
    const empty = 'Log views in Daily review to see this';
    return h('div', { class: 'earn-stack' },
      h('div', { class: 'yt-kpis six' },
        kpi('Campaigns joined', String(joined || list.length)), kpi('Budget across them', $(budget)), kpi('Budget left', $(leftAll)),
        kpi('Earned (est.)', $(usd)), kpi('Views', fmtN(views)), kpi('Clips uploaded', String(d.posts.length))),
      uploads(per, color, short),
      h('div', { class: 'earn-grid' },
        card('Budget left', 'Share of the money still to be paid out', pie(per.map((x) => ({ label: short(x.c), value: x.left || 0, color: color.get(x.c.id) })), { fmt: $, empty: 'No budgets known' })),
        card('Earnings by campaign', 'Estimated, after the creator fee', pie(per.map((x) => ({ label: short(x.c), value: x.usd, color: color.get(x.c.id) })), { fmt: $, empty })),
        card('Views by platform', null, pie(Object.entries(byPlat).map(([k, v]) => ({ label: PLAT[k] || k, value: v, color: PCOL[k] || OTHER })), { fmt: fmtN, empty })),
        card('Competition', 'Clippers on each campaign', pie(list.filter((c) => c.f.clippers != null).map((c) => ({ label: short(c), value: c.f.clippers, color: color.get(c.id) })), { fmt: fmtN, empty: 'Clipper counts not known' }))),
      h('div', { class: 'earn-grid two' },
        card('Budget used', 'Paid out so far — campaigns end when this fills up', meters(per.map((x) => ({ label: short(x.c), value: x.c.f.paid ?? (x.c.f.budget != null && x.c.f.leftPct != null ? x.c.f.budget * (1 - x.c.f.leftPct / 100) : 0), max: x.c.f.budget, color: color.get(x.c.id), note: x.c.f.type === 'pool' && x.c.f.paid == null ? `${$(x.c.f.budget)} pool · amount paid not shown` : undefined })), { fmt: $ })),
        card('Pay per 1,000 views', 'Pool campaigns pay from a shared pot instead', bars(list.filter((c) => c.f.rate != null).map((c) => ({ label: short(c), value: c.f.rate * fx, color: color.get(c.id) })), { fmt: (v) => money(v, cur) }))),
      days.length > 1 ? card('Earnings by day posted', 'Estimated from current views', bars(days.map((k) => ({ label: k.slice(5), value: byDay[k] * fx, color: SERIES[0] })), { fmt: (v) => money(v, cur) })) : null,
      card('All campaigns', 'Everything in one place — click a name to open its details',
        h('div', { class: 'earn-scroll' }, tbl(['', 'Campaign', 'Score', 'Pay / 1k', 'Paid / budget', 'Left', 'Clippers', 'Platforms', 'Posts', 'Views', 'Earned (est.)'],
          per.map((x) => [h('i', { class: 'earn-dot', style: { background: color.get(x.c.id) } }),
            h('div', { class: 'earn-name' }, h('button', { class: 'earn-link', onclick: () => go('detail', x.c.id) }, x.c.f.name), x.c.joined ? h('span', { class: 'earn-tag good' }, 'Joined') : null, x.c.f.org ? h('div', { class: 'muted small' }, x.c.f.org) : null),
            h('span', { class: `earn-score ${x.s.skip ? 'bad' : x.s.score >= 7 ? 'good' : ''}`, title: x.s.flags.join('\n') }, x.s.score.toFixed(1)),
            x.c.f.rate != null ? $(x.c.f.rate) : x.c.f.type === 'pool' ? 'Pool' : CHECK,
            x.c.f.budget != null ? `${x.c.f.paid != null ? $(x.c.f.paid) : '—'} / ${$(x.c.f.budget)}` : CHECK,
            x.c.f.leftPct != null ? `${x.c.f.leftPct}%` : '—', x.c.f.clippers != null ? fmtN(x.c.f.clippers) : '—',
            x.c.f.platforms.map((p) => PLAT[p]).join(', ') || CHECK, String(x.ps.length), fmtN(x.views), $(x.usd)]))),
        list.some((c) => c.fromShot && !c.crId) ? h('div', { class: 'muted small' }, 'Campaigns added from your screenshots show the numbers on those cards. clipd matches them to Content Rewards by name and keeps them up to date when it finds them; paste a campaign’s link in Campaigns to link one directly.') : null));
  }
  // Every clip you've uploaded, per campaign and platform: logged by the Post window and Daily review
  function uploads(per, color, short) {
    const ps = d.posts;
    if (!ps.length) return card('Clips uploaded', null, h('div', { class: 'muted small' }, 'Nothing logged yet. Clips you post from clipd’s Post window, and links you paste in Daily review, are counted here per campaign.'));
    const P = Object.keys(PLAT), clipOf = new Map(state.projects.flatMap((p) => (p.clips || []).map((c) => [c.id, c])));
    const byDay = {}; for (const p of ps) if (p.date) byDay[p.date] = (byDay[p.date] || 0) + 1;
    const days = Object.keys(byDay).sort().slice(-14), wk = new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10);
    const unassigned = ps.filter((p) => !d.campaigns.some((c) => c.id === p.campaignId)).length;
    const rows = per.filter((x) => x.ps.length).sort((a, b) => b.ps.length - a.ps.length);
    const last = (arr) => arr.map((p) => p.date).filter(Boolean).sort().at(-1) || '—';
    return h('div', { class: 'earn-stack' },
      h('div', { class: 'earn-grid two' },
        card('Clips uploaded per campaign', `${ps.length} in total · ${ps.filter((p) => (p.date || '') >= wk).length} in the last 7 days`, bars(rows.map((x) => ({ label: short(x.c), value: x.ps.length, color: color.get(x.c.id) })).concat(unassigned ? [{ label: 'No campaign', value: unassigned, color: OTHER }] : []), { fmt: (v) => String(Math.round(v)) })),
        card('Clips uploaded per day', 'Last 14 days with uploads', bars(days.map((k) => ({ label: k.slice(5), value: byDay[k], color: SERIES[0] })), { fmt: (v) => String(Math.round(v)) }))),
      card('Where your clips went', 'Each campaign you’ve uploaded to — counts by platform, views and pay',
        h('div', { class: 'earn-scroll' }, tbl(['Campaign', 'Clips', ...P.map((k) => PLAT[k].replace('Instagram ', '').replace('YouTube ', '')), 'Views', 'Avg views / clip', 'Earned (est.)', 'Last upload'],
          rows.map((x) => [h('button', { class: 'earn-link', onclick: () => go('detail', x.c.id) }, x.c.f.name), String(x.ps.length), ...P.map((k) => String(x.ps.filter((p) => p.platform === k).length || '—')),
            fmtN(x.views), fmtN(x.views / x.ps.length), money(x.usd * (+d.profile.zar || 1), +d.profile.zar ? 'R' : '$'), last(x.ps)])))),
      card('Recent uploads', null, h('div', { class: 'earn-scroll' }, tbl(['Date', 'Clip', 'Campaign', 'Platform', 'Views'],
        [...ps].sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 12).map((p) => [p.date || '—', clipOf.get(p.clipId)?.seo?.title || clipOf.get(p.clipId)?.title || p.hook || '—',
          d.campaigns.find((c) => c.id === p.campaignId)?.f.name || 'No campaign', p.url ? h('a', { href: p.url, target: '_blank', class: 'earn-link' }, PLAT[p.platform] || 'Post') : (PLAT[p.platform] || '—'), fmtN(p.views || 0)])))));
  }
  function editCampaign(c) {
    const f = c.f, ready = state.projects.filter((p) => p.status === 'ready');
    const mark = (k) => ((c.edited ||= {})[k] = true);
    const fld = (label, key, type = 'number') => h('div', { class: 'field' }, h('label', {}, label), h('input', { type, value: f[key] ?? '', placeholder: CHECK, onchange: (e) => { mark(key); f[key] = type === 'number' ? (e.target.value === '' ? null : +e.target.value) : e.target.value; } }));
    const lst = (label, key) => h('div', { class: 'field' }, h('label', {}, label), h('input', { type: 'text', value: (f[key] || []).join(' '), placeholder: 'None in the text', onchange: (e) => { mark(key); f[key] = words(e.target.value); } }));
    const extra = h('textarea', { rows: 4, placeholder: 'After you join, paste the campaign’s content rules and requirements here — they’re added to the checklist and captions', }); extra.value = c.extra || '';
    wrapModal(`${f.name}`, h('div', { class: 'earn-edit' },
      h('div', { class: 'earn-grid' }, fld('Name', 'name', 'text'), fld('Pay per 1k views ($)', 'rate'), fld('Min payout per clip ($)', 'minPay'), fld('Max payout per clip ($)', 'maxPay'), fld('Budget left (%)', 'leftPct'), fld('Clippers on it', 'clippers'), fld('Min length (s)', 'minLen'), fld('Max length (s)', 'maxLen'), fld('Min followers', 'minFollowers'), fld('Source content link', 'source', 'url')),
      h('div', { class: 'earn-grid' }, lst('Required hashtags', 'tags'), lst('Required @mentions', 'mentions'), lst('Required links', 'reqLinks')),
      h('div', { class: 'field' }, h('label', {}, 'Allowed platforms'), h('div', { class: 'seg' }, Object.entries(PLAT).map(([k, l]) => h('button', { class: f.platforms.includes(k) ? 'on' : '', onclick: (e) => { f.platforms = f.platforms.includes(k) ? f.platforms.filter((x) => x !== k) : [...f.platforms, k]; e.currentTarget.classList.toggle('on'); } }, l)))),
      h('div', { class: 'field' }, h('label', {}, 'South Africa allowed?'), h('div', { class: 'seg' }, [[true, 'Yes'], [false, 'No'], [null, 'Not stated']].map(([v, l]) => h('button', { class: f.saOK === v ? 'on' : '', onclick: (e) => { f.saOK = v; e.currentTarget.parentNode.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); } }, l)))),
      h('div', { class: 'field' }, h('label', {}, 'Source video in clipd (for moments and source quality)'), h('select', { onchange: (e) => { c.projectId = e.target.value || null; } }, h('option', { value: '' }, ready.length ? 'Not linked' : 'Analyse the source video on Home first'), ready.map((p) => h('option', { value: p.id, selected: p.id === c.projectId }, p.title || p.fileName)))),
      h('div', { class: 'field' }, h('label', {}, c.crId && f.lockedRules ? `Rules after joining (${f.lockedRules} hidden until you join)` : 'More rules (optional)'), extra),
      section('Rules found', f.rules), section('Payment terms', f.payTerms), section('Countries', f.countries), section('View verification', f.verify)),
    [{ label: 'Delete', cls: 'danger', onClick: async () => { d.campaigns = d.campaigns.filter((x) => x !== c); await persist(); } },
      { label: c.chosen ? 'Unchoose' : 'Choose', onClick: async () => { c.chosen = !c.chosen; await persist(); } },
      { label: 'Save', primary: true, onClick: async () => { c.extra = extra.value; recompute(c); quals.set(c.id, await sourceQuality(c)); await persist(); } }]);
  }
  const section = (title, items) => h('div', { class: 'field' }, h('label', {}, title), items?.length ? h('ul', { class: 'earn-quote' }, items.map((x) => h('li', {}, x))) : h('div', { class: 'muted small' }, CHECK));

  function plan() {
    const list = chosen(); const c = pickC(list);
    if (!c) return h('div', { class: 'empty' }, icon('sparkle', 26), h('h3', {}, 'Choose a campaign first'), h('p', { class: 'muted' }, 'Pick your top 2–3 in Campaigns, then come back for the plan.'));
    const plats = (c.f.platforms.length ? c.f.platforms : Object.keys(PLAT)).filter((p) => d.profile.platforms.includes(p));
    const out = h('div', { class: 'earn-stack' }, h('div', { class: 'muted small' }, 'Loading moments…'));
    (async () => {
      const ms = await moments(c);
      if (!ms?.length) return out.replaceChildren(linkVideo(c));
      let gen = c.plan && c.plan.for === ms.map((m) => m.clip.id).join() ? c.plan : null;
      const hooks = gen?.hooks || localHooks(ms, c.projectId ? await loadAnalysis(c.projectId).catch(() => null) : null), caps = gen?.captions || localCaptions(c, ms, hooks);
      const claude = state.settings.claudeKey ? h('button', { class: 'btn sm ghost', onclick: async (e) => {
        e.currentTarget.classList.add('loading');
        try { c.plan = { ...(await claudePlan(c, ms)), for: ms.map((m) => m.clip.id).join() }; await persist(); } catch (err) { toast(err.message, 'error', 5000); e.currentTarget?.classList.remove('loading'); }
      } }, icon('wand', 14), gen ? 'Rewrite with Claude' : 'Write for this audience with Claude') : h('span', { class: 'muted small' }, 'Add a Claude key in Settings to tailor hooks and captions to the campaign’s audience.');
      out.replaceChildren(
        card('5 moments to clip', 'From the linked video, best first', tbl(['#', 'Angle', 'Moment', 'Clip', 'Score'], ms.map((m, i) => [String(i + 1), ANGLES[m.angle], m.clip.title, `${Math.round(m.clip.end - m.clip.start)}s`, `${m.clip.scores?.total ?? '—'}`]))),
        card('10 hooks', 'On-screen text and the line spoken in the first 1–2 seconds, under 8 words', claude, tbl(['Moment', 'On-screen text', 'Spoken', ''], hooks.map((x) => [String(x.moment + 1), x.text, x.spoken || '—', copyBtn(x.text)]))),
        card('5 captions', 'Each includes the required tags, mentions and links found in the campaign, plus #ad', tbl(['#', 'Caption', ''], caps.map((x, i) => [String(i + 1), x, copyBtn(x)])),
          h('div', { class: 'note' }, icon('info', 16), h('span', {}, `Also turn on the platform’s paid-promotion label (TikTok “Content disclosure”, Instagram “Paid partnership”, YouTube “Paid promotion”). ${c.f.disclosure ? 'The campaign mentions disclosure — follow its exact wording.' : 'The campaign text doesn’t mention disclosure — check the campaign page.'}`))),
        card('Length and edit', 'clipd’s Simple edit: captions, music, text hook', tbl(['Platform', 'Length', 'Why'], lengths(c.f, plats)),
          tbl(['Subtitles', 'Zooms', 'Progress bar', 'Music'], [['Yes — always', 'No (Simple edit)', 'Optional — turn on in Effects for clips over 30s', c.f.banned.some((s) => /music|audio|sound/i.test(s)) ? 'Check the banned edits — music may be restricted' : 'Yes, low, from your library']])),
        card('Posting schedule', `Based on ${d.profile.hours || 0} hours a day`, tbl(['Platform', 'Clips', 'Times'], schedule(d.profile, plats, c.f, c.raw))));
    })();
    return h('div', { class: 'earn-stack' }, picker(list), out);
  }

  // Clip ideas needs the campaign's source video analysed in clipd: pick one, or analyse the link here
  function linkVideo(c) {
    const p = c.projectId && state.projects.find((x) => x.id === c.projectId);
    const ready = state.projects.filter((x) => x.status === 'ready' && x.clips?.length);
    const yt = /youtu\.?be/i.test(c.f.source || '') ? c.f.source : '';
    const url = h('input', { type: 'url', class: 'grow', value: yt, placeholder: 'YouTube link to the campaign’s source video', onkeydown: (e) => e.key === 'Enter' && run() });
    const go2 = h('button', { class: 'btn primary sm', onclick: () => run() }, icon('wand', 14), 'Analyse');
    function run() {
      if (!url.value.trim()) return url.focus();
      go2.classList.add('loading');
      dispatchEvent(new CustomEvent('clipd:analyse', { detail: { url: url.value.trim(), onProject: async (pr) => { c.projectId = pr.id; await save(); } } }));
    }
    const pick = h('select', { class: 'grow' }, ready.map((x) => h('option', { value: x.id, selected: x.id === c.projectId }, x.title || x.fileName)));
    return h('div', { class: 'earn-stack' },
      p && p.status !== 'ready' ? h('div', { class: 'note warn' }, icon('info', 16), h('span', {}, `“${p.title || 'The linked video'}” is still being analysed — the ideas appear here once it finishes.`)) : null,
      card('Which video are you clipping?', 'clipd picks the 5 best moments from the campaign’s source video, then gives you hooks, captions with the required tags, lengths and a posting schedule',
        h('div', { class: 'field' }, h('label', {}, '1. Analyse the source video'), h('div', { class: 'row gap-s' }, url, go2),
          h('div', { class: 'muted small' }, yt ? 'Found in the campaign — press Analyse. You come back here when it’s done.' : c.f.source ? 'The campaign’s source isn’t a YouTube link — download it and drop the file on Home, then pick it below.' : 'The campaign doesn’t list a source video — check the campaign page for it.')),
        ready.length ? h('div', { class: 'field' }, h('label', {}, '2. Or use a video you already analysed'), h('div', { class: 'row gap-s' }, pick,
          h('button', { class: 'btn ghost sm', onclick: async () => { c.projectId = pick.value; quals.set(c.id, await sourceQuality(c)); await persist(); } }, 'Use this video'))) : null));
  }

  function check() {
    const list = chosen().length ? chosen() : d.campaigns; const c = pickC(list);
    if (!c) return h('div', { class: 'empty' }, icon('check', 26), h('h3', {}, 'No campaign yet'), h('p', { class: 'muted' }, 'Add one in Campaigns.'));
    const f = c.f, items = [];
    f.tags.forEach((t) => items.push({ q: `Caption has ${t}`, auto: (cap) => cap.toLowerCase().includes(t.toLowerCase()) }));
    f.mentions.forEach((t) => items.push({ q: `Caption tags ${t}`, auto: (cap) => cap.toLowerCase().includes(t.toLowerCase()) }));
    f.reqLinks.forEach((u) => items.push({ q: `Has the link ${u}`, auto: (cap) => cap.includes(u) }));
    items.push({ q: 'Disclosure: #ad in the caption and the paid-promotion label on', auto: (cap) => /#ad\b/i.test(cap) ? null : false });
    if (f.minLen || f.maxLen) items.push({ q: `Length is ${f.minLen ? `at least ${f.minLen}s` : ''}${f.minLen && f.maxLen ? ' and ' : ''}${f.maxLen ? `at most ${f.maxLen}s` : ''}`, len: true });
    f.watermark.forEach((s) => items.push({ q: `Watermark rule followed: “${s}”` }));
    f.banned.forEach((s) => items.push({ q: `Follows: “${s}”` }));
    items.push({ q: `Posted on an allowed platform${f.platforms.length ? ` (${f.platforms.map((p) => PLAT[p]).join(', ')})` : ` — ${CHECK}`}` });
    if (f.minFollowers) items.push({ q: `Account has ${fmtN(f.minFollowers)}+ followers` });
    items.push({ q: 'Cut from the campaign’s own source content — not someone else’s clip' }, { q: 'Post is public, not deleted, and stays up until paid' });
    c.checks ||= {};
    const cap = h('textarea', { rows: 3, placeholder: 'Paste this clip’s caption to tick the tag, mention, link and #ad checks automatically', oninput: () => run() });
    const len = h('input', { type: 'number', placeholder: 'Clip length (s)', oninput: () => run() });
    const rows = items.map((it, i) => { const yes = h('button', { onclick: () => setV(i, true) }, 'Yes'), no = h('button', { onclick: () => setV(i, false) }, 'No'); it.el = { yes, no }; return h('li', { class: 'earn-ck' }, h('span', {}, it.q), h('div', { class: 'seg' }, yes, no)); });
    const status = h('div', { class: 'earn-status' });
    function setV(i, v) { c.checks[i] = v; paint(); save(); }
    function run() {
      items.forEach((it, i) => { if (it.auto && cap.value.trim()) { const r = it.auto(cap.value); if (r != null) c.checks[i] = r; } if (it.len && len.value) c.checks[i] = (!f.minLen || +len.value >= f.minLen) && (!f.maxLen || +len.value <= f.maxLen); });
      paint();
    }
    function paint() {
      items.forEach((it, i) => { it.el.yes.classList.toggle('on', c.checks[i] === true); it.el.no.classList.toggle('on', c.checks[i] === false); });
      const done = items.filter((_, i) => c.checks[i] === true).length, bad = items.filter((_, i) => c.checks[i] === false).length;
      status.className = `earn-status ${bad ? 'bad' : done === items.length ? 'good' : ''}`;
      status.textContent = bad ? `${bad} “No” — fix before submitting` : done === items.length ? 'All clear — ready to submit' : `${done} of ${items.length} checked`;
    }
    paint();
    return h('div', { class: 'earn-stack' }, picker(list),
      card('Before you submit', `${f.name} — run this on every clip`, h('div', { class: 'earn-row' }, cap, len), h('ul', { class: 'earn-cks' }, rows), h('div', { class: 'earn-row' }, status, h('button', { class: 'btn sm ghost', onclick: () => { c.checks = {}; cap.value = ''; len.value = ''; paint(); save(); } }, 'Next clip'))),
      card(`Submitting on ${siteOf(c)}`, null, h('ol', { class: 'earn-steps' },
        h('li', {}, 'Post the clip publicly on an allowed platform, with the caption and disclosure label (the Post button on each clip does this).'),
        h('li', {}, 'Copy the post’s link — or paste it into the Post window, which saves it to Daily review.'),
        h('li', {}, `Open the campaign on ${siteOf(c)}, join it if you haven’t, submit the link the way the campaign asks.`),
        h('li', {}, siteOf(c) === 'Whop' ? `Keep the post up and public while it’s reviewed and paid. How and when this campaign pays: ${f.payTerms.length ? 'see “Payment terms” on the campaign' : CHECK}.` : 'Keep the post up and public while it’s reviewed and paid. Content Rewards pays per-1k-view clips in rounds: 7 days of earning, then a 3-day hold, then to your balance — withdraw through Whop.'),
        h('li', { class: 'muted' }, `This campaign’s own review and verification terms: ${f.payTerms.length || f.verify.length ? 'see “Payment terms” and “View verification” on the campaign (click it in Campaigns)' : CHECK}.`)),
        h('div', {}, h('button', { class: 'btn sm primary', onclick: () => submitOnCR(c) }, icon('external', 14), `Open this campaign on ${siteOf(c)}`))));
  }

  function reviewTab() {
    const r = review(d), day = today(); d.hours[day] ||= {};
    const act = d.campaigns.filter((c) => c.chosen || d.posts.some((p) => p.campaignId === c.id));
    if (!d.campaigns.length) return h('div', { class: 'empty' }, icon('clock', 26), h('h3', {}, 'Nothing to review yet'), h('p', { class: 'muted' }, 'Add campaigns, post clips, then paste your stats here.'));
    const forC = h('select', {}, act.map((c) => h('option', { value: c.id }, c.f.name)));
    const paste = h('textarea', { rows: 4, placeholder: 'Paste stats, one post per line: link and views (e.g. https://www.tiktok.com/@you/video/123  12.4k)' });
    const addStats = h('button', { class: 'btn primary sm', onclick: async () => {
      const rows = parseStats(paste.value); if (!rows.length) return toast('No lines with a link and a view count', 'error');
      let n = 0, u = 0;
      for (const x of rows) { const old = d.posts.find((p) => p.url === x.url); if (old) { old.views = x.views; old.updated = day; u++; } else { d.posts.push({ id: uid(), campaignId: forC.value, url: x.url, platform: x.platform, views: x.views, date: day, hour: new Date().getHours(), angle: '', hook: '' }); n++; } }
      toast(`${n} new post${n === 1 ? '' : 's'}, ${u} updated`, 'ok'); await persist();
    } }, 'Add stats');
    const hoursRow = h('div', { class: 'earn-hours' }, act.map((c) => h('label', {}, h('span', {}, c.f.name), h('input', { type: 'number', step: '0.25', min: 0, value: d.hours[day][c.id] ?? '', placeholder: '0', onchange: async (e) => { d.hours[day][c.id] = +e.target.value || 0; await persist(); } }))));
    const tot = r.byC.reduce((a, x) => a + x.usd, 0) * r.fx, hrs = r.byC.reduce((a, x) => a + x.hrs, 0);
    const postRow = (p) => { const c = d.campaigns.find((x) => x.id === p.campaignId); return [
      h('a', { href: p.url, target: '_blank', class: 'earn-link' }, (p.platform && PLAT[p.platform]) || 'Post'), c?.f.name || '—', fmtN(p.views), money(earned(p, c) * r.fx, r.cur),
      h('select', { onchange: async (e) => { p.angle = e.target.value; await save(); } }, h('option', { value: '' }, 'Angle…'), Object.entries(ANGLES).map(([k, l]) => h('option', { value: k, selected: p.angle === k }, l))),
      h('input', { type: 'text', value: p.hook || '', placeholder: 'Hook used', onchange: async (e) => { p.hook = e.target.value.trim(); await save(); } }),
      h('input', { type: 'number', min: 0, max: 23, value: p.hour ?? '', title: 'Hour posted (SAST)', class: 'earn-hr', onchange: async (e) => { p.hour = e.target.value === '' ? null : clamp(+e.target.value, 0, 23); await save(); } }),
      h('button', { class: 'btn xs ghost', title: 'Copy the link and open the campaign on Content Rewards', onclick: () => submitOnCR(c, p.url) }, 'Submit')]; };
    return h('div', { class: 'earn-stack' },
      card('Today', day, h('div', { class: 'muted small' }, 'Hours spent per campaign today'), hoursRow, h('div', { class: 'earn-row' }, h('span', { class: 'muted small' }, 'Stats are for'), forC), paste, h('div', {}, addStats)),
      hrs ? h('div', { class: 'muted small' }, `${hrs.toFixed(1)} hours logged · ${money(tot / hrs, r.cur)} per hour`) : null,
      r.zar ? null : h('div', { class: 'note warn' }, icon('info', 16), h('span', {}, 'Amounts are in dollars. Add your rand rate in Profile to see rand and use the kill rule.')),
      card('By campaign', null, tbl(['Campaign', 'Posts', 'Views', 'Earned', 'Hours', 'Per hour', 'Days', 'Budget left', 'Verdict'], r.byC.map((x) => [x.c.f.name, String(x.ps.length), fmtN(x.views), money(x.usd * r.fx, r.cur), x.hrs.toFixed(1), x.perHour != null ? money(x.perHour, r.cur) : '—', String(x.daysOn), x.c.f.leftPct != null ? `${x.c.f.leftPct}%` : '—',
        r.kill.includes(x) ? h('span', { class: 'earn-tag bad' }, 'Drop') : x.daysOn < 3 ? h('span', { class: 'muted' }, 'Too early') : h('span', { class: 'earn-tag good' }, 'Keep')]))),
      card('What’s working', 'Average views per post', h('div', { class: 'earn-row top' },
        tbl(['Angle', 'Posts', 'Avg views'], r.angles.map((x) => [ANGLES[x.k] || x.k, String(x.n), fmtN(x.avg)])),
        tbl(['Hook', 'Posts', 'Avg views'], r.hooks.slice(0, 5).map((x) => [x.k, String(x.n), fmtN(x.avg)])))),
      card('Tomorrow', null, h('ul', { class: 'earn-plan' }, r.plan.map((x) => h('li', {}, x)))),
      d.posts.length ? card('Posts', 'Tag the angle and hook so the review can learn what works', h('div', { class: 'earn-scroll' }, tbl(['Post', 'Campaign', 'Views', 'Earned', 'Angle', 'Hook', 'Hour', ''], [...d.posts].reverse().map(postRow)))) : null,
      h('div', { class: 'muted small' }, `Earnings are estimated from views × the campaign rate (with its min/max per clip), less the ${d.profile.fee}% Content Rewards creator fee. What Content Rewards pays is what counts.`));
  }
  const kpi = (l, v) => h('div', { class: 'yt-kpi' }, h('span', { class: 'lbl' }, l), h('strong', {}, v));

  function profile() {
    const p = d.profile;
    const fl = (k) => h('label', { class: 'earn-fl' }, h('span', {}, PLAT[k]), h('input', { type: 'number', min: 0, value: p.followers[k] ?? '', placeholder: 'Followers', onchange: async (e) => { p.followers[k] = e.target.value === '' ? null : +e.target.value; await save(); } }));
    return h('div', { class: 'earn-stack' },
      card('Where you post', 'Used to check each campaign’s platforms and follower rules',
        h('div', { class: 'seg' }, Object.entries(PLAT).map(([k, l]) => h('button', { class: p.platforms.includes(k) ? 'on' : '', onclick: async () => { p.platforms = p.platforms.includes(k) ? p.platforms.filter((x) => x !== k) : [...p.platforms, k]; await persist(); } }, l))),
        h('div', { class: 'earn-grid' }, p.platforms.map(fl))),
      card('Your time and pay', null, h('div', { class: 'earn-grid' },
        h('div', { class: 'field' }, h('label', {}, 'Hours a day for clipping'), h('input', { type: 'number', min: 0, step: 0.5, value: p.hours, onchange: async (e) => { p.hours = +e.target.value || 0; await save(); } })),
        h('div', { class: 'field' }, h('label', {}, 'Kill rule: drop a campaign under (R per hour, after 3 days)'), h('input', { type: 'number', min: 0, value: p.killRate, onchange: async (e) => { p.killRate = +e.target.value || 0; await save(); } })),
        h('div', { class: 'field' }, h('label', {}, 'Rand per US dollar (enter today’s rate)'), h('input', { type: 'number', min: 0, step: 0.01, value: p.zar ?? '', placeholder: 'e.g. from your bank', onchange: async (e) => { p.zar = +e.target.value || null; await save(); } })),
        h('div', { class: 'field' }, h('label', {}, 'Content Rewards creator fee (%)'), h('input', { type: 'number', min: 0, max: 50, step: 0.5, value: p.fee, onchange: async (e) => { p.fee = clamp(+e.target.value || 0, 0, 50); await save(); } })),
        h('div', { class: 'field' }, h('label', {}, 'Payout method you can use'), h('input', { type: 'text', value: p.payout, placeholder: 'e.g. PayPal, crypto, bank', onchange: async (e) => { p.payout = e.target.value; await save(); } }))),
        h('div', { class: 'note' }, icon('info', 16), h('span', {}, 'Location: South Africa. Each campaign is checked for country limits; payout methods aren’t always listed in the campaign text, so confirm yours works on the campaign page.'))),
      h('div', { class: 'note' }, icon('info', 16), h('span', {}, 'Only real views count. Bought views, bots and reposting other people’s clips break platform rules and get payouts cancelled.')));
  }
  async function linkShots() {
    const todo = d.campaigns.filter((c) => c.fromShot && !c.crId && Date.now() - (c.linkTry || 0) > 6 * 3600e3);
    if (!todo.length) return;
    let list = [];
    for (const k of ['', 'clipping']) { try { list.push(...await crDiscover(k)); } catch { /* offline: try again later */ } }
    try { list.push(...await whopDiscover()); } catch { /* offline: try again later */ }
    if (!list.length) return;
    const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    for (const c of todo) {
      c.linkTry = Date.now();
      const k = key(c.f.name), hit = list.find((x) => x.name && key(x.name) === k) || list.find((x) => x.name && key(x.name).length >= 12 && (key(x.name).startsWith(k) || k.startsWith(key(x.name))));
      if (!hit) continue;
      try {
        const r = await crImport(hit.url), rk = key(r.f.name);
        if (rk !== k && !rk.startsWith(k) && !k.startsWith(rk)) continue; // the page read as a different campaign: keep the screenshot numbers
        c.crId = r.id; upsertCR(d, r);
      } catch { /* keeps the screenshot numbers */ }
    }
    await save();
  }
  async function refreshAll(btn, force) {
    await linkShots();
    const due = d.campaigns.filter((c) => (c.crId || c.whopUrl) && (force || Date.now() - (c.fetchedAt || 0) > 3600e3));
    if (!due.length) return;
    btn?.classList.add('loading');
    let n = 0;
    for (const c of due) { try { if (c.crId) upsertCR(d, await crImport(c.url || `${CR}/c/campaigns/${c.crId}`)); else { const r = await whopImport(c.whopUrl); if (r.cr) { c.crId = r.cr.id; upsertCR(d, r.cr); } else upsertWhop(d, r.whop); } n++; } catch (e) { if (force) toast(`${c.f.name}: ${e.message}`, 'error', 5000); } }
    await save(); btn?.classList.remove('loading');
    if (force) toast(`${n} campaign${n === 1 ? '' : 's'} refreshed`, 'ok');
    if (['home', 'detail', 'stats'].includes(tab) && wrap.isConnected) draw();
  }
  async function browse() {
    const body = h('div', { class: 'earn-browse' }, h('div', { class: 'muted small' }, 'Loading live campaigns from Content Rewards and Whop…'));
    modal('Live campaigns', body, [{ label: 'Close' }], { onClose: () => draw() }).el.querySelector('.modal').classList.add('earn-wide');
    let list;
    const [cr, wh] = await Promise.allSettled([crDiscover('clipping'), whopDiscover()]);
    if (cr.status === 'rejected' && wh.status === 'rejected') { body.replaceChildren(h('div', { class: 'note warn' }, icon('info', 16), h('span', {}, cr.reason?.message || 'Couldn’t load live campaigns'))); return; }
    list = [];
    for (const x of [...(wh.value || []), ...(cr.value || [])]) { const o = list.find((y) => y.id === x.id); if (o) o.name ||= x.name; else list.push({ ...x }); } // Whop's hub posts the newest first
    list = list.slice(0, 40);
    if (!list.length) { body.replaceChildren(h('div', { class: 'muted small' }, 'No live campaigns found.')); return; }
    const rows = list.map((x) => {
      const cells = { score: h('td', {}, '…'), rate: h('td', {}, '…'), left: h('td', {}, '…'), cl: h('td', {}, '…'), pl: h('td', {}, '…'), act: h('td', {}) };
      const nm = h('button', { class: 'earn-link', onclick: () => submitOnCR({ url: x.url }) }, x.name || 'Campaign');
      const tr = h('tr', {}, cells.score, h('td', {}, nm, x.via === 'whop' ? h('span', { class: 'earn-tag', title: 'Just posted in the Content Rewards hub on Whop' }, 'New') : null), cells.rate, cells.left, cells.cl, cells.pl, cells.act);
      return { x, tr, cells, nm };
    });
    const tbody = h('tbody', {}, rows.map((r) => r.tr));
    body.replaceChildren(h('div', { class: 'muted small' }, 'Live campaigns from Content Rewards and its Whop hub, scored for your profile from each campaign’s public page. Add the ones you like; rules shown only after joining stay “Check the campaign page”.'),
      h('div', { class: 'earn-scroll' }, h('table', { class: 'earn-tbl' }, h('thead', {}, h('tr', {}, ['Score', 'Campaign', 'Pay / 1k', 'Budget left', 'Clippers', 'Platforms', ''].map((t) => h('th', {}, t)))), tbody)));
    let i = 0;
    const work = async () => {
      while (i < rows.length && body.isConnected) {
        const r = rows[i++];
        try {
          const got = await crImport(r.x.url), s = scoreCampaign({ f: got.f }, d.profile, null);
          r.score = s.skip ? -1 : s.score; r.nm.textContent = got.f.name;
          r.cells.score.replaceChildren(h('span', { class: `earn-score ${s.skip ? 'bad' : s.score >= 7 ? 'good' : ''}`, title: s.flags.join('\n') }, s.score.toFixed(1)));
          r.cells.rate.textContent = got.f.rate != null ? `${got.f.rateMin != null && got.f.rateMin !== got.f.rate ? 'up to ' : ''}${money(got.f.rate)}` : got.f.type || '—';
          r.cells.left.textContent = got.f.leftPct != null ? `${got.f.leftPct}% of ${money(got.f.budget)}` : '—';
          r.cells.cl.textContent = got.f.clippers != null ? fmtN(got.f.clippers) : '—';
          r.cells.pl.textContent = got.f.platforms.map((p) => PLAT[p]).join(', ') || '—';
          const have = () => d.campaigns.some((c) => c.crId === got.id);
          const b = h('button', { class: `btn xs ${have() ? 'ghost' : 'primary'}`, onclick: async () => { if (have()) return; upsertCR(d, got); await save(); b.textContent = 'Added ✓'; b.className = 'btn xs ghost'; } }, have() ? 'Added ✓' : 'Add');
          r.cells.act.replaceChildren(b);
        } catch { r.score = -2; r.cells.score.textContent = '—'; r.cells.rate.textContent = 'Couldn’t read'; }
      }
    };
    await Promise.all([work(), work(), work()]);
    if (body.isConnected) tbody.replaceChildren(...rows.sort((a, b) => (b.score ?? -3) - (a.score ?? -3)).map((r) => r.tr));
  }
  function wrapModal(title, body, actions) {
    modal(title, body, [{ label: 'Close' }, ...actions]);
  }
  draw();
  refreshAll(null, false); // campaigns from Content Rewards update their budget in the background
}
