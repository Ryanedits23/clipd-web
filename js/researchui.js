// Research Agent: watches the channels you pick, 24/7 on Clipd's server (every 3 hours, straight away when a channel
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

export function researchPage(page) {
  const body = h('div', { class: 'rs-body' });
  const input = h('input', { type: 'url', class: 'grow', placeholder: 'Paste a channel link — youtube.com/@name or /channel/UC…', 'aria-label': 'Channel link' });
  const addBtn = h('button', { class: 'btn primary sm', onclick: () => addSource() }, icon('plus', 14), 'Watch');
  input.addEventListener('keydown', (e) => e.key === 'Enter' && addSource());
  let st = null, busy = false;

  async function load(first) {
    try {
      try { st = await call('status'); }
      catch (e) { if (e.status !== 404) throw e; await call('register'); st = await call('status'); }
      draw();
    } catch (e) {
      body.replaceChildren(h('div', { class: 'empty' }, icon('info', 24), h('h3', {}, 'Can’t reach the Research Agent'), h('p', { class: 'muted' }, /^net|fetch|Failed/i.test(e.message) ? 'Check your internet connection and try again.' : e.message),
        h('button', { class: 'btn ghost sm', onclick: () => load() }, 'Try again')));
      if (first) return;
    }
  }
  async function addSource() {
    const url = input.value.trim(); if (!url || busy) return input.focus();
    busy = true; addBtn.disabled = true; addBtn.lastChild.textContent = 'Checking…';
    try { const r = await call('addSource', { url }); input.value = ''; toast(r.check?.added ? `${r.source.title}: ${r.check.added} finding${r.check.added > 1 ? 's' : ''} right away` : `Watching ${r.source.title} — first check done`, 'ok', 5000); await load(); }
    catch (e) { toast(e.message, 'error', 6000); }
    finally { busy = false; addBtn.disabled = false; addBtn.lastChild.textContent = 'Watch'; }
  }
  async function runNow(btn) {
    btn.disabled = true; btn.lastChild.textContent = 'Researching…';
    try {
      const r = await call('run', { requestId: uid() + uid() });
      toast(r.skipped ? 'Already ran just now' : r.added ? `${r.added} new finding${r.added > 1 ? 's' : ''}` : r.errors?.length ? `Finished with problems: ${r.errors[0]}` : 'No new patterns yet — the agent keeps watching', r.errors?.length ? 'error' : 'ok', 6000);
      await load();
    } catch (e) { toast(e.message, 'error', 6000); btn.disabled = false; btn.lastChild.textContent = 'Run now'; }
  }

  function findingCard(f) {
    const b = f.body || {};
    return h('article', { class: 'rs-card rise' },
      h('div', { class: 'row between' }, h('div', { class: 'strong' }, f.title), h('span', { class: `rs-conf ${f.confidence}` }, CONF[f.confidence] || f.confidence)),
      h('div', { class: 'muted small' }, [b.source, `${b.strong} vs ${b.weak}`, b.sample ? `${b.sample.shorts} Shorts compared` : null, ago(Date.parse(f.created_at))].filter(Boolean).join(' · ')),
      h('div', { class: 'rs-test' }, icon('bolt', 14), h('span', {}, h('b', {}, 'Try next: '), b.nextTest)),
      b.evidence?.length ? h('div', { class: 'rs-ev' }, h('div', { class: 'fd-lbl' }, 'Examples that did well'), b.evidence.map((v) => h('a', { class: 'rs-link', href: v.link, target: '_blank', rel: 'noopener', onclick: (e) => { if (window.native) { e.preventDefault(); window.native.openExternal(v.link); } } }, h('span', {}, v.title), h('span', { class: 'muted mono' }, `${Number(v.viewsPerDay).toLocaleString()}/day`)))) : null,
      b.counterexamples?.length ? h('details', { class: 'rs-more' }, h('summary', {}, 'Counterexamples'), b.counterexamples.map((v) => h('div', { class: 'rs-link' }, h('span', {}, v.title), h('span', { class: 'muted small' }, v.why)))) : null,
      h('div', { class: 'muted small' }, b.caveat));
  }

  function checkLine(c) {
    if (c.error) return h('div', { class: 'rs-chk' }, h('span', { class: 'rs-dot err' }), h('div', { class: 'grow' }, h('div', { class: 'strong small' }, c.source), h('div', { class: 'small rs-err' }, c.error)));
    const nums = [`${c.compared} Short${c.compared === 1 ? '' : 's'} compared of ${c.uploads} recent uploads`, c.fresh ? `${c.fresh} new pattern${c.fresh > 1 ? 's' : ''}` : c.patterns ? `${c.patterns} pattern${c.patterns > 1 ? 's' : ''} (already shown)` : null, c.standouts ? `${c.standouts} standout video${c.standouts > 1 ? 's' : ''}` : null].filter(Boolean).join(' · ');
    const note = c.compared < 6 ? (c.compared ? `Needs 6 Shorts older than 2 days to compare — it keeps checking as new ones come out.` : 'No Shorts older than 2 days in the latest uploads yet — it keeps checking as new ones come out.')
      : !c.patterns ? 'No title pattern separates the stronger Shorts from the weaker ones yet.' : null;
    return h('div', { class: 'rs-chk' }, h('span', { class: `rs-dot ${c.fresh || c.newStandouts ? 'idle' : 'ok'}` }), h('div', { class: 'grow' }, h('div', { class: 'strong small' }, c.source), h('div', { class: 'muted small' }, nums), note ? h('div', { class: 'muted small' }, note) : null));
  }
  function latestCheck(runs) {
    const r = runs.find((x) => x.report?.length);
    if (!r) return null;
    const label = String(r.period).startsWith('add:') ? 'First check' : r.kind === 'manual' ? 'Run now' : 'Scheduled check';
    return h('section', { class: 'rs-sec' }, h('div', { class: 'shelf-head' }, h('h2', {}, 'Latest check'), h('span', { class: 'muted small' }, `${label} · ${ago(Date.parse(r.finished_at || r.started_at))}`)),
      h('div', { class: 'rs-checks' }, r.report.map(checkLine)));
  }

  function draw() {
    const s = st, runs = s.runs || [];
    const health = s.paused ? ['paused', 'Paused'] : s.lastError && (!s.lastSuccess || Date.parse(s.lastErrorAt) > Date.parse(s.lastSuccess)) ? ['err', 'Last run had a problem'] : s.lastSuccess ? ['ok', 'Running'] : ['idle', s.sources.length ? 'Waiting for first run' : 'Add a channel to start'];
    const runBtn = h('button', { class: 'btn ghost sm', disabled: !s.sources.length, onclick: (e) => runNow(e.currentTarget) }, icon('play', 13), 'Run now');
    body.replaceChildren(
      // status strip
      h('section', { class: 'rs-status rise' },
        h('div', { class: `rs-dot ${health[0]}` }), h('div', { class: 'grow' }, h('div', { class: 'strong' }, health[1]),
          h('div', { class: 'muted small' }, s.paused ? 'The agent won’t check your channels until you resume it.' : `Next check ${when(s.nextRun)} · last success ${s.lastSuccess ? ago(Date.parse(s.lastSuccess)) : 'never'} · source: ${s.via}`),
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
          : h('div', { class: 'muted small' }, 'Add creators in your niche (and your own channel). Pick ones that post Shorts regularly — the agent needs at least 6 Shorts per channel to compare.')),
      // digest
      s.digest ? h('section', { class: 'rs-sec' }, h('div', { class: 'shelf-head' }, h('h2', {}, `Weekly digest · ${s.digest.week}`), h('span', { class: 'muted small' }, ago(Date.parse(s.digest.created_at)))),
        s.digest.body?.findings?.length ? h('ol', { class: 'rs-digest' }, s.digest.body.findings.map((f) => h('li', {}, h('b', {}, f.source ? `${f.source}: ` : ''), f.title, f.next ? h('div', { class: 'muted small' }, f.next) : null))) : h('div', { class: 'muted small' }, s.digest.body?.note || 'No new patterns this week.')) : null,
      // the most recent check, per channel, straight after it ran
      latestCheck(runs),
      // findings
      h('section', { class: 'rs-sec' }, h('div', { class: 'shelf-head' }, h('h2', {}, 'Findings'), h('span', { class: 'muted small' }, `${s.findings.length}`)),
        s.findings.length ? h('div', { class: 'stack' }, s.findings.map(findingCard))
          : h('div', { class: 'empty small' }, icon('search', 24), h('p', { class: 'muted' }, s.sources.length ? 'No patterns yet. The agent compares each channel’s stronger and weaker Shorts every 3 hours and reports what the stronger ones have in common.' : 'Add a channel above — the agent checks it straight away.'))),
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
      h('div', { class: 'muted small' }, 'The agent checks the channels you pick as soon as you add them, then every 3 hours — even when Clipd is closed — and tells you what their best Shorts have in common, with examples and one thing to test. It uses public titles and view counts only; it never downloads, edits or posts anything.'))),
    body));
  body.replaceChildren(h('div', { class: 'muted small' }, 'Connecting to the agent…'));
  load(true);
}
