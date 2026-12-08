// Brand kit: a logo and fonts you set once. The logo goes on the clips of the videos you choose.
import { state, put, get, del, setSettings, saveProject } from './store.js';
import { h, icon, toast, uid } from './ui.js';
import { FONTS } from './autoedit.js';
import { drawBrand, BRAND_POS, ensureFonts, brandReady } from './render.js';

const IMG = /\.(png|jpe?g|webp|svg|gif)$/i, FONT = /\.(ttf|otf|woff2?)$/i;
const brand = () => (state.settings.brand ||= { enabled: true, logoKey: null, pos: 'tr', size: 0.16, opacity: 0.9, fonts: [] });
const save = () => setSettings(state.settings);

// Registers imported fonts so they show up as caption fonts everywhere.
export async function loadBrandFonts() {
  for (const f of state.settings?.brand?.fonts || []) {
    try {
      const b = await get('blobs', f.key); if (!b) continue;
      const face = new FontFace(f.name, await b.arrayBuffer());
      await face.load(); document.fonts.add(face);
      if (!FONTS.includes(f.name)) FONTS.push(f.name);
    } catch { /* unreadable font file: skipped */ }
  }
}

export async function importBrandFiles(files) {
  const b = brand(); let logo = 0, fonts = 0;
  for (const f of files) {
    if (IMG.test(f.name) || f.type.startsWith('image/')) {
      if (b.logoKey) await del('blobs', b.logoKey);
      b.logoKey = 'brand_' + uid(); b.logoName = f.name; await put('blobs', b.logoKey, f); b.enabled = true; logo++;
    } else if (FONT.test(f.name)) {
      const name = f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').replace(/\b(regular|webfont|normal|latin|ext|wght|variable|vf|\d{3})\b/gi, '').replace(/\s+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase()) || 'Custom font';
      try { const face = new FontFace(name, await f.arrayBuffer()); await face.load(); document.fonts.add(face); }
      catch { toast(`“${f.name}” isn’t a readable font file`, 'error'); continue; }
      const key = 'font_' + uid(); await put('blobs', key, f);
      b.fonts = (b.fonts || []).filter((x) => x.name !== name).concat({ name, key, file: f.name });
      if (!FONTS.includes(name)) FONTS.push(name);
      fonts++;
    }
  }
  await save();
  return { logo, fonts };
}

const POS_LABEL = { tl: 'Top left', tc: 'Top centre', tr: 'Top right', ml: 'Middle left', mr: 'Middle right', bl: 'Bottom left', bc: 'Bottom centre', br: 'Bottom right' };

export async function brandPage(page) {
  const b = brand();
  const sample = state.projects.find((p) => p.thumb)?.thumb;
  const bg = new Image(); if (sample) bg.src = sample;
  const cv = h('canvas', { width: 540, height: 960, class: 'bk-canvas', 'aria-label': 'Preview of a clip with your logo' });
  const draw = () => {
    const ctx = cv.getContext('2d'), W = cv.width, H = cv.height;
    const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#26223A'); g.addColorStop(1, '#0E0E12'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    if (bg.complete && bg.naturalWidth) { const s = Math.max(W / bg.naturalWidth, H / bg.naturalHeight), w = bg.naturalWidth * s, hh = bg.naturalHeight * s; ctx.globalAlpha = 0.9; ctx.drawImage(bg, (W - w) / 2, (H - hh) / 2, w, hh); ctx.globalAlpha = 1; }
    drawBrand(ctx, W, H, { aspect: '9:16' }, { ...b, enabled: !!b.logoKey });
  };
  bg.onload = draw;
  // position picker: eight targets laid over the preview
  const spots = h('div', { class: 'bk-spots' }, Object.keys(BRAND_POS).map((k) => {
    const [x, y] = BRAND_POS[k];
    return h('button', { class: `bk-spot ${b.pos === k ? 'on' : ''}`, style: { left: `${8 + x * 84}%`, top: `${7 + y * 86}%` }, title: POS_LABEL[k], 'aria-label': `Logo position: ${POS_LABEL[k]}`, onclick: (e) => { b.pos = k; page.querySelectorAll('.bk-spot').forEach((s) => s.classList.remove('on')); e.currentTarget.classList.add('on'); posLbl.textContent = POS_LABEL[k]; draw(); save(); } });
  }));
  const posLbl = h('span', { class: 'muted small' }, POS_LABEL[b.pos]);
  const slider = (label, key, min, max, step, fmt) => {
    const out = h('span', { class: 'mono muted small' }, fmt(b[key]));
    return h('div', { class: 'field' }, h('div', { class: 'row between' }, h('label', {}, label), out),
      h('input', { type: 'range', min, max, step, value: b[key], oninput: (e) => { b[key] = +e.target.value; out.textContent = fmt(b[key]); draw(); }, onchange: save }));
  };
  const fileIn = h('input', { type: 'file', hidden: true, multiple: true, accept: 'image/*,.svg,.ttf,.otf,.woff,.woff2', onchange: async () => { await take([...fileIn.files]); fileIn.value = ''; } });
  const take = async (files) => {
    const r = await importBrandFiles(files);
    if (!r.logo && !r.fonts) return toast('Drop a logo (PNG, SVG, JPG, WebP) or a font (TTF, OTF, WOFF)', 'error', 4500);
    toast([r.logo && 'Logo saved — choose which videos get it', r.fonts && `${r.fonts} font${r.fonts > 1 ? 's' : ''} added to caption fonts`].filter(Boolean).join(' · '), 'ok', 4500);
    brandPage(page.replaceChildren() || page);
  };
  const logoCard = h('div', { class: 'card bk-card' },
    h('div', { class: 'row between' }, h('div', {}, h('h3', {}, 'Logo'), h('div', { class: 'muted small' }, b.logoKey ? b.logoName || 'Your logo' : 'PNG with a transparent background works best')),
      h('label', { class: 'switch-row' }, h('input', { type: 'checkbox', checked: b.enabled !== false && !!b.logoKey, disabled: !b.logoKey, onchange: (e) => { b.enabled = e.target.checked; draw(); save(); } }), h('span', { class: 'switch' }), 'Logo on')),
    h('div', { class: 'drop bk-drop', ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); }, ondragleave: (e) => e.currentTarget.classList.remove('over'), ondrop: async (e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.remove('over'); await take([...e.dataTransfer.files]); } },
      icon('upload', 22), h('div', {}, h('div', { class: 'strong' }, b.logoKey ? 'Replace logo or add fonts' : 'Add your logo or fonts'), h('div', { class: 'muted small' }, 'Drop files here or browse')),
      h('button', { class: 'btn ghost sm', onclick: () => fileIn.click() }, 'Browse'), fileIn),
    b.logoKey ? h('div', { class: 'stack', style: { gap: '14px' } },
      h('div', { class: 'row between' }, h('label', {}, 'Position'), posLbl),
      h('div', { class: 'muted small' }, 'Click a spot on the preview. Right-side and bottom spots stay clear of TikTok/Reels buttons automatically.'),
      slider('Size', 'size', 0.06, 0.4, 0.01, (v) => `${Math.round(v * 100)}% width`),
      slider('Opacity', 'opacity', 0.2, 1, 0.05, (v) => `${Math.round(v * 100)}%`),
      h('button', { class: 'btn ghost sm danger', style: { alignSelf: 'flex-start' }, onclick: async () => { await del('blobs', b.logoKey); b.logoKey = null; b.logoName = null; await save(); brandPage(page.replaceChildren() || page); } }, icon('trash', 15), 'Remove logo')) : null);
  const fontList = (b.fonts || []).length ? h('div', { class: 'bk-fonts' }, b.fonts.map((f) => h('div', { class: 'bk-font' },
    h('span', { style: { fontFamily: `"${f.name}"`, fontSize: '22px' } }, f.name), h('span', { class: 'muted small grow' }, f.file),
    h('button', { class: 'icon-btn', title: 'Remove font', 'aria-label': `Remove ${f.name}`, onclick: async () => { await del('blobs', f.key); b.fonts = b.fonts.filter((x) => x !== f); const i = FONTS.indexOf(f.name); if (i >= 0) FONTS.splice(i, 1); await save(); brandPage(page.replaceChildren() || page); } }, icon('trash', 15)))))
    : h('div', { class: 'muted small' }, 'No custom fonts yet. Add TTF, OTF or WOFF files and they appear in every caption style’s font list.');
  // which imported videos get the logo (all of their clips)
  const vids = state.projects.filter((p) => p.mediaKey || p.clips?.length);
  const count = h('span', { class: 'muted small' });
  const setCount = () => { const n = vids.filter((p) => p.brandOn).length; count.textContent = n ? `${n} of ${vids.length} video${vids.length > 1 ? 's' : ''}` : 'None chosen yet'; };
  const setVid = async (p, on) => { p.brandOn = on; await saveProject(p); setCount(); };
  const vidRows = vids.map((p) => {
    const box = h('input', { type: 'checkbox', checked: !!p.brandOn, onchange: (e) => setVid(p, e.target.checked) });
    return { p, box, row: h('label', { class: 'switch-row bk-vid' }, p.thumb ? h('img', { src: p.thumb, alt: '' }) : h('span', { class: 'bk-vid-th' }), h('span', { class: 'grow bk-vid-t' }, h('strong', {}, p.title || p.fileName || 'Video'), h('span', { class: 'muted small' }, `${(p.clips || []).length} clip${(p.clips || []).length === 1 ? '' : 's'}`)), box, h('span', { class: 'switch' })) };
  });
  const all = async (on) => { for (const r of vidRows) { r.box.checked = on; r.p.brandOn = on; await saveProject(r.p); } setCount(); };
  setCount();
  const vidCard = b.logoKey ? h('div', { class: 'card bk-card' },
    h('div', { class: 'row between' }, h('div', {}, h('h3', {}, 'Videos with your logo'), h('div', { class: 'muted small' }, 'Every clip made from a chosen video gets the logo. New imports have an “Add my logo” switch too.')), count),
    vids.length ? h('div', { class: 'bk-vids' }, vidRows.map((r) => r.row)) : h('div', { class: 'muted small' }, 'No videos imported yet.'),
    vids.length > 1 ? h('div', { class: 'row gap-s' }, h('button', { class: 'btn ghost sm', onclick: () => all(true) }, 'Choose all'), h('button', { class: 'btn ghost sm', onclick: () => all(false) }, 'Clear')) : null) : null;
  const fontCard = h('div', { class: 'card bk-card' }, h('div', {}, h('h3', {}, 'Caption fonts'), h('div', { class: 'muted small' }, `Built in: ${FONTS.filter((x) => !(b.fonts || []).some((f) => f.name === x)).join(', ')}`)), fontList);
  page.append(h('div', { class: 'bk-layout' },
    h('div', { class: 'stack bk-side rise' }, h('div', { class: 'disc-head' }, h('div', {}, h('h1', {}, 'Brand kit'), h('div', { class: 'muted' }, 'Set it once. Your fonts work everywhere; your logo goes on the videos you choose.'))), logoCard, vidCard, fontCard),
    h('div', { class: 'bk-preview rise', style: { '--d': '80ms' } }, h('div', { class: 'bk-phone' }, cv, b.logoKey ? spots : null), h('div', { class: 'muted small center' }, 'Preview · 9:16'))));
  await ensureFonts(); requestAnimationFrame(draw); // page shows first, preview paints on the next frame
  if (b.logoKey) { await brandReady({ ...b, enabled: true }); draw(); }
}
