(function (module) {
// Public channel stats from just a channel handle or link: no Google sign-in and no API key.
// Reads the channel's public page (name, avatar, subscribers) and its public RSS feed (latest uploads with views).
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const HEADERS = { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'SOCS=CAI; CONSENT=YES+1' };

// "@name", "name", a channel link or a UC… id → the URL of the channel page
function channelUrl(input) {
  let s = String(input || '').trim();
  if (!s) throw new Error('Type your channel’s @handle or paste its link');
  if (/^UC[\w-]{22}$/.test(s)) return `https://www.youtube.com/channel/${s}`;
  if (/youtube\.com|youtu\.be/i.test(s)) {
    const u = new URL(/^https?:/i.test(s) ? s : `https://${s}`);
    if (!/(^|\.)youtube\.com$/i.test(u.hostname)) throw new Error('Paste your channel link (youtube.com/@…), not a video link');
    const m = /^\/(@[^/]+|channel\/UC[\w-]{22}|c\/[^/]+|user\/[^/]+)/.exec(u.pathname);
    if (!m) throw new Error('That link isn’t a channel. Open your channel on YouTube and copy the link from there.');
    return `https://www.youtube.com/${m[1]}`;
  }
  s = s.replace(/^@/, '').replace(/\s+/g, '');
  if (!/^[\w.\-·]{3,30}$/u.test(s)) throw new Error('That doesn’t look like a channel handle. It’s the @name under your channel name.');
  return `https://www.youtube.com/@${encodeURIComponent(s)}`;
}

const ent = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/\\u0026/g, '&');
// "1.23K", "45,600", "2.1M" → number
function count(t) {
  const m = /([\d.,]+)\s*([KMB])?/i.exec(String(t || '').replace(/ /g, ' '));
  if (!m) return null;
  const k = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1;
  const n = parseFloat(k > 1 ? m[1].replace(/,/g, '') : m[1].replace(/[.,]/g, ''));
  return Number.isFinite(n) ? Math.round(n * k) : null;
}

function parsePage(html) {
  const id = (/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/.exec(html) || /"externalId":"(UC[\w-]{22})"/.exec(html) || /<meta itemprop="identifier" content="(UC[\w-]{22})"/.exec(html) || [])[1];
  if (!id) return null;
  const meta = (p) => ent((new RegExp(`<meta property="${p}" content="([^"]*)"`).exec(html) || [])[1]);
  const subsTxt = (/"([\d.,]+\s?[KMB]?) subscribers?"/i.exec(html) || /"subscriberCountText":\{"simpleText":"([^"]+)"/.exec(html) || [])[1];
  const vidsTxt = (/"([\d.,]+\s?[KMB]?) videos?"/i.exec(html) || [])[1];
  const handle = (/"canonicalBaseUrl":"\/(@[^"]+)"/.exec(html) || /"vanityChannelUrl":"https?:\/\/www\.youtube\.com\/(@[^"]+)"/.exec(html) || [])[1];
  return { id, title: meta('og:title') || 'Your channel', thumb: meta('og:image') || null, subs: subsTxt ? count(subsTxt) : null, hiddenSubs: !subsTxt, videos: vidsTxt ? count(vidsTxt) : null, handle: handle ? decodeURIComponent(handle) : null };
}

function parseFeed(xml) {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
    const g = (re) => (re.exec(e) || [])[1];
    const id = g(/<yt:videoId>([^<]+)<\/yt:videoId>/);
    const link = g(/<link rel="alternate" href="([^"]+)"/) || '';
    return {
      id, title: ent(g(/<title>([^<]*)<\/title>/)), desc: ent(g(/<media:description>([\s\S]*?)<\/media:description>/) || ''), at: g(/<published>([^<]+)<\/published>/),
      thumb: id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null,
      short: /\/shorts\//.test(link), dur: null,
      views: +g(/<media:statistics views="(\d+)"/) || 0,
      likes: +g(/<media:starRating count="(\d+)"/) || 0, comments: 0,
    };
  }).filter((v) => v.id);
}

async function loadPublic(input, fetchFn) {
  const url = channelUrl(input);
  const res = await fetchFn(url + (url.includes('?') ? '&' : '?') + 'hl=en&gl=US', { headers: HEADERS });
  if (res.status === 404) throw new Error('Couldn’t find that channel. Check the @handle — it’s shown under your channel name on YouTube.');
  if (!res.ok) throw new Error(`YouTube didn’t answer (${res.status}). Try again in a minute.`);
  const ch = parsePage(await res.text());
  if (!ch) throw new Error('Couldn’t read that channel page. Check the handle, or paste your channel link instead.');
  const feed = await fetchFn(`https://www.youtube.com/feeds/videos.xml?channel_id=${ch.id}`, { headers: HEADERS });
  const videos = feed.ok ? parseFeed(await feed.text()) : [];
  return { at: Date.now(), mode: 'public', input: String(input).trim(), channel: { ...ch, views: null }, videos, daily: null, perVideo: null, traffic: null, analyticsError: null };
}

module.exports = { channelUrl, count, parsePage, parseFeed, loadPublic };

})(window.__ytpublic = { exports: {} });
