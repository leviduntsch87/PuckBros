// Moving the game to a new web address.
//
// Browsers keep saved data (accounts, tokens, stats, keybinds…) per address, so
// a new address starts empty. The old address keeps a tiny forwarding page
// (see bridge/) that packs this game's saved data into the link's #fragment
// and sends the player here. The fragment never goes to any server. This file
// runs before anything else loads, merges that data into this address's
// storage, and wipes it from the address bar.
//
// Merge rules: an account that only exists in the old data is added; one that
// exists in both keeps whichever copy has more time played (friends lists are
// combined); every other setting is only filled in if this address has none.

const TAG = '#move=';
const ACCOUNTS = 'puckbros.accounts.v1';

async function decode(text) {
  const raw = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const zipped = raw[0] === 1;
  let bytes = raw.subarray(1);
  if (zipped) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

const parse = (t) => {
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
};

function mergeAccounts(localText, incomingText) {
  const local = parse(localText) || {};
  const inc = parse(incomingText);
  if (!inc || typeof inc !== 'object') return localText;
  for (const [id, a] of Object.entries(inc)) {
    if (!a || typeof a !== 'object') continue;
    const mine = local[id];
    if (!mine) {
      local[id] = a;
      continue;
    }
    const t = (x) => (x && x.stats && x.stats.time) || 0;
    const keep = t(a) > t(mine) ? { ...a } : { ...mine };
    // combine friends from both copies
    const seen = new Set();
    keep.friends = [...(mine.friends || []), ...(a.friends || [])].filter((f) => f && f.code && !seen.has(f.code) && seen.add(f.code));
    local[id] = keep;
  }
  return JSON.stringify(local);
}

export async function importMove(hash = location.hash) {
  if (!hash.startsWith(TAG)) return false;
  let data = null;
  try {
    data = await decode(hash.slice(TAG.length));
  } catch {}
  // take the data out of the address bar (and history) either way
  try {
    history.replaceState(null, '', location.pathname + location.search);
  } catch {}
  if (!data || typeof data !== 'object' || data.v !== 1 || typeof data.items !== 'object') return false;
  try {
    for (const [k, v] of Object.entries(data.items)) {
      if (!k.startsWith('puckbros') || typeof v !== 'string') continue;
      const cur = localStorage.getItem(k);
      if (k === ACCOUNTS) localStorage.setItem(k, cur ? mergeAccounts(cur, v) : v);
      else if (cur === null) localStorage.setItem(k, v);
    }
    localStorage.setItem('puckbros.moved.v1', String(Date.now()));
  } catch {
    return false;
  }
  return true;
}

// runs as soon as this module loads (top-level await holds the rest of the game until it's done)
export const moved = await importMove();
