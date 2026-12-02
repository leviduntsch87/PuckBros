// Online parties over WebRTC (PeerJS). One player hosts: their browser runs the real
// game and streams it to everyone else. Guests only send their controller input.
// Empty spots on both teams are played by bots.

import { RELAY_HOST, installRelay, warmRelay, LIST_TOPIC, relaySubscribe, relayUnsubscribe, relayPublish, relayConnected, tunnelHost, tunnelConnect } from './relay.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ID_PREFIX = 'puckbros-party-';

// Set when the game is served by lan-server.js: parties then use that computer
// as the matchmaking server, so everyone on the same network can play without
// the internet.
export let lanInfo = null;
export async function detectLan() {
  if (location.protocol !== 'http:' || /github\.io$/.test(location.hostname)) return null;
  try {
    const r = await fetch('lan-info.json', { cache: 'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    if (j && j.lan) lanInfo = j;
  } catch {
    lanInfo = null;
  }
  return lanInfo;
}

// Connection helpers (STUN) that let two homes find a direct route to each other.
const ICE = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
  ],
  sdpSemantics: 'unified-plan',
};

// How players find each other ("signalling"):
//   'relay' - several free public MQTT brokers at once (see relay.js), the default
//   'cloud' - the free PeerJS server, used as a backup
//   'lan'   - lan-server.js on the local network
function peerOptions(mode) {
  const q = new URLSearchParams(location.search);
  const debug = Number(q.get('peerdebug') || 0);
  const lanTest = q.get('peerlan') === '1'; // same-machine testing: no STUN/TURN
  const config = lanTest ? { iceServers: [] } : ICE;
  if (mode === 'lan') {
    // local network: signalling through lan-server.js. STUN stays on (harmless
    // without internet) to help routers that hide local addresses.
    return { host: location.hostname, port: Number(location.port || 80), path: (lanInfo && lanInfo.path) || '/peerjs/', secure: false, debug, config };
  }
  if (mode === 'relay') {
    installRelay();
    return { host: RELAY_HOST, port: 443, path: '/', secure: true, key: 'peerjs', debug, config };
  }
  // ?peerhost=localhost&peerport=9000 points the backup at your own PeerJS server
  const host = q.get('peerhost');
  if (!host) return { debug, config };
  return { host, port: Number(q.get('peerport') || 9000), path: q.get('peerpath') || '/', secure: q.get('peersecure') === '1', debug, config };
}

// If the brokers were unreachable a moment ago, go straight to the backup for a while.
let relayDownUntil = 0;
const relayFailed = () => (relayDownUntil = Date.now() + 60000);
const modes = () => (lanInfo ? ['lan'] : Date.now() < relayDownUntil ? ['cloud', 'relay'] : ['relay', 'cloud']);
const randomId = () => 'puckbros-p-' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 8);
const NET_ERRORS = ['network', 'server-error', 'socket-error', 'socket-closed', 'timeout'];

export function warmUp() {
  if (!lanInfo) warmRelay();
}

export function makeCode() {
  let c = '';
  for (let i = 0; i < 5; i++) c += CODE_CHARS[(Math.random() * CODE_CHARS.length) | 0];
  return c;
}

export class Party {
  constructor(handlers) {
    this.h = handlers; // { lobby, start, snap, inter, cont, over, toLobby, input, left, error, closed }
    this.peer = null;
    this.isHost = false;
    this.code = null;
    this.myId = null;
    this.members = []; // { id, name, team, pos, host }
    this.conns = new Map(); // host: id -> DataConnection
    this.hostConn = null; // guest: connection to host
    this.settings = null;
    this.inGame = false;
    this.maxPlayers = 8;
    this.locked = false; // host: nobody new can join
    this.isPublic = false; // host: listed in "Find public games"
  }

  get active() {
    return !!this.peer || !!this.joined;
  }

  // ---------------------------------------------------------------- host
  async host(name) {
    let last;
    for (const mode of modes()) {
      try {
        const code = await this.hostOn(mode, name);
        // also listen on the backup server, so friends whose network blocks the
        // brokers can still reach this party
        if (mode === 'relay') this.listenBackup(code);
        // and through the brokers, for guests whose network blocks direct links
        if (mode !== 'lan') this.tunnel = tunnelHost(code, (conn) => this.onGuest(conn));
        return code;
      } catch (e) {
        last = e;
      }
    }
    throw last;
  }

  hostOn(mode, name) {
    return new Promise((resolve, reject) => {
      const tryOpen = (attempt) => {
        const code = makeCode();
        const peer = new window.Peer(ID_PREFIX + code.toLowerCase(), peerOptions(mode));
        // the server sometimes drops the first try; retry a few times
        const timer = setTimeout(() => {
          if (this.peer || peer.destroyed) return;
          peer.destroy();
          if (attempt < 1) tryOpen(attempt + 1);
          else reject(Object.assign(new Error('timeout'), { type: 'timeout' }));
        }, 12000);
        peer.on('open', () => {
          clearTimeout(timer);
          this.peer = peer;
          this.isHost = true;
          this.code = code;
          this.myId = 'host';
          this.mode = mode;
          this.members = [{ id: 'host', name, team: 0, pos: null, host: true, stick: this.stick || 'classic' }];
          peer.on('connection', (conn) => this.onGuest(conn));
          resolve(code);
        });
        peer.on('error', (e) => {
          if (!this.peer && mode === 'relay' && NET_ERRORS.includes(e.type)) relayFailed();
          if (!this.peer && (e.type === 'unavailable-id' || (NET_ERRORS.includes(e.type) && attempt < 1 && mode !== 'relay'))) {
            clearTimeout(timer);
            peer.destroy();
            setTimeout(() => tryOpen(attempt + 1), 400);
          } else if (!this.peer) {
            clearTimeout(timer);
            peer.destroy();
            reject(e);
          } else if (this.peer === peer) this.h.error && this.h.error(e);
        });
        peer.on('disconnected', () => {
          // lost the signalling server; existing game connections keep working
          if (this.peer === peer && !peer.destroyed) peer.reconnect();
        });
      };
      tryOpen(0);
    });
  }

  listenBackup(code) {
    const p = new window.Peer(ID_PREFIX + code.toLowerCase(), peerOptions('cloud'));
    this.backup = p;
    p.on('connection', (conn) => this.backup === p && this.onGuest(conn));
    // best effort: if the backup server is unreachable, try again slowly, then give up
    let tries = 0;
    p.on('error', () => {});
    p.on('disconnected', () => {
      if (this.backup !== p || p.destroyed || ++tries > 4) return;
      setTimeout(() => this.backup === p && !p.destroyed && p.disconnected && p.reconnect(), 5000 * tries);
    });
  }

  onGuest(conn) {
    conn.on('open', () => {
      conn.on('data', (msg) => this.onHostData(conn, msg));
      conn.on('close', () => this.dropGuest(conn.peer, conn));
      conn.on('error', () => this.dropGuest(conn.peer, conn));
    });
  }

  onHostData(conn, msg) {
    const id = conn.peer;
    if (msg.t === 'hello' && this.conns.has(id)) {
      // a guest already here found a better route (direct link instead of the tunnel)
      const old = this.conns.get(id);
      if (old !== conn) {
        this.conns.set(id, conn);
        if (old.tunnel) old.close();
      }
      conn.send({ t: 'up' });
      return;
    }
    if (this.conns.get(id) && this.conns.get(id) !== conn) return; // stale route
    if (msg.t === 'hello') {
      if (this.inGame) return conn.send({ t: 'deny', why: 'That game has already started. Ask the host to go back to the lobby.' });
      if (this.locked) return conn.send({ t: 'deny', why: 'That party is locked.' });
      if (this.members.length >= this.maxPlayers) return conn.send({ t: 'deny', why: 'That party is full.' });
      this.conns.set(id, conn);
      const counts = [0, 1].map((t) => this.members.filter((m) => m.team === t).length);
      this.members.push({ id, name: String(msg.name || 'Player').slice(0, 16), stick: String(msg.stick || 'classic').slice(0, 24), team: counts[1] < counts[0] ? 1 : 0, pos: null, host: false });
      this.h.lobby && this.h.lobby();
      this.sendLobby();
    } else if (msg.t === 'pick') {
      const m = this.members.find((x) => x.id === id);
      if (!m || this.inGame) return;
      if (msg.team === 0 || msg.team === 1) m.team = msg.team;
      if (typeof msg.pos === 'string') m.pos = msg.pos;
      this.h.lobby && this.h.lobby();
      this.sendLobby();
    } else if (msg.t === 'i') {
      this.h.input && this.h.input(id, msg.u, msg.b);
    }
  }

  dropGuest(id, conn) {
    if (!this.conns.has(id)) return;
    if (conn && this.conns.get(id) !== conn) return; // an old route closing
    this.conns.delete(id);
    const m = this.members.find((x) => x.id === id);
    this.members = this.members.filter((x) => x.id !== id);
    this.h.left && this.h.left(id, m);
    this.h.lobby && this.h.lobby();
    this.sendLobby();
  }

  broadcast(msg) {
    for (const c of this.conns.values()) {
      if (c.open) c.send(msg);
    }
  }

  sendLobby() {
    if (!this.isHost) return;
    this.broadcast({ t: 'lobby', members: this.members, settings: this.settings, code: this.code, locked: this.locked, isPublic: this.isPublic });
  }

  // host: remove a player from the party
  kick(id) {
    const c = this.conns.get(id);
    if (!c) return;
    try {
      c.send({ t: 'kicked' });
    } catch (e) {
      /* already gone */
    }
    // give the message a moment to arrive before hanging up
    setTimeout(() => c.close(), 300);
    this.dropGuest(id);
  }

  setLocked(v) {
    this.locked = !!v;
    this.h.lobby && this.h.lobby();
    this.sendLobby();
  }

  setPublic(v) {
    this.isPublic = !!v;
    this.h.lobby && this.h.lobby();
    this.sendLobby();
  }

  // what "Find public games" shows for this party
  listing() {
    const s = this.settings || {};
    return {
      code: this.code,
      host: (this.members[0] && this.members[0].name) || 'Host',
      mode: s.mode,
      home: s.home,
      away: s.away,
      players: this.members.length,
      max: this.maxPlayers,
    };
  }

  setSettings(s) {
    this.settings = s;
    this.sendLobby();
  }

  // ---------------------------------------------------------------- guest
  // Two routes are tried at once: a direct WebRTC link (fastest) and a tunnel through
  // the brokers (works on networks that block direct links). Whichever answers first
  // is used; if the direct link opens later, the party moves over to it.
  join(code, name) {
    if (lanInfo) return this.joinOn('lan', code, name, 25000);
    return new Promise((resolve, reject) => {
      const id = randomId();
      const hello = { t: 'hello', name, stick: this.stick || 'classic' };
      let settled = false;
      let missingTimer = null;
      const peers = [];
      this.peers = peers;
      const fail = (why, extra) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(missingTimer);
        tun.close();
        for (const p of peers) p.destroy();
        reject(Object.assign(new Error(why), extra || {}));
      };
      const timer = setTimeout(() => fail("Couldn't reach that party. Check the code and try again."), 30000);
      const win = (conn, peer) => {
        settled = true;
        clearTimeout(timer);
        clearTimeout(missingTimer);
        this.joined = true;
        this.isHost = false;
        this.code = code.toUpperCase();
        this.myId = id;
        this.hostConn = conn;
        this.peer = peer || null;
        this.mode = conn.tunnel ? 'tunnel' : 'direct';
        resolve();
      };
      const onData = (conn, peer, msg) => {
        if (msg.t === 'deny') return fail(msg.why, { final: true });
        if (!settled) {
          if (msg.t === 'lobby') win(conn, peer);
          else return;
        } else if (!conn.tunnel && this.hostConn && this.hostConn.tunnel && this.joined) {
          // the direct link came up: switch to it and close the tunnel
          const old = this.hostConn;
          this.hostConn = conn;
          this.peer = peer;
          this.mode = 'direct';
          old.close();
        }
        if (this.hostConn === conn) this.onGuestData(msg);
      };
      const onClose = (conn) => {
        if (settled && this.joined && this.hostConn === conn) {
          this.h.closed && this.h.closed(this.kickedOut ? 'The host removed you from the party.' : 'The host left the party.');
          this.leave();
        }
      };
      // route 1: tunnel
      const tun = tunnelConnect(code, id);
      this.tun = tun;
      tun.on('open', () => tun.send(hello));
      tun.on('data', (msg) => onData(tun, null, msg));
      tun.on('close', () => onClose(tun));
      // route 2: direct link, matchmaking through the brokers, then the PeerJS server
      const list = modes();
      const direct = (k) => {
        if (k >= list.length || (settled && !this.joined)) return;
        const mode = list[k];
        const peer = new window.Peer(id, peerOptions(mode));
        peers.push(peer);
        let opened = false;
        peer.on('error', (e) => {
          if (e.type === 'peer-unavailable') {
            // nobody with that code on this server; the tunnel gets a few seconds to answer
            if (!settled && !missingTimer) missingTimer = setTimeout(() => fail('No party with that code.', { missing: true }), 9000);
            return;
          }
          if (!opened) {
            if (mode === 'relay' && NET_ERRORS.includes(e.type)) relayFailed();
            peer.destroy();
            direct(k + 1);
          } else if (this.peer === peer) this.h.error && this.h.error(e);
        });
        peer.on('open', () => {
          opened = true;
          const conn = peer.connect(ID_PREFIX + code.toLowerCase(), { reliable: true });
          conn.on('open', () => conn.send(hello));
          conn.on('data', (msg) => onData(conn, peer, msg));
          conn.on('close', () => onClose(conn));
        });
      };
      direct(0);
    });
  }

  joinOn(mode, code, name, wait) {
    return new Promise((resolve, reject) => {
      const peer = new window.Peer(randomId(), peerOptions(mode));
      let settled = false;
      const fail = (why, extra) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        peer.destroy();
        reject(Object.assign(new Error(why), extra || {}));
      };
      const timer = setTimeout(() => fail("Couldn't reach that party. Check the code and try again."), wait);
      peer.on('error', (e) => {
        if (e.type === 'peer-unavailable') fail('No party with that code.', { missing: true });
        else if (!settled) fail('Connection problem: ' + (e.type || e.message));
        else if (this.peer === peer) this.h.error && this.h.error(e);
      });
      peer.on('open', (myId) => {
        const conn = peer.connect(ID_PREFIX + code.toLowerCase(), { reliable: true });
        conn.on('open', () => {
          conn.send({ t: 'hello', name, stick: this.stick || 'classic' });
        });
        conn.on('data', (msg) => {
          if (msg.t === 'deny') {
            fail(msg.why, { final: true });
            return;
          }
          if (!settled && msg.t === 'lobby') {
            settled = true;
            clearTimeout(timer);
            this.peer = peer;
            this.joined = true;
            this.isHost = false;
            this.mode = mode;
            this.code = code.toUpperCase();
            this.myId = myId;
            this.hostConn = conn;
            resolve();
          }
          if (this.peer === peer) this.onGuestData(msg);
        });
        conn.on('close', () => {
          if (settled && this.peer === peer) {
            this.h.closed && this.h.closed(this.kickedOut ? 'The host removed you from the party.' : 'The host left the party.');
            this.leave();
          } else fail('The host closed the connection.');
        });
      });
    });
  }

  onGuestData(msg) {
    switch (msg.t) {
      case 'kicked':
        this.kickedOut = true;
        break;
      case 'lobby':
        this.members = msg.members;
        this.settings = msg.settings;
        this.locked = !!msg.locked;
        this.isPublic = !!msg.isPublic;
        this.inGame = false;
        this.h.lobby && this.h.lobby();
        break;
      case 'start':
        this.inGame = true;
        this.h.start && this.h.start(msg.settings);
        break;
      case 's':
        this.h.snap && this.h.snap(msg.d, msg.ev);
        break;
      case 'inter':
        this.h.inter && this.h.inter(msg.title, msg.stats);
        break;
      case 'cont':
        this.h.cont && this.h.cont();
        break;
      case 'over':
        this.h.over && this.h.over(msg.stats);
        break;
      case 'toLobby':
        this.inGame = false;
        this.h.toLobby && this.h.toLobby();
        break;
      default:
        break;
    }
  }

  pick(team, pos) {
    if (this.isHost) {
      const me = this.members.find((m) => m.id === 'host');
      if (team === 0 || team === 1) me.team = team;
      if (typeof pos === 'string') me.pos = pos;
      this.h.lobby && this.h.lobby();
      this.sendLobby();
    } else if (this.hostConn && this.hostConn.open) {
      this.hostConn.send({ t: 'pick', team, pos });
    }
  }

  sendInput(u, b) {
    if (this.hostConn && this.hostConn.open) this.hostConn.send({ t: 'i', u, b });
  }

  leave() {
    const p = this.peer;
    this.peer = null;
    this.joined = false;
    if (this.tunnel) this.tunnel.close();
    this.tunnel = null;
    if (this.tun) this.tun.close();
    this.tun = null;
    for (const q of this.peers || []) if (q !== p && !q.destroyed) q.destroy();
    this.peers = null;
    if (this.backup && !this.backup.destroyed) this.backup.destroy();
    this.backup = null;
    this.conns.clear();
    this.hostConn = null;
    this.members = [];
    this.inGame = false;
    if (p && !p.destroyed) p.destroy();
  }
}


// ===================================================================== public games
// There is no game server, so the list of public parties is kept by one of the players'
// browsers: whoever grabs the well-known directory ID first. Everyone else connects to it.
// If that player leaves, the next browser to notice takes the ID over, and hosts simply
// re-register (they refresh their listing every few seconds anyway).

const DIR_ID = 'puckbros-directory-v1';
const LISTING_TTL = 20000;

export class Directory {
  constructor(onList) {
    this.onList = onList;
    this.peer = null;
    this.isDir = false;
    this.conn = null;
    this.listings = new Map(); // directory only: code -> { listing, at }
    this.clients = new Set(); // directory only
    this.mine = null; // listing we publish
    this.timer = null;
    this.closed = true;
    this.lastList = [];
    this.netFails = 0;
  }

  // the old-style list runs over lan-server.js, or the backup server
  mode() {
    return lanInfo ? 'lan' : 'cloud';
  }

  open() {
    if (!this.closed) return;
    this.closed = false;
    // The brokers carry the list directly; the old way (one browser keeps the list,
    // reached over PeerJS) runs alongside only when the brokers are unreachable.
    if (!lanInfo) {
      this.relayItems = new Map();
      this.relayFn = (m) => {
        if (m.k === 'reg' && m.listing && typeof m.listing.code === 'string') this.relayItems.set(m.listing.code, { listing: m.listing, at: Date.now() });
        else if (m.k === 'unreg') this.relayItems.delete(m.code);
        else return;
        this.emitMerged();
      };
      relaySubscribe(LIST_TOPIC, this.relayFn);
    }
    this.openedAt = Date.now();
    this.useOld = !!lanInfo;
    if (this.useOld) this.connect();
    this.timer = setInterval(() => this.tick(), 4000);
    setTimeout(() => this.tick(), 1500);
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = null;
    if (this.relayFn) relayUnsubscribe(LIST_TOPIC, this.relayFn);
    this.relayFn = null;
    this.teardown();
  }

  relayList() {
    const now = Date.now();
    const out = [];
    if (this.relayItems) {
      for (const [k, v] of this.relayItems) {
        if (now - v.at > 14000) this.relayItems.delete(k);
        else out.push(v.listing);
      }
    }
    return out;
  }

  // what the browse screen shows: broker list plus the old-style list, no duplicates
  emitMerged(oldItems) {
    if (oldItems) this.oldItems = oldItems;
    const seen = new Set();
    const items = [];
    for (const it of [...this.relayList(), ...(this.oldItems || [])]) {
      if (seen.has(it.code)) continue;
      seen.add(it.code);
      items.push(it);
    }
    this.lastList = items;
    this.onList && this.onList(items);
  }

  teardown() {
    const p = this.peer;
    this.peer = null;
    this.conn = null;
    this.isDir = false;
    this.clients.clear();
    if (p && !p.destroyed) p.destroy();
  }

  retrySoon() {
    if (this.closed) return;
    this.teardown();
    setTimeout(() => !this.closed && !this.peer && this.connect(), 800 + Math.random() * 2200);
  }

  connect() {
    if (this.closed || this.peer) return;
    // try to become the directory
    const dir = new window.Peer(DIR_ID, peerOptions(this.mode()));
    this.peer = dir;
    dir.on('open', () => {
      this.netFails = 0;
      this.isDir = true;
      this.listings.clear();
      dir.on('connection', (c) => {
        c.on('open', () => {
          this.clients.add(c);
          c.on('data', (m) => this.onDirData(c, m));
          c.on('close', () => this.clients.delete(c));
          c.on('error', () => this.clients.delete(c));
        });
      });
      this.tick();
    });
    dir.on('error', (e) => {
      if (this.peer !== dir) return;
      if (e.type === 'unavailable-id') {
        // someone else is the directory: connect to them
        dir.destroy();
        this.peer = null;
        this.joinDirectory();
      } else if (NET_ERRORS.includes(e.type)) {
        this.netFails++;
        this.retrySoon();
      }
    });
    dir.on('disconnected', () => {
      if (this.peer === dir && !dir.destroyed) dir.reconnect();
    });
  }

  joinDirectory() {
    const p = new window.Peer(randomId(), peerOptions(this.mode()));
    this.peer = p;
    // allow extra time for the first connection; after that expect regular replies
    this.lastHeard = Date.now() + 18000;
    p.on('open', () => {
      const c = p.connect(DIR_ID, { reliable: true });
      c.on('open', () => {
        this.conn = c;
        this.lastHeard = Date.now();
        this.tick();
      });
      c.on('data', (m) => {
        this.lastHeard = Date.now();
        if (m.t === 'list') this.emit(m.items);
      });
      c.on('close', () => this.peer === p && this.retrySoon());
      c.on('error', () => this.peer === p && this.retrySoon());
    });
    p.on('error', (e) => {
      if (this.peer !== p) return;
      // the directory vanished (or never answered): try to take over
      this.retrySoon();
      void e;
    });
  }

  onDirData(c, m) {
    if (m.t === 'reg' && m.listing && typeof m.listing.code === 'string') {
      this.listings.set(m.listing.code, { listing: m.listing, at: Date.now() });
    } else if (m.t === 'unreg') {
      this.listings.delete(m.code);
    }
    if (m.t === 'list?' || m.t === 'reg' || m.t === 'unreg') c.send({ t: 'list', items: this.items() });
  }

  items() {
    const now = Date.now();
    for (const [k, v] of this.listings) if (now - v.at > LISTING_TTL) this.listings.delete(k);
    return [...this.listings.values()].map((v) => v.listing);
  }

  emit(items) {
    this.emitMerged(items);
  }

  publish(listing) {
    this.mine = listing;
    this.tick();
  }

  unpublish() {
    const code = this.mine && this.mine.code;
    this.mine = null;
    if (!code) return;
    if (this.relayFn) relayPublish(LIST_TOPIC, { k: 'unreg', code });
    if (this.isDir) this.listings.delete(code);
    else if (this.conn && this.conn.open) this.conn.send({ t: 'unreg', code });
  }

  tick() {
    if (this.closed) return;
    if (this.relayFn) {
      if (this.mine) relayPublish(LIST_TOPIC, { k: 'reg', listing: this.mine });
      // brokers unreachable: also run the old-style list over the backup server
      const down = !relayConnected() && Date.now() - this.openedAt > 8000;
      if (down && !this.useOld) {
        this.useOld = true;
        this.connect();
      }
      if (!this.useOld) return this.emitMerged();
    }
    if (this.isDir) {
      if (this.mine) this.listings.set(this.mine.code, { listing: this.mine, at: Date.now() });
      this.emit(this.items());
    } else if (this.peer) {
      // a directory that vanished without saying goodbye: take over
      if (Date.now() - this.lastHeard > 12000) return this.retrySoon();
      if (this.conn && this.conn.open) {
        if (this.mine) this.conn.send({ t: 'reg', listing: this.mine });
        else this.conn.send({ t: 'list?' });
      }
    }
  }
}
