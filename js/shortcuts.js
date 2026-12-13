// Editor keyboard shortcuts: defaults, user overrides (Settings → saved with the app settings) and matching.
import { state, setSettings } from './store.js';

const MAC = /Mac/.test(navigator.platform);
export const ACTIONS = [
  ['play', 'Play / pause', 'Space'],
  ['split', 'Split at playhead', 'S'],
  ['delete', 'Delete (leave gap)', 'Delete'],
  ['ripple', 'Ripple delete (close gap)', 'Shift+Delete'],
  ['duplicate', 'Duplicate', 'Ctrl+D'],
  ['undo', 'Undo', 'Ctrl+Z'],
  ['redo', 'Redo', 'Ctrl+Shift+Z'],
  ['frameBack', 'Previous frame', 'ArrowLeft'],
  ['frameFwd', 'Next frame', 'ArrowRight'],
  ['secBack', 'Back 1 second', 'Shift+ArrowLeft'],
  ['secFwd', 'Forward 1 second', 'Shift+ArrowRight'],
  ['prevCut', 'Previous cut', 'ArrowUp'],
  ['nextCut', 'Next cut', 'ArrowDown'],
  ['start', 'Go to start', 'Home'],
  ['end', 'Go to end', 'End'],
  ['zoomIn', 'Zoom timeline in', 'Ctrl+='],
  ['zoomOut', 'Zoom timeline out', 'Ctrl+-'],
  ['zoomFit', 'Fit timeline', 'Shift+Z'],
  ['addText', 'Add text at playhead', 'T'],
  ['freeze', 'Freeze frame', 'F'],
  ['zoomKey', 'Add zoom at playhead', 'Z'],
  ['snap', 'Snapping on / off', 'N'],
  ['selectAll', 'Select all clips on the main track', 'Ctrl+A'],
  ['deselect', 'Clear selection', 'Escape'],
  ['export', 'Export', 'Ctrl+E'],
  ['keys', 'Show shortcuts', '?'],
];
const DEF = Object.fromEntries(ACTIONS.map(([id, , k]) => [id, k]));

export const bindings = () => ({ ...DEF, ...(state.settings?.shortcuts || {}) });
// Backspace works as Delete (laptop keyboards); Cmd counts as Ctrl on a Mac
export function comboOf(ev) {
  let k = ev.key;
  if (k === ' ' || ev.code === 'Space') k = 'Space';
  else if (k === 'Backspace') k = 'Delete';
  else if (k.length === 1) k = k.toUpperCase();
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(k)) return null;
  const mods = [(ev.ctrlKey || ev.metaKey) && 'Ctrl', ev.altKey && 'Alt', ev.shiftKey && k !== '?' && k !== '+' && 'Shift'].filter(Boolean);
  if (k === '+') k = '=';
  return [...mods, k].join('+');
}
export function actionFor(ev) {
  const c = comboOf(ev); if (!c) return null;
  const b = bindings();
  return Object.keys(b).find((id) => b[id] === c) || null;
}
export const label = (combo) => (combo || '').split('+').map((p) => ({ Ctrl: MAC ? '⌘' : 'Ctrl', Shift: '⇧', Alt: MAC ? '⌥' : 'Alt', Delete: '⌫', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Space: 'Space', Escape: 'Esc' })[p] || p).join(MAC ? '' : '+');
export const keyOf = (id) => label(bindings()[id]);

// Rebinding a key that another action uses moves it: the other action is left unbound (shown, never silent)
export async function rebind(id, combo) {
  const cur = { ...(state.settings.shortcuts || {}) }, b = bindings();
  let moved = null;
  for (const [other, k] of Object.entries(b)) if (other !== id && k === combo) { cur[other] = ''; moved = other; }
  cur[id] = combo;
  state.settings = { ...state.settings, shortcuts: cur }; await setSettings(state.settings);
  return moved;
}
export async function resetKeys() { state.settings = { ...state.settings, shortcuts: {} }; await setSettings(state.settings); }
