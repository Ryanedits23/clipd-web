// In-app updates: a title-bar button appears when a new version is published; one click downloads,
// verifies and installs it, then clipd restarts.
import { h, icon, toast, modal } from './ui.js';

const U = () => window.native?.update;
let info = null, btn = null, timer = null, shown = null, open = false, last = 0;

export function updateButton() {
  btn = h('button', { class: 'upd-btn', hidden: true, onclick: () => openUpdate() }, icon('sparkle', 14), h('span', {}, 'Update'));
  return btn;
}

export async function checkForUpdates({ quiet = true } = {}) {
  if (!U()) return null;
  const r = await U().check();
  if (!r.ok) { if (!quiet) toast(`Couldn’t check for updates: ${r.error}`, 'error'); return r; }
  info = r;
  if (btn) { btn.hidden = !r.available; btn.lastChild.textContent = window.native?.mobile ? 'Update' : `Update to ${r.version}`; btn.title = `Update to ${r.version}`; }
  if (!quiet && !r.available) toast(`You’re on the latest version (${r.current})`, 'ok');
  // a new version opens the update window by itself, once per version (the title-bar button stays until updated)
  if (r.available && (!quiet || shown !== r.version) && !open) { shown = r.version; openUpdate(); }
  return r;
}

export function startUpdateChecks() {
  if (!U() || timer) return;
  const check = () => { last = Date.now(); checkForUpdates(); };
  // A release shows up within ~2 minutes while clipd is open, and straight away when you open it or switch back to it.
  // (Each check reads one small sheet, so this costs next to nothing.)
  setTimeout(check, 3000);
  timer = setInterval(() => { if (!document.hidden) check(); }, 2 * 60e3);
  const back = () => { if (Date.now() - last > 30e3) check(); };
  window.addEventListener('focus', back);
  window.addEventListener('online', back);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) back(); }); // phones: back in the app
}

const sizeOf = (b) => (!b ? 'small' : b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `about ${Math.round(b / 1048576)} MB`);

function openUpdate() {
  if (!info?.available || open) return;
  open = true;
  const bar = h('div', { class: 'upd-progress', hidden: true }, h('i'));
  const status = h('p', { class: 'muted small', role: 'status' });
  const notes = info.notes ? h('ul', { class: 'upd-notes' }, ...info.notes.split('\n').filter(Boolean).map((l) => h('li', {}, l.replace(/^[-•]\s*/, '')))) : null;
  const later = h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Later');
  const go = h('button', { class: 'btn primary', onclick: run }, info.full ? (window.native.mobile ? 'Get the new app' : 'Download installer') : 'Update now');
  const m = modal(`clipd ${info.version} is ready`, h('div', { class: 'stack upd' },
    h('p', { class: 'muted' }, `You have ${info.current}.${info.full ? (window.native.mobile ? (info.page ? ' This version needs the new app download once — your projects and settings stay.' : (window.native.platform === 'ios' ? ' This version needs the new app — update it the way you installed it (TestFlight or Xcode).' : ' This version needs the new app — install the latest clipd APK once; your projects and settings stay.')) : ' This version needs the full installer once.') : ` The update is ${sizeOf(info.size)}. clipd ${window.native.mobile || window.native.web ? 'reloads' : 'restarts'} by itself — your projects and settings stay as they are.`}`),
    notes, document.querySelector('.qpill:not([hidden])') ? h('p', { class: 'muted small' }, 'Videos that are processing carry on from their last saved step when clipd reopens.') : null, bar, status, h('div', { class: 'row gap-s end' }, later, go)), [], { onClose: () => { open = false; } });
  async function run() {
    if (info.full) { if (info.page) window.native.openExternal(info.page); return m.close(); }
    go.classList.add('loading'); go.textContent = 'Downloading…'; bar.hidden = false; status.textContent = ''; later.disabled = true;
    const off = U().onProgress((p) => { bar.firstChild.style.transform = `scaleX(${p})`; go.textContent = p < 1 ? `Downloading… ${Math.round(p * 100)}%` : 'Installing…'; });
    const d = await U().download(); off();
    if (!d.ok) { status.textContent = d.error; go.classList.remove('loading'); go.textContent = 'Try again'; later.disabled = false; return; }
    go.textContent = window.native.mobile || window.native.web ? 'Reloading…' : 'Restarting…'; status.textContent = window.native.mobile || window.native.web ? 'Installing — clipd reloads in a moment.' : 'Installing — clipd will reopen in a few seconds.';
    const r = await U().install();
    if (!r.ok) { status.textContent = r.error; go.classList.remove('loading'); go.textContent = 'Update now'; later.disabled = false; }
  }
}
