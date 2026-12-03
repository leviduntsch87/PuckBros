// Friends + public leaderboards.
//
// Every signed-in account gets a key pair and a short friend code made from its
// public key. A "card" (player name, stick and stats; never the email or
// password) is signed with that key and kept on the same public message servers
// the game uses for online parties, at puckbros/v1/pub/<code>. Everyone's game
// listens to all cards, so the leaderboards rank every player everywhere, and
// a card's timestamp shows whether a friend is online. Because cards are signed,
// nobody else can overwrite yours.

import * as profile from './profile.js';
import { canSeal } from './seal.js';

const PUB_TOPIC = 'puckbros/v1/pub/';
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LEN = 7;
const ONLINE_MS = 150000; // card refreshed within this time = online
const BEAT_MS = 60000;
const MIN_GAP = 20000;
const STAT_KEYS = ['games', 'wins', 'losses', 'time', 'goals', 'assists', 'shots', 'saves', 'hits', 'drills', 'golds', 'earned'];

const subtle = () => (window.crypto && crypto.subtle) || null;
const te = new TextEncoder();
const b64 = (u8) => btoa(String.fromCharCode(...new Uint8Array(u8)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const SIG = { name: 'ECDSA', hash: 'SHA-256' };

export const socialEnabled = () => canSeal();

const cards = new Map(); // code -> verified card
const listeners = new Set();
let notifyT = 0;
function changed() {
  clearTimeout(notifyT);
  notifyT = setTimeout(() => listeners.forEach((f) => f()), 120);
}
export const onSocial = (f) => listeners.add(f);

let relay = null;
const getRelay = () => (relay ||= import('../net/relay.js'));

async function codeOf(x, y) {
  const h = new Uint8Array(await subtle().digest('SHA-256', te.encode(x + '.' + y)));
  let out = '';
  for (let i = 0; i < CODE_LEN; i++) out += ALPHA[h[i] & 31];
  return out;
}
export const normCode = (t) => String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/I/g, '1');
export const validCode = (c) => c.length === CODE_LEN && [...c].every((ch) => ALPHA.includes(ch));

// give an account its key pair + friend code (once; concurrent callers share one attempt)
const keying = new Map();
function ensureKeys(id) {
  if (!keying.has(id)) keying.set(id, makeKeys(id).finally(() => keying.delete(id)));
  return keying.get(id);
}
async function makeKeys(id) {
  const a = profile.accounts().find(([k]) => k === id)?.[1];
  if (!a || id === profile.GUEST_KEY || !subtle()) return null;
  if (a.friendCode && a.cardKey) return a;
  const kp = await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const priv = await subtle().exportKey('jwk', kp.privateKey);
  const code = await codeOf(priv.x, priv.y);
  profile.patchAccount(id, { friendCode: code, cardKey: priv });
  return { ...a, friendCode: code, cardKey: priv };
}

function cardOf(a) {
  const s = a.stats || {};
  const stats = {};
  for (const k of STAT_KEYS) stats[k] = Math.max(0, Math.round(s[k] || 0));
  const drills = {};
  for (const [k, d] of Object.entries(a.drills || {})) if (d && d.best) drills[k] = Math.round(d.best);
  return { code: a.friendCode, x: a.cardKey.x, y: a.cardKey.y, name: String(a.name || 'Player').slice(0, 16), stick: a.stick || 'classic', stats, drills, at: Date.now() };
}

const lastSent = new Map(); // code -> time
const pending = new Map(); // id -> timer
async function publish(id) {
  if (!socialEnabled() || id === profile.GUEST_KEY) return;
  const a = await ensureKeys(id);
  if (!a) return;
  const { relayRetain } = await getRelay();
  const topic = PUB_TOPIC + a.friendCode;
  if (a.private) {
    relayRetain(topic, null);
    cards.delete(a.friendCode);
    changed();
    return;
  }
  const card = cardOf(a);
  const key = await subtle().importKey('jwk', a.cardKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const body = JSON.stringify(card);
  const sig = b64(await subtle().sign(SIG, key, te.encode(body)));
  relayRetain(topic, { v: 1, body, sig });
  lastBody.set(a.friendCode, body);
  goodMsg.set(a.friendCode, { body, sig });
  lastSent.set(a.friendCode, Date.now());
  cards.set(card.code, card); // show our own change straight away
  changed();
}
// coalesce saves: at most one card every MIN_GAP per account
function schedule(id, soon = false) {
  if (pending.has(id)) return;
  const a = profile.accounts().find(([k]) => k === id)?.[1];
  const last = (a && lastSent.get(a.friendCode)) || 0;
  const wait = soon ? 300 : Math.max(2500, MIN_GAP - (Date.now() - last));
  pending.set(
    id,
    setTimeout(() => {
      pending.delete(id);
      publish(id).catch(() => {});
    }, wait)
  );
}

const keyCache = new Map(); // code -> CryptoKey
const lastBody = new Map(); // code -> body already verified
const goodMsg = new Map(); // code -> the last genuine signed message, to put back if someone overwrites it
const repairing = new Set();
function repair(code) {
  // a bad card landed on top of a genuine one: put the genuine one back (one client is enough)
  if (!goodMsg.has(code) || repairing.has(code)) return;
  repairing.add(code);
  setTimeout(() => {
    if (!repairing.has(code)) return; // another player's game already put it back
    repairing.delete(code);
    const g = goodMsg.get(code);
    if (g) getRelay().then(({ relayRetain }) => relayRetain(PUB_TOPIC + code, { v: 1, body: g.body, sig: g.sig }));
  }, 800 + Math.random() * 3000);
}
async function onCard(m, topic) {
  const code = topic.slice(PUB_TOPIC.length);
  if (!m) {
    if (cards.delete(code)) changed();
    return;
  }
  if (await checkCard(m, code)) return;
  repair(code);
}
// true when the message was a genuine card (new or already known)
async function checkCard(m, code) {
  if (typeof m.body !== 'string' || typeof m.sig !== 'string' || m.body.length > 6000) return false;
  if (lastBody.get(code) === m.body) {
    repairing.delete(code); // someone else already fixed it
    return true;
  }
  let c;
  try {
    c = JSON.parse(m.body);
  } catch {
    return false;
  }
  if (!c || c.code !== code || typeof c.x !== 'string' || typeof c.y !== 'string') return false;
  if ((await codeOf(c.x, c.y)) !== code) return false;
  let key = keyCache.get(code);
  if (!key) {
    try {
      key = await subtle().importKey('jwk', { kty: 'EC', crv: 'P-256', x: c.x, y: c.y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    } catch {
      return false;
    }
    keyCache.set(code, key);
  }
  let ok = false;
  try {
    ok = await subtle().verify(SIG, key, unb64(m.sig), te.encode(m.body));
  } catch {}
  if (!ok) return false;
  const old = cards.get(code);
  if (old && old.at > c.at) return true;
  lastBody.set(code, m.body);
  goodMsg.set(code, { body: m.body, sig: m.sig });
  repairing.delete(code);
  const stats = {};
  for (const k of STAT_KEYS) stats[k] = Math.max(0, Math.min(1e9, Math.round(Number(c.stats && c.stats[k]) || 0)));
  const drills = {};
  for (const [k, v] of Object.entries(c.drills || {}).slice(0, 40)) drills[String(k).slice(0, 24)] = Math.max(0, Math.min(1e7, Math.round(Number(v) || 0)));
  cards.set(code, { code, name: String(c.name || 'Player').slice(0, 16), stick: String(c.stick || ''), stats, drills, at: Math.min(Number(c.at) || 0, Date.now() + 60000) });
  // keep a friend's saved name current
  const f = profile.friends().find((x) => x.code === code);
  if (f && f.name !== cards.get(code).name) profile.addFriend(code, cards.get(code).name);
  changed();
  return true;
}

let started = false;
export function startSocial() {
  if (started || !socialEnabled()) return;
  started = true;
  getRelay().then(({ relaySubscribe }) => relaySubscribe(PUB_TOPIC + '+', (m, topic) => onCard(m, topic).catch(() => {})));
  // send every signed-in account on this device once, then keep the current one fresh
  setTimeout(() => {
    for (const [id] of profile.accounts()) if (id !== profile.GUEST_KEY) schedule(id, true);
  }, 600);
  profile.onSave((id) => id !== profile.GUEST_KEY && schedule(id));
  profile.onChange(() => {
    const id = profile.currentKey();
    if (id !== profile.GUEST_KEY && !profile.current().friendCode) schedule(id, true);
    changed();
  });
  setInterval(() => {
    const id = profile.currentKey();
    if (id !== profile.GUEST_KEY && document.visibilityState === 'visible') schedule(id);
  }, BEAT_MS);
}

// ---- reading
export const myCode = () => (profile.isGuest() ? null : profile.current().friendCode || null);
export const cardFor = (code) => cards.get(code) || null;
export const isOnline = (code) => {
  const c = cards.get(code);
  return !!c && Date.now() - c.at < ONLINE_MS;
};
export const lastSeen = (code) => (cards.get(code) || {}).at || 0;
export const playerCount = () => cards.size;

function value(key, stats, drills) {
  if (key.startsWith('drill:')) return (drills || {})[key.slice(6)] || 0;
  if (key === 'points') return (stats.goals || 0) + (stats.assists || 0);
  return stats[key] || 0;
}
// everyone, best first: public cards plus this device's accounts (local data wins: it's the freshest)
export function board(key, { friendsOnly = false } = {}) {
  const me = profile.currentKey();
  const friendSet = new Set(profile.friends().map((f) => f.code));
  const rows = new Map();
  for (const c of cards.values()) rows.set(c.code, { code: c.code, name: c.name, value: value(key, c.stats, c.drills), online: isOnline(c.code) });
  for (const [id, a] of profile.accounts()) {
    const local = id === profile.GUEST_KEY || !a.friendCode;
    if (a.private && id !== me) continue;
    if (local && id !== me) continue; // other guests/unsynced accounts on this device stay off the public board
    const drills = Object.fromEntries(Object.entries(a.drills || {}).map(([k, d]) => [k, (d && d.best) || 0]));
    const k = a.friendCode || 'local:' + id;
    rows.set(k, { code: a.friendCode || null, name: a.name, value: value(key, a.stats, drills), online: id === me, guest: id === profile.GUEST_KEY, me: id === me });
  }
  let list = [...rows.values()];
  for (const r of list) r.friend = !!r.code && friendSet.has(r.code);
  if (friendsOnly) list = list.filter((r) => r.friend || r.me);
  return list.filter((r) => r.value > 0 || (r.me && !r.guest)).sort((x, y) => y.value - x.value || (y.me ? 1 : 0) - (x.me ? 1 : 0));
}
