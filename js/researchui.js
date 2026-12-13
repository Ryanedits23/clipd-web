// Placeholder while the Research page is being built. Nothing on it is live yet.
import { h, icon } from './ui.js';
export function researchPage(page) {
  page.append(h('div', { class: 'placeholder-page empty' }, icon('clock', 28), h('h3', {}, 'Research is being built'), h('p', { class: 'muted' }, 'This tab is part of the current build and is not live yet.')));
}
