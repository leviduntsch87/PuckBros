// Online parties over WebRTC (PeerJS). One player hosts: their browser runs the real
// game and streams it to everyone else. Guests only send their controller input.
// Empty spots on both teams are played by bots.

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

function peerOptions() {
  // ?peerhost=localhost&peerport=9000 lets you point at your own PeerJS server
  const q = new URLSearchParams(location.search);
  const host = q.get('peerhost');
  const debug = Number(q.get('peerdebug') || 0);
  if (!host && lanInfo) {
    // local network: signalling through lan-server.js. The default STUN servers
    // stay on (harmless without internet) to help routers that hide local addresses.
    return { host: location.hostname, port: Number(location.port || 80), path: lanInfo.path || '/peerjs/', secure: false, debug };
  }
  if (!host) return { debug };
  const opts = { host, port: Number(q.get('peerport') || 9000), path: q.get('peerpath') || '/', secure: q.get('peersecure') === '1', debug };
  // ?peerlan=1: no STUN/TURN (same-machine / LAN testing)
  if (q.get('peerlan') === '1') opts.config = { iceServers: [] };
  return opts;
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
    return !!this.peer;
  }

  // ---------------------------------------------------------------- host
  host(name) {
    return new Promise((resolve, reject) => {
      const tryOpen = (attempt) => {
        const code = makeCode();
        const peer = new window.Peer(ID_PREFIX + code.toLowerCase(), peerOptions());
        peer.on('open', () => {
          this.peer = peer;
          this.isHost = true;
          this.code = code;
          this.myId = 'host';
          this.members = [{ id: 'host', name, team: 0, pos: null, host: true }];
          peer.on('connection', (conn) => this.onGuest(conn));
          resolve(code);
        });
        // the matchmaking server sometimes drops the first try; retry a few times
        const timer = setTimeout(() => {
          if (this.peer || peer.destroyed) return;
          peer.destroy();
          if (attempt < 3) tryOpen(attempt + 1);
          else reject(Object.assign(new Error('timeout'), { type: 'timeout' }));
        }, 12000);
        peer.on('open', () => clearTimeout(timer));
        peer.on('error', (e) => {
          const transient = ['network', 'server-error', 'socket-error', 'socket-closed', 'unavailable-id'].includes(e.type);
          if (!this.peer && transient && attempt < 3) {
            clearTimeout(timer);
            peer.destroy();
            setTimeout(() => tryOpen(attempt + 1), 600 * (attempt + 1));
          } else if (!this.peer) {
            clearTimeout(timer);
            peer.destroy();
            reject(e);
          } else this.h.error && this.h.error(e);
        });
        peer.on('disconnected', () => {
          // lost the signalling server; existing game connections keep working
          if (this.peer && !this.peer.destroyed) this.peer.reconnect();
        });
      };
      tryOpen(0);
    });
  }

  onGuest(conn) {
    conn.on('open', () => {
      conn.on('data', (msg) => this.onHostData(conn, msg));
      conn.on('close', () => this.dropGuest(conn.peer));
      conn.on('error', () => this.dropGuest(conn.peer));
    });
  }

  onHostData(conn, msg) {
    const id = conn.peer;
    if (msg.t === 'hello') {
      if (this.inGame) return conn.send({ t: 'deny', why: 'That game has already started. Ask the host to go back to the lobby.' });
      if (this.locked) return conn.send({ t: 'deny', why: 'That party is locked.' });
      if (this.members.length >= this.maxPlayers) return conn.send({ t: 'deny', why: 'That party is full.' });
      this.conns.set(id, conn);
      const counts = [0, 1].map((t) => this.members.filter((m) => m.team === t).length);
      this.members.push({ id, name: String(msg.name || 'Player').slice(0, 16), team: counts[1] < counts[0] ? 1 : 0, pos: null, host: false });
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

  dropGuest(id) {
    if (!this.conns.has(id)) return;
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
  join(code, name) {
    return new Promise((resolve, reject) => {
      const peer = new window.Peer(peerOptions());
      let settled = false;
      const fail = (why) => {
        if (settled) return;
        settled = true;
        peer.destroy();
        reject(new Error(why));
      };
      const timer = setTimeout(() => fail("Couldn't reach that party. Check the code and try again."), 25000);
      peer.on('error', (e) => {
        if (e.type === 'peer-unavailable') fail('No party with that code.');
        else if (!settled) fail('Connection problem: ' + (e.type || e.message));
        else this.h.error && this.h.error(e);
      });
      peer.on('open', (myId) => {
        const conn = peer.connect(ID_PREFIX + code.toLowerCase(), { reliable: true });
        conn.on('open', () => {
          conn.send({ t: 'hello', name });
        });
        conn.on('data', (msg) => {
          if (msg.t === 'deny') {
            clearTimeout(timer);
            fail(msg.why);
            return;
          }
          if (!settled && msg.t === 'lobby') {
            settled = true;
            clearTimeout(timer);
            this.peer = peer;
            this.isHost = false;
            this.code = code.toUpperCase();
            this.myId = myId;
            this.hostConn = conn;
            resolve();
          }
          this.onGuestData(msg);
        });
        conn.on('close', () => {
          if (settled && this.peer) {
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
  }

  open() {
    if (!this.closed) return;
    this.closed = false;
    this.connect();
    this.timer = setInterval(() => this.tick(), 4000);
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = null;
    this.teardown();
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
    const dir = new window.Peer(DIR_ID, peerOptions());
    this.peer = dir;
    dir.on('open', () => {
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
      } else if (e.type === 'network' || e.type === 'server-error' || e.type === 'socket-error' || e.type === 'socket-closed') {
        this.retrySoon();
      }
    });
    dir.on('disconnected', () => {
      if (this.peer === dir && !dir.destroyed) dir.reconnect();
    });
  }

  joinDirectory() {
    const p = new window.Peer(peerOptions());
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
    this.lastList = items;
    this.onList && this.onList(items);
  }

  publish(listing) {
    this.mine = listing;
    this.tick();
  }

  unpublish() {
    const code = this.mine && this.mine.code;
    this.mine = null;
    if (!code) return;
    if (this.isDir) this.listings.delete(code);
    else if (this.conn && this.conn.open) this.conn.send({ t: 'unreg', code });
  }

  tick() {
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
