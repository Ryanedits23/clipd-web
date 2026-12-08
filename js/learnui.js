// "What's working on your channel": what clipd learned from your posts' views, and a switch for using it
import { h, icon, toast } from './ui.js';
import { state, setSettings } from './store.js';
import { updateLearning, setLearningOn, MIN_POSTS } from './learn.js';
import { TYPES } from './analysis.js';

const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n)));

// posts: Earn's posts (views from YouTube Sync). Recomputes, then draws.
export async function learnCard(posts, { onSync, cls = 'earn-card' } = {}) {
  const m = await updateLearning(posts, { state, setSettings }).catch(() => null);
  const on = !state.settings?.prefs?.perfOff;
  const card = h('section', { class: `${cls} learn` });
  const draw = () => {
    const head = h('div', { class: 'row between' },
      h('div', {}, h('h3', {}, 'What’s working on your channel'),
        h('span', { class: 'muted small' }, m?.ready ? `From ${m.n} posted clipd clips · real YouTube views · estimates, not guarantees` : 'clipd learns from your posted clips’ real views')),
      m?.ready ? h('label', { class: 'learn-sw', title: 'Use what works on your channel when picking and scoring new clips' },
        h('input', { type: 'checkbox', checked: on, onchange: async (e) => { await setLearningOn(e.target.checked, { state, setSettings }); toast(e.target.checked ? 'New clips will lean on what works on your channel' : 'New clips use the standard scoring', 'ok', 3000); } }),
        h('span', {}, 'Use for new clips')) : null);
    if (!m?.ready) {
      const have = m?.n || 0;
      card.replaceChildren(...[head, h('p', { class: 'muted small learn-empty' },
        `${have} of ${MIN_POSTS} posts so far. Once ${MIN_POSTS} clips made in clipd have been up for 2 days, clipd compares their views and starts ranking new clips by what your viewers actually watch.`),
        onSync ? h('button', { class: 'btn xs ghost', onclick: onSync }, icon('youtube', 13), 'Check views now') : null].filter(Boolean));
      return;
    }
    card.replaceChildren(...[head,
      h('ul', { class: 'learn-list' }, m.insights.map((i) => h('li', { class: `learn-${i.tone}` }, h('span', { class: 'learn-dot' }), i.text))),
      m.top.length ? h('div', { class: 'learn-top' }, h('span', { class: 'muted small' }, 'Top clips'),
        m.top.map((t) => h('a', { class: 'learn-top-r', href: t.url, target: '_blank' }, h('span', { class: 'ellipsis' }, t.title), h('span', { class: 'muted small' }, `${TYPES[t.type]?.label || ''}`), h('strong', {}, fmt(t.views))))) : null].filter(Boolean));
  };
  draw();
  return card;
}
