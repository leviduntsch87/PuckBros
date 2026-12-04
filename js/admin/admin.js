// Puck Bros admin portal: accounts, players, teams, sticks and data.
//
// The game keeps its accounts in each browser's localStorage (see
// js/core/profile.js). This page edits the accounts in this browser and, live,
// shows every account from every other device: each game sends a sealed copy of
// its accounts (see js/core/sync.js) that only the admin key can open.
// Password hashes are never shown.

import '../core/migrate.js'; // must run first: brings saved data over from the old web address
import { TEAMS, FIRST_NAMES, LAST_NAMES } from '../core/constants.js';
import { STICKS, stickById } from '../core/gear.js';
import { DRILLS } from '../game/drills.js';
import { syncAccount, unsyncAccount } from '../core/sync.js';
import { hashPassword, makeSalt, ACCOUNTS_KEY, CURRENT_KEY, GUEST_ID, START_TOKENS } from '../core/profile.js';
import { ADMIN_KEY_WRAPPED, ADMIN_SIGN_WRAPPED, ACCOUNT_TOPIC, COMMAND_TOPIC, SYNC_ACCOUNTS } from '../core/config.js';
import { open as openBox, unwrapAdminKey, exportKey, importKey, canSeal, signText } from '../core/seal.js';

const KEY_STORE = 'puckbros.admin.key.v1'; // the unlocked admin key, if remembered
const SESSION_KEY = 'puckbros.admin.session.v2';
const REMOTE_STORE = 'puckbros.admin.remote.v1'; // accounts received from other devices
const PENDING_STORE = 'puckbros.admin.pending.v1'; // edits waiting for a player's game
const STAT_FIELDS = [['games', 'Games'], ['wins', 'Wins'], ['losses', 'Losses'], ['goals', 'Goals'], ['assists', 'Assists'], ['shots', 'Shots'], ['saves', 'Saves'], ['hits', 'Hits'], ['time', 'Time (sec)'], ['drills', 'Drill runs'], ['golds', 'Gold medals']];
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ storage
const ls = {
  get(k) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, v);
      return true;
    } catch {
      return false;
    }
  },
  del(k) {
    try {
      localStorage.removeItem(k);
    } catch {}
  },
};
const blankStats = () => ({ games: 0, wins: 0, losses: 0, time: 0, goals: 0, assists: 0, shots: 0, saves: 0, hits: 0, drills: 0, golds: 0, earned: 0 });
function fix(a) {
  a.stats = { ...blankStats(), ...(a.stats || {}) };
  a.owned = a.owned && a.owned.length ? a.owned : ['classic'];
  a.drills = a.drills || {};
  if (typeof a.tokens !== 'number') a.tokens = START_TOKENS;
  return a;
}
function loadDb() {
  try {
    const d = JSON.parse(ls.get(ACCOUNTS_KEY) || '{}');
    return d && typeof d === 'object' ? d : {};
  } catch {
    return {};
  }
}
function saveDb(db) {
  if (!ls.set(ACCOUNTS_KEY, JSON.stringify(db))) toast('Could not save: browser storage is blocked or full.');
}
const currentId = () => ls.get(CURRENT_KEY) || GUEST_ID;

// one account -> flat row for the tables
function row(id, a, remote = false, pend = null) {
  fix(a);
  const s = a.stats;
  const drills = DRILLS.map((d) => a.drills[d.id] || { best: 0, medal: 0, plays: 0 });
  return {
    id,
    a,
    remote,
    pending: pend,
    guest: id === GUEST_ID,
    me: !remote && id === currentId(),
    name: a.name || '(no name)',
    email: id === GUEST_ID ? '' : a.email || id,
    created: a.created || 0,
    tokens: a.tokens,
    earned: s.earned,
    spent: Math.max(0, s.earned + START_TOKENS - a.tokens),
    owned: a.owned.length,
    stick: a.stick || 'classic',
    games: s.games,
    wins: s.wins,
    losses: s.losses,
    winPct: s.games ? s.wins / s.games : 0,
    time: s.time,
    goals: s.goals,
    assists: s.assists,
    points: s.goals + s.assists,
    ppg: s.games ? (s.goals + s.assists) / s.games : 0,
    shots: s.shots,
    shPct: s.shots ? s.goals / s.shots : 0,
    saves: s.saves,
    hits: s.hits,
    drillsPlayed: s.drills,
    golds: drills.filter((d) => d.medal === 3).length,
    medals: drills.reduce((n, d) => n + (d.medal > 0), 0),
    drillData: drills,
    hashKind: !a.hash ? 'none' : a.hash.startsWith('p1:') ? 'PBKDF2' : 'fallback',
  };
}
function allRows() {
  const db = loadDb();
  const rows = Object.entries(db).map(([id, a]) => row(id, a));
  for (const [id, r] of remote) if (!db[id]) rows.push(remoteRow(id));
  return rows;
}
// a remote account as it will be once its pending edits are applied
function remoteRow(id) {
  const r = remote.get(id);
  const p = pending.get(id);
  const a = structuredClone(r.a);
  fix(a);
  if (p) for (const op of p.ops) applyOp(a, op);
  return row(id, a, true, p || null);
}

// ------------------------------------------------------------------ edits
// One edit is an op; the game applies the same ops (js/core/profile.js applyAdmin).
const intv = (v, max = 1e9) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
function applyOp(a, op) {
  if (op.op === 'tokensAdd') {
    a.tokens = intv(a.tokens + op.n, 1e7);
    if (op.n > 0) a.stats.earned += op.n;
  } else if (op.op === 'tokensSet') a.tokens = intv(op.n, 1e7);
  else if (op.op === 'give' && !a.owned.includes(op.stick)) a.owned.push(op.stick);
  else if (op.op === 'take' && op.stick !== 'classic') {
    a.owned = a.owned.filter((x) => x !== op.stick);
    if (a.stick === op.stick) a.stick = 'classic';
  } else if (op.op === 'equip' && a.owned.includes(op.stick)) a.stick = op.stick;
  else if (op.op === 'name') a.name = op.name.trim().slice(0, 16);
  else if (op.op === 'stats') for (const [k] of STAT_FIELDS) if (k in op.stats) a.stats[k] = intv(op.stats[k]);
  else if (op.op === 'reset') {
    a.stats = { ...blankStats(), earned: a.stats.earned };
    a.drills = {};
  }
}
const pending = new Map(); // email -> { at, ops, syncId }
try {
  for (const [id, p] of Object.entries(JSON.parse(ls.get(PENDING_STORE) || '{}'))) if (p && Array.isArray(p.ops)) pending.set(id, p);
} catch {}
const savePending = () => ls.set(PENDING_STORE, JSON.stringify(Object.fromEntries(pending)));
let signKey = null;

// apply ops to one account: here for accounts in this browser, by signed command for the rest
async function edit(id, ops) {
  const db = loadDb();
  if (db[id]) {
    fix(db[id]);
    ops.forEach((op) => applyOp(db[id], op));
    saveDb(db);
    syncAccount(id, db[id], 500);
    return 'done';
  }
  const r = remote.get(id);
  if (!r || !r.syncId || !signKey || !relayMod) return 'failed';
  const prev = pending.get(id);
  // every edit gets its own increasing number, so each game applies it exactly once
  const first = Math.max(Date.now(), prev ? prev.at + 1 : 0, (r.a.cmdAt || 0) + 1);
  const fresh = ops.map((op, i) => ({ ...op, id: first + i }));
  const at = first + ops.length - 1;
  // everything not yet confirmed goes in one command (the servers keep only the latest)
  const all = (prev ? prev.ops : []).concat(fresh).slice(-150);
  const body = JSON.stringify({ v: 1, syncId: r.syncId, email: id, at, ops: all });
  relayMod.relayRetain(COMMAND_TOPIC + r.syncId, { body, sig: await signText(body, signKey) });
  pending.set(id, { at, ops: all, syncId: r.syncId });
  savePending();
  return 'sent';
}
async function editAndShow(id, ops, msg) {
  const res = await edit(id, ops);
  if (res === 'failed') return toast('Could not send that: the sync servers are not connected.');
  toast(res === 'sent' ? `${msg}. It applies as soon as their game is open.` : msg);
  render();
  if (openId === id && !$('drawer').hidden) openAccount(id);
}

// ------------------------------------------------------------------ accounts from other devices
const remote = new Map(); // email -> { a, syncId }
try {
  for (const [id, r] of Object.entries(JSON.parse(ls.get(REMOTE_STORE) || '{}'))) if (r && r.a) remote.set(id, r);
} catch {}
const saveRemote = () => ls.set(REMOTE_STORE, JSON.stringify(Object.fromEntries(remote)));
let privKey = null;
let renderSoon = 0;
const stats = { received: 0, unreadable: 0, last: 0 };
async function onRemote(m) {
  if (!privKey || !m || !m.box) return;
  let s;
  try {
    s = await openBox(m.box, privKey);
  } catch {
    stats.unreadable++; // sealed for a different admin key
    return;
  }
  stats.received++;
  stats.last = Date.now();
  if (!s || typeof s.email !== 'string' || typeof s.name !== 'string') return;
  const id = s.email.trim().toLowerCase();
  const old = remote.get(id);
  if (old && (old.a.updated || 0) > (s.updated || 0)) return;
  const syncId = m.topic ? m.topic.slice(ACCOUNT_TOPIC.length) : (old && old.syncId);
  remote.set(id, {
    syncId,
    a: { email: id, name: s.name.slice(0, 16), created: +s.created || 0, updated: +s.updated || 0, tokens: +s.tokens || 0, owned: Array.isArray(s.owned) ? s.owned.map(String) : ['classic'], stick: String(s.stick || 'classic'), stats: s.stats || {}, drills: s.drills && typeof s.drills === 'object' ? s.drills : {}, syncId, cmdAt: +s.cmdAt || 0 },
  });
  saveRemote();
  const p = pending.get(id);
  if (p && (+s.cmdAt || 0) >= p.at) {
    pending.delete(id);
    savePending();
    if (!$('app').hidden) toast(`${s.name}'s game applied your changes`);
  }
  clearTimeout(renderSoon);
  renderSoon = setTimeout(() => {
    if ($('app').hidden) return;
    render(true);
    if (openId === id && !$('drawer').hidden && !loadDb()[openId]) openAccount(openId);
  }, 250);
}
let relayMod = null;
async function startLive() {
  if (!SYNC_ACCOUNTS || relayMod) return;
  relayMod = await import('../net/relay.js');
  relayMod.relaySubscribe(ACCOUNT_TOPIC + '+', (m, topic) => onRemote({ ...m, topic }));
  setInterval(liveStatus, 1000);
  liveStatus();
}
function liveStatus() {
  const el = $('live');
  if (!el) return;
  const n = relayMod ? relayMod.relayLinks() : 0;
  el.className = 'live ' + (n ? 'on' : 'off');
  el.textContent = n ? `Live · ${remote.size} synced` : 'Connecting…';
  el.title = n ? `Connected to ${n} of 4 sync servers. New accounts and stats appear here automatically.` : 'Connecting to the sync servers…';
  const d = $('syncDiag');
  if (d) d.textContent = `${n} of 4 sync servers connected · ${stats.received} updates received this visit${stats.last ? ' · last at ' + new Date(stats.last).toLocaleTimeString() : ''}${stats.unreadable ? ` · ${stats.unreadable} sealed for a different admin key` : ''}`;
}
// the Guest slot only counts once it has done something
const hasProgress = (r) => !r.guest || r.games || r.drillsPlayed || r.tokens !== START_TOKENS || r.owned > 1 || r.time > 30;

// ------------------------------------------------------------------ formatting
const nf = new Intl.NumberFormat();
const num = (v) => nf.format(Math.round(v));
const pct = (v) => (v * 100).toFixed(1) + '%';
const dec = (v) => v.toFixed(2);
function dur(sec) {
  sec = Math.round(sec || 0);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${sec % 60}s`;
  return `${sec}s`;
}
const date = (t) => (t ? new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—');
const dateTime = (t) => (t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const hex = (c) => '#' + c.toString(16).padStart(6, '0');

// tiny element builder; text always goes in as text, never HTML
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}
const pill = (text, cls = '') => h('span', { class: 'pill ' + cls }, text);
const medal = (m) => h('span', { class: 'medal m' + m, title: ['none', 'bronze', 'silver', 'gold'][m] });
const stickBar = (st) => h('span', { class: 'stick', title: st.name }, [st.knob, st.shaft, st.accent, st.shaft, st.blade, st.tape].map((c) => h('i', { style: `background:${hex(c)}` })));
const nameCell = (r) => h('span', {}, h('b', {}, r.name), ' ', r.guest && pill('guest', 'guest'), ' ', r.me && pill('signed in', 'me'), ' ', r.remote && pill('other device', 'remote'), ' ', r.pending && pill('changes waiting', 'weak'));

let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

// ------------------------------------------------------------------ sortable table
// cols: [{ key, label, n (numeric), fmt(row) -> node|text, sort: false }]
function table(cols, rows, state, onRow) {
  const sorted = [...rows];
  if (state.key) {
    const c = cols.find((x) => x.key === state.key);
    const get = c && c.val ? c.val : (r) => r[state.key];
    sorted.sort((x, y) => {
      const a = get(x);
      const b = get(y);
      const d = typeof a === 'string' ? a.localeCompare(b) : a - b;
      return state.dir * d;
    });
  }
  const head = h('tr', {}, cols.map((c) => {
    const on = state.key === c.key;
    return h('th', {
      class: [c.n && 'n', c.sort !== false && 'sort', on && 'on'].filter(Boolean).join(' '),
      onclick: c.sort === false ? null : () => {
        state.dir = on ? -state.dir : c.n ? -1 : 1;
        state.key = c.key;
        render();
      },
    }, c.label, on ? (state.dir > 0 ? ' ▲' : ' ▼') : '');
  }));
  const body = sorted.length
    ? sorted.map((r) => h('tr', { class: onRow ? 'click' : '', onclick: onRow ? () => onRow(r) : null }, cols.map((c) => h('td', { class: c.n ? 'n' : '' }, c.fmt ? c.fmt(r) : r[c.key]))))
    : h('tr', {}, h('td', { colspan: cols.length, class: 'empty' }, 'Nothing here yet.'));
  return h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, head), h('tbody', {}, body)));
}

// ------------------------------------------------------------------ views
const TABS = [
  ['overview', 'Overview'],
  ['accounts', 'Accounts'],
  ['players', 'Players'],
  ['drills', 'Drills'],
  ['teams', 'Teams'],
  ['sticks', 'Sticks'],
  ['data', 'Data'],
];
let tab = (location.hash || '').slice(1);
if (!TABS.some(([k]) => k === tab)) tab = 'overview';
const sortState = {
  accounts: { key: 'created', dir: -1 },
  players: { key: 'points', dir: -1 },
  sticks: { key: 'price', dir: 1 },
};
let query = '';
let showGuest = true;

function tile(k, v, s) {
  return h('div', { class: 'tile' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v), s && h('div', { class: 's' }, s));
}

function viewOverview() {
  const rows = allRows();
  const real = rows.filter((r) => !r.guest);
  const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
  const week = Date.now() - 7 * 864e5;
  const top = (k, fmt = num) =>
    h('table', { class: 'mini' }, h('tbody', {},
      rows.filter((r) => r[k] > 0).sort((a, b) => b[k] - a[k]).slice(0, 5).map((r, i) =>
        h('tr', { class: 'click', onclick: () => openAccount(r.id) }, h('td', {}, i + 1), h('td', {}, nameCell(r)), h('td', { class: 'n' }, fmt(r[k]))))
    ));
  const newest = [...real].sort((a, b) => b.created - a.created).slice(0, 6);
  return [
    h('h2', {}, 'Overview'),
    h('div', { class: 'tiles' },
      tile('Accounts', num(real.length), `${real.filter((r) => r.created > week).length} new this week`),
      tile('Games played', num(sum('games')), `${num(sum('wins'))} wins`),
      tile('Time on ice', dur(sum('time'))),
      tile('Goals', num(sum('goals')), `${num(sum('assists'))} assists`),
      tile('Saves', num(sum('saves'))),
      tile('Hits', num(sum('hits'))),
      tile('Tokens held', num(sum('tokens')), `${num(sum('earned'))} earned in total`),
      tile('Sticks bought', num(rows.reduce((n, r) => n + r.owned - 1, 0))),
      tile('Drill runs', num(sum('drillsPlayed')), `${num(sum('golds'))} gold medals`),
    ),
    h('div', { class: 'grid2', style: 'margin-top:14px' },
      h('div', { class: 'card' }, h('h3', {}, 'Newest accounts'),
        newest.length
          ? h('table', { class: 'mini' }, h('tbody', {}, newest.map((r) => h('tr', { class: 'click', onclick: () => openAccount(r.id) }, h('td', {}, nameCell(r)), h('td', { class: 'muted' }, r.email), h('td', { class: 'n muted' }, date(r.created))))))
          : h('p', { class: 'muted' }, 'No accounts yet. Players create one from the chip at the top of the game menu.')),
      h('div', { class: 'card' }, h('h3', {}, 'Top scorers (points)'), top('points')),
      h('div', { class: 'card' }, h('h3', {}, 'Most time played'), top('time', dur)),
      h('div', { class: 'card' }, h('h3', {}, 'Richest (tokens)'), top('tokens')),
    ),
  ];
}

function filterRows(rows) {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => (showGuest || !r.guest) && hasProgress(r) && (!q || r.name.toLowerCase().includes(q) || r.email.toLowerCase().includes(q)));
}
function toolbar(extra) {
  const inp = h('input', { type: 'search', placeholder: 'Search name or email', value: query, style: 'flex:1;max-width:320px' });
  inp.addEventListener('input', () => {
    query = inp.value;
    render(true);
  });
  return h('div', { class: 'row', style: 'margin-bottom:10px' },
    inp,
    h('label', { class: 'row', style: 'gap:6px' }, h('input', { type: 'checkbox', checked: showGuest, onchange: (e) => { showGuest = e.target.checked; render(); } }), 'Show Guest'),
    h('span', { class: 'spacer' }),
    extra,
  );
}

function viewAccounts() {
  const rows = filterRows(allRows());
  return [
    h('h2', {}, 'Accounts'),
    toolbar([h('button', { class: 'btn', onclick: () => everyoneForm() }, 'Edit everyone'), h('button', { class: 'btn primary', onclick: newAccountForm }, '+ New account')]),
    table([
      { key: 'name', label: 'Player name', fmt: nameCell },
      { key: 'email', label: 'Email' },
      { key: 'created', label: 'Created', n: true, fmt: (r) => date(r.created) },
      { key: 'tokens', label: 'Tokens', n: true, fmt: (r) => num(r.tokens) },
      { key: 'games', label: 'GP', n: true },
      { key: 'winPct', label: 'W-L', n: true, fmt: (r) => `${r.wins}-${r.losses}` },
      { key: 'time', label: 'Time', n: true, fmt: (r) => dur(r.time) },
      { key: 'owned', label: 'Sticks', n: true, fmt: (r) => h('span', {}, stickBar(stickById(r.stick)), ' ', r.owned) },
      { key: 'hashKind', label: 'Password', fmt: (r) => (r.guest ? '—' : r.hashKind === 'PBKDF2' ? 'hashed' : r.hashKind === 'none' ? pill('none', 'weak') : pill('fallback', 'weak')) },
    ], rows, sortState.accounts, (r) => openAccount(r.id)),
    h('p', { class: 'muted' }, `${rows.length} shown. Click a row to edit tokens, sticks, name or password, or to delete the account.`),
  ];
}

function viewPlayers() {
  const rows = filterRows(allRows());
  return [
    h('h2', {}, 'Players'),
    h('p', { class: 'muted' }, 'Career stats of every player, from every device. In-game teammates and opponents are bots with names drawn fresh each game (see Teams).'),
    toolbar(),
    table([
      { key: 'name', label: 'Player', fmt: nameCell },
      { key: 'games', label: 'GP', n: true },
      { key: 'wins', label: 'W', n: true },
      { key: 'losses', label: 'L', n: true },
      { key: 'winPct', label: 'Win%', n: true, fmt: (r) => (r.games ? pct(r.winPct) : '—') },
      { key: 'goals', label: 'G', n: true },
      { key: 'assists', label: 'A', n: true },
      { key: 'points', label: 'P', n: true, fmt: (r) => h('b', {}, r.points) },
      { key: 'ppg', label: 'P/GP', n: true, fmt: (r) => (r.games ? dec(r.ppg) : '—') },
      { key: 'shots', label: 'Shots', n: true },
      { key: 'shPct', label: 'Sh%', n: true, fmt: (r) => (r.shots ? pct(r.shPct) : '—') },
      { key: 'saves', label: 'Saves', n: true },
      { key: 'hits', label: 'Hits', n: true },
      { key: 'time', label: 'TOI', n: true, fmt: (r) => dur(r.time) },
      { key: 'medals', label: 'Medals', n: true, fmt: (r) => h('span', {}, r.drillData.map((d) => medal(d.medal))) },
    ], rows, sortState.players, (r) => openAccount(r.id)),
  ];
}

function viewDrills() {
  const rows = allRows().filter(hasProgress);
  return [
    h('h2', {}, 'Training Center'),
    h('div', { class: 'grid2' }, DRILLS.map((d, i) => {
      const ranked = rows.filter((r) => r.drillData[i].best > 0).sort((a, b) => b.drillData[i].best - a.drillData[i].best);
      const plays = rows.reduce((n, r) => n + r.drillData[i].plays, 0);
      return h('div', { class: 'card' },
        h('h3', {}, `${d.icon} ${d.name}`),
        h('p', { class: 'muted', style: 'margin:0 0 8px' }, `${d.kind} · ${num(plays)} runs · medals at ${d.medals.map(num).join(' / ')}`),
        ranked.length
          ? h('table', { class: 'mini' }, h('tbody', {}, ranked.slice(0, 8).map((r, k) =>
            h('tr', { class: 'click', onclick: () => openAccount(r.id) }, h('td', {}, k + 1), h('td', {}, medal(r.drillData[i].medal), nameCell(r)), h('td', { class: 'n' }, num(r.drillData[i].best)), h('td', { class: 'n muted' }, `${r.drillData[i].plays}×`)))))
          : h('p', { class: 'muted' }, 'No scores yet.'));
    })),
  ];
}

function viewTeams() {
  return [
    h('h2', {}, 'Teams'),
    h('div', { class: 'grid2' }, TEAMS.map((t) =>
      h('div', { class: 'card team' },
        h('div', { class: 'crest', style: `background:${hex(t.primary)};border-color:${hex(t.secondary)};color:${hex(t.trim)}` }, t.short),
        h('div', {},
          h('b', {}, t.name),
          h('div', { class: 'row muted', style: 'gap:6px;margin-top:4px;font-size:12.5px' },
            ['primary', 'secondary', 'trim', 'skin'].map((k) => h('span', {}, h('span', { class: 'swatch', style: `background:${hex(t[k])}` }), ' ', k)))))
    )),
    h('h3', {}, 'Bot player name pool'),
    h('p', { class: 'muted' }, `Every game builds its rosters by pairing a random first and last name (${FIRST_NAMES.length} × ${LAST_NAMES.length} = ${FIRST_NAMES.length * LAST_NAMES.length} combinations) with a random jersey number from 2 to 98. About 60% of skaters shoot left. Online games share the host's roster with every guest.`),
    h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h3', {}, 'First names'), FIRST_NAMES.join(', ')),
      h('div', { class: 'card' }, h('h3', {}, 'Last names'), LAST_NAMES.join(', '))),
  ];
}

function viewSticks() {
  const rows = allRows().filter(hasProgress);
  const data = STICKS.map((s) => ({
    ...s,
    st: s,
    owners: rows.filter((r) => r.a.owned.includes(s.id)).length,
    using: rows.filter((r) => r.stick === s.id).length,
  }));
  data.forEach((d) => (d.revenue = d.price * (d.id === 'classic' ? 0 : d.owners)));
  const max = Math.max(1, ...data.map((d) => d.owners));
  return [
    h('h2', {}, 'Stick Shop'),
    h('div', { class: 'tiles', style: 'margin-bottom:12px' },
      tile('Tokens spent in shop', num(data.reduce((n, d) => n + d.revenue, 0))),
      tile('Most owned', [...data].filter((d) => d.id !== 'classic').sort((a, b) => b.owners - a.owners)[0]?.owners ? [...data].filter((d) => d.id !== 'classic').sort((a, b) => b.owners - a.owners)[0].name : '—')),
    table([
      { key: 'name', label: 'Stick', fmt: (d) => h('span', {}, stickBar(d.st), ' ', h('b', {}, d.name)) },
      { key: 'price', label: 'Price', n: true, fmt: (d) => (d.price ? num(d.price) : 'free') },
      { key: 'owners', label: 'Owners', n: true },
      { key: 'own', label: '', sort: false, fmt: (d) => h('div', { class: 'bar' }, h('i', { style: `width:${(d.owners / max) * 100}%` })) },
      { key: 'using', label: 'Equipped', n: true },
      { key: 'revenue', label: 'Tokens spent', n: true, fmt: (d) => num(d.revenue) },
    ], data, sortState.sticks),
  ];
}

function viewData() {
  const raw = ls.get(ACCOUNTS_KEY) || '';
  const n = Object.keys(loadDb()).filter((k) => k !== GUEST_ID).length;
  const file = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: (e) => importFile(e.target.files[0]) });
  return [
    h('h2', {}, 'Data'),
    h('div', { class: 'grid2' },
      h('div', { class: 'card' },
        h('h3', {}, 'Export'),
        h('p', { class: 'muted' }, `Download all ${n} accounts (with their stats, tokens and sticks) as a JSON file. Password hashes are included so the accounts still sign in after an import, but never shown here.`),
        h('div', { class: 'row' },
          h('button', { class: 'btn primary', onclick: () => exportJson(true) }, 'Export accounts'),
          h('button', { class: 'btn', onclick: () => exportJson(false) }, 'Export stats only (no passwords)'),
          h('button', { class: 'btn', onclick: exportCsv }, 'Export CSV'))),
      h('div', { class: 'card' },
        h('h3', {}, 'Import'),
        h('p', { class: 'muted' }, 'Merge accounts from an export file, e.g. from another computer. An account that already exists here keeps whichever copy has more games and drill runs.'),
        file,
        h('button', { class: 'btn', onclick: () => file.click() }, 'Import JSON…')),
      h('div', { class: 'card' },
        h('h3', {}, 'Storage'),
        h('div', { class: 'kv' },
          h('div', { class: 'k' }, 'Key'), h('div', { class: 'v' }, ACCOUNTS_KEY),
          h('div', { class: 'k' }, 'Size'), h('div', { class: 'v' }, `${num(raw.length / 1024)} KB`),
          h('div', { class: 'k' }, 'Signed in'), h('div', { class: 'v' }, currentId() === GUEST_ID ? 'Guest' : currentId()))),
      h('div', { class: 'card' },
        h('h3', {}, 'Synced accounts'),
        h('p', { class: 'muted' }, `${remote.size} accounts received from other devices are kept in this browser.`),
        h('p', { id: 'syncDiag', class: 'muted' }, 'Connecting to the sync servers…'),
        h('button', { class: 'btn', onclick: () => { remote.clear(); saveRemote(); render(); toast('Cleared. Accounts reappear as their players play.'); } }, 'Clear synced list'),
        h('h3', {}, 'Danger zone'),
        h('button', { class: 'btn danger', onclick: wipeAll }, 'Delete all accounts'))),
  ];
}

const VIEWS = { overview: viewOverview, accounts: viewAccounts, players: viewPlayers, drills: viewDrills, teams: viewTeams, sticks: viewSticks, data: viewData };

function render(keepFocus) {
  const nav = $('tabs');
  nav.replaceChildren(...TABS.map(([k, label]) => h('button', { class: k === tab ? 'on' : '', onclick: () => go(k) }, label)));
  const view = $('view');
  const active = document.activeElement;
  const refocus = keepFocus && active && active.type === 'search' ? active.selectionStart : null;
  view.replaceChildren(...[VIEWS[tab]()].flat());
  if (refocus != null) {
    const s = view.querySelector('input[type=search]');
    s.focus();
    s.setSelectionRange(refocus, refocus);
  }
}
function go(k) {
  tab = k;
  history.replaceState(null, '', '#' + k);
  render();
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------------ account drawer
let openId = null;
function closeDrawer() {
  $('drawer').hidden = true;
  openId = null;
}
$('drawer').addEventListener('click', (e) => {
  if (e.target.hasAttribute('data-close')) closeDrawer();
});
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('drawer').hidden) closeDrawer();
});

// tabs inside the side panel, so each one shows a single topic
let drawerTab = 'summary';
let drawerFor = null;
function panelTabs(tabs, cur, pick) {
  return h('div', { class: 'ptabs', role: 'tablist' }, tabs.map(([k, label]) =>
    h('button', { role: 'tab', 'aria-selected': k === cur ? 'true' : 'false', class: k === cur ? 'on' : '', onclick: () => pick(k) }, label)));
}

function openAccount(id, tabName) {
  const db = loadDb();
  const local = !!db[id];
  if (!local && !remote.has(id)) return closeDrawer();
  if (tabName) drawerTab = tabName;
  else if (drawerFor !== id) drawerTab = 'summary';
  drawerFor = id;
  openId = id;
  const r = local ? row(id, db[id]) : remoteRow(id);
  const a = r.a;
  const go = (ops, msg) => editAndShow(id, ops, msg);
  const tokInp = h('input', { type: 'number', step: '1', placeholder: 'e.g. 50 or -20' });
  const nameInp = h('input', { type: 'text', maxlength: 16, value: a.name });
  const pwInp = h('input', { type: 'password', placeholder: 'New password (6+ characters)', autocomplete: 'new-password' });
  const statInps = STAT_FIELDS.map(([k, label]) => [k, h('input', { type: 'number', min: 0, step: 1, value: a.stats[k] || 0, 'aria-label': label })]);
  const sections = {
    summary: () => [
    h('div', { class: 'kv', style: 'margin-top:12px' },
      h('div', { class: 'k' }, 'Email'), h('div', { class: 'v' }, r.email || '— (guest slot)'),
      h('div', { class: 'k' }, 'Created'), h('div', { class: 'v' }, dateTime(r.created)),
      r.remote && [h('div', { class: 'k' }, 'Last synced'), h('div', { class: 'v' }, dateTime(remote.get(id).a.updated))],
      h('div', { class: 'k' }, 'Tokens'), h('div', { class: 'v' }, h('b', {}, num(r.tokens)), h('span', { class: 'muted' }, ` · ${num(r.earned)} earned · ${num(r.spent)} spent`)),
      h('div', { class: 'k' }, 'Password'), h('div', { class: 'v' }, r.guest ? '—' : r.remote ? 'Set (stays on the player\'s device)' : r.hashKind === 'PBKDF2' ? 'Set (PBKDF2-SHA256, salted)' : r.hashKind === 'fallback' ? 'Set (fallback hash: made over plain http)' : 'Not set'),
      h('div', { class: 'k' }, 'Time played'), h('div', { class: 'v' }, dur(r.time))),
      h('h3', {}, 'Career'),
      h('div', { class: 'tiles' }, tile('GP', r.games, `${r.wins}-${r.losses}`), tile('Points', r.points, `${r.goals} G · ${r.assists} A`), tile('Shots', r.shots, r.shots ? pct(r.shPct) : ''), tile('Saves', r.saves), tile('Hits', r.hits)),
    ],
    items: () => [
    h('h3', {}, 'Tokens'),
    h('p', { class: 'muted hint' }, 'Balance: ', h('b', { style: 'color:var(--text)' }, num(r.tokens)), '. Type an amount to give (or a minus to take), or a new balance.'),
    h('div', { class: 'row' }, tokInp,
      h('button', { class: 'btn', onclick: () => {
        const v = Math.round(Number(tokInp.value));
        if (!v) return toast('Enter an amount, like 50 or -20.');
        go([{ op: 'tokensAdd', n: v }], `${v > 0 ? 'Gave' : 'Took'} ${Math.abs(v)} tokens`);
      } }, 'Give / take'),
      h('button', { class: 'btn', onclick: () => {
        if (tokInp.value === '' || !(Number(tokInp.value) >= 0)) return toast('Enter the new balance.');
        go([{ op: 'tokensSet', n: Math.round(Number(tokInp.value)) }], `Balance set to ${Math.round(Number(tokInp.value))}`);
      } }, 'Set balance')),

    h('h3', {}, 'Sticks'),
      h('p', { class: 'muted hint' }, 'Tick to give, untick to take, ★ to equip.'),
    h('div', { class: 'sticks-own' }, STICKS.map((s) => {
      const own = a.owned.includes(s.id);
      return h('label', { class: a.stick === s.id ? 'eq' : '' },
        h('input', { type: 'checkbox', checked: own, disabled: s.id === 'classic', onchange: (e) => go([{ op: e.target.checked ? 'give' : 'take', stick: s.id }], `${e.target.checked ? 'Gave' : 'Took'} ${s.name}`) }),
        stickBar(s), h('span', { style: 'flex:1' }, s.name),
        own && a.stick !== s.id && h('button', { class: 'btn ghost sm', title: 'Equip', onclick: (e) => { e.preventDefault(); go([{ op: 'equip', stick: s.id }], `Equipped ${s.name}`); } }, '★'));
    })),
    ],
    stats: () => [
    h('h3', {}, 'Stats'),
    h('div', { class: 'stat-edit' }, statInps.map(([k, inp]) => h('label', {}, h('span', {}, STAT_FIELDS.find((f) => f[0] === k)[1]), inp))),
    h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { class: 'btn', onclick: () => {
        const stats = {};
        for (const [k, inp] of statInps) if (Number(inp.value) !== (a.stats[k] || 0)) stats[k] = intv(inp.value);
        if (!Object.keys(stats).length) return toast('Change a number first.');
        go([{ op: 'stats', stats }], 'Stats saved');
      } }, 'Save stats'),
      h('button', { class: 'btn', onclick: () => confirm(`Reset ${r.name}'s stats and drill scores to zero? Tokens and sticks stay.`) && go([{ op: 'reset' }], 'Stats reset') }, 'Reset all stats')),

    h('h3', {}, 'Drills'),
    h('table', { class: 'mini' }, h('tbody', {}, DRILLS.map((d, i) => h('tr', {}, h('td', {}, medal(r.drillData[i].medal), d.name), h('td', { class: 'n' }, r.drillData[i].best ? num(r.drillData[i].best) : '—'), h('td', { class: 'n muted' }, `${r.drillData[i].plays}×`))))),
    ],
    account: () => [
    h('div', { class: 'actions' },
      h('div', { class: 'row' }, nameInp, h('button', { class: 'btn', onclick: () => {
        const v = nameInp.value.trim().slice(0, 16);
        if (!v) return toast('Enter a name.');
        go([{ op: 'name', name: v }], 'Renamed');
      } }, 'Rename')),
      local && !r.guest && h('div', { class: 'row' }, pwInp, h('button', { class: 'btn', onclick: async () => {
        const pw = pwInp.value;
        if (pw.length < 6) return toast('Use at least 6 characters.');
        const salt = makeSalt();
        const hash = await hashPassword(pw, salt);
        const d = loadDb();
        Object.assign(d[id], { salt, hash });
        saveDb(d);
        toast('Password changed');
        openAccount(id);
      } }, 'Set password')),
      h('div', { class: 'row' },
        local && r.me && !r.guest && h('button', { class: 'btn', onclick: () => { ls.del(CURRENT_KEY); toast('Signed out'); render(); openAccount(id); } }, 'Sign out'),
        r.pending && h('button', { class: 'btn', onclick: () => { pending.delete(id); savePending(); if (relayMod) relayMod.relayRetain(COMMAND_TOPIC + remote.get(id).syncId, null); toast('Waiting changes cancelled'); render(); openAccount(id); } }, 'Cancel waiting changes'),
        h('span', { class: 'spacer' }),
        local
          ? h('button', { class: 'btn danger', onclick: () => {
            if (!confirm(r.guest ? 'Clear the Guest progress?' : `Delete ${r.name} (${r.email})? This cannot be undone.`)) return;
            const d = loadDb();
            unsyncAccount(d[id]);
            delete d[id];
            remote.delete(id);
            saveRemote();
            saveDb(d);
            if (currentId() === id) ls.del(CURRENT_KEY);
            closeDrawer();
            render();
            toast(r.guest ? 'Guest cleared' : 'Account deleted');
          } }, r.guest ? 'Clear guest' : 'Delete account')
          : h('button', { class: 'btn danger', onclick: () => {
            if (!confirm(`Remove ${r.name} from this list? It comes back if they play again. (Their account stays on their device.)`)) return;
            unsyncAccount({ syncId: remote.get(id).syncId });
            remote.delete(id);
            saveRemote();
            closeDrawer();
            render();
            toast('Removed from the list');
          } }, 'Remove from list'))),
    ],
  };
  const body = [
    h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, r.name), r.guest && pill('guest', 'guest'), r.me && pill('signed in', 'me'), r.remote && pill('other device', 'remote'), h('span', { class: 'spacer' }), h('button', { class: 'btn ghost sm', onclick: closeDrawer }, '✕')),
    r.pending && h('p', { class: 'pending-note' }, `Changes waiting: ${r.pending.ops.length} edit${r.pending.ops.length === 1 ? '' : 's'} sent ${dateTime(r.pending.at)}. They apply as soon as ${r.name}'s game is open, and this page confirms it. The numbers below already include them.`),
    panelTabs([['summary', 'Summary'], ['items', 'Tokens & sticks'], ['stats', 'Stats'], ['account', 'Account']], drawerTab, (k) => openAccount(id, k)),
    h('div', { class: 'ppanel' }, sections[drawerTab]().flat().filter(Boolean)),
  ];
  $('drawerBody').replaceChildren(...body.filter(Boolean));
  $('drawer').hidden = false;
}

// the same edit for every account
let everyoneTab = 'tokens';
function everyoneForm(tabName) {
  if (tabName) everyoneTab = tabName;
  const ids = allRows().filter((r) => !r.guest).map((r) => r.id);
  const tokInp = h('input', { type: 'number', step: '1', placeholder: 'e.g. 100 or -50' });
  const stickSel = h('select', {}, STICKS.filter((s) => s.id !== 'classic').map((s) => h('option', { value: s.id }, s.name)));
  const run = async (ops, msg) => {
    if (!ids.length) return toast('There are no accounts yet.');
    let sent = 0, failed = 0;
    for (const id of ids) {
      const res = await edit(id, ops);
      if (res === 'sent') sent++;
      if (res === 'failed') failed++;
    }
    render();
    toast(`${msg} for ${ids.length - failed} accounts${sent ? ` (${sent} apply when their game is open)` : ''}${failed ? `. ${failed} could not be sent: sync servers not connected` : ''}.`);
  };
  $('drawerBody').replaceChildren(
    h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, 'Edit everyone'), h('span', { class: 'spacer' }), h('button', { class: 'btn ghost sm', onclick: closeDrawer }, '✕')),
    h('p', { class: 'muted' }, `Applies to all ${ids.length} accounts. Accounts on other devices get the change as soon as their game is open.`),
    panelTabs([['tokens', 'Tokens'], ['sticks', 'Sticks'], ['stats', 'Stats']], everyoneTab, (k) => everyoneForm(k)),
    h('div', { class: 'ppanel' }, ({
      tokens: () => [h('p', { class: 'muted hint' }, 'Give or take tokens (use a minus for taking), or set everyone to the same balance.'), h('div', { class: 'row' }, tokInp,
      h('button', { class: 'btn', onclick: () => {
        const v = Math.round(Number(tokInp.value));
        if (!v) return toast('Enter an amount, like 100 or -50.');
        if (confirm(`${v > 0 ? 'Give' : 'Take'} ${Math.abs(v)} tokens ${v > 0 ? 'to' : 'from'} all ${ids.length} accounts?`)) run([{ op: 'tokensAdd', n: v }], `${v > 0 ? 'Gave' : 'Took'} ${Math.abs(v)} tokens`);
      } }, 'Give / take'),
      h('button', { class: 'btn', onclick: () => {
        if (tokInp.value === '' || !(Number(tokInp.value) >= 0)) return toast('Enter the new balance.');
        const v = Math.round(Number(tokInp.value));
        if (confirm(`Set everyone's balance to ${v} tokens?`)) run([{ op: 'tokensSet', n: v }], `Balance set to ${v}`);
      } }, 'Set balance'))],
      sticks: () => [h('p', { class: 'muted hint' }, 'Give a stick to every player, or take it away.'), h('div', { class: 'row' }, stickSel,
      h('button', { class: 'btn', onclick: () => run([{ op: 'give', stick: stickSel.value }], `Gave ${stickById(stickSel.value).name}`) }, 'Give to everyone'),
      h('button', { class: 'btn', onclick: () => confirm(`Take ${stickById(stickSel.value).name} from everyone?`) && run([{ op: 'take', stick: stickSel.value }], `Took ${stickById(stickSel.value).name}`) }, 'Take from everyone'))],
      stats: () => [h('p', { class: 'muted hint' }, 'Sets goals, games, saves and every other stat back to zero. Tokens and sticks stay.'), h('button', { class: 'btn danger', onclick: () => confirm(`Reset the stats and drill scores of all ${ids.length} accounts to zero? Tokens and sticks stay.`) && run([{ op: 'reset' }], 'Stats reset') }, 'Reset everyone\'s stats')],
    })[everyoneTab]()));
  $('drawer').hidden = false;
}

function newAccountForm() {
  const email = h('input', { type: 'email', placeholder: 'Email' });
  const name = h('input', { type: 'text', maxlength: 16, placeholder: 'Player name' });
  const pw = h('input', { type: 'password', placeholder: 'Password (6+ characters)', autocomplete: 'new-password' });
  const err = h('p', { class: 'err' });
  const form = h('form', { class: 'actions', onsubmit: async (e) => {
    e.preventDefault();
    const id = email.value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(id)) return (err.textContent = 'Enter a valid email address.');
    if (!name.value.trim()) return (err.textContent = 'Pick a player name.');
    if (pw.value.length < 6) return (err.textContent = 'Use a password of at least 6 characters.');
    const db = loadDb();
    if (db[id]) return (err.textContent = 'There is already an account with that email.');
    const salt = makeSalt();
    db[id] = { email: id, name: name.value.trim().slice(0, 16), created: Date.now(), tokens: START_TOKENS, owned: ['classic'], stick: 'classic', stats: blankStats(), drills: {}, salt, hash: await hashPassword(pw.value, salt) };
    saveDb(db);
    syncAccount(id, db[id], 500);
    toast('Account created');
    render();
    openAccount(id);
  } }, email, name, pw, h('button', { class: 'btn primary', type: 'submit' }, 'Create account'), err);
  $('drawerBody').replaceChildren(h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, 'New account'), h('span', { class: 'spacer' }), h('button', { class: 'btn ghost sm', onclick: closeDrawer }, '✕')), h('p', { class: 'muted' }, 'It is saved in this browser, like an account made in the game.'), form);
  $('drawer').hidden = false;
  email.focus();
}

// ------------------------------------------------------------------ data
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const stamp = () => new Date().toISOString().slice(0, 10);
function exportJson(withPw) {
  const db = loadDb();
  if (!withPw) for (const a of Object.values(db)) delete a.salt, delete a.hash;
  download(`puckbros-accounts-${stamp()}.json`, JSON.stringify({ app: 'puckbros', version: 1, exported: Date.now(), accounts: db }, null, 2), 'application/json');
}
function exportCsv() {
  const cols = ['name', 'email', 'created', 'tokens', 'earned', 'games', 'wins', 'losses', 'goals', 'assists', 'points', 'shots', 'saves', 'hits', 'time', 'owned', 'stick', 'golds'];
  const q = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const lines = [cols.join(',')].concat(allRows().filter(hasProgress).map((r) => cols.map((c) => q(c === 'created' ? (r.created ? new Date(r.created).toISOString() : '') : r[c])).join(',')));
  download(`puckbros-players-${stamp()}.csv`, lines.join('\n'), 'text/csv');
}
async function importFile(f) {
  if (!f) return;
  let data;
  try {
    data = JSON.parse(await f.text());
  } catch {
    return toast('That file is not valid JSON.');
  }
  const incoming = data && data.accounts && typeof data.accounts === 'object' ? data.accounts : data;
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return toast('No accounts found in that file.');
  const db = loadDb();
  let added = 0;
  let updated = 0;
  const activity = (a) => (a.stats ? (a.stats.games || 0) + (a.stats.drills || 0) : 0);
  for (const [id, acc] of Object.entries(incoming)) {
    if (!acc || typeof acc !== 'object' || typeof acc.name !== 'string') continue;
    fix(acc);
    if (!db[id]) {
      db[id] = acc;
      added++;
    } else if (activity(acc) > activity(fix(db[id]))) {
      // keep the password we already have when the import has none
      db[id] = { ...acc, salt: acc.hash ? acc.salt : db[id].salt, hash: acc.hash || db[id].hash };
      updated++;
    }
  }
  saveDb(db);
  render();
  toast(`Imported: ${added} new, ${updated} updated`);
}
function wipeAll() {
  const n = Object.keys(loadDb()).filter((k) => k !== GUEST_ID).length;
  const typed = prompt(`This deletes all ${n} accounts and the Guest progress in this browser. Type DELETE to confirm.`);
  if (typed !== 'DELETE') return;
  Object.values(loadDb()).forEach((a) => unsyncAccount(a));
  ls.del(ACCOUNTS_KEY);
  ls.del(CURRENT_KEY);
  render();
  toast('All accounts deleted');
}

// ------------------------------------------------------------------ admin key
// The admin key unlocks this page and the sealed accounts from other devices.
async function unlockWith(keys, remember) {
  privKey = keys.box;
  signKey = keys.sign;
  if (remember) ls.set(KEY_STORE, JSON.stringify({ box: await exportKey(keys.box), sign: await exportKey(keys.sign) }));
  try {
    sessionStorage.setItem(SESSION_KEY, '1');
  } catch {}
  $('lock').hidden = true;
  $('app').hidden = false;
  render();
  startLive();
}
function lock() {
  ls.del(KEY_STORE);
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {}
  privKey = null;
  signKey = null;
  closeDrawer();
  showLock();
}
function showLock() {
  $('app').hidden = true;
  $('lock').hidden = false;
  $('lockTitle').textContent = 'Admin sign in';
  $('lockMsg').textContent = canSeal() ? 'Enter your admin key.' : 'Open this page over https (e.g. your GitHub Pages site) to sign in.';
  $('lockErr').textContent = '';
  $('pin').value = '';
  $('pin').focus();
}
$('lockForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!canSeal()) return;
  $('lockBtn').disabled = true;
  $('lockErr').textContent = '';
  try {
    const box = await unwrapAdminKey($('pin').value, ADMIN_KEY_WRAPPED);
    const sign = await unwrapAdminKey($('pin').value, ADMIN_SIGN_WRAPPED, 'ECDSA');
    await unlockWith({ box, sign }, $('remember').checked);
  } catch {
    $('pin').value = '';
    $('lockErr').textContent = 'That admin key is not right.';
  } finally {
    $('lockBtn').disabled = false;
  }
});
$('lockNow').addEventListener('click', lock);

// live: the game in another tab saved progress
addEventListener('storage', (e) => {
  if ($('app').hidden || (e.key !== ACCOUNTS_KEY && e.key !== CURRENT_KEY)) return;
  render();
  if (openId && !$('drawer').hidden) openAccount(openId);
});

(async () => {
  let keys = null;
  try {
    const st = JSON.parse(ls.get(KEY_STORE) || 'null');
    // (a key remembered before admin edits existed has no signing key: sign in again once)
    if (st && st.box && st.sign && canSeal()) keys = { box: await importKey(st.box), sign: await importKey(st.sign, 'ECDSA') };
  } catch {}
  if (keys) unlockWith(keys, false);
  else showLock();
})();
