// Analytics tab: review screenshots from YouTube Studio, TikTok and Instagram, keep an experiment log,
// and get one specific test at a time. Screenshots stay on this device and can be deleted.
import { h, icon, toast, modal, ago, uid } from './ui.js';
import { state, get, put, del, netFetch } from './store.js';
import { PLATFORMS, KINDS, METRICS, HOOK_TARGET, WINDOWS, toRecord, correct, unresolved, sharpness, BLUR_LIMIT, diagnose, compare, nextTest, metricLabel, parseNumber } from './analytics.js';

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
        h('div', {}, h('div', { class: 'strong' }, r.post || r.channel || KINDS[r.kind]), h('div', { class: 'muted small' }, [KINDS[r.kind], r.dateRange, r.source === 'api' ? 'from YouTube Analytics (read-only)' : r.source === 'claude' ? 'read from screenshot, reviewed' : 'typed by you', `saved ${ago(r.savedAt)}`].filter(Boolean).join(' · '))),
        h('div', { class: 'row gap-xs' },
          r.blobKey ? h('button', { class: 'btn ghost xs', onclick: () => viewShot(r) }, 'Screenshot') : null,
          h('button', { class: 'btn ghost xs', onclick: () => review(r, true) }, 'Edit'),
          h('button', { class: 'icon-btn sm', title: 'Delete record and screenshot', 'aria-label': 'Delete', onclick: () => removeRecord(r) }, icon('trash', 14)))),
      h('div', { class: 'an2-metrics' }, shown.map(([k, l]) => { const m = r.metrics[k]; return h('div', { class: `an2-m ${m.status}` }, h('span', {}, l), h('b', {}, m.status === 'ok' ? fmtV(r.platform, k, m.value) : 'unclear'), m.source === 'corrected' ? h('i', { title: `Read as ${m.read}` }, 'corrected') : null); })),
      r.retention ? h('div', { class: 'muted small' }, `Retention: ${r.retention.length} points read from the chart's labels`) : null,
      h('div', { class: 'an2-diag' },
        h('div', {}, h('span', { class: 'fd-lbl' }, 'Diagnosis'), h('div', {}, d.finding)),
        d.evidence ? h('div', { class: 'muted small' }, 'Based on: ', h('b', {}, d.evidence)) : null,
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
    for (const f of files.filter((x) => x.type.startsWith('image/'))) {
      const blobKey = 'as_' + uid();
      await put('blobs', blobKey, f);
      const { blurry, score, dataURL } = await inspect(f);
      let rec;
      if (state.settings.claudeKey) {
        const t = toast('Reading the screenshot…', 'info', 30000);
        try { rec = toRecord(await extract(dataURL), { blurry, source: 'claude' }); for (const m of Object.values(rec.metrics)) if (m.source === 'claude') m.source = 'extracted'; }
        catch (e) { toast(`Couldn’t read it automatically (${e.message}). Type the numbers instead.`, 'error', 6000); }
        t?.remove?.();
      }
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
        r.source === 'manual' && r.blobKey && !state.settings.claudeKey ? h('div', { class: 'muted small' }, 'Automatic reading needs a Claude key in Settings. Type the numbers you can see; leave the rest blank.') : null,
        h('div', { class: 'grid2' }, h('div', { class: 'field' }, h('label', {}, 'Platform'), sel('platform', PLATFORMS)), h('div', { class: 'field' }, h('label', {}, 'Screenshot of'), sel('kind', KINDS))),
        h('div', { class: 'grid2' }, h('div', { class: 'field' }, h('label', {}, 'Channel / account'), txt('channel', '@handle')), h('div', { class: 'field' }, h('label', {}, 'Post'), txt('post', 'Title or link'))),
        h('div', { class: 'field' }, h('label', {}, 'Date range'), txt('dateRange', 'e.g. First 7 days')),
        h('div', { class: 'an2-mgrid' }, METRICS[r.platform].map(([k, l, unit]) => {
          const m = r.metrics[k];
          const inp = h('input', { class: `mono ${m.status}`, value: m.value ?? '', placeholder: m.status === 'unclear' ? (m.read ? `read “${m.read}”?` : 'unclear') : 'not shown', onchange: (e) => { correct(r, k, e.target.value.trim()); drawFields(); } });
          return h('div', { class: 'field' }, h('label', {}, l, unit === 'pct' ? ' (%)' : '', h('span', { class: `an2-st ${m.status}` }, { ok: m.source === 'corrected' ? 'corrected' : m.source === 'api' ? 'API' : 'read', unclear: 'unclear', missing: 'missing' }[m.status])), inp);
        })),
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
      h('div', { class: 'muted small' }, 'Paste or upload screenshots from YouTube Studio, TikTok or Instagram. You review every number before it’s saved. Screenshots stay on this device.')),
      h('button', { class: 'btn primary sm', onclick: () => fileIn.click() }, icon('upload', 15), 'Add screenshot')),
    tabs, body, fileIn));
  drawTabs(); draw();
  return { addImages };
}

/* ---------- helpers ---------- */
async function inspect(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const ctx = c.getContext('2d'); ctx.drawImage(bmp, 0, 0, c.width, c.height);
  // sharpness on a ≤800 px grey copy (screens scaled the same way score alike)
  const s = Math.min(1, 800 / Math.max(c.width, c.height)), w = Math.max(3, Math.round(c.width * s)), hh = Math.max(3, Math.round(c.height * s));
  const g = document.createElement('canvas'); g.width = w; g.height = hh; const gx = g.getContext('2d'); gx.drawImage(c, 0, 0, w, hh);
  const px = gx.getImageData(0, 0, w, hh).data, grey = new Float32Array(w * hh);
  for (let i = 0; i < grey.length; i++) grey[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  const score = sharpness(grey, w, hh);
  return { blurry: score < BLUR_LIMIT, score, dataURL: c.toDataURL('image/png') };
}
export const EXTRACT_PROMPT = `You read analytics screenshots from YouTube Studio, TikTok or Instagram. Return only JSON:
{"platform":"youtube|tiktok|instagram","kind":"post|retention|overview","channel":"","post":"","dateRange":"","metrics":{"<key>":{"raw":"<text exactly as shown>","unclear":false}},"retention":[{"t":<seconds>,"pct":<percent>}]|null,"notes":""}
Metric keys — youtube: views, engagedViews, stayedToWatch ("Viewed" share in "Viewed vs swiped away"), avgPctViewed, avgViewDuration, likes, comments, shares, subscribers. tiktok: views, avgWatchTime, watchedFull, likes, comments, shares, saves, newFollowers. instagram: views, reach, skipRate, avgWatchTime, likes, comments, shares, saves, follows.
Rules: copy only numbers printed on screen. If a number is cut off, blurry or ambiguous, set "unclear": true. Leave out metrics that are not shown. Never estimate values from the shape of a graph; give retention points only where the chart prints labelled values, else null. Don't add a metric from another platform.`;
async function extract(dataURL) {
  const s = state.settings;
  const r = await netFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': s.claudeKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: s.claudeModel || 'claude-opus-5-5', max_tokens: 2000, system: EXTRACT_PROMPT,
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: dataURL.split(',')[1] } }, { type: 'text', text: 'Read this screenshot.' }] }] }),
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
