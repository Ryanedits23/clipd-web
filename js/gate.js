// First start and sign-in: a new install begins by creating its own profile; with several profiles (or a PIN) clipd asks who's clipping.
// A PIN only locks clipd's screens on this device — the files themselves are not encrypted.
import { h, icon } from './ui.js';
import { profiles, saveProfiles, dbName } from './store.js';

const PK = 'clipd.profiles';
const SK = 'clipd.unlocked';
export const unlock = (id) => { try { sessionStorage.setItem(SK, id); } catch { /* fine */ } };
export const signOut = () => { try { sessionStorage.removeItem(SK); } catch { /* fine */ } location.reload(); };
const initial = (n) => (String(n || '?').trim()[0] || '?').toUpperCase();

export async function hashPin(pin, salt) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`clipd:${salt}:${pin}`));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
export async function makePin(pin) {
  const salt = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join('');
  return { salt, hash: await hashPin(pin, salt) };
}
export const checkPin = async (p, pin) => !p.pin || (await hashPin(pin, p.pin.salt)) === p.pin.hash;

// Did clipd already hold a library here before profiles existed? (then it stays with the first profile)
function existingData() {
  return new Promise((res) => {
    let r;
    try { r = indexedDB.open(dbName('main')); } catch { return res(false); }
    r.onupgradeneeded = () => { const d = r.result; for (const s of ['blobs', 'projects', 'music', 'kv']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s); };
    r.onerror = () => res(false);
    r.onsuccess = () => {
      const d = r.result, names = ['projects', 'music', 'kv'].filter((s) => d.objectStoreNames.contains(s));
      if (!names.length) { d.close(); return res(false); }
      const t = d.transaction(names), counts = names.map((s) => t.objectStore(s).count());
      t.oncomplete = () => { d.close(); res(counts.some((c) => c.result > 0)); };
      t.onerror = () => { d.close(); res(false); };
    };
  });
}

function screen(...kids) {
  const el = h('div', { class: 'gate', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'gate-card' }, h('div', { class: 'gate-logo' }, 'clipd'), ...kids));
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add('in'));
  return el;
}
const close = (el) => new Promise((r) => { el.classList.remove('in'); setTimeout(() => { el.remove(); r(); }, 220); });

function pinInput(label) {
  return h('input', { class: 'gate-pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 4, autocomplete: 'off', placeholder: '••••', 'aria-label': label,
    oninput: (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); } });
}

// Create the first profile on a new install
function onboard() {
  return new Promise((resolve) => {
    const name = h('input', { class: 'gate-in', type: 'text', maxlength: 30, placeholder: 'Your name', autocomplete: 'off', 'aria-label': 'Your name', onkeydown: (e) => e.key === 'Enter' && go() });
    const pin = pinInput('Optional 4-digit PIN'), err = h('div', { class: 'gate-err', role: 'alert' });
    const go = async () => {
      const n = name.value.trim();
      if (!n) { err.textContent = 'Type a name for your profile.'; return name.focus(); }
      if (pin.value && pin.value.length !== 4) { err.textContent = 'A PIN is 4 digits — or leave it empty.'; return pin.focus(); }
      const me = { id: 'main', name: n, createdAt: Date.now() };
      if (pin.value) me.pin = await makePin(pin.value);
      saveProfiles({ active: 'main', list: [me] }); unlock('main');
      await close(el); resolve(true);
    };
    pin.onkeydown = (e) => e.key === 'Enter' && go();
    const el = screen(
      h('h1', {}, 'Create your profile'),
      h('p', { class: 'gate-sub' }, 'Your projects, clips, campaigns and stats stay in your own profile on this device.'),
      h('div', { class: 'gate-form' },
        name,
        h('label', { class: 'gate-lab' }, 'PIN', h('span', {}, 'optional — locks your profile on this device'), pin),
        err,
        h('button', { class: 'btn primary gate-go', onclick: go }, 'Get started', icon('chevron', 15))));
    setTimeout(() => name.focus(), 260);
  });
}

// Who's clipping? — pick a profile, enter its PIN if it has one
function picker(P) {
  return new Promise((resolve) => {
    const body = h('div', { class: 'gate-body' });
    const list = () => {
      body.replaceChildren(h('div', { class: 'gate-grid' }, P.list.map((x) => h('button', { class: 'gate-who', onclick: () => choose(x) },
        h('span', { class: 'gate-av' }, initial(x.name)), h('span', { class: 'gate-name' }, x.name), x.pin ? h('span', { class: 'gate-lock' }, icon('lock', 12)) : null))));
    };
    const choose = async (x) => {
      if (!x.pin) return done(x);
      const pin = pinInput(`PIN for ${x.name}`), err = h('div', { class: 'gate-err', role: 'alert' });
      const tryIt = async () => {
        if (pin.value.length !== 4) return;
        if (await checkPin(x, pin.value)) return done(x);
        err.textContent = 'That PIN isn’t right.'; pin.value = ''; pin.focus();
        pin.classList.remove('shake'); void pin.offsetWidth; pin.classList.add('shake');
      };
      pin.addEventListener('input', () => pin.value.length === 4 && tryIt());
      body.replaceChildren(h('div', { class: 'gate-form' },
        h('span', { class: 'gate-av big' }, initial(x.name)), h('strong', { class: 'gate-name' }, x.name), pin, err,
        h('button', { class: 'btn ghost gate-back', onclick: list }, 'Back')));
      setTimeout(() => pin.focus(), 60);
    };
    const done = async (x) => {
      unlock(x.id); await close(el);
      if (x.id !== P.active) { P.active = x.id; saveProfiles(P); location.reload(); return resolve(false); }
      resolve(true);
    };
    const el = screen(h('h1', {}, 'Who’s clipping?'), body);
    list();
  });
}

// Resolves true when the active profile may open; false when the page reloads into another profile
export async function gate() {
  let raw = null;
  try { raw = localStorage.getItem(PK); } catch { /* storage off */ }
  if (!raw) {
    if (await existingData()) { saveProfiles(profiles()); return true; } // an existing library stays with its owner
    return onboard();
  }
  const P = profiles();
  let open = null;
  try { open = sessionStorage.getItem(SK); } catch { /* fine */ }
  if (open === P.active) return true; // already signed in this session (e.g. after a reload)
  if (P.list.length > 1 || P.list.some((x) => x.pin)) return picker(P);
  return true;
}
