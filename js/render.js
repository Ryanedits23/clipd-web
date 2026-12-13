// Compositor + player: renders an edit (segments, reframing, zooms, captions, overlays, grading)
// to a canvas and mixes dialogue, music (with ducking) and sound effects through Web Audio.
import { ASPECTS, tlToSrc, timelineDur, FONTS, fontStack } from './autoedit.js';

let fontsReady;
export const ensureFonts = () => (fontsReady ||= Promise.all(FONTS.flatMap((f) => [`400 40px "${f}"`, `900 40px "${f}"`].map((q) => document.fonts.load(q).catch(() => {})))));
import { blobURL, get, state } from './store.js';
import { SPEAKER_COLORS } from './speakers.js';
import { clamp, lerp } from './ui.js';
import { synthBuffer, isBuiltin } from './sfx.js';
import { FLASH_COLORS } from './rantprompt.js';

// Linear up to 0.8, then eases into a 0.98 ceiling.
function softCeiling() {
  const n = 4096, c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 4 - 2, a = Math.abs(x), k = 0.8, top = 0.98;
    c[i] = Math.sign(x) * (a <= k ? a : k + (top - k) * Math.tanh((a - k) / (top - k)));
  }
  return c;
}

// Gain that brings a song to a steady level (loud passages ≈ -15 dBFS RMS), ignoring silences.
export function musicNorm(buf) {
  const n = buf.length, ch = buf.numberOfChannels, sr = buf.sampleRate, win = Math.round(sr * 0.4), rms = [];
  const data = Array.from({ length: ch }, (_, c) => buf.getChannelData(c));
  for (let i = 0; i + win <= n; i += win) {
    let e = 0;
    for (let j = i; j < i + win; j += 4) { let v = 0; for (let c = 0; c < ch; c++) v += data[c][j]; v /= ch; e += v * v; }
    const r = Math.sqrt(e / (win / 4)); if (r > 0.003) rms.push(r);
  }
  if (!rms.length) return 1;
  rms.sort((a, b) => a - b);
  const loud = rms[Math.floor(rms.length * 0.75)];
  return clamp(0.18 / loud, 0.3, 4);
}

const PREROLL = 0.35; // seconds the next shot starts playing (muted) before a cut
const ease = (x) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);
const imgCache = new Map();
function loadImg(key) {
  if (imgCache.has(key)) return imgCache.get(key);
  const img = new Image(); imgCache.set(key, img);
  blobURL(key).then((u) => { if (u) img.src = u; });
  return img;
}

// Zoom keyframes: 'punch' eases in and out, 'cut' is an instant reframe (a hard zoom cut),
// 'push' is a slow continuous lean-in. Cuts and punches take the larger value; pushes multiply.
function zoomRaw(edit, t) {
  let z = 1, push = 1;
  for (const k of edit.zooms) {
    if (t < k.t || t >= k.t + k.dur) continue;
    const local = t - k.t;
    if (k.kind === 'cut') { z = Math.max(z, k.zoom); continue; }
    if (k.kind === 'push') { push = Math.max(push, lerp(1, k.zoom, (local / k.dur) * (2 - local / k.dur) * 0.5 + (local / k.dur) * 0.5)); continue; }
    const inT = Math.min(k.fast ? 0.075 : 0.12, k.dur / 3), outT = Math.min(0.3, k.dur / 3);
    const p = local < inT ? ease(local / inT) : local > k.dur - outT ? ease((k.dur - local) / outT) : 1;
    z = Math.max(z, lerp(1, k.zoom, p));
  }
  return z * push;
}

// Zoom styles. Smoothing is zero-phase (forward + backward), so motion is continuous with no
// stop-start, and a punch starts easing in just before its moment.
export const ZOOM_STYLES = {
  smooth: { label: 'Smooth', hint: 'Punch-ins glide in and out', zt: 0.1, pt: 0.24 },
  cinematic: { label: 'Cinematic', hint: 'Slow pushes, camera glides between people', zt: 0.38, pt: 0.55, scale: 0.6, glide: true },
  snap: { label: 'Snap', hint: 'Hard zoom cuts on the beat, like fast stream edits', zt: 0, pt: 0.22 },
  off: { label: 'Off', hint: 'No zooms', zt: 0, pt: 0.3, off: true },
};
const zoomStyleOf = (edit) => ZOOM_STYLES[edit.zoomStyle || state.settings?.zoomStyle] || ZOOM_STYLES.smooth;
function smooth2(arr, dt, tau, from = 0, to = arr.length) {
  if (!tau || to - from < 2) return;
  const a = 1 - Math.exp(-dt / tau);
  for (let i = from + 1; i < to; i++) arr[i] = arr[i - 1] + a * (arr[i] - arr[i - 1]);
  for (let i = to - 2; i >= from; i--) arr[i] = arr[i + 1] + a * (arr[i] - arr[i + 1]);
}
const ZG = 1 / 60, zCache = new WeakMap();
function zoomAt(edit, t) {
  const zs = zoomStyleOf(edit), base = edit.reframe.zoom || 1;
  if (zs.off) return base;
  const T = timelineDur(edit) + 0.5, key = JSON.stringify([edit.zooms, edit.zoomStyle, state.settings?.zoomStyle, T.toFixed(2)]);
  let c = zCache.get(edit);
  if (!c || c.key !== key) {
    const n = Math.ceil(T / ZG) + 1, arr = new Float32Array(n);
    for (let i = 0; i < n; i++) arr[i] = 1 + (zoomRaw(edit, i * ZG) - 1) * (zs.scale || 1);
    smooth2(arr, ZG, zs.zt);
    c = { key, arr }; zCache.set(edit, c);
  }
  const f = clamp(t / ZG, 0, c.arr.length - 1), i = Math.floor(f), j = Math.min(i + 1, c.arr.length - 1);
  return lerp(c.arr[i], c.arr[j], f - i) * base;
}

// Camera path from tracking keyframes: a dead-zone ignores detector wobble, then zero-phase smoothing
// gives one continuous move. Speaker switches stay clean cuts unless the style glides.
const PG = 1 / 30, pCache = new WeakMap();
function pathOf(edit) {
  const tr = edit.reframe.track, zs = zoomStyleOf(edit), key = `${edit.zoomStyle || state.settings?.zoomStyle || ''}|${tr.reduce((a, p) => a + p.src * 7 + p.x * 13 + (p.y ?? 0) * 17 + (p.cut ? 1 : 0), 0).toFixed(4)}|${tr.length}`;
  const c = pCache.get(tr); if (c && c.key === key) return c.shots;
  const shots = []; let cur = null;
  tr.forEach((p, i) => { if (!cur || (p.cut && !zs.glide)) { cur = { pts: [] }; shots.push(cur); } cur.pts.push(p); });
  for (const sh of shots) {
    const p = sh.pts, t0 = p[0].src, t1 = p.at(-1).src, n = Math.max(1, Math.ceil((t1 - t0) / PG) + 1);
    const xs = new Float32Array(n), ys = new Float32Array(n);
    let k = 0, hx = p[0].x, hy = p[0].y ?? 0.5;
    for (let i = 0; i < n; i++) {
      const t = t0 + i * PG; while (k < p.length - 2 && p[k + 1].src <= t) k++;
      const a = p[k], b = p[Math.min(k + 1, p.length - 1)], u = b.src > a.src ? clamp((t - a.src) / (b.src - a.src), 0, 1) : 0;
      const tx = lerp(a.x, b.x, u), ty = lerp(a.y ?? 0.5, b.y ?? 0.5, u);
      const dz = 0.012; if (Math.abs(tx - hx) > dz) hx = tx - Math.sign(tx - hx) * dz; if (Math.abs(ty - hy) > dz) hy = ty - Math.sign(ty - hy) * dz;
      xs[i] = hx; ys[i] = hy;
    }
    smooth2(xs, PG, zs.pt); smooth2(ys, PG, zs.pt);
    Object.assign(sh, { t0, xs, ys });
  }
  pCache.set(tr, { key, shots });
  return shots;
}
function trackAt(edit, src, axis) {
  const shots = pathOf(edit);
  let sh = shots[0]; for (const s of shots) if (src >= s.t0) sh = s;
  const arr = axis === 'x' ? sh.xs : sh.ys, f = clamp((src - sh.t0) / PG, 0, arr.length - 1), i = Math.floor(f), j = Math.min(i + 1, arr.length - 1);
  return lerp(arr[i], arr[j], f - i);
}
function trackX(edit, src) {
  const r = edit.reframe;
  if (r.mode !== 'auto' || !r.track?.length) return r.x;
  return trackAt(edit, src, 'x');
}
function trackY(edit, src) {
  const r = edit.reframe, tr = r.track;
  if (r.mode !== 'auto' || !tr?.length || tr[0].y == null) return r.y ?? 0.5;
  return trackAt(edit, src, 'y');
}

// Transitions between cuts. These are the standard ones in short-form editing tools; the outgoing
// shot's last frame is blended into the incoming shot, so there is never a black frame.
export const TRANSITIONS = {
  cut: { label: 'Cut', hint: 'Straight cut — no effect', d: 0 },
  crossfade: { label: 'Crossfade', hint: 'Soft dissolve between shots', d: 0.3 },
  zoom: { label: 'Zoom', hint: 'Punches through into the next shot', d: 0.28 },
  whip: { label: 'Whip pan', hint: 'Fast blurred slide to the next shot', d: 0.24 },
  flash: { label: 'Flash', hint: 'Quick white flash on the cut', d: 0.22 },
  glitch: { label: 'Glitch', hint: 'Short digital glitch', d: 0.2 },
  blur: { label: 'Blur', hint: 'Blurs out and back into focus', d: 0.3 },
};
export const transitionOf = (edit) => { const k = edit.transition === 'fade' ? 'crossfade' : edit.transition; return TRANSITIONS[k] ? k : 'cut'; };

function drawCrop(ctx, v, cx, cy, zoom, dx, dy, dw, dh, centre = false, fy = 0.5) {
  const W = v.videoWidth, H = v.videoHeight; if (!W) return;
  const a = dw / dh;
  const size = (z) => { let ch = H / z, cw = ch * a; if (cw > W / z) { cw = W / z; ch = cw / a; } return [cw, ch]; };
  let [cw, ch] = size(zoom);
  if (centre) {
    // a subject near the edge can't be centred at this zoom: crop a little tighter (at most 1.35×)
    const room = Math.min(cx, 1 - cx) * 2 * W, roomY = Math.min(cy, 1 - cy) * 2 * H;
    const need = Math.max(cw / Math.max(room, 1), ch / Math.max(roomY, 1) * 0.6, 1);
    if (need > 1.001) [cw, ch] = size(zoom * Math.min(need, 1.35));
  }
  // fy: where the subject lands vertically (0.5 = centred; the rant style puts the face in the top third)
  const sx = clamp(cx * W - cw / 2, 0, W - cw), sy = clamp(cy * H - ch * fy, 0, H - ch);
  ctx.drawImage(v, sx, sy, cw, ch, dx, dy, dw, dh);
  lastCrop = { sx: sx / W, sy: sy / H, sw: cw / W, sh: ch / H, dx, dy, dw, dh };
}
// where the last main crop landed (maps a point of the source picture onto the canvas)
let lastCrop = null;
const toCanvas = (x, y) => (lastCrop ? [lastCrop.dx + ((x - lastCrop.sx) / lastCrop.sw) * lastCrop.dw, lastCrop.dy + ((y - lastCrop.sy) / lastCrop.sh) * lastCrop.dh] : null);

// Colour looks for the motivation / finance formats (on top of the clip's own adjustments)
const LOOKS = {
  cinematic: 'brightness(86%) contrast(126%) saturate(138%) sepia(6%)', warm: 'contrast(108%) saturate(116%) sepia(5%)',
  vivid: 'contrast(112%) saturate(158%)', punchy: 'brightness(96%) contrast(130%) saturate(124%)',
  cool: 'brightness(102%) contrast(106%) saturate(104%) hue-rotate(-8deg)', film: 'brightness(104%) contrast(92%) saturate(84%) sepia(18%)',
  mono: 'grayscale(100%) contrast(122%)',
};
export const LOOK_LIST = [['', 'None'], ['vivid', 'Vivid'], ['punchy', 'Punchy'], ['warm', 'Warm'], ['cool', 'Cool'], ['cinematic', 'Cinematic'], ['film', 'Film'], ['mono', 'Black & white']];
// B-roll: a full-frame video over the clip (cover-fit), faded in and out
function drawBroll(ctx, v, cw, ch, a) {
  const s = Math.max(cw / v.videoWidth, ch / v.videoHeight), w = v.videoWidth * s, hh = v.videoHeight * s;
  ctx.globalAlpha = a; ctx.drawImage(v, (cw - w) / 2, (ch - hh) / 2, w, hh); ctx.globalAlpha = 1;
}
let dotPat = null;
function dots(ctx, scale) {
  if (!dotPat) { const c = document.createElement('canvas'); c.width = c.height = 10; const g = c.getContext('2d'); g.fillStyle = 'rgba(255,255,255,.09)'; g.beginPath(); g.arc(5, 5, 1.6, 0, Math.PI * 2); g.fill(); dotPat = c; }
  const p = ctx.createPattern(dotPat, 'repeat'); p.setTransform?.(new DOMMatrix().scale(scale * 1.4)); return p;
}
// glowing light bar above / below the inset card
function lightBar(ctx, x, y, w, scale) {
  ctx.save(); ctx.shadowColor = 'rgba(255,255,255,.95)'; ctx.shadowBlur = 28 * scale; ctx.fillStyle = '#FFFFFF';
  ctx.beginPath(); ctx.roundRect(x, y - 3 * scale, w, 6 * scale, 3 * scale); ctx.fill(); ctx.fill(); ctx.restore();
}
// Bloom + vignette: the soft cinematic glow of the finance edits
function postLook(ctx, look, cw, ch) {
  if (look !== 'cinematic' && look !== 'warm') return;
  const bk = blurBuf(cw, ch); bk.ctx.drawImage(ctx.canvas, 0, 0, bk.c.width, bk.c.height);
  ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.globalAlpha = look === 'cinematic' ? 0.2 : 0.1;
  ctx.drawImage(bk.c, 0, 0, cw, ch); ctx.restore();
  const g = ctx.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.35, cw / 2, ch / 2, Math.hypot(cw, ch) * 0.56);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${look === 'cinematic' ? 0.55 : 0.3})`);
  ctx.fillStyle = g; ctx.fillRect(0, 0, cw, ch);
}

export function drawFrame(ctx, v, edit, t, src, cw, ch, opts = {}) {
  const adj = edit.adjust;
  ctx.save();
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cw, ch);
  const base = adj.brightness !== 100 || adj.contrast !== 100 || adj.saturation !== 100 || adj.warmth ? `brightness(${adj.brightness}%) contrast(${adj.contrast}%) saturate(${adj.saturation}%)${adj.warmth ? ` sepia(${adj.warmth}%)` : ''}` : '';
  const grade = [base, LOOKS[edit.look] || ''].filter(Boolean).join(' ') || 'none';
  const scale = cw / 1080;
  ctx.filter = grade; // filters are costly per frame: only applied when the clip is graded
  const tr = opts.trans, e = tr ? ease(clamp(tr.p, 0, 1)) : 1;
  let z = zoomAt(edit, t);
  const x = trackX(edit, src), y = trackY(edit, src);
  // podcast: both people stacked for the opening only, then full screen on whoever talks
  const layout = edit.reframe.splitUntil != null && t >= edit.reframe.splitUntil ? 'single' : edit.reframe.layout;
  // keep the tracked person/subject centred (auto framing only)
  const centre = edit.reframe.mode === 'auto' && !!edit.reframe.track?.length;
  // incoming shot of a transition
  if (tr?.kind === 'zoom') z *= 1 + 0.16 * (1 - e);
  if (tr?.kind === 'whip') ctx.translate(cw * 0.55 * (1 - e), 0);
  // light camera shake on the loudest words (rant style): a few px, fading over ~5 frames
  const sh = edit.shakes?.find((s) => t >= s.t && t < s.t + s.dur);
  if (sh) { const a = (sh.px ?? 3) * scale * (1 - (t - sh.t) / sh.dur); ctx.translate(Math.sin(t * 157) * a, Math.cos(t * 131) * a); z *= 1.01; }
  const fy = edit.reframe.faceY ?? 0.5;
  // split-screen reference with the creator's own picture: streamer on top (wider), the picture below on black
  const ref = layout !== 'fit' && edit.overlays?.find((o) => o.type === 'ref' && o.key && t >= o.t0 && t < o.t1);
  const refImg = ref ? loadImg(ref.key) : null;
  if (opts.crop) { ctx.save(); ctx.beginPath(); ctx.rect(cw * opts.crop.l, ch * opts.crop.t, cw * (1 - opts.crop.l - opts.crop.r), ch * (1 - opts.crop.t - opts.crop.b)); ctx.clip(); }
  if (v.readyState >= 2 && !opts.blank && !edit.tracks?.video?.hide) {
    if (refImg?.complete && refImg.naturalWidth) {
      const top = Math.round(ch * 0.54);
      drawCrop(ctx, v, x, y, Math.max(1, z * 0.76), 0, 0, cw, top, centre, fy);
      const f0 = ctx.filter; ctx.filter = 'none';
      ctx.fillStyle = '#000'; ctx.fillRect(0, top, cw, ch - top);
      const iw = refImg.naturalWidth, ih = refImg.naturalHeight, k = Math.min((cw * 0.92) / iw, ((ch - top) * 0.9) / ih);
      ctx.drawImage(refImg, (cw - iw * k) / 2, top + (ch - top - ih * k) / 2, iw * k, ih * k);
      ctx.filter = f0;
    } else if (layout === 'split') {
      const sy = edit.reframe.splitY ?? y;
      drawCrop(ctx, v, edit.reframe.splitA ?? 0.27, sy, z * 1.05, 0, 0, cw, ch / 2);
      drawCrop(ctx, v, edit.reframe.splitB ?? 0.73, sy, z * 1.05, 0, ch / 2, cw, ch / 2);
      ctx.fillStyle = '#0A0A0B'; ctx.fillRect(0, ch / 2 - 2, cw, 4);
    } else if (layout === 'gaming') {
      // facecam: a steady crop sized from the face (webcam fills the panel, face a little below the middle)
      const camH = edit.reframe.camH ?? 0.38;
      drawCrop(ctx, v, edit.reframe.camX ?? 0.12, edit.reframe.camY ?? 0.15, edit.reframe.camZ ?? 3.2, 0, 0, cw, ch * camH, false, edit.reframe.camFy ?? 0.5);
      // gameplay: centre of the frame (keeps the corner webcam out), full panel below the seam
      drawCrop(ctx, v, edit.reframe.gameX ?? 0.5, 0.5, z, 0, ch * camH, cw, ch * (1 - camH));
    } else if (layout === 'band') {
      // square video band on black (story headline format)
      const bh = Math.min(cw, ch * 0.62), by = (edit.reframe.bandY ?? 0.5) * ch - bh / 2;
      ctx.save(); ctx.beginPath(); ctx.rect(0, by, cw, bh); ctx.clip();
      if (edit.reframe.noSubject) {
        // no face found: whole picture, fitted to the band over a blurred copy (nobody gets cropped out)
        backdrop(ctx, v, 0, by, cw, bh, edit.reframe.blur ?? 0.6, grade === 'none' ? '' : grade);
        ctx.fillStyle = `rgba(0,0,0,${edit.reframe.dim ?? 0.25})`; ctx.fillRect(0, by, cw, bh);
        const vh = cw * (v.videoHeight / v.videoWidth);
        drawCrop(ctx, v, 0.5, 0.5, 1, 0, by + (bh - vh) / 2, cw, vh);
      } else drawCrop(ctx, v, x, y, z, 0, by, cw, bh, centre);
      ctx.restore();
    } else if (layout === 'finance' && edit.reframe.cards?.some(([a, b]) => src >= a && src <= b)) {
      // wide shot: inset card on a dark dotted backdrop between two glowing light bars
      const f0 = ctx.filter; ctx.filter = 'none';
      ctx.fillStyle = '#060607'; ctx.fillRect(0, 0, cw, ch); ctx.fillStyle = dots(ctx, scale); ctx.fillRect(0, 0, cw, ch);
      ctx.filter = f0;
      const w = cw, hgt = edit.reframe.noSubject ? cw * (v.videoHeight / v.videoWidth) : ch * 0.66, top = (ch - hgt) / 2;
      ctx.save(); ctx.beginPath(); ctx.rect(0, top, w, hgt); ctx.clip();
      drawCrop(ctx, v, edit.reframe.noSubject ? 0.5 : x, 0.5, edit.reframe.noSubject ? 1 : Math.max(1, z * 0.92), 0, top, w, hgt);
      ctx.restore();
      ctx.filter = 'none'; lightBar(ctx, cw * 0.01, top, cw * 0.98, scale); lightBar(ctx, cw * 0.01, top + hgt, cw * 0.98, scale); ctx.filter = f0;
    } else if (layout === 'fit') {
      // blurred backdrop (strength and darkness adjustable in the editor)
      backdrop(ctx, v, 0, 0, cw, ch, edit.reframe.blur ?? 0.6, grade === 'none' ? '' : grade);
      ctx.fillStyle = `rgba(0,0,0,${edit.reframe.dim ?? 0.18})`; ctx.fillRect(0, 0, cw, ch);
      const vh = cw * (v.videoHeight / v.videoWidth);
      const cy0 = (edit.reframe.fitY ?? 0.5) * ch - vh / 2;
      ctx.save(); ctx.beginPath(); ctx.rect(0, cy0, cw, vh); ctx.clip();
      drawCrop(ctx, v, x, y, z, 0, cy0, cw, vh);
      ctx.restore();
    } else {
      drawCrop(ctx, v, x, y, z, 0, 0, cw, ch, centre, fy);
    }
  }
  if (opts.crop) ctx.restore();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (opts.broll?.v?.readyState >= 2 && !edit.tracks?.overlay?.hide) drawBroll(ctx, opts.broll.v, cw, ch, opts.broll.a);
  ctx.filter = 'none';
  if (edit.look) postLook(ctx, edit.look, cw, ch);
  if (tr?.kind === 'whip' || tr?.kind === 'blur') fastBlur(ctx, ctx.canvas, (1 - e) * (tr.kind === 'whip' ? 40 : 30), cw, ch, tr.kind === 'whip');
  // the picture alone (no captions/overlays) is kept for the next transition
  opts.capture?.(ctx.canvas);
  // colour flash on a key word (rant style): white overexposure, or a green / red / purple tint, 4-8 frames
  const fl = edit.flashes?.find((f) => t >= f.t && t < f.t + f.dur);
  if (fl) {
    const white = fl.color === 'white', h = fl.hold || 0, el = t - fl.t;
    // hold-then-fade flashes (split reaction) or the rant's fading pop
    const a = h ? (el < h ? 1 : Math.max(0, 1 - (el - h) / (fl.dur - h)) ** 2) : (1 - el / fl.dur) ** 1.5;
    ctx.save(); ctx.globalCompositeOperation = white && !fl.over ? 'screen' : 'source-over'; ctx.globalAlpha = (fl.peak ?? (white ? 0.72 : 0.36)) * a;
    ctx.fillStyle = FLASH_COLORS[fl.color] || FLASH_COLORS.white; ctx.fillRect(0, 0, cw, ch); ctx.restore();
  }
  // outgoing shot of a transition
  if (tr && tr.snap) drawOutgoing(ctx, tr, e, cw, ch);
  if (tr?.kind === 'flash') { ctx.fillStyle = `rgba(255,255,255,${0.85 * (1 - clamp(tr.p, 0, 1)) ** 2})`; ctx.fillRect(0, 0, cw, ch); }
  drawOverlays(ctx, edit, t, cw, ch);
  if (edit.captions.enabled && !edit.tracks?.captions?.hide && !opts.blank) drawCaptions(ctx, edit, src, cw, ch);
  if (edit.progress) drawProgress(ctx, t, timelineDur(edit), cw, ch);
  if (brandOn(edit)) drawBrand(ctx, cw, ch, edit);
  ctx.restore();
}

// Thin progress bar along the bottom edge: viewers see how close the end is and stay for it
function drawProgress(ctx, t, dur, cw, ch) {
  if (!(dur > 0)) return;
  const sc = cw / 1080, hgt = Math.max(4, 11 * sc), p = clamp(t / dur, 0, 1);
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.filter = 'none'; ctx.globalAlpha = 1; ctx.shadowColor = 'transparent';
  ctx.fillStyle = 'rgba(255,255,255,.22)'; ctx.fillRect(0, ch - hgt, cw, hgt);
  ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, ch - hgt, cw * p, hgt);
  ctx.restore();
}

// Cheap blur: shrink, then stretch back with smoothing. `amount` ≈ blur radius in % of the width;
// `motion` blurs horizontally only (whip pans). Draws at x offset `dx`.
let fbC = null, fbX = null;
function fastBlur(ctx, src, amount, cw, ch, motion = false, dx = 0) {
  if (amount < 0.5) { if (src !== ctx.canvas || dx) ctx.drawImage(src, dx, 0, cw, ch); return; }
  const k = clamp(1 / (1 + amount * 0.9), 0.02, 1);
  const w = Math.max(2, Math.round(cw * k)), h = motion ? Math.max(2, Math.round(ch * Math.max(k * 4, 0.25))) : Math.max(2, Math.round(ch * k));
  if (!fbC) { fbC = document.createElement('canvas'); fbX = fbC.getContext('2d'); }
  if (fbC.width !== w || fbC.height !== h) { fbC.width = w; fbC.height = h; }
  fbX.imageSmoothingEnabled = true; fbX.imageSmoothingQuality = 'medium';
  fbX.drawImage(src, 0, 0, w, h);
  ctx.save(); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(fbC, 0, 0, w, h, dx, 0, cw, ch); ctx.restore();
}

let glC = null, glX = null;
function drawOutgoing(ctx, tr, e, cw, ch) {
  const snap = tr.snap, out = 1 - e;
  ctx.save();
  if (tr.kind === 'crossfade') { ctx.globalAlpha = out; ctx.drawImage(snap, 0, 0, cw, ch); }
  else if (tr.kind === 'zoom') { const k = 1 + 0.35 * e; ctx.globalAlpha = out ** 1.4; ctx.drawImage(snap, (cw - cw * k) / 2, (ch - ch * k) / 2, cw * k, ch * k); }
  else if (tr.kind === 'whip') { ctx.globalAlpha = Math.min(1, out * 1.6); fastBlur(ctx, snap, e * 40, cw, ch, true, -cw * e); }
  else if (tr.kind === 'blur') { ctx.globalAlpha = out; fastBlur(ctx, snap, e * 30, cw, ch); }
  else if (tr.kind === 'glitch') {
    if (tr.p < 0.45) { ctx.globalAlpha = 1 - tr.p / 0.45; ctx.drawImage(snap, 0, 0, cw, ch); ctx.globalAlpha = 1; }
    const step = Math.floor(tr.p * 24); let r = (step + 1) * 9301;
    const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647);
    const amp = (1 - tr.p) * cw * 0.07;
    // one copy of the frame (at half size), then displaced slices and a faint chromatic split from it
    if (!glC) { glC = document.createElement('canvas'); glX = glC.getContext('2d'); }
    const gw = Math.round(cw / 2), gh = Math.round(ch / 2);
    if (glC.width !== gw || glC.height !== gh) { glC.width = gw; glC.height = gh; }
    glX.drawImage(ctx.canvas, 0, 0, gw, gh);
    for (let i = 0; i < 7; i++) {
      const y0 = rnd() * ch, h0 = ch * (0.02 + rnd() * 0.07), dx = (rnd() - 0.5) * 2 * amp;
      ctx.drawImage(glC, 0, y0 / 2, gw, h0 / 2, dx, y0, cw, h0);
    }
    ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.16 * (1 - tr.p);
    ctx.drawImage(glC, amp * 0.35, 0, cw, ch);
  }
  ctx.restore();
}

// Smooth background blur: the source is cropped to fill the area (never stretched), shrunk, blurred properly
// on a padded buffer (so the edges don't fade to black), then scaled back up with high-quality smoothing.
// amt 0..1 → none … very soft.
const bufs = [null, null];
function buf(i, w, h) {
  if (!bufs[i] || bufs[i].c.width !== w || bufs[i].c.height !== h) { const c = document.createElement('canvas'); c.width = w; c.height = h; bufs[i] = { c, ctx: c.getContext('2d') }; }
  return bufs[i];
}
function backdrop(ctx, v, dx, dy, dw, dh, amt, filter) {
  const vw = v.videoWidth || v.width, vh = v.videoHeight || v.height;
  if (!vw || !vh || dw < 1 || dh < 1) return;
  const s = Math.max(dw / vw, dh / vh), sw = dw / s, sh = dh / s, sx = (vw - sw) / 2, sy = (vh - sh) / 2;
  const f0 = ctx.filter, q0 = ctx.imageSmoothingQuality;
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  if (amt <= 0.01) { ctx.filter = filter || 'none'; ctx.drawImage(v, sx, sy, sw, sh, dx, dy, dw, dh); ctx.filter = f0; ctx.imageSmoothingQuality = q0; return; }
  const div = 2 + amt * 8, w = Math.max(24, Math.round(dw / div)), h = Math.max(24, Math.round(dh / div));
  const r = 1 + amt * 7, p = Math.ceil(r * 2.5), W = w + 2 * p, H = h + 2 * p;
  const a = buf(0, W, H), b = buf(1, W, H);
  // fill the padding with the picture's own edges (slightly wider source crop) so the blur has no dark rim
  const ex = (sw * p) / w, ey = (sh * p) / h;
  a.ctx.imageSmoothingQuality = 'high'; a.ctx.filter = 'none';
  a.ctx.drawImage(v, Math.max(0, sx - ex), Math.max(0, sy - ey), Math.min(vw, sw + 2 * ex), Math.min(vh, sh + 2 * ey), 0, 0, W, H);
  b.ctx.filter = 'none'; b.ctx.clearRect(0, 0, W, H); b.ctx.filter = `blur(${r.toFixed(1)}px)`; b.ctx.drawImage(a.c, 0, 0);
  b.ctx.filter = 'none';
  ctx.filter = filter || 'none'; ctx.drawImage(b.c, p, p, w, h, dx, dy, dw, dh);
  ctx.filter = f0; ctx.imageSmoothingQuality = q0;
}

let blurC = null;
function blurBuf(cw, ch) {
  const w = Math.max(32, Math.round(cw / 8)), h = Math.max(32, Math.round(ch / 8));
  if (!blurC || blurC.c.width !== w || blurC.c.height !== h) { const c = document.createElement('canvas'); c.width = w; c.height = h; blurC = { c, ctx: c.getContext('2d') }; }
  return blurC;
}

// Brand kit: the logo you set once is stamped on every clip in the position you chose.
export const BRAND_POS = { tl: [0, 0], tc: [0.5, 0], tr: [1, 0], ml: [0, 0.5], mr: [1, 0.5], bl: [0, 1], bc: [0.5, 1], br: [1, 1] };
// The logo goes only on clips from the videos you chose (Brand page or the import screen),
// and a single clip can still hide it in the editor.
export function brandOn(edit) {
  if (!edit || edit.brandOff) return false;
  const p = edit.pid && state.projects.find((x) => x.id === edit.pid);
  return !!p?.brandOn;
}
// Resolves once the brand logo is decoded (so the first exported frames already carry it).
export function brandReady(brand = state.settings?.brand) {
  if (!brand?.enabled || !brand.logoKey) return Promise.resolve();
  const img = loadImg(brand.logoKey);
  if (img.complete && img.naturalWidth) return Promise.resolve();
  return new Promise((r) => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); setTimeout(r, 4000); });
}
export function drawBrand(ctx, cw, ch, edit, brand = state.settings?.brand) {
  if (!brand?.enabled || !brand.logoKey) return;
  const img = loadImg(brand.logoKey);
  if (!img.complete || !img.naturalWidth) return;
  const [ax, ay] = BRAND_POS[brand.pos] || BRAND_POS.tr;
  const w = cw * (brand.size ?? 0.16), h = w * (img.naturalHeight / img.naturalWidth);
  // 9:16 safe margins: keep clear of the platform's top bar and right-hand buttons
  const vert = edit?.aspect === '9:16' || ch > cw;
  const mx = cw * (brand.margin ?? 0.045) + (vert && ax === 1 && ay > 0.3 ? cw * 0.12 : 0), my = ch * (brand.margin ?? 0.045) * (vert ? 0.6 : 1) + (vert && ay === 0 ? ch * 0.05 : 0) + (vert && ay === 1 ? ch * 0.14 : 0);
  const x = ax === 0 ? mx : ax === 1 ? cw - w - mx : (cw - w) / 2, y = ay === 0 ? my : ay === 1 ? ch - h - my : (ch - h) / 2;
  ctx.save(); ctx.globalAlpha = brand.opacity ?? 0.9; ctx.drawImage(img, x, y, w, h); ctx.restore();
}

// Ranking compilation: title with highlighted words + numbered list that fills in as each moment starts.
function drawRanking(ctx, o, t, cw, ch, edit) {
  const sc = cw / 1080, size = 66 * sc;
  // a logo placed along the top pushes the title down so they never overlap
  const b = state.settings?.brand, img = b?.enabled && b.logoKey && brandOn(edit) && BRAND_POS[b.pos]?.[1] === 0 ? loadImg(b.logoKey) : null;
  const drop = img?.naturalWidth ? cw * (b.size ?? 0.16) * (img.naturalHeight / img.naturalWidth) + ch * 0.035 : 0;
  ctx.save(); ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  ctx.font = `700 ${size}px ${fontStack('Montserrat')}`;
  ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 14 * sc; ctx.shadowOffsetY = 2 * sc;
  // title, wrapped to two lines, highlighted words in cyan
  const words = o.title.split(/\s+/), hi = new Set((o.hi || []).flatMap((x) => x.split(/\s+/)));
  const space = ctx.measureText(' ').width, maxW = cw * 0.86, lines = [[]]; let lw = 0;
  for (const w of words) { const ww = ctx.measureText(w).width; if (lw + ww > maxW && lines.at(-1).length) { lines.push([]); lw = 0; } lines.at(-1).push([w, ww]); lw += ww + space; }
  lines.forEach((ln, i) => {
    const tw = ln.reduce((a, [, ww]) => a + ww, 0) + space * (ln.length - 1); let x = (cw - tw) / 2; const y = (ch * 0.105 + drop) + i * size * 1.12;
    for (const [w, ww] of ln) { ctx.fillStyle = hi.has(w) ? '#2EE6D6' : '#FFFFFF'; ctx.fillText(w, x, y); x += ww + space; }
  });
  const n = o.marks.length, top = (ch * 0.105 + drop) + lines.length * size * 1.12, row = 54 * sc;
  const numCol = ['#F7C948', '#C9CED6', '#C08A4A'];
  for (let r = 1; r <= n; r++) {
    const y = top + (r - 0.5) * row, m = o.marks.find((k) => k.rank === r), x = cw * 0.065;
    ctx.font = `800 ${50 * sc}px ${fontStack('Montserrat')}`; ctx.fillStyle = numCol[r - 1] || '#FFFFFF';
    ctx.fillText(`${r}.`, x, y);
    if (m && t >= m.at) {
      const a = clamp((t - m.at) / 0.25, 0, 1); ctx.globalAlpha = a;
      ctx.font = `600 ${40 * sc}px ${fontStack('Montserrat')}`; ctx.fillStyle = t < m.at + 2.5 ? '#FFE500' : '#FFFFFF';
      ctx.fillText(m.label, x + 62 * sc + (1 - a) * 18 * sc, y + 2 * sc); ctx.globalAlpha = 1;
    }
  }
  ctx.restore();
}

function drawOverlays(ctx, edit, t, cw, ch) {
  const hideText = edit.tracks?.text?.hide, hideOv = edit.tracks?.overlay?.hide;
  for (const o of edit.overlays) {
    if ((hideText && (o.type === 'text' || o.type === 'hook')) || (hideOv && o.type === 'image')) continue;
    if (o.type === 'broll' || o.type === 'ref') continue; // drawn with the picture (b-roll over it, a split-screen reference beside it)
    if (o.type === 'ranking') { if (t >= o.t0 && t <= o.t1 + 0.1) drawRanking(ctx, o, t, cw, ch, edit); continue; }
    if (o.type === 'headline') { drawHeadline(ctx, o, cw, ch); continue; }
    if (o.type === 'hook') { if (t >= o.t0 && t <= o.t1) drawHook(ctx, o, t, cw, ch); continue; }
    if (o.type === 'ring') { if (t >= o.t0 && t <= o.t1) drawRing(ctx, edit, o, t, cw, ch); continue; }
    if (t < o.t0 || t > o.t1) continue;
    const a = clamp(Math.min(t - o.t0, o.t1 - t) / 0.2, 0, 1);
    ctx.globalAlpha = a;
    if (o.type === 'image') {
      const img = loadImg(o.key);
      if (img.complete && img.naturalWidth) { const w = o.w * cw, hh = w * (img.naturalHeight / img.naturalWidth); ctx.drawImage(img, o.x * cw - w / 2, o.y * ch - hh / 2, w, hh); }
    } else {
      // text clips: font, size, colour and a thick outline (no box behind the words)
      ctx.font = `${o.weight || 800} ${Math.round(cw * (o.size || 0.06))}px ${o.font ? fontStack(o.font) : 'Inter, system-ui'}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const ol = o.outline ?? 9;
      if (ol > 0) { ctx.lineWidth = (ol / 1080) * cw * 2; ctx.strokeStyle = o.outlineColor || '#000'; ctx.lineJoin = 'round'; ctx.miterLimit = 2; ctx.strokeText(o.text, o.x * cw, o.y * ch); }
      ctx.fillStyle = o.color || '#fff'; ctx.fillText(o.text, o.x * cw, o.y * ch);
    }
    ctx.globalAlpha = 1;
  }
}

// Persistent headline above the video band: white heavy uppercase, wraps to two lines
function drawHeadline(ctx, o, cw, ch) {
  if (!o.text) return;
  // matches the reference: one bold line just above the video band, as large as fits (wraps only if it must)
  const scale = cw / 1080, maxW = cw * 0.86;
  let size = 60 * scale;
  ctx.save(); ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  const setF = () => (ctx.font = `800 ${size}px ${fontStack('Montserrat')}`);
  setF();
  while (ctx.measureText(o.text).width > maxW && size > 44 * scale) { size -= 1 * scale; setF(); }
  const words = o.text.split(' '), lines = [''];
  for (const w of words) { const t = lines[lines.length - 1] ? lines[lines.length - 1] + ' ' + w : w; if (ctx.measureText(t).width > maxW && lines[lines.length - 1]) lines.push(w); else lines[lines.length - 1] = t; }
  const lh = size * 1.18, bandTop = ch * 0.5 - Math.min(cw, ch * 0.62) / 2, y0 = bandTop - ch * 0.016 - (lines.length - 1) * lh;
  ctx.fillStyle = '#FFFFFF'; ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 6 * scale;
  lines.forEach((ln, i) => ctx.fillText(ln, cw / 2, y0 + i * lh));
  ctx.restore();
}
// Text hook (hook testing): a white card with the question that makes people stay, popped in over the first seconds
// The hook card is drawn once into its own canvas (text wrap + soft shadow are the costly parts),
// then each frame only places that image with its pop-in scale and fade.
const hookCache = new Map();
// Outline of the stacked line boxes, centred on x = 0: outer corners rounded, and where a narrower line
// meets a wider one the narrower box flares into it with a concave curve (one continuous white shape).
function linesPath(g, ws, top, lh, r) {
  const n = ws.length, P = [];
  P.push([-ws[0] / 2, top], [ws[0] / 2, top]);
  for (let i = 0; i < n; i++) {
    const b = top + (i + 1) * lh, R = ws[i] / 2;
    P.push([R, b]);
    if (i + 1 < n && Math.abs(ws[i + 1] / 2 - R) > 0.5) P.push([ws[i + 1] / 2, b]);
  }
  P.push([-ws[n - 1] / 2, top + n * lh]);
  for (let i = n - 1; i > 0; i--) {
    const b = top + i * lh, L = -ws[i] / 2, L2 = -ws[i - 1] / 2;
    if (Math.abs(L2 - L) > 0.5) { P.push([L, b], [L2, b]); }
  }
  const Q = P.filter((p, i) => { const q = P[(i + P.length - 1) % P.length]; return Math.abs(p[0] - q[0]) > 0.01 || Math.abs(p[1] - q[1]) > 0.01; });
  const m = Q.length, d = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1]);
  const last = Q[m - 1], first = Q[0];
  g.beginPath(); g.moveTo((last[0] + first[0]) / 2, (last[1] + first[1]) / 2);
  for (let i = 0; i < m; i++) {
    const p = Q[i], prev = Q[(i + m - 1) % m], next = Q[(i + 1) % m];
    g.arcTo(p[0], p[1], next[0], next[1], Math.min(r, d(prev, p) / 2, d(p, next) / 2));
  }
  g.closePath();
}
// Gaming hook (measured from the reference at 1080 wide): one white box with a 2 px black border and 19 px corners,
// Montserrat ExtraBold 59 px uppercase, tight letters, 62 px line pitch, 28 px side and 33 px top/bottom padding (to the caps)
// box specs measured from the references: gaming (bordered, on the seam) and podcast (plain white, opening split)
const CARDS = {
  seam: { wt: 800, size: 59, ls: -0.04, pitch: 62, cap: 41, padX: 28, padY: 33, bd: 2, r: 19, maxW: 600 },
  pod: { wt: 900, size: 68, ls: -0.022, pitch: 69, cap: 49, padX: 16, padY: 32, bd: 0, r: 8, maxW: 830 },
};
function seamCard(text, cw, kind = 'seam') {
  const C = CARDS[kind], sc = cw / 1080, size = C.size * sc, ls = C.ls * size, pitch = C.pitch * sc, cap = C.cap * sc, padX = C.padX * sc, padY = C.padY * sc, bd = C.bd * sc, m = 4 * sc;
  const font = `${C.wt} ${size}px ${fontStack('Montserrat')}`;
  const g0 = document.createElement('canvas').getContext('2d'); g0.font = font; g0.letterSpacing = `${ls}px`;
  const ink = (l) => { const k = g0.measureText(l); return k.actualBoundingBoxLeft + k.actualBoundingBoxRight; };
  const maxW = C.maxW * sc, lines = [''];
  for (const w of text.split(' ')) { const x = lines[lines.length - 1] ? lines[lines.length - 1] + ' ' + w : w; if (ink(x) > maxW && lines[lines.length - 1]) lines.push(w); else lines[lines.length - 1] = x; }
  const bw = Math.max(...lines.map(ink)) + padX * 2, bh = padY * 2 + cap + pitch * (lines.length - 1);
  const c = document.createElement('canvas'); c.width = Math.ceil(bw + m * 2); c.height = Math.ceil(bh + m * 2);
  const g = c.getContext('2d'); g.translate(c.width / 2, c.height / 2);
  if (bd) { g.beginPath(); g.roundRect(-bw / 2 - bd, -bh / 2 - bd, bw + bd * 2, bh + bd * 2, C.r * sc + bd); g.fillStyle = '#000000'; g.fill(); }
  g.beginPath(); g.roundRect(-bw / 2, -bh / 2, bw, bh, C.r * sc); g.fillStyle = '#FFFFFF'; g.fill();
  g.fillStyle = '#000000'; g.font = font; g.letterSpacing = `${ls}px`; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  lines.forEach((l, i) => { const k = g.measureText(l), off = (k.actualBoundingBoxLeft - k.actualBoundingBoxRight) / 2; g.fillText(l, off, -bh / 2 + padY + cap + pitch * i); });
  c.bh = bh;
  return c;
}
function hookCard(text, cw, seam) {
  const key = `${cw}|${seam || 0}|${text}`;
  let c = hookCache.get(key); if (c) return c;
  if (seam) { c = seamCard(text.toUpperCase(), cw, seam === 'pod' ? 'pod' : 'seam'); if (hookCache.size > 40) hookCache.clear(); hookCache.set(key, c); return c; }
  // measured from the reference: Montserrat Black, box 1.12 em per line, 0.33 em side padding,
  // 0.2 em corners, text sitting low (baseline 0.94 em down), lines flush with concave joins, no shadow
  const sc = cw / 1080, size = (seam ? 60 : 84) * sc, padX = size * 0.33, maxW = cw * (seam ? 0.82 : 0.9), m = 8 * sc;
  const font = `900 ${size}px ${fontStack('Montserrat')}`;
  const g0 = document.createElement('canvas').getContext('2d');
  g0.font = font;
  const lines = [''];
  for (const w of text.split(' ')) { const x = lines[lines.length - 1] ? lines[lines.length - 1] + ' ' + w : w; if (g0.measureText(x).width > maxW - padX * 2 && lines[lines.length - 1]) lines.push(w); else lines[lines.length - 1] = x; }
  const lh = size * 1.12, ws = lines.map((l) => Math.round(g0.measureText(l).width + padX * 2)), bw = Math.max(...ws), bh = lines.length * lh;
  c = document.createElement('canvas'); c.width = Math.ceil(bw + m * 2); c.height = Math.ceil(bh + m * 2);
  const g = c.getContext('2d');
  g.translate(c.width / 2, c.height / 2);
  g.fillStyle = '#FFFFFF'; linesPath(g, ws, -bh / 2, lh, size * 0.2); g.fill();
  g.fillStyle = '#000000'; g.font = font; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  lines.forEach((l, i) => g.fillText(l, 0, -bh / 2 + lh * i + size * 0.94));
  c.bh = bh;
  if (hookCache.size > 40) hookCache.clear();
  hookCache.set(key, c);
  return c;
}
function drawHook(ctx, o, t, cw, ch) {
  if (!o.text) return;
  const pod = o.kind === 'pod', seam = o.kind === 'seam' || pod, card = hookCard(o.text, cw, pod ? 'pod' : seam);
  // on screen from the very first frame (the frame people decide on), with a small pop
  // (podcast: static, gone on the cut out of the opening split, as in the reference)
  const pin = pod ? 1 : clamp((t - o.t0) / 0.22, 0, 1), out = pod ? 1 : clamp((o.t1 - t) / 0.2, 0, 1), k = 0.82 + 0.18 * backOut(pin);
  // seam: centred on the line between facecam and gameplay (gaming format)
  const cx = cw / 2, cy = seam ? ch * (o.y ?? 0.38) : ch * (o.kind === 'title' ? 0.13 : 0.2) + card.bh / 2;
  ctx.save(); ctx.globalAlpha = out; ctx.translate(cx, cy); ctx.scale(k, k); if (o.kind !== 'title' && !seam) ctx.rotate(-0.02);
  ctx.drawImage(card, -card.width / 2, -card.height / 2);
  ctx.restore();
}
// Yellow ring around the speaker's face (story headline format)
function drawRing(ctx, edit, o, t, cw, ch) {
  const src = tlToSrc(edit, t).src;
  const p = toCanvas(trackX(edit, src), trackY(edit, src) - 0.02); if (!p) return;
  const scale = cw / 1080, a = clamp(Math.min(t - o.t0, o.t1 - t) / 0.12, 0, 1), k = 0.85 + 0.15 * ease(clamp((t - o.t0) / 0.18, 0, 1));
  // reference: a clean yellow ring framing the face (about half the frame wide) with a soft glow
  const r = cw * 0.26 * k;
  ctx.save(); ctx.globalAlpha = a; ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
  ctx.lineWidth = 11 * scale; ctx.strokeStyle = '#FFE600'; ctx.shadowColor = 'rgba(255,230,0,.75)'; ctx.shadowBlur = 18 * scale; ctx.stroke();
  ctx.restore();
}
// Finance captions: money in green, other key words in rotating accent colours
const MONEY = /^(\$[\d.,]+[kmb]?|[\d.,]+\$|[\d.,]+(k|m|b)|\d[\d,]*(\.\d+)?%?|money|cash|dollars?|million(aire)?s?|billion(aire)?s?|thousands?|profit|rich|wealth|paid|salary|income|revenue|price|cost|free|invest(ing|ment)?|business)$/i;
const KEYWORD = /^(never|always|everything|nothing|success|successful|dream|dreams|work|hard|win|winning|lose|fail(ure)?|discipline|focus|mindset|goal|goals|life|future|america|farmers?|family|believe|respect|freedom|truth|secret|why|out|best|worst|only|first|greatest|power|grind|change|risk|happy|love|hate|time|people|world)$/i;
const ACCENTS = ['#FFE14D', '#3DE0FF', '#C27BFF', '#3CFF6B'];
const bareW = (w) => w.replace(/[^\p{L}\p{N}$.,%']/gu, '').replace(/[.,]+$/, '');
// Finance value captions: amounts, percentages and money words stand out in green
const MONEY_V = /^(R\s?\d[\d.,]*[kmb]?|\$[\d.,]+[kmb]?|[\d.,]+(k|m|b|%)|\d[\d,]*(\.\d+)?|percent|money|cash|dollars?|rand|thousand|million|billion|debt|interest|tax(es)?|savings?|save|invest(ing|ment|ments)?|funds?|etfs?|stocks?|shares?|loans?|budget|income|salary|profit|wealth|rich|broke|credit|mortgage|retirement|pension|dividends?|returns?|compound(ing)?|expenses?|fees?)$/i;
const kwColor = (w, i) => (MONEY.test(bareW(w.w)) ? '#3CFF6B' : w.em || KEYWORD.test(bareW(w.w)) ? ACCENTS[i % ACCENTS.length] : null);

const backOut = (x) => { const c = 2.2; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };

export function drawCaptions(ctx, edit, src, cw, ch) {
  const cap = edit.captions, s = cap.style, scale = cw / 1080;
  const item = cap.items.find((i) => src >= i.s0 - 0.02 && src <= i.s1 + 0.15);
  if (!item) return;
  let words = item.words;
  if (s.mode === 'word') words = words.filter((w) => src >= w.s0 - 0.02).slice(-1);
  else if (s.anim === 'type') words = words.filter((w) => src >= w.s0 - 0.02);
  if (!words.length) return;
  const size = s.size * scale * (words.some((w) => w.big) ? 1.3 : 1), age = src - (s.mode === 'word' ? words[0].s0 : item.s0);
  // one colour per speaker: replaces the base text colour (or the box colour for dark-text styles)
  const spk = cap.speakers?.enabled && item.speaker != null ? (cap.speakers.colors?.[item.speaker] || SPEAKER_COLORS[item.speaker % SPEAKER_COLORS.length]) : null;
  const darkText = /^#(0|1|2)/.test(s.color);
  const sColor = spk && !darkText && !s.gradient ? spk : s.color, sBg = spk && (darkText || s.bg === 'sticker') ? spk : s.bgColor;
  const sHi = spk && s.highlight.toUpperCase() === spk.toUpperCase() ? '#FFFFFF' : s.highlight;
  let k = 1, dy = 0, dx = 0, alpha = 1;
  if (s.anim === 'pop') { const pt = s.popT || 0.12, p0 = s.popFrom ?? 0.82; k = age < pt ? p0 + (1 - p0) * ease(age / pt) : 1; }
  // spring: in at popFrom, overshoot to 108% at 0.1 s, settle by 0.17 s (measured from the gaming reference)
  if (s.anim === 'spring') { const p0 = s.popFrom ?? 0.83, pk = s.springPeak ?? 1.08, [t1, t2] = s.springT || [0.1, 0.17]; k = age < t1 ? p0 + (pk - p0) * ease(clamp(age / t1, 0, 1)) : age < t2 ? pk - (pk - 1) * ease((age - t1) / (t2 - t1)) : 1; alpha = clamp(age / 0.05, 0, 1); }
  if (s.anim === 'bounce') k = age < 0.28 ? 0.55 + 0.45 * backOut(clamp(age / 0.28, 0, 1)) : 1;
  if (s.anim === 'zoom') k = age < 0.16 ? 1.45 - 0.45 * ease(age / 0.16) : 1;
  if (s.anim === 'slide' || s.anim === 'type') dy = age < 0.18 ? (1 - ease(age / 0.18)) * 24 * scale : 0;
  if (s.anim === 'fade' || s.anim === 'zoom') alpha = clamp(age / 0.15, 0, 1);
  let blurPx = 0;
  if (s.anim === 'blur' && age < 0.22) { const e = ease(clamp(age / 0.22, 0, 1)); blurPx = (1 - e) * 14 * scale; alpha = 0.25 + 0.75 * e; }
  if (s.anim === 'shake' && age < 0.3) { const a = (1 - age / 0.3) * 7 * scale; dx = Math.sin(age * 120) * a; dy = Math.cos(age * 97) * a * 0.6; }
  ctx.save();
  // keep captions inside platform-safe area (avoid bottom UI + right action rail on 9:16)
  // (styles placed to match a reference exactly, e.g. gaming, opt out with free: true)
  const safeY = s.free ? cap.pos : edit.aspect === '9:16' ? clamp(cap.pos, 0.18, 0.78) : clamp(cap.pos, 0.1, 0.88);
  ctx.translate(cw / 2 + (s.offX || 0) * cw + dx, safeY * ch + dy); ctx.scale(k, k); ctx.globalAlpha = alpha;
  if (blurPx > 0.3) ctx.filter = `blur(${blurPx.toFixed(1)}px)`;
  const ii = cap.items.indexOf(item);
  if (s.tilt) ctx.rotate((s.tilt * Math.PI) / 180);
  ctx.font = `${s.italic ? 'italic ' : ''}${s.weight} ${size}px ${fontStack(s.font)}`;
  ctx.letterSpacing = s.ls ? `${s.ls * size}px` : '0px';
  ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const tx = (w) => (s.upper ? w.w.toUpperCase() : w.w);
  const space = ctx.measureText(' ').width, maxW = cw * (edit.aspect === '9:16' ? 0.8 : 0.84);
  const lines = [[]]; let lw = 0;
  for (const w of words) { const raw = ctx.measureText(tx(w)).width, ww = s.activeScale && s.mode !== 'line' && src >= w.s0 && src <= w.s1 + 0.05 ? raw * s.activeScale : raw; if (lw + ww > maxW && lines[lines.length - 1].length) { lines.push([]); lw = 0; } lines[lines.length - 1].push({ ...w, ww, raw }); lw += ww + space; }
  const lh = size * 1.22, total = lines.length * lh;
  // name tag above the line ("Silky:") for styles with labels, when the speaker is known
  if ((s.nameTag || s.label === true) && item.speaker != null && cap.speakers?.names?.[item.speaker]) {
    const nm = cap.speakers.names[item.speaker] + ':';
    ctx.save(); ctx.font = `800 ${size * 0.95}px ${fontStack(s.font)}`;
    if (s.outline) { ctx.lineWidth = s.outline * scale; ctx.strokeStyle = s.stroke || '#000'; ctx.strokeText(nm, -ctx.measureText(nm).width / 2, -total / 2 - lh * 0.55); }
    ctx.fillStyle = s.labelColor || '#FFE500'; ctx.fillText(nm, -ctx.measureText(nm).width / 2, -total / 2 - lh * 0.55); ctx.restore();
  }
  const widths = lines.map((ln) => ln.reduce((a, w) => a + w.ww, 0) + space * (ln.length - 1));
  const px = size * 0.38;
  // block backgrounds
  if (s.bg === 'bar' || s.bg === 'sticker') {
    const bw = Math.max(...widths) + px * 2.4, bh = total + size * 0.36;
    ctx.fillStyle = sBg || (s.bg === 'sticker' ? '#FFFFFF' : 'rgba(10,10,11,.82)');
    if (s.bg === 'sticker') { ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 18 * scale; ctx.shadowOffsetY = 6 * scale; }
    ctx.beginPath(); ctx.roundRect(-bw / 2, -bh / 2, bw, bh, s.bg === 'sticker' ? size * 0.22 : size * 0.14); ctx.fill();
    ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  }
  lines.forEach((ln, li) => {
    const width = widths[li];
    let x = -width / 2; const y = -total / 2 + lh * (li + 0.5);
    if (s.bg === 'box' || s.bg === 'pill' || s.bg === 'shade') {
      ctx.fillStyle = sBg || (s.bg === 'box' ? 'rgba(255,255,255,.94)' : s.bg === 'shade' ? 'rgba(0,0,0,.62)' : 'rgba(10,10,11,.72)');
      // sized to the letters themselves (tall fonts like Anton sit high on the line), equal padding all round
      const m = ctx.measureText(ln.map(tx).join(' ')), asc = m.actualBoundingBoxAscent || size * 0.38, desc = m.actualBoundingBoxDescent || size * 0.38;
      const padY = size * (s.bg === 'shade' ? 0.12 : 0.17), padX = s.bg === 'shade' ? px * 0.6 : size * 0.3;
      const bh = asc + desc + padY * 2, r = s.bg === 'pill' ? bh / 2 : size * 0.14;
      ctx.beginPath(); ctx.roundRect(x - padX, y - asc - padY, width + padX * 2, bh, r); ctx.fill();
    }
    for (const w of ln) {
      const active = src >= w.s0 && src <= w.s1 + 0.05, spoken = src >= w.s0;
      const hot = s.mode !== 'line' && active && s.hotColor !== false;
      let col = (w.em || hot) ? (w.hc && !hot ? w.hc : sHi) : sColor;
      const wi = ii * 3 + item.words.indexOf(item.words.find((x) => x.s0 === w.s0) || w);
      if (s.keywords && !item.tag) col = kwColor(w, wi) || sColor;
      if (s.money && !item.tag && !hot && MONEY_V.test(bareW(w.w))) col = '#3CFF6B';
      if (s.emChunk && !item.tag && !spk) col = item.words.some((x) => x.em) ? sHi : sColor; // podcast: the whole line in gold
      if (s.rotate && !item.tag && !spk) col = s.rotate[Math.abs(wi) % s.rotate.length];
      // the opening line in the highlight colour (split reaction)
      if (s.introT && !spk && item.s0 - (edit.segments?.find((g) => !g.teaser)?.src0 ?? item.s0) < s.introT) col = sHi;
      if (s.anim === 'karaoke') col = spoken ? (spk || s.highlight) : (s.dim || 'rgba(255,255,255,.45)');
      const t = tx(w), cx = x + w.ww / 2, x0 = x;
      x += (w.ww - w.raw) / 2;
      ctx.save();
      if (hot && s.activeScale) { ctx.translate(cx, y); ctx.scale(s.activeScale, s.activeScale); ctx.translate(-cx, -y); }
      if (hot && s.wordBox) {
        ctx.fillStyle = s.wordBox; ctx.beginPath(); ctx.roundRect(x - size * 0.16, y - lh * 0.46, w.raw + size * 0.32, lh * 0.92, size * 0.16); ctx.fill();
      }
      if (s.hard) { ctx.fillStyle = s.hardColor || '#000'; if (s.outline) { ctx.lineWidth = s.outline * scale; ctx.strokeStyle = s.hardColor || '#000'; ctx.strokeText(t, x + s.hard * scale, y + s.hard * scale); } ctx.fillText(t, x + s.hard * scale, y + s.hard * scale); }
      if (s.shadow) { ctx.shadowColor = s.shadowCol || 'rgba(0,0,0,.65)'; ctx.shadowBlur = s.shadow * scale; ctx.shadowOffsetY = (s.shadowY ?? 2) * scale; }
      // a denser halo: the shadow drawn more than once (gaming captions)
      for (let p = 1; p < (s.shadowPasses || 1); p++) { ctx.fillStyle = col; ctx.fillText(t, x, y); }
      if (s.glow) { ctx.shadowColor = s.glow; ctx.shadowBlur = 26 * scale; ctx.shadowOffsetY = 0; }
      if (s.outline) { ctx.lineWidth = s.outline * scale; ctx.strokeStyle = s.hollow ? (hot || w.em ? sHi : s.stroke || '#fff') : (s.stroke || '#000'); ctx.strokeText(t, x, y); if (!s.hollow) { ctx.shadowBlur = 0; ctx.shadowOffsetY = 0; } }
      if (!s.hollow || hot || w.em) {
        if (s.gradient && !hot && !spk) { const g = ctx.createLinearGradient(0, y - size / 2, 0, y + size / 2); g.addColorStop(0, s.gradient[0]); g.addColorStop(1, s.gradient[1]); ctx.fillStyle = g; }
        else ctx.fillStyle = col;
        ctx.fillText(t, x, y);
        if (s.glow) ctx.fillText(t, x, y);
      }
      ctx.restore();
      x = x0 + w.ww + space;
    }
  });
  ctx.restore();
}

// Draws a caption style sample (used by the style pickers). t loops 0..2.4s.
const SAMPLE = [['This', 0, 0.42], ['is', 0.42, 0.7], ['actually', 0.7, 1.25], ['insane', 1.25, 2.0]];
export function drawCaptionPreview(canvas, style, t = 0.95) {
  const ctx = canvas.getContext('2d'), cw = canvas.width, ch = canvas.height;
  const g = ctx.createLinearGradient(0, 0, cw, ch); g.addColorStop(0, '#1d1830'); g.addColorStop(1, '#0c0c10');
  ctx.fillStyle = g; ctx.fillRect(0, 0, cw, ch);
  const per = style.mode === 'word' ? 1 : 4;
  const words = SAMPLE.map(([w, s0, s1]) => ({ w, s0, s1, em: false }));
  const items = [];
  for (let i = 0; i < words.length; i += per) { const gw = words.slice(i, i + per); items.push({ s0: gw[0].s0, s1: per === 1 ? gw[0].s1 - 0.16 : gw.at(-1).s1 + 0.4, words: gw }); }
  const edit = { aspect: '16:9', captions: { style: { ...style, size: style.size * 1.15 }, pos: 0.5, items } };
  drawCaptions(ctx, edit, t, cw, ch);
}

/* ------------------------------ Player ------------------------------ */
export class Player {
  constructor({ url, D, canvas, getEdit, onTime, exportMode = false }) {
    this.D = D; this.canvas = canvas;
    // opaque canvas for the live preview: cheaper to composite (export keeps the default so its stream is unchanged)
    this.ctx = exportMode ? canvas.getContext('2d') : canvas.getContext('2d', { alpha: false }); this.getEdit = getEdit; this.onTime = onTime;
    this.t = 0; this.playing = false; this.exportMode = exportMode;
    // Two decoders: while one plays, the other is already parked on the next section,
    // so jump cuts switch instantly instead of waiting for a seek.
    this.url = url;
    const mk = () => { const v = document.createElement('video'); v.src = url; v.preload = 'auto'; v.playsInline = true; v.addEventListener('seeked', () => { if (v !== this.v) return; if (this.pendingSeek != null) { const t = this.pendingSeek; this.pendingSeek = null; return this.seek(t); } if (!this.playing) this.draw(); });
      // counts presented frames, so the preview only redraws when the picture actually changed
      if ('requestVideoFrameCallback' in v) { v._fr = 0; const f = () => { v._fr++; v.requestVideoFrameCallback(f); }; v.requestVideoFrameCallback(f); }
      return v; };
    this.vids = [mk(), mk()]; this.ai = 0; this.nextFor = null; this.vids[1].muted = true;
    this.m = new Audio(); this.m.preload = 'auto';
    this.ready = Promise.all(this.vids.map((v) => new Promise((r) => v.readyState >= 2 ? r() : v.addEventListener('loadeddata', r, { once: true }))));
    this.ctx.imageSmoothingEnabled = true; this.ctx.imageSmoothingQuality = 'high';
    this.lastFrameAt = -1;
    this.sfxBuf = new Map(); this.sfxPlaying = [];
    this.brolls = new Map(); // overlay id → its own video element
    this.loop = this.loop.bind(this);
  }
  get v() { return this.vids[this.ai]; }
  // ---- B-roll ----
  brollAt(t) { return (this.getEdit().overlays || []).find((o) => o.type === 'broll' && t >= o.t0 && t < o.t1); }
  brollEl(o) {
    let v = this.brolls.get(o.id);
    if (!v) {
      v = document.createElement('video'); v.preload = 'auto'; v.playsInline = true; v.muted = true; v.loop = true;
      v.ready = blobURL(o.key).then((u) => u && new Promise((r) => { v.addEventListener('loadeddata', r, { once: true }); v.addEventListener('error', r, { once: true }); v.src = u; }));
      // paused preview: show the b-roll as soon as its frame is ready
      const redraw = () => { if (!this.playing && v.readyState >= 2) this.draw(); };
      v.addEventListener('loadeddata', () => { this.syncBroll(true); redraw(); }); v.addEventListener('seeked', redraw);
      this.brolls.set(o.id, v); this.brollAudio(v);
    }
    return v;
  }
  // dialogue level: track mute, the clip's own volume, and silence over a blank gap
  dialogueGain() {
    const e = this.getEdit(), seg = (this.cur && e.segments.includes(this.cur.seg)) ? this.cur.seg : tlToSrc(e, this.t).seg;
    if (e.tracks?.video?.mute || seg?.gap) return 0;
    return e.audio.dialogue * (seg?.vol ?? 1);
  }
  // swap the decoders to another file with the same timing (preview proxy ⇄ original)
  async setSource(url) {
    if (url === this.url) return;
    this.url = url; const was = this.playing; if (was) this.pause();
    await Promise.all(this.vids.map((v) => new Promise((r) => { v.addEventListener('loadeddata', r, { once: true }); v.addEventListener('error', r, { once: true }); v.src = url; })));
    this.nextFor = null; this.cur = null; this.seek(this.t); if (was) this.play();
  }
  brollAudio(v) { if (this.ac && !v._src) { v._src = this.ac.createMediaElementSource(v); v._src.connect(this.brGain); } }
  syncBroll(force) {
    const o = this.brollAt(this.t);
    for (const [id, v] of this.brolls) if (!o || id !== o.id) v.pause();
    if (this.ac) { const g = this.dialogueGain() * (o?.sound ? o.duck ?? 0.25 : 1); if (g !== this.dTarget) { this.dTarget = g; this.dGain.gain.setTargetAtTime(g, this.ac.currentTime, 0.02); } }
    if (!o) return;
    const v = this.brollEl(o); v.muted = !o.sound;
    if (this.brGain) this.brGain.gain.value = o.volume ?? 1;
    const d = v.duration || 0, want = d ? ((o.in || 0) + this.t - o.t0) % d : 0;
    if (v.readyState >= 1 && (force || Math.abs(v.currentTime - want) > 0.3)) v.currentTime = want;
    if (this.playing) v.play().catch(() => {}); else v.pause();
  }
  async loadBrolls() { await Promise.all((this.getEdit().overlays || []).filter((o) => o.type === 'broll').map((o) => this.brollEl(o).ready)); }
  get vb() { return this.vids[1 - this.ai]; }
  // Parks the standby decoder on the start of the next section.
  // Parks the spare decoder a moment before the next shot; it starts playing (muted) just before the
  // cut so the switch is seamless — no stall while a paused video starts up.
  prepNext() {
    const edit = this.getEdit(), m = this.cur; if (!m?.seg) return;
    const nx = edit.segments[m.index + 1];
    if (!nx || nx.freeze) { this.nextFor = null; return; }
    const park = Math.max(0, nx.src0 - PREROLL * (nx.speed || 1)), vb = this.vb;
    if (this.nextFor === nx.id && vb.currentTime >= park - 0.03 && vb.currentTime <= nx.src0 + 0.05) return;
    this.nextFor = nx.id; vb.muted = true; vb.pause(); vb.currentTime = park;
  }
  preroll(edit, m) {
    const nx = edit.segments[m.index + 1], vb = this.vb;
    if (!nx || nx.freeze || this.nextFor !== nx.id || !vb.paused || vb.seeking || vb.readyState < 2) return;
    const left = (m.seg.src1 - this.v.currentTime) / (m.seg.speed || 1);
    if (left <= PREROLL && vb.currentTime < nx.src0) { vb.playbackRate = nx.speed || 1; vb.play().catch(() => {}); }
  }
  async initAudio() {
    if (this.ac) return;
    const ac = this.ac = new AudioContext({ latencyHint: this.exportMode ? 'playback' : 'interactive' });
    const ms = ac.createMediaElementSource(this.m);
    this.hp = ac.createBiquadFilter(); this.hp.type = 'highpass'; this.hp.frequency.value = 80;
    this.lp = ac.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 20000;
    this.box = ac.createBiquadFilter(); this.box.type = 'peaking'; this.box.frequency.value = 300; this.box.Q.value = 1;
    this.pres = ac.createBiquadFilter(); this.pres.type = 'peaking'; this.pres.frequency.value = 3200; this.pres.Q.value = 0.8;
    this.brGain = ac.createGain();
    this.comp = ac.createDynamicsCompressor(); this.comp.threshold.value = -50; this.comp.ratio.value = 1;
    this.makeup = ac.createGain(); this.dGain = ac.createGain(); this.mGain = ac.createGain(); this.mGain.gain.value = 0;
    this.mNormGain = ac.createGain(); this.mNormGain.gain.value = this.mNorm ?? 1;
    // safety limiter: catches peaks when dialogue and music add up, so nothing crackles or distorts
    this.limiter = ac.createDynamicsCompressor(); this.limiter.threshold.value = -2; this.limiter.knee.value = 0; this.limiter.ratio.value = 20; this.limiter.attack.value = 0.002; this.limiter.release.value = 0.12;
    this.sfxGain = ac.createGain(); this.master = ac.createGain();
    this.vids.forEach((v) => ac.createMediaElementSource(v).connect(this.hp));
    this.hp.connect(this.lp).connect(this.box).connect(this.pres).connect(this.comp).connect(this.makeup).connect(this.dGain).connect(this.master);
    ms.connect(this.mNormGain).connect(this.mGain).connect(this.master);
    this.sfxGain.connect(this.master); this.brGain.connect(this.master);
    this.brolls.forEach((v) => this.brollAudio(v));
    this.dest = ac.createMediaStreamDestination();
    // after the limiter, a soft ceiling rounds off anything still above full scale instead of hard clipping
    this.ceil = ac.createWaveShaper(); this.ceil.curve = softCeiling(); this.ceil.oversample = '4x';
    this.master.connect(this.limiter).connect(this.ceil).connect(this.dest);
    if (!this.exportMode) this.ceil.connect(ac.destination);
    this.applyAudio();
  }
  applyAudio() {
    if (!this.ac) return;
    const a = this.getEdit().audio;
    this.hp.frequency.value = a.voice ? 100 : a.denoise ? 90 : 10;
    this.lp.frequency.value = a.voice ? 10000 : a.denoise ? 11000 : 20000;
    this.box.gain.value = a.voice ? -4 : 0; this.pres.gain.value = a.voice ? 3 : 0;
    this.comp.threshold.value = a.normalize ? -26 : 0; this.comp.ratio.value = a.normalize ? (a.loud ? 6 : 4) : 1;
    // the browser's compressor already adds ~+11 dB of make-up gain at these settings; this trims speech
    // back to ~-17 dBFS so it never hits the ceiling and the music underneath stays audible
    // loud (rant style): about +3 dB more, so speech sits near -14 LUFS; the limiter still holds peaks under -1 dB
    this.makeup.gain.value = a.normalize ? (a.loud ? 0.78 : 0.55) : 1;
    this.dGain.gain.value = this.dialogueGain(); this.dTarget = undefined;
    this.mute = { music: !!this.getEdit().tracks?.music?.mute };
    this.sfxGain.gain.value = this.getEdit().tracks?.sfx?.mute ? 0 : a.sfx ?? 1;
  }
  async setMusic(url) {
    this.musicURL = url;
    if (!url) { this.m.removeAttribute('src'); return; }
    if (this.m.src === url && this.m.readyState >= 1) return;
    // wait for the song's length so the first seek lands on the chosen section
    const ok = new Promise((res) => { const done = () => { this.m.removeEventListener('loadedmetadata', done); this.m.removeEventListener('error', done); res(); }; this.m.addEventListener('loadedmetadata', done); this.m.addEventListener('error', done); setTimeout(done, 4000); });
    this.m.src = url; this.mBuf = null; this.stopMusicSrc();
    await Promise.all([ok, this.decodeMusic(url)]);
  }
  // Decodes the whole song once: it then plays on the audio clock (no seeking glitches at cuts),
  // and its loudness is levelled so quiet and loud songs sit at the same place under the voice.
  async decodeMusic(url) {
    try {
      const ab = await (await fetch(url)).arrayBuffer();
      const dc = this.ac || new OfflineAudioContext(2, 1, 44100);
      const buf = await dc.decodeAudioData(ab);
      if (this.musicURL !== url) return;
      this.mBuf = buf; this.mNorm = musicNorm(buf);
      if (this.mNormGain) this.mNormGain.gain.value = this.mNorm;
      this.mReset = true;
    } catch { this.mBuf = null; this.mNorm = 1; if (this.mNormGain) this.mNormGain.gain.value = 1; }
  }
  stopMusicSrc() {
    const s = this.mSrc; this.mSrc = null;
    if (!s || !this.ac) return;
    const t = this.ac.currentTime;
    try { s._g.gain.cancelScheduledValues(t); s._g.gain.setValueAtTime(s._g.gain.value, t); s._g.gain.linearRampToValueAtTime(0, t + 0.02); s.stop(t + 0.03); } catch { /* already stopped */ }
  }
  startMusicSrc(at) {
    this.stopMusicSrc();
    const ac = this.ac, s = ac.createBufferSource(), g = ac.createGain(), t = ac.currentTime;
    s.buffer = this.mBuf; s.loop = true; s.loopStart = 0; s.loopEnd = this.mBuf.duration;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + 0.02);
    s.connect(g).connect(this.mNormGain);
    s.start(t, clamp(at, 0, this.mBuf.duration - 0.01));
    s._g = g; s._t0 = t; s._off = at; this.mSrc = s;
  }
  // music level: duck only while someone is talking, held across the small gaps between words
  speechNear(src) {
    const D = this.D; if (!D) return false;
    const a = Math.max(0, Math.floor((src - 0.12) * 20)), b = Math.floor((src + 0.3) * 20);
    for (let i = a; i <= b; i++) if (D.active[i] === 1) return true;
    return false;
  }
  // where in the song we are at timeline time t: a song shorter than the clip loops
  musicPos(mu, t) { const d = this.mBuf?.duration ?? this.m.duration, p = mu.offset + (t - mu.start); return d && isFinite(d) && p >= d ? p % d : p; }
  get duration() { return timelineDur(this.getEdit()); }
  async play() {
    await this.initAudio(); await this.ac.resume();
    if (this.t >= this.duration - 0.05) this.t = 0;
    this.playing = true; this.lastClock = performance.now(); this.mReset = true;
    this.syncVideo(true); this.scheduleSfx();
    this.tick();
  }
  // Export keeps running when the window is hidden (timers, not animation frames)
  tick() { if (this.exportMode) setTimeout(() => this.loop(performance.now()), 8); else requestAnimationFrame(this.loop); }
  pause() {
    this.playing = false; this.vids.forEach((v) => v.pause()); this.m.pause(); this.stopMusicSrc(); this.brolls.forEach((v) => v.pause());
    this.sfxPlaying.forEach((s) => { try { s.stop(); } catch { /* already stopped */ } }); this.sfxPlaying = [];
    this.draw();
  }
  toggle() { return this.playing ? this.pause() : this.play(); }
  seek(t) {
    this.t = clamp(t, 0, this.duration);
    // scrubbing: while the decoder is still finding a frame, keep only the latest target (no seek backlog)
    if (!this.playing && this.v.seeking) { this.pendingSeek = this.t; this.onTime?.(this.t); return; }
    this.pendingSeek = null;
    const wasPlaying = this.playing; this.mReset = true;
    if (wasPlaying) { this.sfxPlaying.forEach((s) => { try { s.stop(); } catch { /* noop */ } }); this.sfxPlaying = []; }
    this.syncVideo(true);
    if (wasPlaying) this.scheduleSfx();
    this.onTime?.(this.t); if (!this.v.seeking || this.playing) this.draw();
  }
  syncVideo(force) {
    const edit = this.getEdit(); const m = tlToSrc(edit, this.t);
    if (!m.seg) return;
    this.cur = m; this.v.muted = false;
    if (force || Math.abs(this.v.currentTime - m.src) > 0.3) this.v.currentTime = m.src;
    this.v.playbackRate = m.seg.speed || 1;
    if (this.playing && !m.seg.freeze) this.v.play().catch(() => {}); else this.v.pause();
    this.prepNext();
    this.syncMusic(); this.syncBroll(true);
  }
  // Instant switch to the parked decoder at a jump cut; falls back to seeking if it isn't ready.
  advance(edit, m) {
    const nx = edit.segments[m.index + 1], b = this.vb;
    this.t = m.segStart + (m.seg.src1 - m.seg.src0) / m.seg.speed + 0.001;
    if (nx && !nx.freeze && this.nextFor === nx.id && !b.seeking && b.readyState >= 2 && b.currentTime >= nx.src0 - 0.12 && b.currentTime <= nx.src0 + 0.3) {
      const old = this.v; this.ai = 1 - this.ai;
      this.cur = tlToSrc(edit, this.t);
      this.v.playbackRate = nx.speed || 1; this.v.muted = false; old.muted = true;
      if (this.playing) this.v.play().catch(() => {}); else this.v.pause();
      old.pause();
      this.nextFor = null; this.prepNext();
    } else this.syncVideo(true);
  }
  // The song's position is a function of timeline time only, so a jump cut in the video never
  // touches the music: it is restarted only on play, seek, or if it really drifts.
  syncMusic() {
    const mu = this.getEdit().music, reset = this.mReset; this.mReset = false;
    const on = mu && this.musicURL && this.t - mu.start >= 0 && this.t < this.duration;
    if (this.mBuf && this.ac) {
      this.m.pause();
      if (!on || !this.playing) return this.stopMusicSrc();
      const want = this.musicPos(mu, this.t), s = this.mSrc, d = this.mBuf.duration;
      let drift = Infinity;
      if (s) { const pos = (s._off + (this.ac.currentTime - s._t0)) % d; drift = Math.abs(pos - want); drift = Math.min(drift, d - drift); }
      if (!s || reset || drift > 0.15) this.startMusicSrc(want);
      return;
    }
    if (!on) { this.m.pause(); return; }
    const want = this.musicPos(mu, this.t);
    if (reset || Math.abs(this.m.currentTime - want) > 0.4) this.m.currentTime = want;
    if (this.playing && this.m.paused) this.m.play().catch(() => {});
  }
  musicGainAt(t, src) {
    const mu = this.getEdit().music; if (!mu || this.getEdit().tracks?.music?.mute) return 0;
    const dur = this.duration, local = t - mu.start;
    if (local < 0) return 0;
    let g = mu.volume;
    // fade out reaches silence just before the last frame, so the clip ends cleanly with the music
    const fo = Math.min(mu.fadeOut || 2, Math.max(0.3, dur / 3));
    g *= clamp(local / (mu.fadeIn || 0.01), 0, 1) * clamp((dur - 0.15 - t) / fo, 0, 1);
    if (mu.duck < 1 && this.speechNear(src)) g *= mu.duck;
    // silence windows (e.g. a beat of nothing before a payoff), with 80 ms ramps
    for (const gp of this.getEdit().musicGaps || []) g *= clamp(Math.max(gp.t0 - t, t - gp.t1) / 0.08, 0, 1);
    return g;
  }
  async loadSfx(key) {
    if (this.sfxBuf.has(key)) return this.sfxBuf.get(key);
    if (isBuiltin(key)) { const sb = synthBuffer(this.ac, key.slice(4)); this.sfxBuf.set(key, sb); return sb; }
    const b = await get('blobs', key); if (!b) return null;
    const buf = await this.ac.decodeAudioData(await b.arrayBuffer());
    this.sfxBuf.set(key, buf); return buf;
  }
  async scheduleSfx() {
    if (!this.ac) return;
    // load everything first (in parallel), then schedule against the clock as it is now
    const list = (this.getEdit().sfx || []).filter((s) => s.t + 0.01 >= this.t);
    const bufs = await Promise.all(list.map((s) => this.loadSfx(s.key).catch(() => null)));
    if (!this.playing) return;
    list.forEach((s, i) => {
      if (!bufs[i] || s.t + 0.01 < this.t) return;
      const n = this.ac.createBufferSource(); n.buffer = bufs[i];
      const g = this.ac.createGain(); g.gain.value = s.volume ?? 0.8;
      n.connect(g).connect(this.sfxGain);
      n.start(this.ac.currentTime + Math.max(0, s.t - this.t));
      this.sfxPlaying.push(n);
    });
  }
  loop(now) {
    if (!this.playing) return;
    const edit = this.getEdit(); let m = this.cur || tlToSrc(edit, this.t);
    if (m.seg && !m.seg.freeze && !this.v.seeking) {
      // video clock drives timeline time inside a segment
      const local = (this.v.currentTime - m.seg.src0) / (m.seg.speed || 1);
      this.t = m.segStart + clamp(local, 0, 1e9);
      // watchdog: a decoder that stops advancing (end of file, failed seek) must not hang playback/export
      const vt = this.v.currentTime;
      if (vt !== this.wdT) { this.wdT = vt; this.wdAt = now; }
      const stuck = !this.v.seeking && now - (this.wdAt || now) > 1200;
      if (stuck && !(this.v.ended || vt >= (this.v.duration || 1e9) - 0.1)) { this.wdAt = now; this.v.play().catch(() => {}); }
      this.preroll(edit, m);
      if (vt >= Math.min(m.seg.src1, (this.v.duration || 1e9)) - 0.02 || this.v.ended || (stuck && vt >= (this.v.duration || 1e9) - 0.1)) {
        if (m.index >= edit.segments.length - 1) { this.t = this.duration; this.finish(); return; }
        this.advance(edit, m);
      }
    } else {
      this.t += (now - this.lastClock) / 1000;
      if (m.seg?.freeze && this.t >= m.segStart + m.seg.freeze) {
        if (m.index >= edit.segments.length - 1) { this.finish(); return; }
        this.syncVideo(true);
      }
    }
    this.lastClock = now;
    if (this.t >= this.duration) { this.finish(); return; }
    m = this.cur;
    if (this.ac && m) {
      // quick to dip under a voice, slow and smooth to come back up — no pumping between words
      const g = this.musicGainAt(this.t, m.src), now0 = this.ac.currentTime;
      if (g !== this.mTarget) { this.mGain.gain.cancelScheduledValues(now0); this.mGain.gain.setTargetAtTime(g, now0, g < (this.mTarget ?? 0) ? 0.06 : 0.3); this.mTarget = g; }
    }
    this.syncMusic(); this.syncBroll(false);
    // export: only emit a frame when the picture changed (new video frame, or ~30 fps on freezes/stalls)
    if (this.exportMode) {
      const vt = this.v.currentTime;
      if (vt !== this.lastFrameAt || now - (this.lastEmit || 0) > 33) { this.lastFrameAt = vt; this.lastEmit = now; this.draw(); if (this.drawn) this.track?.requestFrame?.(); }
    } else {
      // a 30 fps clip on a 60/120 Hz screen: draw each new video frame once instead of every refresh
      const key = `${this.ai}:${this.v._fr}`, fr = this.v._fr === undefined || m?.seg?.freeze;
      if (fr || key !== this.lastKey || now - (this.lastDraw || 0) > 100) { this.lastKey = key; this.lastDraw = now; this.draw(); }
    }
    this.onTime?.(this.t);
    this.tick();
  }
  finish() { this.pause(); this.onTime?.(this.t); this.onEnd?.(); }
  draw() {
    const edit = this.getEdit(), m = tlToSrc(edit, this.t);
    // the next shot is still loading: keep the last frame on screen instead of flashing black
    if (this.v.readyState < 2) return;
    const src = this.playing && !m.seg?.freeze ? this.v.currentTime : m.src;
    const segEnd = m.segStart + (m.seg ? (m.seg.freeze ?? (m.seg.src1 - m.seg.src0) / m.seg.speed) : 0);
    const kind = transitionOf(edit), T = TRANSITIONS[kind], since = this.t - m.segStart;
    let trans = null, capture = null;
    if (T.d && m.index > 0 && this.snapFor === m.index - 1 && since >= 0 && since < T.d) trans = { kind, p: since / T.d, snap: this.snapC };
    else if (kind === 'flash' && m.index > 0 && since < T.d) trans = { kind, p: since / T.d };
    if (T.d && m.index < edit.segments.length - 1 && segEnd - this.t < 0.25) {
      capture = (c) => {
        if (!this.snapC || this.snapC.width !== c.width || this.snapC.height !== c.height) { this.snapC = document.createElement('canvas'); this.snapC.width = c.width; this.snapC.height = c.height; this.snapX = this.snapC.getContext('2d'); }
        this.snapX.drawImage(c, 0, 0); this.snapFor = m.index;
      };
    }
    const bo = this.brollAt(this.t);
    const broll = bo ? { v: this.brollEl(bo), a: clamp(Math.min(bo.t0 < 0.05 ? 1 : (this.t - bo.t0) / 0.15, bo.t1 > this.duration - 0.05 ? 1 : (bo.t1 - this.t) / 0.15), 0, 1) } : null;
    const sg = m.seg; let ed = edit;
    if (sg?.tf) ed = { ...edit, reframe: { ...edit.reframe, mode: 'manual', x: sg.tf.x ?? 0.5, y: sg.tf.y ?? 0.5, zoom: sg.tf.scale ?? 1 } };
    const crop = sg?.crop && (sg.crop.l || sg.crop.r || sg.crop.t || sg.crop.b) ? sg.crop : null;
    drawFrame(this.ctx, this.v, ed, this.t, src, this.canvas.width, this.canvas.height, { trans, capture, broll, blank: !!sg?.gap, crop });
    this.drawn = true;
  }
  destroy() { this.pause(); [...this.vids, ...this.brolls.values()].forEach((v) => { v.removeAttribute('src'); v.load(); }); this.stopMusicSrc(); this.m.removeAttribute('src'); this.ac?.close(); }
}

/* ------------------------------ Export ------------------------------ */
export async function exportEdit({ url, D, edit, musicURL, includeMusic = true, quality = 'high', onP }) {
  const [W, H] = ASPECTS[edit.aspect];
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const e = includeMusic ? edit : { ...edit, music: null };
  await ensureFonts();
  if (brandOn(edit)) await brandReady();
  const p = new Player({ url, D, canvas, getEdit: () => e, exportMode: true });
  await p.ready; await p.initAudio(); await p.loadBrolls();
  if (includeMusic && musicURL) await p.setMusic(musicURL);
  for (const s of e.sfx || []) await p.loadSfx(s.key).catch(() => null); // decoded up front so no effect starts late
  const types = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
  const mime = types.find((t) => MediaRecorder.isTypeSupported(t));
  // frames are pushed only when drawn (captureStream(0) + requestFrame): no duplicated or dropped frames
  const vtrack = canvas.captureStream(0).getVideoTracks()[0];
  p.track = vtrack;
  const stream = new MediaStream([vtrack, ...p.dest.stream.getAudioTracks()]);
  const bpp = quality === 'high' ? 0.27 : 0.12; // bits per pixel per frame at 30 fps
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: Math.round(W * H * 30 * bpp), audioBitsPerSecond: 256000 });
  const chunks = []; rec.ondataavailable = (ev) => ev.data.size && chunks.push(ev.data);
  const done = new Promise((r) => (rec.onstop = r));
  p.seek(0);
  const settle = (v) => new Promise((r) => (v.seeking || v.readyState < 2 ? v.addEventListener('canplay', r, { once: true }) : r()));
  await Promise.race([Promise.all([settle(p.v), settle(p.vb)]), new Promise((r) => setTimeout(r, 3000))]);
  // first frame only once the picture is decoded (never record a black frame)
  for (let i = 0; i < 100 && p.v.readyState < 2; i++) await new Promise((r) => setTimeout(r, 30));
  p.draw(); if (p.drawn) vtrack.requestFrame?.();
  rec.start(500);
  p.onTime = (t) => onP?.(t / p.duration);
  await new Promise((r) => { p.onEnd = r; p.play(); });
  p.draw(); vtrack.requestFrame?.();
  await new Promise((r) => setTimeout(r, 250));
  rec.stop(); await done; p.destroy();
  return { blob: new Blob(chunks, { type: mime.split(';')[0] }), ext: mime.includes('mp4') ? 'mp4' : 'webm' };
}

// Camera pose at a timeline time (used by tests and tools)
export const cameraPose = (edit, t, src) => ({ z: zoomAt(edit, t), x: trackX(edit, src), y: trackY(edit, src) });
