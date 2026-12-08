// Caption style picker: live canvas previews that animate on hover.
import { CAPTION_PRESETS } from './autoedit.js';
import { drawCaptionPreview, ensureFonts } from './render.js';
import { h, icon } from './ui.js';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function captionPicker({ value, onPick, auto = false, dense = false }) {
  const grid = h('div', { class: `cap-grid ${dense ? 'dense' : ''}`, role: 'listbox', 'aria-label': 'Caption style' });
  const tiles = [];
  const select = (k) => { tiles.forEach((t) => t.el.classList.toggle('on', t.k === k)); onPick(k); };
  if (auto) {
    const el = h('button', { class: `cap-tile auto ${value === 'auto' ? 'on' : ''}`, role: 'option', onclick: () => select('auto') },
      h('div', { class: 'cap-auto' }, icon('sparkle', 20), h('span', {}, 'Auto')), h('small', {}, 'Best per clip'));
    tiles.push({ k: 'auto', el }); grid.append(el);
  }
  const W = dense ? 360 : 480, H = Math.round(W * 0.5);
  for (const [k, st] of Object.entries(CAPTION_PRESETS)) {
    const cv = h('canvas', { width: W, height: H, 'aria-hidden': 'true' });
    const el = h('button', { class: `cap-tile ${value === k ? 'on' : ''}`, role: 'option', title: st.label, onclick: () => select(k) }, cv, h('small', {}, st.label));
    let raf = 0, t0 = 0;
    const loop = (now) => { const t = (((now - t0) / 1000) % 2.6); drawCaptionPreview(cv, st, t); raf = requestAnimationFrame(loop); };
    el.addEventListener('pointerenter', () => { if (reduced()) return; t0 = performance.now(); raf = requestAnimationFrame(loop); });
    el.addEventListener('pointerleave', () => { cancelAnimationFrame(raf); drawCaptionPreview(cv, st); });
    tiles.push({ k, el, cv, st }); grid.append(el);
  }
  const paint = () => tiles.forEach((t) => t.cv && drawCaptionPreview(t.cv, t.st));
  paint(); ensureFonts().then(paint);
  return grid;
}
