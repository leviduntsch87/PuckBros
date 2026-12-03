// Copies account summaries to the owner's Google Sheet (see config.js).
// Passwords and password hashes never leave the device.

import { ACCOUNT_SYNC_URL } from './config.js';

const queue = new Map(); // email -> summary
let timer = 0;

export const syncEnabled = () => /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(ACCOUNT_SYNC_URL);

export function summary(id, a) {
  const s = a.stats || {};
  return {
    email: id,
    name: String(a.name || '').slice(0, 16),
    created: a.created ? new Date(a.created).toISOString() : '',
    updated: new Date().toISOString(),
    tokens: a.tokens | 0,
    earned: s.earned | 0,
    owned: (a.owned || ['classic']).join(','),
    stick: a.stick || 'classic',
    games: s.games | 0,
    wins: s.wins | 0,
    losses: s.losses | 0,
    time: Math.round(s.time || 0),
    goals: s.goals | 0,
    assists: s.assists | 0,
    shots: s.shots | 0,
    saves: s.saves | 0,
    hits: s.hits | 0,
    drillRuns: s.drills | 0,
    golds: s.golds | 0,
    drills: JSON.stringify(a.drills || {}),
  };
}

// queue an account (by email id) to be sent; sends are batched and debounced
export function syncAccount(id, a, delay = 4000) {
  if (!syncEnabled() || !id || !a || !a.email || id.startsWith('__')) return;
  queue.set(id, summary(id, a));
  clearTimeout(timer);
  timer = setTimeout(flush, delay);
}

export function flush() {
  clearTimeout(timer);
  if (!queue.size) return;
  const accounts = [...queue.values()];
  queue.clear();
  // text/plain + no-cors: a "simple" request Apps Script accepts from any site
  fetch(ACCOUNT_SYNC_URL, { method: 'POST', mode: 'no-cors', keepalive: true, headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ accounts }) }).catch(() => {
    // offline: try again later
    for (const s of accounts) if (!queue.has(s.email)) queue.set(s.email, s);
    timer = setTimeout(flush, 60000);
  });
}

try {
  addEventListener('pagehide', flush);
} catch {}
