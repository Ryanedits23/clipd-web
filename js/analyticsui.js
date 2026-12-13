// Analytics tab: review screenshots from YouTube Studio, TikTok and Instagram, keep an experiment log,
// and get one specific test at a time. Screenshots stay on this device and can be deleted.
import { h, icon, toast, modal, ago, uid } from './ui.js';
import { state, get, put, del, netFetch, installKey, HOSTED } from './store.js';
import { PLATFORMS, KINDS, METRICS, HOOK_TARGET, WINDOWS, toRecord, correct, unresolved, sharpness, BLUR_LIMIT, diagnose, improve, compare, nextTest, metricLabel, parseNumber } from './analytics.js';

const KEY = 'analytics_v1';
const load = async () => (await get('kv', KEY).catch(() => null)) || { records: [], experiments: [] };
const save = (db) => put('kv', KEY, db);
let tab = 'youtube';
const yt = () => window.__ytMock || window.native?.yt;

export async function analyticsPage(page) {
  const db = await load();
  const body = h('div', { class: 'an2-body' });
  const tabs = h('div', { class: 'seg an2-tabs' });
  const fileIn = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: () => { addImages([...fileIn.files]); fileIn.value = ''; } });

  function drawTabs() {
    tabs.replaceChildren(...Object.entries(PLATFORMS).map(([k, l]) => h('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; drawTabs(); draw(); } }, l,
      h('span', { class: 'muted small' }, ` ${db.records.filter((r) => r.platform === k).length}`))));
  }
  const fmtV = (p, k, v) => (v == null ? '—' : METRICS[p].find((m) => m[0] === k)?.[2] === 'pct' ? `${v}%` : Number(v).toLocaleString());

  function recordCard(r) {
    const d = diagnose(r, db.records);
    const shown = METRICS[r.platform].filter(([k]) => r.metrics[k]?.status !== 'missing');
    return h('article', { class: 'an2-card rise' },
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, r.post || r.channel || KINDS[r.kind]), h('div', { class: 'muted small' }, [KINDS[r.kind], r.dateRange, r.source === 'api' ? 'from YouTube Analytics (read-only)' : r.source === 'claude' ? 'read by Claude, reviewed' : r.source === 'ocr' ? 'read on this device, reviewed' : 'typed by you', r.platform === 'other' && r.platformName ? r.platformName : null, `saved ${ago(r.savedAt)}`].filter(Boolean).join(' · '))),
        h('div', { class: 'row gap-xs' },
          r.blobKey ? h('button', { class: 'btn ghost xs', onclick: () => viewShot(r) }, 'Screenshot') : null,
          h('button', { class: 'btn ghost xs', onclick: () => review(r, true) }, 'Edit'),
          h('button', { class: 'icon-btn sm', title: 'Delete record and screenshot', 'aria-label': 'Delete', onclick: () => removeRecord(r) }, icon('trash', 14)))),
      h('div', { class: 'an2-metrics' }, shown.map(([k, l]) => { const m = r.metrics[k]; return h('div', { class: `an2-m ${m.status}` }, h('span', {}, l), h('b', {}, m.status === 'ok' ? fmtV(r.platform, k, m.value) : 'unclear'), m.source === 'corrected' ? h('i', { title: `Read as ${m.read}` }, 'corrected') : null); })),
      r.retention ? h('div', { class: 'muted small' }, `Retention: ${r.retention.length} points read from the chart's labels`) : null,
      r.extra?.length ? h('details', { class: 'an2-more' }, h('summary', {}, `Everything else read (${r.extra.length})`), h('div', { class: 'an2-metrics' }, r.extra.map((e) => h('div', { class: 'an2-m ok' }, h('span', {}, e.group ? `${e.group} · ${e.label}` : e.label), h('b', {}, e.raw))))) : null,
      reportView(improve(r, db.records)),
      h('div', { class: 'an2-diag' },
        h('div', { class: 'an2-test' }, icon('bolt', 14), h('span', {}, h('b', {}, 'Test: '), d.test)),
        d.metric ? h('button', { class: 'btn ghost xs', onclick: () => logExperiment({ platform: r.platform, metric: d.metric, change: '', clip: r.post }) }, icon('plus', 13), 'Log this test') : null));
  }

  function draw() {
    const recs = db.records.filter((r) => r.platform === tab).sort((a, b) => b.savedAt - a.savedAt);
    const exps = db.experiments.filter((e) => e.platform === tab);
    const nt = nextTest(recs, exps);
    body.replaceChildren(
      tab === 'youtube' ? ytCard() : null,
      h('section', { class: 'an2-sec' }, h('div', { class: 'shelf-head' }, h('h2', {}, 'Next test'), h('span', { class: 'muted small' }, `${PLATFORMS[tab]} only`)),
        h('div', { class: 'an2-next' }, icon('bolt', 16), h('div', {}, h('div', {}, nt.text), nt.why ? h('div', { class: 'muted small' }, `From: ${nt.why}`) : null, nt.alreadyTesting ? h('div', { class: 'muted small' }, `${nt.alreadyTesting} test${nt.alreadyTesting > 1 ? 's' : ''} on this metric still waiting for a 7-day snapshot.`) : null))),
      h('section', { class: 'an2-sec' }, h('div', { class: 'shelf-head' }, h('h2', {}, 'Reviewed screenshots'), h('span', { class: 'muted small' }, `${recs.length} saved`)),
        recs.length ? h('div', { class: 'stack' }, recs.map(recordCard)) : h('div', { class: 'empty small' }, icon('image', 24), h('p', { class: 'muted' }, `No ${PLATFORMS[tab]} screenshots yet. Paste one (Ctrl+V) or upload it.`))),
      expSection(exps));
  }

  /* ---------- YouTube Analytics (own channel, read-only) ---------- */
  function ytCard() {
    const box = h('div', { class: 'an2-yt muted small' }, 'Checking YouTube connection…');
    (async () => {
      const st = await yt()?.status?.().catch(() => null);
      if (!st?.connected) { box.replaceChildren(icon('info', 14), h('span', {}, 'YouTube Analytics unavailable: no channel connected. Connect yours on the Channel page (read-only), or use screenshots. Public view counts are never used in place of private metrics.')); return; }
      const inp = h('input', { type: 'text', placeholder: 'Your Short’s link or video ID', class: 'grow' });
      const btn = h('button', { class: 'btn ghost sm', onclick: async () => {
        const id = (inp.value.match(/(?:v=|shorts\/|youtu\.be\/)([\w-]{11})/) || [])[1] || (/^[\w-]{11}$/.test(inp.value.trim()) ? inp.value.trim() : null);
        if (!id) return toast('Paste a link or 11-character video ID', 'error');
        btn.classList.add('loading');
        try { const rec = await pullYouTube(id); await review(rec, false); } catch (e) { toast(`YouTube Analytics: ${e.message}`, 'error', 6000); }
        btn.classList.remove('loading');
      } }, icon('youtube', 14), 'Pull metrics');
      box.replaceChildren(h('div', { class: 'row gap-s' }, inp, btn), h('div', { class: 'muted small' }, '“Stayed to watch” isn’t in the YouTube Analytics API. Add it from a screenshot of “Viewed vs swiped away”.'));
    })();
    return h('section', { class: 'an2-sec' }, h('div', { class: 'shelf-head' }, h('h2', {}, 'From YouTube Analytics'), h('span', { class: 'muted small' }, 'Your own channel, read-only')), box);
  }

  /* ---------- experiments ---------- */
  function expSection(exps) {
    const rows = exps.sort((a, b) => b.createdAt - a.createdAt).map((e) => h('tr', {},
      h('td', {}, e.clip || '—'), h('td', {}, e.hook || '—'), h('td', {}, e.change || '—'), h('td', {}, metricLabel(e.platform, e.metric)),
      ...WINDOWS.map((w) => h('td', {}, h('input', { class: 'an2-snap mono', value: e.snapshots?.[w] ?? '', placeholder: w, 'aria-label': `${w} snapshot`, onchange: async (ev) => {
        const v = parseNumber(ev.target.value); e.snapshots = { ...e.snapshots, [w]: v }; if (v == null) ev.target.value = ''; await save(db); draw();
      } }))),
      h('td', {}, h('button', { class: 'icon-btn sm', 'aria-label': 'Delete test', onclick: async () => { db.experiments = db.experiments.filter((x) => x.id !== e.id); await save(db); draw(); } }, icon('trash', 13)))));
    const changes = [...new Set(exps.map((e) => e.change).filter(Boolean))];
    const cmp = changes.map((c) => { const m = exps.find((e) => e.change === c).metric; return compare(db.experiments, { platform: tab, metric: m, window: '7d', change: c }); });
    return h('section', { class: 'an2-sec' },
      h('div', { class: 'shelf-head' }, h('h2', {}, 'Experiment log'), h('button', { class: 'btn ghost sm', onclick: () => logExperiment({ platform: tab }) }, icon('plus', 14), 'Log a test')),
      exps.length ? h('div', { class: 'an2-tablewrap' }, h('table', { class: 'an2-table' }, h('thead', {}, h('tr', {}, ['Clip', 'Hook', 'Change', 'Metric', '24h', '7d', '30d', ''].map((x) => h('th', {}, x)))), h('tbody', {}, rows))) : h('div', { class: 'muted small' }, 'No tests logged yet. Log one from a diagnosis, then add the 24h, 7d and 30d numbers as they come in.'),
      cmp.length ? h('div', { class: 'stack an2-cmp' }, cmp.map((c) => h('div', { class: `small ${c.ok && c.enough ? '' : 'muted'}` }, c.text))) : null);
  }
  function logExperiment(pre) {
    const f = { clip: h('input', { value: pre.clip || '', placeholder: 'e.g. Studio story #1' }), hook: h('input', { placeholder: 'The hook text you used' }), change: h('input', { value: pre.change || '', placeholder: 'e.g. open on the reaction' }),
      metric: h('select', {}, METRICS[pre.platform].map(([k, l]) => h('option', { value: k, selected: k === pre.metric }, l))) };
    modal(`Log a ${PLATFORMS[pre.platform]} test`, h('div', { class: 'stack' }, ...Object.entries({ clip: 'Clip', hook: 'Hook', change: 'What changed', metric: 'Metric to watch' }).map(([k, l]) => h('div', { class: 'field' }, h('label', {}, l), f[k])),
      h('div', { class: 'muted small' }, 'Change one thing per test. Results are only compared with tests on the same platform and metric.')),
    [{ label: 'Cancel' }, { label: 'Log test', primary: true, onClick: async () => {
      if (!f.change.value.trim()) { f.change.focus(); return false; }
      db.experiments.push({ id: uid(), platform: pre.platform, clip: f.clip.value.trim(), hook: f.hook.value.trim(), change: f.change.value.trim(), metric: f.metric.value, snapshots: {}, createdAt: Date.now() });
      await save(db); tab = pre.platform; drawTabs(); draw(); toast('Test logged', 'ok');
    } }]);
  }

  /* ---------- screenshots ---------- */
  async function addImages(files) {
    for (const f of files.filter((x) => x.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(x.name || ''))) {
      let info;
      try { info = await inspect(f); } catch { toast(`“${f.name || 'image'}” can’t be opened here. Save it as PNG or JPG (iPhone: Settings › Camera › Formats › Most Compatible) and add it again.`, 'error', 8000); continue; }
      const blobKey = 'as_' + uid();
      await put('blobs', blobKey, f);
      const { blurry, score, tiles, ocrCanvas } = info;
      let rec;
      const t = toast('Reading every number on the screenshot…', 'info', 120000);
      // 1 · your own Claude key (Settings)  2 · Clipd's hosted reader  3 · on-device reading (always available)
      try { const x = state.settings.claudeKey ? await extract(tiles) : await extractHosted(tiles); if (x) { rec = toRecord(x, { blurry, source: 'claude' }); for (const m of Object.values(rec.metrics)) if (m.source === 'claude') m.source = 'extracted'; } }
      catch (e) { if (e.message !== 'not-configured') toast(`Claude couldn’t read it (${e.message}) — reading it on this device instead`, 'info', 5000); }
      if (!rec) {
        try { const { readScreenshot } = await import('./ocr.js'); rec = toRecord(await readScreenshot(ocrCanvas), { blurry, source: 'ocr' }); for (const m of Object.values(rec.metrics)) if (m.source === 'ocr') m.source = 'extracted'; }
        catch (e) { toast(`Couldn’t read it automatically (${e.message}). Type the numbers instead.`, 'error', 6000); }
      }
      t?.remove?.();
      if (!rec) rec = toRecord({ platform: tab }, { blurry, source: 'manual' });
      Object.assign(rec, { blobKey, sharp: Math.round(score) });
      await review(rec, false);
    }
  }
  async function review(rec, existing) {
    const r = structuredClone(rec);
    const img = r.blobKey ? h('img', { class: 'an2-shot', alt: 'Screenshot' }) : null;
    if (img) get('blobs', r.blobKey).then((b) => b && (img.src = URL.createObjectURL(b)));
    const fields = h('div', { class: 'an2-fields' });
    const drawFields = () => {
      const sel = (key, opts) => h('select', { onchange: (e) => { r[key] = e.target.value; if (key === 'platform') Object.assign(r, toRecord({ ...r, metrics: {} }, { source: r.source, blurry: r.blurry }), { blobKey: r.blobKey, sharp: r.sharp, id: r.id, savedAt: r.savedAt }); drawFields(); } }, Object.entries(opts).map(([k, l]) => h('option', { value: k, selected: r[key] === k }, l)));
      const txt = (key, ph) => h('input', { value: r[key] || '', placeholder: ph, oninput: (e) => (r[key] = e.target.value) });
      fields.replaceChildren(
        r.blurry ? h('div', { class: 'fd-flag' }, icon('info', 14), 'This screenshot looks blurry, so nothing read from it is trusted. Every value is marked unclear: type the ones you can read, or add a sharper screenshot.') : null,
        r.source === 'ocr' ? h('div', { class: 'fd-flag' }, icon('info', 14), 'Read on this device. Check each number against the screenshot before saving — fix any misread digit. A Claude key in Settings reads charts and odd layouts more reliably.') : null,
        h('div', { class: 'grid2' }, h('div', { class: 'field' }, h('label', {}, 'Platform'), sel('platform', PLATFORMS)), h('div', { class: 'field' }, h('label', {}, 'Screenshot of'), sel('kind', KINDS))),
        h('div', { class: 'grid2' }, h('div', { class: 'field' }, h('label', {}, 'Channel / account'), txt('channel', '@handle')), h('div', { class: 'field' }, h('label', {}, 'Post'), txt('post', 'Title or link'))),
        h('div', { class: 'grid2' }, h('div', { class: 'field' }, h('label', {}, 'Date range'), txt('dateRange', 'e.g. First 7 days')),
          h('div', { class: 'field' }, h('label', {}, 'Video length (s)'), h('input', { class: 'mono', value: r.videoLength ?? '', placeholder: 'e.g. 24', onchange: (e) => { r.videoLength = parseNumber(e.target.value) || null; } }))),
        r.platform === 'other' ? h('div', { class: 'field' }, h('label', {}, 'Which platform'), txt('platformName', 'e.g. Facebook, Snapchat, X')) : null,
        h('div', { class: 'an2-mgrid' }, METRICS[r.platform].map(([k, l, unit]) => {
          const m = r.metrics[k];
          const inp = h('input', { class: `mono ${m.status}`, value: m.value ?? '', placeholder: m.status === 'unclear' ? (m.read ? `read “${m.read}”?` : 'unclear') : 'not shown', onchange: (e) => { correct(r, k, e.target.value.trim()); drawFields(); } });
          return h('div', { class: 'field' }, h('label', {}, l, unit === 'pct' ? ' (%)' : '', h('span', { class: `an2-st ${m.status}` }, { ok: m.source === 'corrected' ? 'corrected' : m.source === 'api' ? 'API' : 'read', unclear: 'unclear', missing: 'missing' }[m.status])), inp);
        })),
        r.extra?.length ? h('div', { class: 'field' }, h('label', {}, `Everything else on the screenshot (${r.extra.length})`), h('div', { class: 'an2-extra' }, r.extra.map((e, i) => h('div', { class: 'an2-x' }, h('span', {}, e.group ? `${e.group} · ${e.label}` : e.label),
          h('input', { class: 'mono', value: e.raw, onchange: (ev) => { e.raw = ev.target.value.trim(); e.value = parseNumber(e.raw); } }),
          h('button', { class: 'icon-btn sm', title: 'Remove', 'aria-label': 'Remove', onclick: () => { r.extra.splice(i, 1); drawFields(); } }, icon('x', 12)))))) : null,
        r.platform === 'youtube' ? h('div', { class: 'muted small' }, `Your hook target is ${HOOK_TARGET}% “Stayed to watch”. It's a target to test, separate from “Average percentage viewed”.`) : null);
    };
    drawFields();
    const m = modal(existing ? 'Edit analytics' : 'Review before saving', h('div', { class: `an2-review ${img ? '' : 'noimg'}` }, img, fields),
      [{ label: 'Cancel', onClick: async () => { if (!existing && r.blobKey) await del('blobs', r.blobKey).catch(() => {}); } },
        { label: 'Save', primary: true, onClick: async () => {
          const u = unresolved(r);
          if (u.length && !confirm(`${u.length} value${u.length > 1 ? 's are' : ' is'} still unclear (${u.map((k) => metricLabel(r.platform, k)).join(', ')}). They'll be saved as unclear and left out of comparisons. Save anyway?`)) return false;
          r.savedAt = existing ? rec.savedAt : Date.now(); r.id = rec.id || uid();
          db.records = [...db.records.filter((x) => x.id !== r.id), r]; await save(db);
          tab = r.platform; drawTabs(); draw(); toast('Saved', 'ok');
        } }], { onClose: () => {} });
    m.el.querySelector('.modal').classList.add('wide');
  }
  async function viewShot(r) {
    const b = await get('blobs', r.blobKey); if (!b) return toast('Screenshot was deleted');
    modal('Screenshot', h('img', { class: 'an2-shot big', src: URL.createObjectURL(b), alt: '' }));
  }
  async function removeRecord(r) {
    if (!confirm('Delete this record and its screenshot from this device?')) return;
    if (r.blobKey) await del('blobs', r.blobKey).catch(() => {});
    db.records = db.records.filter((x) => x.id !== r.id); await save(db); drawTabs(); draw(); toast('Deleted');
  }

  const onPaste = (e) => { if (!page.isConnected) return removeEventListener('paste', onPaste); const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); addImages(fs); } };
  addEventListener('paste', onPaste);
  page.append(h('div', { class: 'an2' },
    h('div', { class: 'fd-head rise' }, h('div', {}, h('div', { class: 'eyebrow' }, h('span', { class: 'dot' }), 'Analytics'), h('h1', {}, 'What your numbers say'),
      h('div', { class: 'muted small' }, 'Paste or upload any analytics screenshot — YouTube, TikTok, Instagram, Facebook and more. Clipd reads every number, you check them, then it tells you what’s working and what to fix for your next video. Screenshots stay on this device.')),
      h('button', { class: 'btn primary sm', onclick: () => fileIn.click() }, icon('upload', 15), 'Add screenshot')),
    tabs, body, fileIn));
  drawTabs(); draw();
  return { addImages };
}

/* ---------- helpers ---------- */
function reportView(rp) {
  const fixes = rp.fix.slice(0, 5);
  return h('div', { class: 'an2-report' },
    h('div', { class: 'an2-head' }, icon('bolt', 16), h('b', {}, rp.headline)),
    rp.working.length ? h('div', { class: 'an2-col good' }, h('div', { class: 'fd-lbl' }, 'What’s working'), rp.working.map((w) => h('div', { class: 'an2-pt' }, h('div', {}, w.text), h('div', { class: 'muted small mono' }, w.evidence)))) : null,
    fixes.length ? h('div', { class: 'an2-col fix' }, h('div', { class: 'fd-lbl' }, 'What to improve'), fixes.map((f, i) => h('div', { class: 'an2-pt' },
      h('div', {}, h('span', { class: 'an2-n' }, String(i + 1)), h('b', {}, f.area), ' — ', f.title), h('div', { class: 'muted small mono' }, f.evidence),
      h('ul', { class: 'an2-how' }, f.how.map((x) => h('li', {}, x)))))) : null,
    rp.next.length ? h('div', { class: 'an2-col' }, h('div', { class: 'fd-lbl' }, 'Your next video'), h('ol', { class: 'an2-how' }, rp.next.map((x) => h('li', {}, x)))) : null,
    rp.missing.length ? h('div', { class: 'muted small' }, 'For a fuller read, add: ', rp.missing.join(' · ')) : null,
    h('div', { class: 'muted small' }, `${rp.basis}. Estimates to guide your next test — not a promise of views.`));
}
async function inspect(file) {
  const bmp = await createImageBitmap(file);
  // reading copy: up to 1600 px wide (tall phone screenshots keep their full height for the reader)
  const k = Math.min(1, 1600 / bmp.width, 12000 / bmp.height);
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
  // blur: strongest edges (99.5th percentile of the Laplacian) — dark, mostly-empty app screens still score as sharp
  const s = Math.min(1, 800 / Math.max(c.width, c.height)), w = Math.max(3, Math.round(c.width * s)), hh = Math.max(3, Math.round(c.height * s));
  const g = document.createElement('canvas'); g.width = w; g.height = hh; const gx = g.getContext('2d'); gx.drawImage(c, 0, 0, w, hh);
  const px = gx.getImageData(0, 0, w, hh).data, grey = new Float32Array(w * hh);
  for (let i = 0; i < grey.length; i++) grey[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  const score = sharpness(grey, w, hh);
  const lap = []; for (let y = 1; y < hh - 1; y += 1) for (let x = 1; x < w - 1; x += 1) { const i = y * w + x; lap.push(Math.abs(4 * grey[i] - grey[i - 1] - grey[i + 1] - grey[i - w] - grey[i + w])); }
  lap.sort((a, b) => a - b); const peak = lap[Math.floor(lap.length * 0.995)] || 0;
  const blurry = score < BLUR_LIMIT && peak < 90;
  // tiles for the vision model: tall screenshots are cut into overlapping pieces so the text stays legible
  const tiles = [], th = Math.round(c.width * 1.8), step = Math.round(th * 0.85);
  for (let y = 0; y < c.height; y += step) {
    const hgt = Math.min(th, c.height - y); if (hgt < 40 && y) break;
    const t = document.createElement('canvas'); const ks = Math.min(1, 1568 / Math.max(c.width, hgt)); t.width = Math.round(c.width * ks); t.height = Math.round(hgt * ks);
    t.getContext('2d').drawImage(c, 0, y, c.width, hgt, 0, 0, t.width, t.height);
    tiles.push(t.toDataURL('image/jpeg', 0.9));
    if (y + hgt >= c.height || tiles.length >= 8) break;
  }
  return { blurry, score: Math.max(score, peak), tiles, ocrCanvas: c };
}
export const EXTRACT_PROMPT = `You read social-media analytics screenshots from any platform (YouTube Studio, TikTok, Instagram, Facebook, Snapchat, X, Kick, Twitch, LinkedIn…) and any screen (one post, retention, traffic sources, audience, account overview). Several images may be pieces of one tall screenshot, top to bottom. Return only JSON:
{"platform":"youtube|tiktok|instagram|other","platformName":"","kind":"post|retention|overview","channel":"","post":"","dateRange":"","postedAt":"","videoLength":"<duration as shown or empty>","metrics":{"<key>":{"raw":"<text exactly as shown>","unclear":false}},"extra":[{"group":"<section heading, e.g. Traffic source, Audience, Gender, Age, Top countries>","label":"<label as shown>","raw":"<value exactly as shown>","unclear":false}],"retention":[{"t":<seconds>,"pct":<percent>}]|null,"notes":""}
Metric keys — youtube: views, engagedViews, stayedToWatch ("Viewed" share in "Viewed vs swiped away"), avgPctViewed, avgViewDuration, likes, comments, shares, subscribers. tiktok: views, avgWatchTime, watchedFull, likes, comments, shares, saves, newFollowers. instagram: views, reach, skipRate, avgWatchTime, likes, comments, shares, saves, follows. other: views, reach, impressions, avgWatchTime, watchedFull (completion rate), likes (or reactions), comments, shares, saves, follows.
Put EVERY other number on screen in "extra" (traffic sources with %, audience splits, followers vs non-followers, top countries, age, gender, comparisons like "vs your typical", playlist/sound/search terms, watch time hours, revenue if shown). Don't repeat a value already in metrics.
Rules: copy only what is printed. If a number is cut off, blurry or ambiguous, set "unclear": true. Leave out what isn't shown. Never estimate values from the shape of a graph; give retention points only where the chart prints labelled values, else null. Use keys of the detected platform only.`;
async function extractHosted(tiles) {
  const r = await netFetch(`${HOSTED}/vision`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-clipd-owner': await installKey() }, body: JSON.stringify({ tiles: tiles.map((d) => d.split(',')[1]) }) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 503) throw new Error('not-configured');
  if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j.data;
}
async function extract(tiles) {
  const s = state.settings;
  const r = await netFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': s.claudeKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: s.claudeModel || 'claude-opus-5-5', max_tokens: 4000, system: EXTRACT_PROMPT,
      messages: [{ role: 'user', content: [...tiles.map((d) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: d.split(',')[1] } })), { type: 'text', text: tiles.length > 1 ? `These ${tiles.length} images are one screenshot, top to bottom. Read all of it.` : 'Read this screenshot.' }] }] }),
  });
  if (!r.ok) throw new Error(`request failed (${r.status})`);
  const txt = (await r.json()).content?.map((c) => c.text || '').join('') || '';
  const j = txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1);
  return JSON.parse(j);
}
// Your own Short's metrics through the YouTube Analytics API (read-only scope). "Stayed to watch" is not in the API.
async function pullYouTube(id) {
  const end = new Date().toISOString().slice(0, 10);
  const q = new URLSearchParams({ ids: 'channel==MINE', startDate: '2005-01-01', endDate: end, filters: `video==${id}`, metrics: 'views,engagedViews,averageViewPercentage,averageViewDuration,likes,comments,shares,subscribersGained' });
  const r = await yt().api('https://youtubeanalytics.googleapis.com/v2/reports?' + q);
  if (!r.ok) throw new Error(r.error || 'request failed');
  const row = r.data?.rows?.[0];
  if (!row) throw new Error('no data for that video on your channel (it may not be yours, or it is too new)');
  const v = Object.fromEntries(r.data.columnHeaders.map((c, i) => [c.name, row[i]]));
  const map = { views: v.views, engagedViews: v.engagedViews, avgPctViewed: v.averageViewPercentage != null ? Math.round(v.averageViewPercentage * 10) / 10 : null, avgViewDuration: v.averageViewDuration, likes: v.likes, comments: v.comments, shares: v.shares, subscribers: v.subscribersGained };
  const rec = toRecord({ platform: 'youtube', kind: 'post', post: `https://youtube.com/shorts/${id}`, dateRange: `Lifetime to ${end}`, metrics: Object.fromEntries(Object.entries(map).filter(([, x]) => x != null).map(([k, x]) => [k, { raw: String(x) }])) }, { source: 'api' });
  for (const m of Object.values(rec.metrics)) if (m.status === 'ok') m.source = 'api';
  return rec;
}
