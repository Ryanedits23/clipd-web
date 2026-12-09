// Music: analysis of user-owned tracks, clip matching, and online discovery via a public catalogue.
import { put, saveTrack, state, netFetch } from './store.js';
import { decodeAudio, monoOf } from './analysis.js';
import { uid, clamp } from './ui.js';

export const MOODS = ['Funny & goofy', 'Meme', 'Suspenseful', 'Dramatic', 'High energy', 'Cinematic', 'Nostalgic', 'Chill', 'Chaotic', 'Emotional', 'Motivational', 'Phonk', 'Electronic', 'Hip-hop'];
import { looksLikeSfx, subTag } from './packs.js';
export const AUDIO_EXT = /\.(mp3|wav|aac|m4a|flac|ogg)$/i;

export function analyzeSignal(mono, sr) {
  const hop = Math.round(sr / 100), n = Math.floor(mono.length / hop);
  const env = new Float32Array(n), zc = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let s = 0, z = 0; const o = f * hop;
    for (let i = 0; i < hop; i++) { const v = mono[o + i]; s += v * v; if (i && (v >= 0) !== (mono[o + i - 1] >= 0)) z++; }
    env[f] = Math.sqrt(s / hop); zc[f] = z / hop;
  }
  // onset strength
  const on = new Float32Array(n);
  for (let i = 1; i < n; i++) on[i] = Math.max(0, env[i] - env[i - 1]);
  // tempo by autocorrelation over 60–180 BPM, weighted toward ~120
  const N = Math.min(n, 100 * 90); let best = 0, bestLag = 50;
  for (let lag = 33; lag <= 100; lag++) {
    let c = 0; for (let i = 0; i + lag < N; i++) c += on[i] * on[i + lag];
    const bpm = 6000 / lag, w = Math.exp(-Math.pow(Math.log2(bpm / 120), 2) / 0.5);
    if (c * w > best) { best = c * w; bestLag = lag; }
  }
  const bpm = Math.round(6000 / bestLag);
  // beat phase
  let phase = 0, pBest = -1;
  for (let p = 0; p < bestLag; p++) { let s = 0; for (let i = p; i < N; i += bestLag) s += on[i]; if (s > pBest) { pBest = s; phase = p; } }
  const db = Array.from(env, (v) => 20 * Math.log10(v + 1e-6));
  const sortedDb = [...db].sort((a, b) => a - b);
  const loud = sortedDb[Math.floor(sortedDb.length * 0.9)], quiet = sortedDb[Math.floor(sortedDb.length * 0.2)];
  const energy = clamp((loud + 30) / 26, 0, 1); // ~-30 dBFS → 0, ~-4 dBFS → 1
  const brightness = clamp((zc.reduce((a, b) => a + b, 0) / n) / 0.12, 0, 1);
  const dynamics = clamp((loud - quiet) / 30, 0, 1);
  // highest-energy 20 s section (often the hook / drop)
  const W = 2000; let bestSec = 0, bestE = -1, acc = 0;
  for (let i = 0; i < n; i++) { acc += env[i]; if (i >= W) acc -= env[i - W]; if (i >= W - 1 && acc > bestE) { bestE = acc; bestSec = (i - W + 1) / 100; } }
  // coarse waveform for display
  const wf = []; const step = Math.max(1, Math.floor(n / 200));
  for (let i = 0; i < n; i += step) { let m = 0; for (let k = i; k < Math.min(n, i + step); k++) m = Math.max(m, env[k]); wf.push(+m.toFixed(3)); }
  return { bpm, beatOffset: phase / 100, energy, brightness, dynamics, bestSection: bestSec, waveform: wf };
}

export function moodsFor(a) {
  const m = [];
  const { bpm, energy: e, brightness: b, dynamics: d } = a;
  if (e > 0.72 && bpm >= 118) m.push('High energy');
  if (e > 0.78 && b > 0.6 && bpm >= 140) m.push('Chaotic');
  if (bpm >= 120 && bpm <= 165 && e > 0.6 && b < 0.45) m.push('Phonk');
  if (bpm >= 118 && b > 0.5 && e > 0.55) m.push('Electronic');
  if (bpm >= 80 && bpm <= 100 && e > 0.5) m.push('Hip-hop');
  if (bpm >= 95 && bpm <= 135 && b > 0.45 && e >= 0.35 && e <= 0.8) m.push('Funny & goofy');
  if (e < 0.5 && bpm < 105) m.push('Chill');
  if (d > 0.55 && b < 0.45) m.push('Cinematic', 'Dramatic');
  if (e < 0.55 && b < 0.4 && bpm < 115) m.push('Suspenseful');
  if (bpm < 95 && d > 0.35 && e < 0.65) m.push('Emotional');
  if (bpm >= 110 && e > 0.55 && d > 0.35) m.push('Motivational');
  return [...new Set(m)].slice(0, 4).concat(m.length ? [] : ['Chill']);
}

export async function importTrack(file, { kind = 'music', folder, pack, path, license, autoKind = false } = {}) {
  const audio = await decodeAudio(file);
  const blobKey = 'a_' + uid();
  await put('blobs', blobKey, file);
  const a = analyzeSignal(monoOf(audio), audio.sampleRate);
  if (autoKind) kind = looksLikeSfx(path || file.name, audio.duration) ? 'sfx' : 'music';
  const sub = path ? subTag(path) : '';
  const t = {
    id: uid(), blobKey, kind, name: file.name.replace(/\.[^.]+$/, ''), artist: pack || 'Your library', fileName: file.name, size: file.size,
    duration: audio.duration, ...a, moods: moodsFor(a), genre: '', tags: sub ? [sub] : [], folder: folder || (kind === 'sfx' ? 'Sound effects' : 'Unsorted'),
    favourite: false, addedAt: Date.now(), lastUsed: 0, source: pack ? `Pack · ${pack}` : 'Personal upload',
    rights: pack ? (license ? `Pack licence: ${license.slice(0, 400)}` : 'Pack imported — you confirmed you hold rights to it') : 'You confirmed you hold rights to this file',
    pack: pack || null,
  };
  await saveTrack(t);
  return t;
}

// Desired music profile from clip content + editing style
export function profileForClip(clip) {
  const cat = clip.category || '';
  const moods = /laugh|joke|funny|goofy|meme|misunderstanding|unintentional|sarcasm|awkward/i.test(cat) ? ['Funny & goofy', 'Meme']
    : /rage|chaotic|argument|fail/i.test(cat) ? ['Chaotic', 'Phonk', 'High energy']
    : /shock|twist|suspense/i.test(cat) ? ['Suspenseful', 'Dramatic', 'Cinematic']
    : /achievement|impressive/i.test(cat) ? ['Motivational', 'Cinematic', 'High energy']
    : /relatable|embarrass/i.test(cat) ? ['Funny & goofy', 'Chill']
    : ['Chill', 'Funny & goofy'];
  return { moods, energy: clamp((clip.scores?.emotion ?? 50) / 100, 0.2, 0.95) };
}

export const VIRAL = 'Viral background';
export function rankTracks(clip, tracks = state.music.filter((t) => t.kind !== 'sfx')) {
  const p = profileForClip(clip);
  return tracks.map((t) => {
    const moodHit = t.moods.filter((m) => p.moods.includes(m)).length;
    const score = 0.6 * Math.min(1, moodHit / 1.5) + 0.3 * (1 - Math.abs(t.energy - p.energy)) + 0.1 * (t.favourite ? 1 : 0) + (t.folder === VIRAL ? 0.25 : 0);
    const why = moodHit ? `Mood fits (${t.moods.filter((m) => p.moods.includes(m)).join(', ')}), ${t.bpm} BPM, energy ${Math.round(t.energy * 100)}%` : `Energy match (${Math.round(t.energy * 100)}%), ${t.bpm} BPM`;
    return { track: t, score, why: t.folder === VIRAL ? `Viral background · ${why}` : why };
  }).sort((a, b) => b.score - a.score);
}

// Pick a track for a clip with variety: among the tracks that fit about as well as the best one,
// prefer those not used recently, so consecutive clips don't all get the same background.
// The same clip (and style) keeps its track when it is edited again.
const USE_KEY = 'clipd.musicUse';
const readUse = () => { try { return JSON.parse(localStorage.getItem(USE_KEY)) || { recent: [], byClip: {} }; } catch { return { recent: [], byClip: {} }; } };
const saveUse = (u) => { try { localStorage.setItem(USE_KEY, JSON.stringify(u)); } catch { /* storage off */ } };
export function pickTrack(clip, { min = 0, key = '', exclude = [] } = {}) {
  const ranked = rankTracks(clip).filter((r) => r.score >= min && !exclude.includes(r.track.id));
  if (!ranked.length) return null;
  const u = readUse(), ck = `${clip.id}|${key}`;
  const kept = ranked.find((r) => r.track.id === u.byClip[ck]);
  let pick = kept;
  if (!pick) {
    const pool = ranked.filter((r) => r.score >= ranked[0].score - 0.3).slice(0, 8);
    const age = (id) => { const i = u.recent.indexOf(id); return i < 0 ? 99 : i; }; // 0 = used last
    const w = pool.map((r) => (pool.length > 1 && age(r.track.id) === 0 ? 0 : r.score * Math.min(1, (age(r.track.id) + 1) / Math.min(pool.length, 6)) ** 2 + 0.01));
    let x = Math.random() * w.reduce((a, b) => a + b, 0);
    pick = pool[w.findIndex((v) => (x -= v) <= 0)] || pool[0];
  }
  u.recent = [pick.track.id, ...u.recent.filter((id) => id !== pick.track.id)].slice(0, 30);
  u.byClip[ck] = pick.track.id;
  const ks = Object.keys(u.byClip); if (ks.length > 500) ks.slice(0, ks.length - 500).forEach((k) => delete u.byClip[k]);
  saveUse(u);
  return pick;
}

// Whether music should be used at all: silence often lands better for dialogue-heavy, awkward moments.
export function wantsMusic(clip, style) {
  if (style === 'minimal') return false;
  return !/awkward/i.test(clip.category || '') || style === 'meme';
}

/* --------- Online discovery: Apple iTunes Search API (public metadata + 30 s previews) --------- */
const TERMS = {
  'Funny & goofy': 'funny comedy upbeat', Meme: 'meme', Suspenseful: 'suspense', Dramatic: 'dramatic epic', 'High energy': 'high energy workout',
  Cinematic: 'cinematic score', Nostalgic: 'nostalgic retro', Chill: 'lofi chill', Chaotic: 'chaotic', Emotional: 'emotional piano',
  Motivational: 'motivational', Phonk: 'phonk', Electronic: 'electronic dance', 'Hip-hop': 'hip hop beat',
};
export async function searchOnline(query) {
  const term = TERMS[query] || query;
  const url = `https://itunes.apple.com/search?media=music&entity=song&limit=24&term=${encodeURIComponent(term)}`;
  const r = await netFetch(url);
  if (!r.ok) throw new Error(`Music search failed (${r.status})`);
  const j = await r.json();
  return (j.results || []).map((x) => ({
    id: 'it_' + x.trackId, kind: 'online', name: x.trackName, artist: x.artistName, genre: x.primaryGenreName,
    artwork: x.artworkUrl100?.replace('100x100', '200x200'), preview: x.previewUrl, link: x.trackViewUrl,
    duration: (x.trackTimeMillis || 0) / 1000, source: 'Apple Music catalogue (iTunes Search API)',
    popularity: null, rights: 'Preview only — not licensed for embedding. Add this sound inside TikTok, Instagram or YouTube.',
  }));
}

export const platformWorkflow = (t) => [
  'Export this clip with “Background music” turned off (imported sound and sound effects stay).',
  `TikTok: Upload → Add sound → search “${t.name} ${t.artist}” → trim to the highlighted section.`,
  `Instagram Reels: Audio → search “${t.name}” → pick the section that starts on the punchline.`,
  `YouTube Shorts: Add sound → search “${t.name}” (only tracks in the Shorts library are available).`,
  'Set the platform music volume to ~20–30% so dialogue stays clear.',
];
