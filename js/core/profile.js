// Player accounts, tokens, gear and career stats.
//
// Accounts live in this browser (localStorage): sign up with an email and a
// password, and everything you earn is saved to that account. Several people can
// have accounts on the same computer, and the leaderboards rank all of them.
// Without signing in you play as a Guest, whose progress is also kept here.

import './migrate.js'; // finish any move from the old web address before reading saved accounts
import { STICKS, stickById } from './gear.js';
import { syncAccount, syncEnabled, listenForAdmin, warmSync } from './sync.js';

const KEY = 'puckbros.accounts.v1';
const CUR = 'puckbros.current.v1';
const GUEST = '__guest';
export const START_TOKENS = 100;

const blankStats = () => ({ games: 0, wins: 0, losses: 0, time: 0, goals: 0, assists: 0, shots: 0, saves: 0, hits: 0, drills: 0, golds: 0, earned: 0 });

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || '{}');
    return d && typeof d === 'object' ? d : {};
  } catch {
    return {};
  }
}
let db = load();
// another tab (e.g. the admin page) changed the accounts: pick that up so this
// tab doesn't save its stale copy over the change
try {
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== CUR) return;
    db = load();
    emit();
  });
} catch {}
function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(db));
  } catch {}
  // copy the signed-in account to the owner's sheet (if set up in config.js)
  const id = currentId();
  if (id !== GUEST) syncAccount(id, db[id]);
  saveListeners.forEach((f) => f(id, db[id]));
}
// social.js listens here to keep the public leaderboard card up to date
const saveListeners = new Set();
export const onSave = (f) => saveListeners.add(f);
export const currentKey = () => currentId();
export const GUEST_KEY = GUEST;
// every account on this device: [[id, account], ...]
// (reads the in-memory copy: reloading here could drop an account that's being saved right now)
export function accounts() {
  return Object.entries(db).map(([id, a]) => [id, fix(a)]);
}
// change a few fields of one account without counting it as a new save (no public re-send)
export function patchAccount(id, fields) {
  if (!db[id]) return;
  Object.assign(db[id], fields);
  try {
    localStorage.setItem(KEY, JSON.stringify(db));
  } catch {}
  emit();
}
// ---- friends (kept per account; guests can have friends too)
export function friends() {
  return [...(current().friends || [])];
}
export function addFriend(code, name) {
  const a = current();
  a.friends = a.friends || [];
  const f = a.friends.find((x) => x.code === code);
  if (f) {
    if (name) f.name = name;
  } else a.friends.push({ code, name: name || '', added: Date.now() });
  persist();
  emit();
}
export function removeFriend(code) {
  const a = current();
  a.friends = (a.friends || []).filter((x) => x.code !== code);
  persist();
  emit();
}
export function setPublic(on) {
  const a = current();
  a.private = !on;
  persist();
  emit();
}
// on start, send every account on this device once, so accounts made before
// syncing was switched on show up too
if (syncEnabled())
  setTimeout(() => {
    warmSync();
    const list = Object.entries(db).filter(([id]) => id !== GUEST);
    list.forEach(([, a]) => fix(a));
    if (list.length) persist();
    list.forEach(([id, a]) => syncAccount(id, a, 100));
    list.forEach(([id, a]) => listenForAdmin(a.syncId, (cmd) => applyAdmin(id, cmd)));
  }, 300);

// ---- edits sent by the admin page (signature already checked in sync.js)
const STAT_KEYS = Object.keys(blankStats());
const int = (v, max = 1e9) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
function applyAdmin(id, cmd) {
  db = load();
  const a = db[id];
  if (!a || cmd.email !== id || !(cmd.at > (a.cmdAt || 0)) || !Array.isArray(cmd.ops)) return;
  fix(a);
  for (const op of cmd.ops.slice(0, 200)) {
    // skip edits this game already applied from an earlier command
    if (!op || typeof op !== 'object' || !(op.id > (a.cmdAt || 0))) continue;
    if (op.op === 'tokensAdd') {
      const n = Math.round(Number(op.n) || 0);
      a.tokens = int(a.tokens + n, 1e7);
      if (n > 0) a.stats.earned += n;
    } else if (op.op === 'tokensSet') a.tokens = int(op.n, 1e7);
    else if (op.op === 'give' && stickById(op.stick).id === op.stick && !a.owned.includes(op.stick)) a.owned.push(op.stick);
    else if (op.op === 'take' && op.stick !== 'classic') {
      a.owned = a.owned.filter((x) => x !== op.stick);
      if (a.stick === op.stick) a.stick = 'classic';
    } else if (op.op === 'equip' && a.owned.includes(op.stick)) a.stick = op.stick;
    else if (op.op === 'name' && typeof op.name === 'string' && op.name.trim()) a.name = op.name.trim().slice(0, 16);
    else if (op.op === 'stats' && op.stats && typeof op.stats === 'object') {
      for (const k of STAT_KEYS) if (k in op.stats) a.stats[k] = int(op.stats[k]);
    } else if (op.op === 'reset') {
      a.stats = { ...blankStats(), earned: a.stats.earned };
      a.drills = {};
    }
  }
  a.cmdAt = cmd.at;
  db[id] = a;
  try {
    localStorage.setItem(KEY, JSON.stringify(db));
  } catch {}
  syncAccount(id, a, 300); // tell the admin page it's done
  emit();
}
function fresh(email, name) {
  return { email, name, created: Date.now(), tokens: START_TOKENS, owned: ['classic'], stick: 'classic', stats: blankStats(), drills: {} };
}
const syncIdOf = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join('');
function fix(a) {
  // a random id for this account's message on the sync servers (see sync.js)
  if (a.email && !a.syncId) a.syncId = syncIdOf();
  a.stats = { ...blankStats(), ...(a.stats || {}) };
  a.owned = a.owned && a.owned.length ? a.owned : ['classic'];
  a.drills = a.drills || {};
  if (!Array.isArray(a.friends)) a.friends = [];
  if (typeof a.tokens !== 'number') a.tokens = START_TOKENS;
  return a;
}

// ---- password hashing (PBKDF2 where the browser allows it)
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
function weakHash(text) {
  // fallback for plain-http pages (e.g. the LAN server) where WebCrypto is missing
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let r = 0; r < 2000; r++) {
    for (let i = 0; i < text.length; i++) {
      h1 = Math.imul(h1 ^ text.charCodeAt(i), 16777619);
      h2 = Math.imul(h2 ^ (text.charCodeAt(i) + r), 2246822519);
    }
  }
  return (h1 >>> 0).toString(16) + (h2 >>> 0).toString(16);
}
async function hashPw(pw, salt) {
  if (window.crypto && crypto.subtle) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256);
    return 'p1:' + toHex(bits);
  }
  return 'w1:' + weakHash(salt + ':' + pw);
}
const newSalt = () => {
  const a = new Uint8Array(12);
  (window.crypto || {}).getRandomValues ? crypto.getRandomValues(a) : a.forEach((_, i) => (a[i] = (Math.random() * 256) | 0));
  return toHex(a);
};
// the admin page (admin.html) uses these to set a new password for an account
export { hashPw as hashPassword, newSalt as makeSalt, KEY as ACCOUNTS_KEY, CUR as CURRENT_KEY, GUEST as GUEST_ID };
const normEmail = (e) => String(e || '').trim().toLowerCase();
export const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normEmail(e));

// ---- the signed-in account
const listeners = new Set();
function emit() {
  listeners.forEach((f) => f(current()));
}
export function onChange(f) {
  listeners.add(f);
}

function currentId() {
  let id = null;
  try {
    id = localStorage.getItem(CUR);
  } catch {}
  return id && db[id] ? id : GUEST;
}
export function current() {
  const id = currentId();
  if (!db[id]) {
    db[id] = fresh(null, 'Guest');
    persist();
  }
  return fix(db[id]);
}
export const isGuest = () => currentId() === GUEST;

function setCurrent(id) {
  try {
    if (id === GUEST) localStorage.removeItem(CUR);
    else localStorage.setItem(CUR, id);
  } catch {}
  emit();
}

export async function signUp(email, name, pw) {
  const id = normEmail(email);
  if (!validEmail(id)) throw new Error('Enter a valid email address.');
  if (!name || !name.trim()) throw new Error('Pick a player name.');
  if (!pw || pw.length < 6) throw new Error('Use a password of at least 6 characters.');
  db = load();
  if (db[id]) throw new Error('There is already an account with that email. Sign in instead.');
  const salt = newSalt();
  const acc = fix(fresh(id, name.trim().slice(0, 16)));
  acc.salt = salt;
  acc.hash = await hashPw(pw, salt);
  // a guest's progress moves into the new account
  const g = db[GUEST];
  if (g && (g.stats.games || g.stats.drills || g.tokens !== START_TOKENS || g.owned.length > 1)) {
    Object.assign(acc, { tokens: g.tokens, owned: [...g.owned], stick: g.stick, stats: { ...g.stats }, drills: { ...g.drills } });
    db[GUEST] = fresh(null, 'Guest');
  }
  db[id] = acc;
  setCurrent(id);
  persist();
  syncAccount(id, acc, 300); // new accounts show on the admin page right away
  listenForAdmin(acc.syncId, (cmd) => applyAdmin(id, cmd));
  return acc;
}

export async function signIn(email, pw) {
  const id = normEmail(email);
  db = load();
  const acc = db[id];
  if (!acc || id === GUEST) throw new Error('No account with that email on this device.');
  const h = await hashPw(pw, acc.salt);
  // an account made over plain http has a fallback hash; accept either kind
  const alt = acc.hash.startsWith('w1:') ? 'w1:' + weakHash(acc.salt + ':' + pw) : h;
  if (h !== acc.hash && alt !== acc.hash) throw new Error('Wrong password.');
  setCurrent(id);
  return acc;
}

export function signOut() {
  setCurrent(GUEST);
}

export function rename(name) {
  const a = current();
  if (name && name.trim()) a.name = name.trim().slice(0, 16);
  persist();
  emit();
}

// ---- tokens & gear
export function addTokens(n) {
  const a = current();
  n = Math.max(0, Math.round(n));
  a.tokens += n;
  a.stats.earned += n;
  persist();
  emit();
  return n;
}
export function buy(id) {
  const a = current();
  const st = stickById(id);
  if (a.owned.includes(id)) return true;
  if (a.tokens < st.price) return false;
  a.tokens -= st.price;
  a.owned.push(id);
  a.stick = id;
  persist();
  emit();
  return true;
}
export function equip(id) {
  const a = current();
  if (!a.owned.includes(id)) return;
  a.stick = id;
  persist();
  emit();
}
export const myStick = () => stickById(current().stick);
export { STICKS };

// ---- stats
let timeBuf = 0;
export function addTime(sec) {
  timeBuf += sec;
  if (timeBuf >= 10) flushTime();
}
export function flushTime() {
  if (timeBuf <= 0) return;
  current().stats.time += timeBuf;
  timeBuf = 0;
  persist();
}

// end of a game: { goals, assists, shots, saves, hits, result: 'win'|'loss'|null }
export function recordGame(r) {
  const s = current().stats;
  s.goals += r.goals || 0;
  s.assists += r.assists || 0;
  s.shots += r.shots || 0;
  s.saves += r.saves || 0;
  s.hits += r.hits || 0;
  if (r.result) {
    s.games++;
    if (r.result === 'win') s.wins++;
    else s.losses++;
  }
  flushTime();
  persist();
  // tokens: playing, winning and what you did
  let t = r.result ? 10 + (r.result === 'win' ? 20 : 0) : 0;
  t += (r.goals || 0) * 5 + (r.assists || 0) * 3 + Math.floor((r.saves || 0) / 2) + (r.hits || 0);
  return addTokens(t);
}

export const MEDALS = ['', 'bronze', 'silver', 'gold'];
const MEDAL_TOKENS = [0, 10, 20, 35];
const NEW_MEDAL_BONUS = [0, 20, 40, 80];
// a finished drill: returns { best, newBest, medal, tokens }
export function recordDrill(id, score, medal) {
  const a = current();
  const d = a.drills[id] || { best: 0, medal: 0, plays: 0 };
  const newBest = score > d.best;
  const upgraded = medal > d.medal;
  let tokens = MEDAL_TOKENS[medal];
  if (upgraded) for (let m = d.medal + 1; m <= medal; m++) tokens += NEW_MEDAL_BONUS[m];
  if (upgraded && medal === 3) a.stats.golds++;
  d.best = Math.max(d.best, score);
  d.medal = Math.max(d.medal, medal);
  d.plays++;
  a.drills[id] = d;
  a.stats.drills++;
  flushTime();
  persist();
  return { best: d.best, newBest, upgraded, medal, tokens: addTokens(tokens) };
}

// ---- leaderboards: every account on this device
export function leaderboard(key) {
  db = load();
  const rows = Object.entries(db).map(([id, a]) => {
    fix(a);
    let v;
    if (key.startsWith('drill:')) v = (a.drills[key.slice(6)] || {}).best || 0;
    else if (key === 'points') v = a.stats.goals + a.stats.assists;
    else v = a.stats[key] || 0;
    return { id, name: a.name + (id === GUEST ? '' : ''), guest: id === GUEST, value: v, me: id === currentId() };
  });
  return rows.filter((r) => r.value > 0 || r.me).sort((x, y) => y.value - x.value);
}
