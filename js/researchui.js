// Research Agent: analyses every Short on the channels you pick (long videos are left out) and watches them, 24/7 on Clipd's server (every 3 hours, straight away when a channel
// is added, weekly digest on Mondays), and reports patterns in what did well. Public metadata only (titles, public view counts, upload dates):
// it never downloads videos, never edits, never posts. Findings are patterns to test, not guarantees.
import { h, icon, toast, ago, modal, uid } from './ui.js';
import { netFetch, installKey, HOSTED } from './store.js';

async function call(action, body = {}) {
  const r = await netFetch(`${HOSTED}/research`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-clipd-owner': await installKey() }, body: JSON.stringify({ action, ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { const e = new Error(j.error || `HTTP ${r.status}`); e.status = r.status; throw e; }
  return j;
}
const CONF = { medium: 'Medium confidence', low: 'Low confidence — a hint to test' };
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const fmt = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}K` : String(Math.round(n || 0)));
const isoSec = (d) => { const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(d || '') || []; return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0); };
const STALE = 24 * 36e5, MAX = 5000;

// Every upload on a public channel, read with the user's own YouTube sign-in through the official Data API
// (uploads playlist + video details: title, date, public counts, length). Metadata only; nothing is downloaded.
async function canScan() { try { return !!(await window.native?.yt?.status?.())?.connected; } catch { return false; } }
async function readUploads(cid, onCount) {
  const api = async (u) => { const r = await window.native.yt.api(u); if (!r.ok) throw new Error(r.error || `YouTube API: HTTP ${r.status}`); return r.data; };
  const out = []; let tok = '';
  do {
    const pl = await api(`https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&maxResults=50&playlistId=UU${cid.slice(2)}${tok ? `&pageToken=${tok}` : ''}`);
    const ids = (pl.items || []).map((i) => i.contentDetails?.videoId).filter(Boolean);
    if (ids.length) {
      const vj = await api(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,contentDetails&id=${ids.join(',')}`);
      for (const v of vj.items || []) out.push({ id: v.id, title: v.snippet?.title || '', published: v.snippet?.publishedAt, views: +v.statistics?.viewCount || 0, likes: v.statistics?.likeCount ?? null, comments: v.statistics?.commentCount ?? null, duration: isoSec(v.contentDetails?.duration) || null, description: (v.snippet?.description || '').slice(0, 5000), tags: v.snippet?.tags || [] });
    }
    onCount?.(out.length);
    tok = pl.nextPageToken;
  } while (tok && out.length < MAX);
  return out;
}

export function researchPage(page) {
  const body = h('div', { class: 'rs-body' });
  const input = h('input', { type: 'url', class: 'grow', placeholder: 'Paste a channel link — youtube.com/@name or /channel/UC…', 'aria-label': 'Channel link' });
  const addBtn = h('button', { class: 'btn primary sm', onclick: () => addSource() }, icon('plus', 14), 'Watch');
  input.addEventListener('keydown', (e) => e.key === 'Enter' && addSource());
  let st = null, busy = false, scanOk = false, autoDone = false;
  const scanning = {};
  canScan().then((v) => { scanOk = v; if (st) { draw(); autoScan(); } });

  // read every upload, hand it to the agent, which rebuilds the report and findings
  async function scan(c, quiet) {
    if (scanning[c.channel_id]) return;
    scanning[c.channel_id] = 'Reading uploads…'; if (st) draw();
    try {
      const videos = await readUploads(c.channel_id, (n) => { scanning[c.channel_id] = `Reading uploads… ${n.toLocaleString()}`; const el = body.querySelector(`[data-scan="${c.channel_id}"]`); if (el) el.textContent = scanning[c.channel_id]; });
      scanning[c.channel_id] = `Analysing ${videos.length.toLocaleString()} videos…`; draw();
      const r = await call('ingest', { channelId: c.channel_id, videos });
      if (!quiet || r.added) toast(`${c.title}: analysed ${(r.shorts ?? r.stored).toLocaleString()} Shorts${r.added ? ` · ${r.added} new finding${r.added > 1 ? 's' : ''}` : ''}`, 'ok', 5000);
    } catch (e) { if (!quiet) toast(`${c.title}: ${e.message}`, 'error', 6000); }
    finally { delete scanning[c.channel_id]; }
    await load();
  }
  // once per visit: channels never scanned in full, or not in the last 24 hours
  async function autoScan() {
    if (autoDone || !scanOk || !st) return; autoDone = true;
    for (const c of st.sources.filter((x) => !x.full_scan_at || Date.now() - Date.parse(x.full_scan_at) > STALE)) await scan(c, true);
  }

  async function load(first) {
    try {
      try { st = await call('status'); }
      catch (e) { if (e.status !== 404) throw e; await call('register'); st = await call('status'); }
      draw(); autoScan();
    } catch (e) {
      body.replaceChildren(h('div', { class: 'empty' }, icon('info', 24), h('h3', {}, 'Can’t reach the Research Agent'), h('p', { class: 'muted' }, /^net|fetch|Failed/i.test(e.message) ? 'Check your internet connection and try again.' : e.message),
        h('button', { class: 'btn ghost sm', onclick: () => load() }, 'Try again')));
      if (first) return;
    }
  }
  async function addSource() {
    const url = input.value.trim(); if (!url || busy) return input.focus();
    busy = true; addBtn.disabled = true; addBtn.lastChild.textContent = 'Checking…';
    let added = null;
    try { const r = await call('addSource', { url }); added = r.source; input.value = ''; toast(r.check?.added ? `${r.source.title}: ${r.check.added} finding${r.check.added > 1 ? 's' : ''} right away` : `Watching ${r.source.title} — first check done`, 'ok', 5000); await load(); }
    catch (e) { toast(e.message, 'error', 6000); }
    finally { busy = false; addBtn.disabled = false; addBtn.lastChild.textContent = 'Watch'; }
    if (added && scanOk) await scan({ channel_id: added.channel_id, title: added.title });
  }
  async function runNow(btn) {
    btn.disabled = true; btn.lastChild.textContent = 'Researching…';
    try {
      const r = await call('run', { requestId: uid() + uid() });
      toast(r.skipped ? 'Already ran just now' : r.added ? `${r.added} new finding${r.added > 1 ? 's' : ''}` : r.errors?.length ? `Finished with problems: ${r.errors[0]}` : 'No new patterns yet — the agent keeps watching', r.errors?.length ? 'error' : 'ok', 6000);
      await load();
      if (scanOk) for (const c of st.sources.filter((x) => !x.full_scan_at || Date.now() - Date.parse(x.full_scan_at) > STALE)) await scan(c, true);
    } catch (e) { toast(e.message, 'error', 6000); btn.disabled = false; btn.lastChild.textContent = 'Run now'; }
  }

  /* ---------- per-channel report: what works now and what doesn't, per content type ---------- */
  const ext = (link) => (e) => { if (window.native?.openExternal) { e.preventDefault(); window.native.openExternal(link); } };
  const vidLink = (v) => h('a', { class: 'rs-link', href: v.link, target: '_blank', rel: 'noopener', onclick: ext(v.link) }, h('span', {}, v.title || 'Untitled'), h('span', { class: 'muted mono' }, `${fmt(v.views)} · ${v.x}×`));
  function patItem(p, good) {
    return h('li', { class: 'rs-pat' },
      h('div', { class: 'row between' }, h('span', { class: 'strong small' }, p.label), h('span', { class: `rs-lift ${good ? 'up' : 'down'}` }, `${p.lift}×`)),
      h('div', { class: 'muted small' }, `${p.with} with it vs ${p.without} without${p.before != null ? ` · before: ${p.before}×` : ''} · ${p.confidence === 'medium' ? 'medium confidence' : 'low confidence'}`),
      good ? h('div', { class: 'small rs-try' }, h('b', {}, 'Try: '), p.next) : null);
  }
  function typeBody(t) {
    if (!t || t.note || !t.works) return h('div', { class: 'muted small rs-note' }, t?.note || 'Not enough videos of this type to compare yet.');
    const stats = [`Now = ${t.window} (${t.nowCount} videos)`, `median ${fmt(t.medianViewsNow)} views`, t.likeRate != null ? `${t.likeRate}% like rate` : null, t.bestLength ? `best length: ${t.bestLength.label} (${t.bestLength.x}×)` : null].filter(Boolean).join(' · ');
    const col = (title, list, good, empty) => h('div', { class: 'rs-col' }, h('div', { class: `fd-lbl ${good ? 'rs-good' : 'rs-bad'}` }, title),
      list.length ? h('ul', { class: 'rs-pats' }, list.map((p) => patItem(p, good))) : h('div', { class: 'muted small' }, empty));
    const trend = [t.rising?.length ? `Rising: ${t.rising.map((x) => x.label).join(', ')}` : null, t.fading?.length ? `Fading: ${t.fading.map((x) => `${x.label} (was ${x.before}×, now ${x.lift}×)`).join(', ')}` : null].filter(Boolean);
    return h('div', { class: 'rs-type' },
      h('div', { class: 'muted small' }, stats),
      h('div', { class: 'rs-cols' }, col('What works now', t.works, true, 'Nothing stands out above the channel’s usual yet.'), col('What doesn’t work now', t.doesnt, false, 'Nothing clearly underperforms right now.')),
      trend.length ? h('div', { class: 'rs-trend small' }, icon('history', 13), h('span', {}, trend.join(' · '))) : null,
      t.lengths?.some((l) => l.x != null) ? h('div', { class: 'rs-lens' }, t.lengths.map((l) => h('div', { class: `rs-len ${t.bestLength?.key === l.key ? 'on' : ''}`, title: `${l.n} videos` }, h('span', { class: 'small' }, l.label), h('span', { class: 'mono small' }, l.x != null ? `${l.x}×` : '—')))) : null,
      h('details', { class: 'rs-more' }, h('summary', {}, 'Best and weakest videos right now'),
        h('div', { class: 'fd-lbl' }, 'Best'), (t.top || []).map(vidLink), h('div', { class: 'fd-lbl', style: { marginTop: '8px' } }, 'Weakest'), (t.bottom || []).map(vidLink)));
  }
  function channelCard(c) {
    const rep = st.reports?.find((r) => r.channel_id === c.channel_id), r = rep?.body;
    const full = c.full_scan_at && Date.now() - Date.parse(c.full_scan_at) < 30 * 864e5;
    const scanBtn = scanOk ? h('button', { class: 'btn ghost sm', disabled: !!scanning[c.channel_id], onclick: () => scan(c) }, icon('search', 13), full ? 'Rescan' : 'Analyse every Short') : null;
    const head = h('div', { class: 'row between rs-chead' }, h('div', { class: 'grow' }, h('div', { class: 'strong' }, c.title),
      h('div', { class: 'muted small', 'data-scan': c.channel_id }, scanning[c.channel_id] || (r ? `Analysed ${r.shortsCount.toLocaleString()} Shorts${r.longCount ? ` · ${r.longCount.toLocaleString()} long videos skipped` : ''} · ${full ? `every upload, scanned ${ago(Date.parse(c.full_scan_at))}` : 'latest 15 uploads only'} · updated ${ago(Date.parse(rep.updated_at))}` : 'No report yet'))), scanBtn);
    if (!r) return h('article', { class: 'rs-card rs-report' }, head);
    const pane = h('div', {}, typeBody(r.shorts));
    const hint = full ? null : h('div', { class: 'rs-hint small' }, icon('info', 13), h('span', {}, scanOk ? 'This report uses the Shorts among the latest 15 uploads. “Analyse every Short” reads the whole channel.' : window.native?.web || window.native?.mobile ? 'This report uses the Shorts among the latest 15 uploads. To analyse every Short, open the channel in the Clipd desktop app with your YouTube account connected — the full report then shows here too.' : 'This report uses the Shorts among the latest 15 uploads. Connect your YouTube account on the Channel page to analyse every Short on the channel.'));
    return h('article', { class: 'rs-card rs-report rise' }, head, pane, hint, h('div', { class: 'muted small' }, r.caveat));
  }

  function findingCard(f) {
    const b = f.body || {};
    return h('article', { class: 'rs-card rise' },
      h('div', { class: 'row between' }, h('div', { class: 'strong' }, f.title), h('span', { class: `rs-conf ${f.confidence}` }, CONF[f.confidence] || f.confidence)),
      h('div', { class: 'muted small' }, [b.source, `${b.strong} vs ${b.weak}`, b.sample ? `${b.sample.shorts} ${b.type === 'long' ? 'long videos' : 'Shorts'} compared` : null, ago(Date.parse(f.created_at))].filter(Boolean).join(' · ')),
      h('div', { class: 'rs-test' }, icon('bolt', 14), h('span', {}, h('b', {}, 'Try next: '), b.nextTest)),
      b.evidence?.length ? h('div', { class: 'rs-ev' }, h('div', { class: 'fd-lbl' }, 'Examples that did well'), b.evidence.map((v) => h('a', { class: 'rs-link', href: v.link, target: '_blank', rel: 'noopener', onclick: (e) => { if (window.native) { e.preventDefault(); window.native.openExternal(v.link); } } }, h('span', {}, v.title), h('span', { class: 'muted mono' }, v.x != null ? `${fmt(v.views)} · ${v.x}× usual` : `${Number(v.viewsPerDay).toLocaleString()}/day`)))) : null,
      b.counterexamples?.length ? h('details', { class: 'rs-more' }, h('summary', {}, 'Counterexamples'), b.counterexamples.map((v) => h('div', { class: 'rs-link' }, h('span', {}, v.title), h('span', { class: 'muted small' }, v.why)))) : null,
      h('div', { class: 'muted small' }, b.caveat));
  }

  function checkLine(c) {
    if (c.error) return h('div', { class: 'rs-chk' }, h('span', { class: 'rs-dot err' }), h('div', { class: 'grow' }, h('div', { class: 'strong small' }, c.source), h('div', { class: 'small rs-err' }, c.error)));
    const nums = c.uploads != null
      ? [`${(c.shorts || 0).toLocaleString()} Shorts analysed${c.long ? ` (${c.long.toLocaleString()} long videos skipped)` : ''}`, c.fresh ? `${c.fresh} new pattern${c.fresh > 1 ? 's' : ''}` : c.patterns ? `${c.patterns} pattern${c.patterns > 1 ? 's' : ''} working now` : null, c.standouts ? `${c.standouts} standout video${c.standouts > 1 ? 's' : ''}` : null].filter(Boolean).join(' · ')
      : `${c.compared} Shorts compared`;
    const note = c.compared != null && c.compared < 6 ? 'Not enough Shorts older than 3 days to compare yet — it keeps checking as new ones come out.'
      : !c.patterns ? 'Nothing stands clearly above the channel’s usual right now — see the report below for what underperforms.' : null;
    return h('div', { class: 'rs-chk' }, h('span', { class: `rs-dot ${c.fresh || c.newStandouts ? 'idle' : 'ok'}` }), h('div', { class: 'grow' }, h('div', { class: 'strong small' }, c.source), h('div', { class: 'muted small' }, nums), note ? h('div', { class: 'muted small' }, note) : null));
  }
  function latestCheck(runs) {
    const r = runs.find((x) => x.report?.length);
    if (!r) return null;
    const label = String(r.period).startsWith('add:') ? 'First check' : r.kind === 'manual' ? 'Run now' : 'Scheduled check';
    return h('section', { class: 'rs-sec' }, h('div', { class: 'shelf-head' }, h('h2', {}, 'Latest check'), h('span', { class: 'muted small' }, `${label} · ${ago(Date.parse(r.finished_at || r.started_at))}`)),
      h('div', { class: 'rs-checks' }, r.report.map(checkLine)));
  }

  /* ---------- niche playbook: hashtags, titles, length and posting time across every watched channel ---------- */
  const copy = async (text, what) => { try { await navigator.clipboard.writeText(text); toast(`${what} copied`, 'ok'); } catch { toast('Couldn’t copy', 'error'); } };
  const lift = (x, good) => h('span', { class: `rs-lift ${good ? 'up' : 'down'}` }, `${x}×`);
  const grid = (rows, best) => h('div', { class: 'rs-lens' }, rows.map((l) => h('div', { class: `rs-len ${best && best.label === l.label ? 'on' : ''}`, title: `${l.n} Shorts` }, h('span', { class: 'small' }, l.label.split(' (')[0]), h('span', { class: 'mono small' }, l.x != null ? `${l.x}×` : '—'))));
  // one input for the whole visit, so a redraw never wipes what's being typed
  let nicheDirty = false;
  const niche = h('input', { type: 'text', class: 'grow', maxlength: 80, placeholder: 'Your niche — e.g. podcast clips, gaming, fitness', 'aria-label': 'Your niche', oninput: () => { nicheDirty = true; } });
  const save = h('button', { class: 'btn ghost sm', onclick: async () => {
    save.disabled = true;
    try { await call('setNiche', { niche: niche.value }); nicheDirty = false; toast('Niche saved — playbook rebuilt', 'ok'); await load(); }
    catch (er) { toast(er.message, 'error'); } finally { save.disabled = false; }
  } }, 'Save');
  niche.addEventListener('keydown', (e) => e.key === 'Enter' && save.click());
  function playbookSec(s) {
    const pb = s.playbook;
    if (!nicheDirty) niche.value = s.niche || '';
    const head = h('div', { class: 'shelf-head' }, h('h2', {}, 'Niche playbook'), h('span', { class: 'muted small' }, pb?.updated ? `Updated ${ago(Date.parse(pb.updated))} · rebuilt on the server every 3 hours` : 'Rebuilt on the server every 3 hours'));
    const nicheRow = h('div', { class: 'fd-link rs-add' }, icon('badge', 16), niche, save);
    if (!pb || pb.note) return h('section', { class: 'rs-sec' }, head, nicheRow, h('div', { class: 'muted small rs-note' }, pb?.note || 'Add channels in your niche — the playbook shows the hashtags, titles, length and posting time that do best across them.'));
    const tags = pb.hashtags || {}, t = pb.titles || {}, p = pb.posting || {};
    const chip = (x, good) => h('button', { class: `rs-tag ${good ? 'up' : 'down'}`, title: `${x.n} Shorts · ${x.channels || 1} channel${(x.channels || 1) > 1 ? 's' : ''}`, onclick: () => copy(x.tag, x.tag) }, h('span', {}, x.tag), h('span', { class: 'mono' }, `${x.lift}×`));
    const card = (title, ...kids) => h('div', { class: 'rs-col' }, h('div', { class: 'fd-lbl' }, title), ...kids);
    return h('section', { class: 'rs-sec' }, head, nicheRow,
      h('article', { class: 'rs-card rs-report rise' },
        h('div', { class: 'muted small' }, `${pb.shorts} Shorts from ${pb.channels} channel${pb.channels > 1 ? 's' : ''} · ${pb.window}`),
        pb.checklist?.length ? h('div', { class: 'rs-check' }, h('div', { class: 'row between' }, h('div', { class: 'fd-lbl' }, 'For your next Short'), h('button', { class: 'link-btn', onclick: () => copy(pb.checklist.join('\n'), 'Checklist') }, 'Copy')),
          h('ul', {}, pb.checklist.map((c) => h('li', { class: 'small' }, c)))) : null,
        h('div', { class: 'rs-cols' },
          card('Hashtags to use',
            tags.use?.length ? h('div', { class: 'rs-tags' }, tags.use.map((x) => chip(x, true))) : h('div', { class: 'muted small' }, 'No hashtag clearly beats the usual yet.'),
            tags.use?.length ? h('button', { class: 'btn ghost xs', onclick: () => copy(tags.use.map((x) => x.tag).join(' '), 'Hashtags') }, icon('copy', 12), 'Copy hashtags') : null,
            h('div', { class: 'muted small' }, `${tags.coverage ?? 0}% of these Shorts use hashtags${tags.noHashtags != null ? ` · Shorts with none: ${tags.noHashtags}× the usual` : ''}`)),
          card('Hashtags below the usual',
            tags.skip?.length ? h('div', { class: 'rs-tags' }, tags.skip.map((x) => chip(x, false))) : h('div', { class: 'muted small' }, 'None clearly below the usual.'),
            pb.keywords?.length ? h('div', {}, h('div', { class: 'fd-lbl', style: { marginTop: '8px' } }, 'Keyword tags that do well'), h('div', { class: 'rs-tags' }, pb.keywords.map((x) => chip(x, true)))) : null)),
        h('div', { class: 'rs-cols' },
          card('Titles that work', t.works?.length ? h('ul', { class: 'rs-pats' }, t.works.map((x) => h('li', { class: 'rs-pat' }, h('div', { class: 'row between' }, h('span', { class: 'strong small' }, x.label), lift(x.lift, true)), h('div', { class: 'small rs-try' }, h('b', {}, 'Try: '), x.next)))) : h('div', { class: 'muted small' }, 'No title pattern clearly beats the usual yet.')),
          card('Titles below the usual', t.doesnt?.length ? h('ul', { class: 'rs-pats' }, t.doesnt.map((x) => h('li', { class: 'rs-pat' }, h('div', { class: 'row between' }, h('span', { class: 'strong small' }, x.label), lift(x.lift, false))))) : h('div', { class: 'muted small' }, 'Nothing clearly underperforms.'))),
        h('div', { class: 'fd-lbl' }, 'Title length'), grid(t.lengths || [], t.best),
        h('div', { class: 'fd-lbl' }, 'Short length'), grid(pb.length?.lengths || [], pb.length?.best),
        h('div', { class: 'fd-lbl' }, `Best day · ${p.zone || 'South Africa time'}`), grid(p.days || [], p.bestDay),
        h('div', { class: 'fd-lbl' }, 'Best time'), grid(p.times || [], p.bestTime),
        t.examples?.length ? h('details', { class: 'rs-more' }, h('summary', {}, 'Top Shorts to learn from'), t.examples.map((v) => vidLink({ ...v, title: `${v.title} — ${v.channel}` }))) : null,
        h('div', { class: 'muted small' }, pb.caveat)));
  }

  function draw() {
    const s = st, runs = s.runs || [];
    const health = s.paused ? ['paused', 'Paused'] : s.lastError && (!s.lastSuccess || Date.parse(s.lastErrorAt) > Date.parse(s.lastSuccess)) ? ['err', 'Last run had a problem'] : s.lastSuccess ? ['ok', 'Running'] : ['idle', s.sources.length ? 'Waiting for first run' : 'Add a channel to start'];
    const runBtn = h('button', { class: 'btn ghost sm', disabled: !s.sources.length, onclick: (e) => runNow(e.currentTarget) }, icon('play', 13), 'Run now');
    body.replaceChildren(
      // status strip
      h('section', { class: 'rs-status rise' },
        h('div', { class: `rs-dot ${health[0]}` }), h('div', { class: 'grow' }, h('div', { class: 'strong' }, health[1]),
          h('div', { class: 'muted small' }, s.paused ? 'The agent won’t check your channels until you resume it.' : `Runs on Clipd’s server — your laptop and phone can be off · next check ${when(s.nextRun)} · last success ${s.lastSuccess ? ago(Date.parse(s.lastSuccess)) : 'never'} · source: ${s.via}`),
          health[0] === 'err' ? h('div', { class: 'small rs-err' }, s.lastError) : null),
        runBtn,
        h('button', { class: 'btn ghost sm', onclick: async () => { await call(s.paused ? 'resume' : 'pause'); await load(); } }, icon(s.paused ? 'play' : 'pause', 13), s.paused ? 'Resume' : 'Pause')),
      // alerts
      s.alerts?.length ? h('section', { class: 'rs-sec' }, h('div', { class: 'shelf-head' }, h('h2', {}, 'New since you last looked'), h('button', { class: 'link-btn', onclick: async () => { await call('ackAlerts'); await load(); } }, 'Mark all seen')),
        h('div', { class: 'stack' }, s.alerts.map((a) => h('div', { class: 'rs-alert' }, icon('bell', 14), h('span', { class: 'grow' }, a.text), a.link ? h('button', { class: 'btn ghost xs', onclick: () => (window.native ? window.native.openExternal(a.link) : open(a.link)) }, 'Open') : null, h('span', { class: 'muted small' }, ago(Date.parse(a.created_at))))))) : null,
      // sources
      h('section', { class: 'rs-sec' }, h('div', { class: 'shelf-head' }, h('h2', {}, 'Channels the agent watches'), h('span', { class: 'muted small' }, `${s.sources.length} of 20`)),
        h('div', { class: 'fd-link rs-add' }, icon('youtube', 18), input, addBtn),
        s.sources.length ? h('div', { class: 'rs-sources' }, s.sources.map((c) => h('div', { class: 'rs-src' }, h('div', { class: 'grow' }, h('div', { class: 'strong small' }, c.title), h('div', { class: 'muted small' }, c.handle || c.channel_id)),
          h('button', { class: 'icon-btn sm', title: 'Stop watching', 'aria-label': `Stop watching ${c.title}`, onclick: async () => { await call('removeSource', { channelId: c.channel_id }); toast(`Stopped watching ${c.title}`); await load(); } }, icon('x', 14)))))
          : h('div', { class: 'muted small' }, 'Add creators in your niche (and your own channel). The agent researches their Shorts only — it needs at least 6 Shorts per channel to compare.')),
      playbookSec(s),
      // digest
      s.digest ? h('section', { class: 'rs-sec' }, h('div', { class: 'shelf-head' }, h('h2', {}, `Weekly digest · ${s.digest.week}`), h('span', { class: 'muted small' }, ago(Date.parse(s.digest.created_at)))),
        s.digest.body?.findings?.length ? h('ol', { class: 'rs-digest' }, s.digest.body.findings.map((f) => h('li', {}, h('b', {}, f.source ? `${f.source}: ` : ''), f.title, f.next ? h('div', { class: 'muted small' }, f.next) : null))) : h('div', { class: 'muted small' }, s.digest.body?.note || 'No new patterns this week.')) : null,
      // the most recent check, per channel, straight after it ran
      latestCheck(runs),
      s.sources.length ? h('section', { class: 'rs-sec' }, h('div', { class: 'shelf-head' }, h('h2', {}, 'What works now in Shorts'), h('span', { class: 'muted small' }, 'Long videos are left out')),
        h('div', { class: 'stack' }, s.sources.map(channelCard))) : null,
      // findings
      h('section', { class: 'rs-sec' }, h('div', { class: 'shelf-head' }, h('h2', {}, 'Findings'), h('span', { class: 'muted small' }, `${s.findings.length}`)),
        s.findings.length ? h('div', { class: 'stack' }, s.findings.map(findingCard))
          : h('div', { class: 'empty small' }, icon('search', 24), h('p', { class: 'muted' }, s.sources.length ? 'No patterns yet. Every 3 hours the agent compares each channel’s stronger and weaker Shorts and reports what the stronger ones have in common.' : 'Add a channel above — the agent checks it straight away.'))),
      // history + data
      h('section', { class: 'rs-sec' }, h('details', { class: 'rs-more' }, h('summary', {}, `Run history (${runs.length})`),
        runs.length ? h('div', { class: 'rs-runs' }, runs.map((r) => h('div', { class: 'rs-run' }, h('span', { class: `rs-dot ${r.status === 'ok' ? 'ok' : r.status === 'error' ? 'err' : 'idle'}` }), h('span', {}, String(r.period).startsWith('add:') ? `First check · ${r.report?.[0]?.source || 'new channel'}` : r.kind === 'manual' ? 'Run now' : r.kind === 'weekly' ? `Weekly ${r.period}` : 'Scheduled check'), h('span', { class: 'muted small grow' }, r.error || `${r.new_findings ?? 0} new`), h('span', { class: 'muted small' }, ago(Date.parse(r.started_at))))))
          : h('div', { class: 'muted small' }, 'No runs yet.')),
        h('div', { class: 'row gap-s', style: { marginTop: '10px' } }, h('button', { class: 'link-btn muted', onclick: () => modal('Delete research data', h('p', { class: 'muted' }, 'Removes your watched channels, findings and alerts from Clipd’s server. This can’t be undone.'),
          [{ label: 'Cancel' }, { label: 'Delete everything', primary: true, onClick: async () => { await call('deleteAll'); toast('Research data deleted', 'ok'); st = null; await load(); } }]) }, 'Delete my research data'))),
    );
  }

  page.append(h('div', { class: 'rs' },
    h('div', { class: 'fd-head rise' }, h('div', {},
      h('div', { class: 'eyebrow' }, h('span', { class: 'dot' }), 'Research Agent · runs 24/7'),
      h('h1', {}, 'What’s working in your niche'),
      h('div', { class: 'muted small' }, 'The agent analyses every Short on the channels you pick — long videos are left out — and tells you what works now and what doesn’t, with examples and one thing to test. It checks as soon as you add a channel, then every 3 hours, even when Clipd is closed. Public titles, view counts and lengths only; it never downloads, edits or posts anything.'))),
    body));
  body.replaceChildren(h('div', { class: 'muted small' }, 'Connecting to the agent…'));
  load(true);
}
