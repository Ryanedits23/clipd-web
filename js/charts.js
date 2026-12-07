// Small SVG charts for dashboards: pie, meter list and bars. Colours follow the entity (passed in), never the rank.
import { h } from './ui.js';

// Categorical slots, stepped for the dark surface (validated: adjacent CVD ΔE ≥ 10, contrast ≥ 3:1 on #141416)
export const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef'];
export const OTHER = '#5c5c63';
const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };

let tip;
function showTip(ev, html) {
  tip ||= document.body.appendChild(h('div', { class: 'chart-tip', role: 'tooltip' }));
  tip.replaceChildren(...html); tip.classList.add('on');
  const r = tip.getBoundingClientRect(), x = Math.min(ev.clientX + 14, innerWidth - r.width - 8), y = Math.max(8, ev.clientY - r.height - 10);
  tip.style.transform = `translate(${x}px, ${y}px)`;
}
const hideTip = () => tip?.classList.remove('on');
const row = (color, label, value) => h('div', { class: 'chart-tip-r' }, h('i', { style: { background: color } }), h('span', {}, label), h('strong', {}, value));

// items: [{ label, value, color }]; up to 6 slices plus "Other"
export function pie(items, { fmt = String, empty = 'Nothing to show yet', size = 176 } = {}) {
  let list = items.filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  if (list.length > 7) { const rest = list.slice(6); list = [...list.slice(0, 6), { label: `Other (${rest.length})`, value: rest.reduce((a, x) => a + x.value, 0), color: OTHER }]; }
  const total = list.reduce((a, x) => a + x.value, 0);
  if (!total) return h('div', { class: 'chart-empty muted small' }, empty);
  const R = size / 2, svg = s('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, role: 'img', 'aria-label': list.map((x) => `${x.label} ${Math.round((x.value / total) * 100)}%`).join(', ') });
  let a0 = -Math.PI / 2;
  const legend = h('div', { class: 'chart-legend' });
  list.forEach((x) => {
    const frac = x.value / total, a1 = a0 + frac * Math.PI * 2, pct = frac < 0.005 ? "<1%" : `${Math.round(frac * 100)}%`;
    const path = frac >= 0.9999 ? s('circle', { cx: R, cy: R, r: R - 1 })
      : s('path', { d: `M${R},${R} L${R + (R - 1) * Math.cos(a0)},${R + (R - 1) * Math.sin(a0)} A${R - 1},${R - 1} 0 ${frac > 0.5 ? 1 : 0} 1 ${R + (R - 1) * Math.cos(a1)},${R + (R - 1) * Math.sin(a1)} Z` });
    path.setAttribute('fill', x.color); path.setAttribute('class', 'pie-slice'); path.setAttribute('tabindex', '0');
    const tipFor = (ev) => showTip(ev, [row(x.color, x.label, `${fmt(x.value)} · ${pct}`)]);
    path.addEventListener('pointermove', tipFor); path.addEventListener('pointerleave', hideTip);
    path.addEventListener('focus', () => { const b = path.getBoundingClientRect(); tipFor({ clientX: b.left + b.width / 2, clientY: b.top }); }); path.addEventListener('blur', hideTip);
    svg.append(path);
    legend.append(h('div', { class: 'chart-legend-r' }, h('i', { style: { background: x.color } }), h('span', { class: 'ellipsis', title: x.label }, x.label), h('span', { class: 'muted' }, pct), h('strong', {}, fmt(x.value))));
    a0 = a1;
  });
  return h('div', { class: 'chart-pie' }, svg, legend);
}

// One bar per named row against its own whole: [{ label, value, max, color, note }]
export function meters(items, { fmt = String } = {}) {
  return h('div', { class: 'chart-meters' }, items.map((x) => {
    const p = x.max ? Math.max(0, Math.min(1, x.value / x.max)) : 0;
    return h('div', { class: 'chart-meter' },
      h('div', { class: 'chart-meter-t' }, h('span', { class: 'ellipsis', title: x.label }, x.label), h('span', { class: 'muted small' }, x.note ?? (x.max ? `${fmt(x.value)} of ${fmt(x.max)} · ${Math.round(p * 100)}%` : 'Check the campaign page'))),
      h('div', { class: 'chart-meter-b' }, h('i', { style: { width: `${p * 100}%`, background: x.color } })));
  }));
}

// Vertical bars: [{ label, value, color }]
export function bars(items, { fmt = String, empty = 'Nothing to show yet', height = 150 } = {}) {
  const list = items.filter((x) => x.value != null);
  const max = Math.max(0, ...list.map((x) => x.value));
  if (!list.length || !max) return h('div', { class: 'chart-empty muted small' }, empty);
  return h('div', { class: 'chart-bars', style: { height: `${height + 44}px` } }, list.map((x) => {
    const b = h('div', { class: 'chart-bar', tabindex: '0', style: { height: `${Math.max(2, (x.value / max) * height)}px`, background: x.color } });
    const tipFor = (ev) => showTip(ev, [row(x.color, x.label, fmt(x.value))]);
    b.addEventListener('pointermove', tipFor); b.addEventListener('pointerleave', hideTip);
    b.addEventListener('focus', () => { const r = b.getBoundingClientRect(); tipFor({ clientX: r.left + r.width / 2, clientY: r.top }); }); b.addEventListener('blur', hideTip);
    return h('div', { class: 'chart-bar-c' }, h('span', { class: 'chart-bar-v' }, fmt(x.value)), b, h('span', { class: 'chart-bar-l ellipsis', title: x.label }, x.label));
  }));
}
