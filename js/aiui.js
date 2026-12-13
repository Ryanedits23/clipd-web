// AI page: two bots, the Creator agent (titles, hashtags, captions, what to post) and Edit Coach (editing only).
// The user picks the bot, Claude or OpenAI, and the model, and can switch any time; the choice is remembered.
// Runs on Clipd's server when the hosted keys are set; otherwise on the user's own key from Settings, with the same
// instructions, niche data and memory. Each bot keeps a memory: notes the user saves plus facts it learns from chats.
import { h, icon, toast, ago } from './ui.js';
import { state, setSettings, netFetch, installKey, HOSTED } from './store.js';

async function call(action, body = {}) {
  const r = await netFetch(`${HOSTED}/ai`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-clipd-owner': await installKey() }, body: JSON.stringify({ action, ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { const e = new Error(j.error || `HTTP ${r.status}`); e.status = r.status; e.code = j.error; throw e; }
  return j;
}
const FALLBACK = {
  models: { claude: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: 'Best quality' }, { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'Fast and sharp' }, { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Fastest' }],
    openai: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', note: 'Everyday all-rounder' }, { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', note: 'OpenAI’s flagship' }, { id: 'gpt-6-luna', label: 'GPT-6 Luna', note: 'Fastest' }] },
  hosted: { claude: false, openai: false },
};
const BOTS = {
  creator: { label: 'Creator agent', note: 'Titles, hashtags, captions, what to post', icon: 'sparkle',
    quick: ['5 titles for my next Short', 'Best hashtags for my niche', '3 hooks for a podcast clip', 'Write a caption and description', 'When should I post this week?'] },
  editor: { label: 'Edit Coach', note: 'Editing only: hooks, pacing, captions, sound', icon: 'edit',
    quick: ['Edit plan for a 30-second podcast clip', 'How do I make the first second hook?', 'Fix slow pacing in my clip', 'Caption style that keeps people watching', 'Sound design for a funny moment'] },
};
const PROV = { claude: 'Claude', openai: 'OpenAI' };
const LEARN_RE = /\n?\s*LEARNED:\s*(.+)\s*$/i;
const chats = { creator: [], editor: [] }; // this session's conversations, per bot

// own-key mode: the same system prompt (instructions, niche data, memory) straight to the provider
async function ownKey(provider, model, system, messages) {
  const s = state.settings;
  if (provider === 'claude') {
    const r = await netFetch('https://api.anthropic.com/v1/messages', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': s.claudeKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model, max_tokens: 16000, system, messages, output_config: { effort: 'medium' } }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error?.message || `Claude request failed (${r.status})`);
    if (j.stop_reason === 'refusal') throw new Error('Claude declined that request — try rephrasing it.');
    return (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim() + (j.stop_reason === 'max_tokens' ? '\n\n(cut off — ask me to continue)' : '');
  }
  const r = await netFetch('https://api.openai.com/v1/chat/completions', { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${s.openaiKey}` },
    body: JSON.stringify({ model, max_completion_tokens: 16000, messages: [{ role: 'system', content: system }, ...messages] }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || `OpenAI request failed (${r.status})`);
  const c = j.choices?.[0];
  if (c?.message?.refusal) throw new Error('OpenAI declined that request — try rephrasing it.');
  return String(c?.message?.content || '').trim() + (c?.finish_reason === 'length' ? '\n\n(cut off — ask me to continue)' : '');
}

export function aiPage(page) {
  const S = state.settings;
  let info = FALLBACK, bot = BOTS[S.aiBot] ? S.aiBot : 'creator', provider = PROV[S.aiProvider] ? S.aiProvider : 'claude', busy = false, notes = [];
  const modelOf = (p) => { const list = info.models[p] || []; const m = S[`aiModel_${p}`]; return list.some((x) => x.id === m) ? m : list[0]?.id; };
  const save = (patch) => { Object.assign(S, patch); setSettings(S); };
  const own = (p) => !!(p === 'claude' ? S.claudeKey : S.openaiKey);
  const mode = (p) => (info.hosted[p] ? 'server' : own(p) ? 'own' : null);

  const seg = (items, cur, pick) => h('div', { class: 'ai-seg', role: 'tablist' }, items.map(([k, label, sub, ic]) =>
    h('button', { class: `ai-seg-btn ${k === cur ? 'on' : ''}`, role: 'tab', 'aria-selected': String(k === cur), onclick: () => pick(k) }, ic ? icon(ic, 14) : null, h('span', {}, label), sub ? h('span', { class: 'muted small' }, sub) : null)));
  const botBar = h('div', {}), provBar = h('div', { class: 'row gap-s ai-prov' }), modeLine = h('div', { class: 'muted small' });
  const log = h('div', { class: 'ai-log', 'aria-live': 'polite' });
  const quick = h('div', { class: 'ai-quick' });
  const ta = h('textarea', { class: 'ai-input', rows: 2, placeholder: 'Ask anything…', 'aria-label': 'Message' });
  const send = h('button', { class: 'btn primary sm', onclick: () => ask(ta.value) }, icon('send', 14), 'Send');
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(ta.value); } });
  const memBox = h('div', { class: 'stack' });

  function drawBars() {
    botBar.replaceChildren(seg(Object.entries(BOTS).map(([k, b]) => [k, b.label, b.note, b.icon]), bot, (k) => { bot = k; save({ aiBot: k }); drawAll(); loadMemory(); }));
    const sel = h('select', { class: 'ai-model', 'aria-label': 'Model', onchange: (e) => save({ [`aiModel_${provider}`]: e.target.value }) },
      (info.models[provider] || []).map((m) => h('option', { value: m.id, selected: m.id === modelOf(provider) }, `${m.label} — ${m.note}`)));
    provBar.replaceChildren(seg(Object.entries(PROV).map(([k, l]) => [k, l]), provider, (k) => { provider = k; save({ aiProvider: k }); drawBars(); }), sel);
    const m = mode(provider);
    modeLine.replaceChildren(m === 'server' ? `Runs on Clipd’s server · ${info.daily} messages a day` : m === 'own' ? `Runs on your own ${PROV[provider]} key from Settings` : h('span', { class: 'ai-warn' }, `${PROV[provider]} isn’t set up yet — add your ${PROV[provider]} API key in Settings, or switch to ${PROV[provider === 'claude' ? 'openai' : 'claude']}.`));
  }
  function bubble(m) {
    if (m.role === 'user') return h('div', { class: 'ai-msg me' }, m.content);
    if (m.error) return h('div', { class: 'ai-msg err' }, icon('info', 14), h('span', {}, m.content));
    return h('div', { class: 'ai-msg bot rise' },
      h('div', { class: 'ai-text' }, m.content),
      m.learned ? h('div', { class: 'ai-learned small' }, icon('sparkle', 12), h('span', {}, `Learned: ${m.learned}`)) : null,
      h('div', { class: 'row gap-s ai-acts' },
        h('span', { class: 'muted small grow' }, m.model ? `${m.model}` : ''),
        h('button', { class: 'btn ghost xs', onclick: async () => { try { await navigator.clipboard.writeText(m.content); toast('Copied', 'ok'); } catch { toast('Couldn’t copy', 'error'); } } }, icon('copy', 12), 'Copy')));
  }
  function drawLog() {
    const c = chats[bot];
    log.replaceChildren(...(c.length ? c.map(bubble) : [h('div', { class: 'ai-empty' }, icon(BOTS[bot].icon, 22), h('div', { class: 'strong' }, BOTS[bot].label),
      h('div', { class: 'muted small' }, bot === 'editor' ? 'Ask about hooks, pacing, cuts, captions, sound and export. It only does editing, uses your niche data and remembers how you like to edit.' : 'Ask for titles, hashtags, hooks and captions. It uses your niche playbook from the Research page and remembers what you tell it.'))]),
      ...(busy ? [h('div', { class: 'ai-msg bot ai-typing' }, h('span'), h('span'), h('span'))] : []));
    log.scrollTop = log.scrollHeight;
    quick.replaceChildren(...BOTS[bot].quick.map((q) => h('button', { class: 'chip', disabled: busy, onclick: () => ask(q) }, q)));
    send.disabled = busy;
  }
  function drawMemory() {
    const add = h('input', { type: 'text', class: 'grow', maxlength: 400, placeholder: bot === 'editor' ? 'Teach it — e.g. “I edit in CapCut, bold yellow captions”' : 'Teach it — e.g. “My niche is South African podcasts”', 'aria-label': 'New note' });
    const addBtn = h('button', { class: 'btn ghost sm', onclick: async () => { const t = add.value.trim(); if (!t) return add.focus(); try { notes = (await call('remember', { bot, text: t })).notes; add.value = ''; drawMemory(); toast('Saved to memory', 'ok'); } catch (e) { toast(e.message, 'error'); } } }, 'Remember');
    add.addEventListener('keydown', (e) => e.key === 'Enter' && addBtn.click());
    memBox.replaceChildren(
      h('div', { class: 'muted small' }, `${BOTS[bot].label} learns from every chat and keeps it on Clipd’s server, so it remembers you on any device. Remove anything you don’t want it to use.`),
      h('div', { class: 'fd-link rs-add' }, icon('plus', 14), add, addBtn),
      notes.length ? h('ul', { class: 'ai-notes' }, notes.map((n, i) => h('li', {}, h('span', { class: `ai-src ${n.src}` }, n.src === 'you' ? 'You' : 'Learned'), h('span', { class: 'grow small' }, n.t), h('span', { class: 'muted small' }, ago(Date.parse(n.at))),
        h('button', { class: 'icon-btn sm', title: 'Forget', 'aria-label': `Forget: ${n.t}`, onclick: async () => { try { notes = (await call('forget', { bot, index: i })).notes; drawMemory(); } catch (e) { toast(e.message, 'error'); } } }, icon('x', 13)))))
        : h('div', { class: 'muted small' }, 'Nothing yet.'));
  }
  const drawAll = () => { drawBars(); drawLog(); drawMemory(); };
  async function loadMemory() { try { notes = (await call('memory', { bot })).notes || []; } catch { notes = []; } drawMemory(); }

  async function ask(text) {
    text = String(text || '').trim();
    if (!text || busy) return;
    const m = mode(provider), model = modelOf(provider), b = bot, c = chats[b];
    if (!m) { toast(`Add your ${PROV[provider]} API key in Settings first`, 'error', 5000); return; }
    c.push({ role: 'user', content: text }); ta.value = ''; busy = true; drawLog();
    const history = c.filter((x) => !x.error).map((x) => ({ role: x.role, content: x.content })).slice(-20);
    try {
      let reply;
      if (m === 'server') {
        try { reply = await call('chat', { bot: b, provider, model, messages: history }); }
        catch (e) { if (e.code !== 'not-configured' || !own(provider)) throw e; info.hosted[provider] = false; reply = null; }
      }
      if (!reply) { // own key: same instructions, niche data and memory from the server
        const { system } = await call('context', { bot: b });
        const raw = await ownKey(provider, model, system, history);
        const hit = LEARN_RE.exec(raw), learned = hit ? hit[1].trim().slice(0, 200) : '';
        reply = { text: hit ? raw.slice(0, hit.index).trim() : raw, learned, model };
        if (learned) call('learn', { bot: b, text: learned }).catch(() => {});
      }
      c.push({ role: 'assistant', content: reply.text, learned: reply.learned, model: reply.model });
      if (reply.learned && b === bot) loadMemory();
    } catch (e) {
      c.push({ role: 'assistant', error: true, content: e.code === 'not-configured' ? `${PROV[provider]} isn’t set up on Clipd’s server yet — add your own ${PROV[provider]} key in Settings, or switch provider.` : e.message });
    } finally { busy = false; drawBars(); drawLog(); }
  }

  page.append(h('div', { class: 'ai' },
    h('div', { class: 'fd-head rise' }, h('div', {},
      h('div', { class: 'eyebrow' }, h('span', { class: 'dot' }), 'AI agents · Claude or OpenAI'),
      h('h1', {}, 'Ask your AI'),
      h('div', { class: 'muted small' }, 'Pick a bot and the AI you like — switch any time. Answers use your niche playbook (rebuilt on Clipd’s server every 3 hours) and what each bot has learned about you. Suggestions to test, not guarantees.'))),
    h('section', { class: 'ai-top' }, botBar, provBar, modeLine),
    h('section', { class: 'ai-chat' }, log, quick, h('div', { class: 'ai-compose' }, ta, send),
      h('div', { class: 'row between' }, h('span', { class: 'muted small' }, 'Enter to send · Shift+Enter for a new line'), h('button', { class: 'link-btn muted', onclick: () => { chats[bot] = []; drawLog(); } }, 'New chat'))),
    h('section', { class: 'rs-sec' }, h('details', { class: 'rs-more' }, h('summary', {}, 'What it remembers'), memBox))));
  drawAll();
  call('providers').then((r) => { info = { ...FALLBACK, ...r }; drawBars(); }).catch(() => drawBars());
  loadMemory();
}
