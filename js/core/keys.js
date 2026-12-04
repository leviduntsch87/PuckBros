// Rebindable keyboard controls. Each action has two slots (main + alt),
// saved in localStorage so the player's layout sticks between visits.

import './migrate.js'; // finish any move from the old web address before reading saved keys

const STORE = 'puckbros.keys.v1';

export const ACTIONS = [
  { id: 'up', label: 'Skate forward', group: 'Skating', keys: ['KeyW', 'ArrowUp'] },
  { id: 'down', label: 'Skate back', group: 'Skating', keys: ['KeyS', 'ArrowDown'] },
  { id: 'left', label: 'Skate left', group: 'Skating', keys: ['KeyA', 'ArrowLeft'] },
  { id: 'right', label: 'Skate right', group: 'Skating', keys: ['KeyD', 'ArrowRight'] },
  { id: 'sprint', label: 'Sprint', group: 'Skating', keys: ['ShiftLeft', 'ShiftRight'] },
  { id: 'back', label: 'Skate backwards (hold)', group: 'Skating', keys: ['KeyX', ''] },
  { id: 'stop', label: 'Hockey stop', group: 'Skating', keys: ['KeyQ', ''] },
  { id: 'shoot', label: 'Shoot / body check', group: 'Puck', keys: ['Space', 'KeyJ'] },
  { id: 'pass', label: 'Pass / poke check', group: 'Puck', keys: ['KeyF', 'KeyK'] },
  { id: 'switch', label: 'Switch skater (nearest puck)', group: 'Players', keys: ['KeyE', 'Tab'] },
  { id: 'cycle', label: 'Cycle skaters', group: 'Players', keys: ['KeyR', ''] },
  { id: 'goalie', label: 'Play goalie / back to skater', group: 'Players', keys: ['KeyG', ''] },
  { id: 'camera', label: 'Change camera', group: 'General', keys: ['KeyC', ''] },
  { id: 'pause', label: 'Pause', group: 'General', keys: ['KeyP', 'Escape'] },
  { id: 'mute', label: 'Mute', group: 'General', keys: ['KeyM', ''] },
];

const DEFAULTS = Object.fromEntries(ACTIONS.map((a) => [a.id, [...a.keys]]));
let binds = load();
const listeners = new Set();

function load() {
  const out = structuredClone(DEFAULTS);
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || '{}');
    for (const id in out) {
      if (Array.isArray(saved[id])) out[id] = [String(saved[id][0] || ''), String(saved[id][1] || '')];
    }
  } catch {}
  return out;
}
function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify(binds));
  } catch {}
  listeners.forEach((fn) => fn());
}

export const keysFor = (id) => (binds[id] || []).filter(Boolean);
export const allBinds = () => structuredClone(binds);
export const onBindsChange = (fn) => listeners.add(fn);

// Put `code` in a slot; any other action using that key loses it, so one key never does two things.
export function setBind(id, slot, code) {
  for (const k in binds) binds[k] = binds[k].map((c, i) => (c === code && !(k === id && i === slot) ? '' : c));
  binds[id][slot] = code;
  save();
}
export function clearBind(id, slot) {
  binds[id][slot] = '';
  save();
}
export function resetBinds() {
  binds = structuredClone(DEFAULTS);
  save();
}
export function boundKeys() {
  return new Set(Object.values(binds).flat().filter(Boolean));
}
// which action (if any) a key belongs to
export function actionOf(code) {
  for (const k in binds) if (binds[k].includes(code)) return k;
  return null;
}

// "KeyW" -> "W", "ArrowUp" -> "↑", "ShiftLeft" -> "L Shift"
export function keyName(code) {
  if (!code) return '—';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  const map = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: 'Space', Escape: 'Esc',
    ShiftLeft: 'L Shift', ShiftRight: 'R Shift', ControlLeft: 'L Ctrl', ControlRight: 'R Ctrl',
    AltLeft: 'L Alt', AltRight: 'R Alt', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace',
    CapsLock: 'Caps', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\',
    BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`',
  };
  return map[code] || code;
}
// "W / ↑"
export const keyLabel = (id) => keysFor(id).map(keyName).join(' / ') || 'unbound';
