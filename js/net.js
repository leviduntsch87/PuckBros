// Online parties over WebRTC (PeerJS). One player hosts: their browser runs the real
// game and streams it to everyone else. Guests only send their controller input.
// Empty spots on both teams are played by bots.

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ID_PREFIX = 'puckbros-party-';

function peerOptions() {
  // ?peerhost=localhost&peerport=9000 lets you point at your own PeerJS server
  const q = new URLSearchParams(location.search);
  const host = q.get('peerhost');
  const debug = Number(q.get('peerdebug') || 0);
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
        peer.on('error', (e) => {
          if (e.type === 'unavailable-id' && attempt < 4) {
            peer.destroy();
            tryOpen(attempt + 1);
          } else if (!this.peer) {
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
    this.broadcast({ t: 'lobby', members: this.members, settings: this.settings, code: this.code });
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
            this.h.closed && this.h.closed('The host left the party.');
            this.leave();
          } else fail('The host closed the connection.');
        });
      });
    });
  }

  onGuestData(msg) {
    switch (msg.t) {
      case 'lobby':
        this.members = msg.members;
        this.settings = msg.settings;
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
