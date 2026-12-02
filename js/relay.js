// Matchmaking over public MQTT brokers.
//
// PeerJS normally needs its own signalling server (0.peerjs.com), which is sometimes
// down or blocked. This module gives PeerJS a stand-in for that server: a fake
// WebSocket that carries the same small JSON messages over several free public MQTT
// brokers at once. Every message goes to every broker that is reachable, and
// duplicates are dropped, so play keeps working as long as any one broker is up.
// Only the "hello, here is how to reach me" handshake goes through the brokers;
// the game itself then runs over a direct WebRTC connection between the players.

export const RELAY_HOST = 'relay.puckbros.invalid';

const DEFAULT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
  'wss://mqtt.eclipseprojects.io:443/mqtt',
];
const TOPIC = 'puckbros/v1/p/';

function brokerList() {
  // ?relay=ws://127.0.0.1:8888,ws://... overrides the broker list (testing / self-hosting)
  const q = new URLSearchParams(location.search).get('relay');
  return q ? q.split(',').filter(Boolean) : DEFAULT_BROKERS;
}

const rnd = (n = 10) => {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => (b % 36).toString(36)).join('');
};
const enc = new TextEncoder();
const dec = new TextDecoder();

// ------------------------------------------------------------ minimal MQTT 3.1.1 client
function varLen(n) {
  const out = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 128;
    out.push(b);
  } while (n > 0);
  return out;
}
function str(s) {
  const b = enc.encode(s);
  return [b.length >> 8, b.length & 255, ...b];
}
function packet(type, body) {
  return new Uint8Array([type, ...varLen(body.length), ...body]);
}

class MqttLink {
  constructor(url, hub) {
    this.url = url;
    this.hub = hub;
    this.ready = false;
    this.subscribed = new Set(); // topics acknowledged by the broker
    this.pending = new Map(); // packet id -> topic
    this.pid = 1;
    this.buf = new Uint8Array(0);
    this.closed = false;
    this.backoff = 1000;
    this.open();
  }

  open() {
    if (this.closed) return;
    let ws;
    try {
      ws = new hub_RealWS(this.url, 'mqtt');
    } catch (e) {
      this.retry();
      return;
    }
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      const body = [...str('MQTT'), 4, 0x02, 0, 45, ...str('pb' + rnd(12))];
      ws.send(packet(0x10, body));
    };
    ws.onmessage = (e) => this.onData(new Uint8Array(e.data));
    ws.onclose = () => this.lost();
    ws.onerror = () => {};
    this.ping = setInterval(() => this.ready && this.send(new Uint8Array([0xc0, 0])), 25000);
  }

  lost() {
    clearInterval(this.ping);
    this.ready = false;
    this.subscribed.clear();
    this.pending.clear();
    this.buf = new Uint8Array(0);
    this.hub.linkChanged();
    this.retry();
  }

  retry() {
    if (this.closed) return;
    setTimeout(() => this.open(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, 20000);
  }

  close() {
    this.closed = true;
    clearInterval(this.ping);
    if (this.ws) {
      this.ws.onclose = null;
      try {
        this.ws.close();
      } catch (e) {
        /* ignore */
      }
    }
  }

  send(bytes) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(bytes);
  }

  subscribe(topic) {
    if (!this.ready) return;
    this.pid = (this.pid % 65535) + 1;
    const id = this.pid;
    this.pending.set(id, topic);
    this.send(packet(0x82, [id >> 8, id & 255, ...str(topic), 0]));
  }

  unsubscribe(topic) {
    this.subscribed.delete(topic);
    if (!this.ready) return;
    this.pid = (this.pid % 65535) + 1;
    const id = this.pid;
    this.send(packet(0xa2, [id >> 8, id & 255, ...str(topic)]));
  }

  publish(topic, text) {
    if (!this.ready) return;
    this.send(packet(0x30, [...str(topic), ...enc.encode(text)]));
  }

  onData(chunk) {
    const b = new Uint8Array(this.buf.length + chunk.length);
    b.set(this.buf);
    b.set(chunk, this.buf.length);
    let off = 0;
    for (;;) {
      if (b.length - off < 2) break;
      let len = 0;
      let mul = 1;
      let i = off + 1;
      let done = false;
      while (i < b.length && i < off + 5) {
        const d = b[i++];
        len += (d & 127) * mul;
        mul *= 128;
        if (!(d & 128)) {
          done = true;
          break;
        }
      }
      if (!done || b.length < i + len) break;
      this.onPacket(b[off], b.subarray(i, i + len));
      off = i + len;
    }
    this.buf = b.slice(off);
  }

  onPacket(head, body) {
    const type = head >> 4;
    if (type === 2) {
      // CONNACK
      if (body[1] === 0) {
        this.ready = true;
        this.backoff = 1000;
        for (const t of this.hub.topics) this.subscribe(t);
        this.hub.linkChanged();
      } else this.ws.close();
    } else if (type === 9) {
      // SUBACK
      const id = (body[0] << 8) | body[1];
      const t = this.pending.get(id);
      this.pending.delete(id);
      if (t && body[2] !== 0x80 && this.hub.topics.has(t)) {
        this.subscribed.add(t);
        this.hub.linkChanged();
      }
    } else if (type === 3) {
      // PUBLISH
      const tl = (body[0] << 8) | body[1];
      const topic = dec.decode(body.subarray(2, 2 + tl));
      let p = 2 + tl;
      if ((head >> 1) & 3) p += 2; // packet id for QoS > 0
      this.hub.deliver(topic, dec.decode(body.subarray(p)));
    }
  }
}

// ------------------------------------------------------------ hub: all brokers together
let hub_RealWS = null;

class Hub {
  constructor() {
    this.links = null;
    this.topics = new Set();
    this.handlers = new Map(); // topic -> Set(fn)
    this.seen = new Set();
    this.seenQ = [];
    this.watchers = new Set();
  }

  start() {
    if (this.links) return;
    if (!hub_RealWS) hub_RealWS = window.WebSocket;
    this.links = brokerList().map((u) => new MqttLink(u, this));
  }

  linkChanged() {
    for (const w of this.watchers) w();
  }

  // is `topic` subscribed on at least one broker?
  live(topic) {
    return !!this.links && this.links.some((l) => l.ready && l.subscribed.has(topic));
  }

  anyReady() {
    return !!this.links && this.links.some((l) => l.ready);
  }

  on(topic, fn) {
    this.start();
    if (!this.handlers.has(topic)) this.handlers.set(topic, new Set());
    this.handlers.get(topic).add(fn);
    if (!this.topics.has(topic)) {
      this.topics.add(topic);
      for (const l of this.links) l.subscribe(topic);
    }
  }

  off(topic, fn) {
    const set = this.handlers.get(topic);
    if (!set) return;
    set.delete(fn);
    if (set.size) return;
    this.handlers.delete(topic);
    this.topics.delete(topic);
    for (const l of this.links || []) l.unsubscribe(topic);
  }

  publish(topic, obj) {
    this.start();
    obj.mid = obj.mid || rnd(12);
    const text = JSON.stringify(obj);
    for (const l of this.links) l.publish(topic, text);
  }

  deliver(topic, text) {
    let m;
    try {
      m = JSON.parse(text);
    } catch (e) {
      return;
    }
    if (!m || typeof m !== 'object' || typeof m.mid !== 'string') return;
    // the same message arrives once per broker: keep the first
    if (this.seen.has(m.mid)) return;
    this.seen.add(m.mid);
    this.seenQ.push(m.mid);
    if (this.seenQ.length > 2000) this.seen.delete(this.seenQ.shift());
    const set = this.handlers.get(topic);
    if (set) for (const fn of [...set]) fn(m);
  }
}
const hub = new Hub();

// ------------------------------------------------------------ fake PeerJS server socket
const CONNECT_TIMEOUT = 9000; // no broker reachable in this time -> report a network error
const PROBE_WAIT = 1300; // how long to listen for someone already using our id

class RelaySocket {
  constructor(url) {
    const q = new URL(url.replace(/^ws/, 'http')).searchParams;
    this.id = q.get('id');
    this.nonce = rnd(10);
    this.topic = TOPIC + this.id;
    this.readyState = 0;
    this.onopen = this.onmessage = this.onclose = this.onerror = null;
    this.acks = new Map(); // mid -> timer for OFFERs waiting for the other side
    // messages may take different brokers and overtake each other, so each sender
    // numbers its messages and the receiver hands them to PeerJS in order
    this.outSeq = new Map(); // dst -> next number
    this.inbox = new Map(); // sender key -> { next, held: Map(seq -> msg), timer }
    this.handler = (m) => this.onRelay(m);
    this.watch = () => this.check();
    hub.on(this.topic, this.handler);
    hub.watchers.add(this.watch);
    this.giveUp = setTimeout(() => {
      if (this.readyState === 0) this.fail();
    }, CONNECT_TIMEOUT);
    setTimeout(() => this.check(), 0);
  }

  check() {
    if (this.readyState !== 0 || this.probing || !hub.live(this.topic)) return;
    // subscribed somewhere: ask whether anybody already owns this id
    this.probing = true;
    hub.publish(this.topic, { k: 'probe', n: this.nonce });
    this.probeTimer = setTimeout(() => {
      if (this.readyState !== 0) return;
      clearTimeout(this.giveUp);
      this.readyState = 1;
      this.onopen && this.onopen({});
      this.emit({ type: 'OPEN' });
      this.here = setInterval(() => hub.publish(this.topic, { k: 'here', n: this.nonce }), 6000);
    }, PROBE_WAIT);
  }

  emit(msg) {
    if (this.onmessage) this.onmessage({ data: JSON.stringify(msg) });
  }

  onRelay(m) {
    if (m.n === this.nonce) return; // our own echo
    switch (m.k) {
      case 'probe':
        if (this.readyState === 1) hub.publish(this.topic, { k: 'taken', n: this.nonce, to: m.n });
        break;
      case 'taken':
        if (this.readyState === 0 && m.to === this.nonce) this.taken();
        break;
      case 'here':
        // two owners of one id (they claimed it at the same moment): the larger nonce gives way
        if (this.readyState === 1 && m.n < this.nonce) this.taken();
        break;
      case 'm':
        if (m.type === 'OFFER') hub.publish(TOPIC + m.src, { k: 'ack', n: this.nonce, of: m.mid });
        if (this.readyState === 1) this.receive(m);
        break;
      case 'ack': {
        const t = this.acks.get(m.of);
        if (t) {
          clearTimeout(t);
          this.acks.delete(m.of);
        }
        break;
      }
      default:
        break;
    }
  }

  receive(m) {
    const out = (x) => this.emit({ type: x.type, src: x.src, dst: this.id, payload: x.payload });
    if (typeof m.s !== 'number') return out(m);
    const key = m.src + '/' + m.n;
    let box = this.inbox.get(key);
    if (!box) {
      box = { next: 0, held: new Map(), timer: null };
      this.inbox.set(key, box);
    }
    if (m.s < box.next) return;
    box.held.set(m.s, m);
    const flush = () => {
      while (box.held.has(box.next)) {
        const x = box.held.get(box.next);
        box.held.delete(box.next);
        box.next++;
        out(x);
      }
    };
    flush();
    clearTimeout(box.timer);
    if (box.held.size) {
      // a message went missing: don't wait for it forever
      box.timer = setTimeout(() => {
        box.next = Math.min(...box.held.keys());
        flush();
      }, 1500);
    }
  }

  taken() {
    this.readyState = 1;
    this.emit({ type: 'ID-TAKEN', payload: { msg: 'ID is taken' } });
    this.shutdown();
  }

  fail() {
    this.shutdown();
    this.onclose && this.onclose({ code: 1006 });
  }

  send(text) {
    if (this.readyState !== 1) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch (e) {
      return;
    }
    if (!msg || msg.type === 'HEARTBEAT' || !msg.dst) return;
    const mid = rnd(12);
    const seq = this.outSeq.get(msg.dst) || 0;
    this.outSeq.set(msg.dst, seq + 1);
    hub.publish(TOPIC + msg.dst, { k: 'm', n: this.nonce, mid, s: seq, src: this.id, type: msg.type, payload: msg.payload });
    if (msg.type === 'OFFER') {
      // nobody answers -> tell PeerJS that peer does not exist
      this.acks.set(
        mid,
        setTimeout(() => {
          this.acks.delete(mid);
          this.emit({ type: 'EXPIRE', src: msg.dst, dst: this.id });
        }, 7000)
      );
    }
  }

  shutdown() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    clearTimeout(this.giveUp);
    clearTimeout(this.probeTimer);
    clearInterval(this.here);
    for (const t of this.acks.values()) clearTimeout(t);
    this.acks.clear();
    for (const box of this.inbox.values()) clearTimeout(box.timer);
    this.inbox.clear();
    hub.off(this.topic, this.handler);
    hub.watchers.delete(this.watch);
  }

  close() {
    this.shutdown();
  }
}
RelaySocket.CONNECTING = 0;
RelaySocket.OPEN = 1;
RelaySocket.CLOSING = 2;
RelaySocket.CLOSED = 3;

// PeerJS opens its server socket with `new WebSocket(url)`. Route the connections meant
// for the relay to RelaySocket and leave every other WebSocket alone.
export function installRelay() {
  if (hub_RealWS) return;
  const Real = window.WebSocket;
  hub_RealWS = Real;
  function PatchedWebSocket(url, protocols) {
    if (String(url).includes(RELAY_HOST)) return new RelaySocket(String(url));
    return protocols === undefined ? new Real(url) : new Real(url, protocols);
  }
  PatchedWebSocket.prototype = Real.prototype;
  for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) PatchedWebSocket[k] = Real[k];
  window.WebSocket = PatchedWebSocket;
}

// start talking to the brokers early so hosting/joining is quick
export function warmRelay() {
  installRelay();
  hub.start();
}

// Plain publish/subscribe for the public games list: hosts announce their party on a
// shared topic every few seconds and everyone browsing just listens.
export const LIST_TOPIC = 'puckbros/v1/list';
export function relaySubscribe(topic, fn) {
  installRelay();
  hub.on(topic, fn);
}
export function relayUnsubscribe(topic, fn) {
  hub.off(topic, fn);
}
export function relayPublish(topic, obj) {
  installRelay();
  hub.publish(topic, obj);
}
export function relayConnected() {
  return hub.anyReady();
}
