// Account sync: copies each account's name, email and stats (never the
// password) to the admin page. The summary is sealed with the admin's public
// key and kept on the public message servers the game already uses for online
// parties (one stored message per account), so admin.html sees every account
// from every device, live. See config.js.

import { SYNC_ACCOUNTS, ADMIN_PUBLIC_KEY, ACCOUNT_TOPIC } from './config.js';
import { seal, canSeal } from './seal.js';

const queue = new Map(); // syncId -> [id, account]
let timer = 0;
// per account: { state: 'sending' | 'saved' | 'offline' | 'error', at, servers }
const status = new Map();
const listeners = new Set();
const watching = new Set();
export const syncStatus = (syncId) => status.get(syncId) || null;
export function onSyncStatus(fn) {
  listeners.add(fn);
}
function setStatus(syncId, st) {
  status.set(syncId, { ...(status.get(syncId) || {}), ...st });
  listeners.forEach((f) => f(syncId, status.get(syncId)));
}
let relay = null;
const getRelay = () => (relay ||= import('../net/relay.js'));

export const syncEnabled = () => SYNC_ACCOUNTS && canSeal();

export function summary(id, a) {
  const s = a.stats || {};
  return {
    email: id,
    name: String(a.name || '').slice(0, 16),
    created: a.created || 0,
    updated: Date.now(),
    tokens: a.tokens | 0,
    owned: a.owned || ['classic'],
    stick: a.stick || 'classic',
    stats: {
      games: s.games | 0, wins: s.wins | 0, losses: s.losses | 0, time: Math.round(s.time || 0), goals: s.goals | 0, assists: s.assists | 0,
      shots: s.shots | 0, saves: s.saves | 0, hits: s.hits | 0, drills: s.drills | 0, golds: s.golds | 0, earned: s.earned | 0,
    },
    drills: a.drills || {},
  };
}

// queue an account to be sent; sends are batched and debounced
export function syncAccount(id, a, delay = 4000) {
  if (!syncEnabled() || !id || !a || !a.email || !a.syncId || id.startsWith('__')) return;
  queue.set(a.syncId, [id, a]);
  clearTimeout(timer);
  timer = setTimeout(flush, delay);
}

// remove an account from the admin page (admin.html, when deleting)
export async function unsyncAccount(a) {
  if (!syncEnabled() || !a || !a.syncId) return;
  (await getRelay()).relayRetain(ACCOUNT_TOPIC + a.syncId, null);
}

export async function flush() {
  clearTimeout(timer);
  if (!queue.size) return;
  const items = [...queue.entries()];
  queue.clear();
  try {
    const { relayRetain, relaySubscribe, relayLinks } = await getRelay();
    for (const [syncId, [id, a]] of items) {
      const topic = ACCOUNT_TOPIC + syncId;
      const msg = { v: 1, box: await seal(summary(id, a), ADMIN_PUBLIC_KEY) };
      relayRetain(topic, msg);
      setStatus(syncId, { state: 'sending', mid: msg.mid, sentAt: Date.now() });
      // read our own message back: proof that a server stored it
      if (!watching.has(topic)) {
        watching.add(topic);
        relaySubscribe(topic, (m) => {
          const cur = status.get(syncId);
          if (cur && m.mid === cur.mid) setStatus(syncId, { state: 'saved', at: Date.now(), servers: relayLinks() });
        });
      }
      setTimeout(() => {
        const cur = status.get(syncId);
        if (!cur || cur.state !== 'sending' || cur.mid !== msg.mid) return;
        setStatus(syncId, { state: relayLinks() ? 'error' : 'offline' });
        // keep trying while the page is open
        if (!queue.has(syncId)) queue.set(syncId, [id, a]);
        clearTimeout(timer);
        timer = setTimeout(flush, 30000);
      }, 20000);
    }
  } catch (e) {
    for (const [syncId] of items) setStatus(syncId, { state: 'error', error: String((e && e.message) || e) });
    // try again later
    for (const [k, v] of items) if (!queue.has(k)) queue.set(k, v);
    timer = setTimeout(flush, 60000);
  }
}
