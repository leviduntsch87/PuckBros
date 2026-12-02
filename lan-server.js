#!/usr/bin/env node
// Puck Bros — local network party server.
//
// Run it on one computer:   node lan-server.js        (optional: node lan-server.js 8080)
// Everyone on the same Wi-Fi opens the address it prints, then hosts or joins a
// party with a code exactly like online. No internet connection is needed.
//
// It needs nothing but Node.js: it serves the game files and acts as the
// matchmaking (PeerJS signalling) server. The game itself still runs in each
// player's browser and talks directly to the host's browser.

'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const ROOT = __dirname;
const PORT = Number(process.argv[2] || process.env.PORT || 8123);
const PEER_PATH = '/peerjs/';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.glb': 'model/gltf-binary',
};

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if ((a.family === 'IPv4' || a.family === 4) && !a.internal) out.push(a.address);
    }
  }
  // home networks first
  const rank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : ip.startsWith('172.') ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b));
}
const urls = () => lanAddresses().map((ip) => `http://${ip}:${PORT}/`);

// ------------------------------------------------------------------ signalling
const clients = new Map(); // peer id -> socket

function send(sock, msg) {
  if (!sock || sock.destroyed) return;
  const data = Buffer.from(JSON.stringify(msg));
  let head;
  if (data.length < 126) head = Buffer.from([0x81, data.length]);
  else if (data.length < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x81;
    head[1] = 126;
    head.writeUInt16BE(data.length, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x81;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(data.length), 2);
  }
  sock.write(Buffer.concat([head, data]));
}

function handleMessage(id, sock, text) {
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'HEARTBEAT') return;
  if (process.env.LAN_DEBUG) console.log(id, '->', msg.dst, msg.type, clients.has(msg.dst));
  if (!msg.dst) return;
  const dst = clients.get(msg.dst);
  if (dst) send(dst, { type: msg.type, src: id, dst: msg.dst, payload: msg.payload });
  else if (msg.type === 'OFFER') send(sock, { type: 'EXPIRE', src: msg.dst, dst: id });
}

function upgrade(req, sock) {
  const url = new URL(req.url, 'http://x');
  const id = url.searchParams.get('id');
  const key = req.headers['sec-websocket-key'];
  if (!url.pathname.startsWith(PEER_PATH) || !id || !key) {
    sock.destroy();
    return;
  }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  sock.setNoDelay(true);

  if (clients.has(id)) {
    send(sock, { type: 'ID-TAKEN', payload: { msg: 'ID is taken' } });
    setTimeout(() => sock.end(), 50);
    return;
  }
  clients.set(id, sock);
  if (process.env.LAN_DEBUG) console.log('open', id);
  send(sock, { type: 'OPEN' });

  let buf = Buffer.alloc(0);
  let frag = [];
  const drop = () => {
    if (clients.get(id) === sock) clients.delete(id);
  };
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80;
      const op = buf[0] & 0x0f;
      const masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      const maskOff = off;
      if (masked) off += 4;
      if (buf.length < off + len) return;
      const payload = Buffer.from(buf.subarray(off, off + len));
      if (masked) for (let i = 0; i < len; i++) payload[i] ^= buf[maskOff + (i & 3)];
      buf = buf.subarray(off + len);
      if (op === 0x8) {
        // close
        try {
          sock.write(Buffer.from([0x88, 0]));
        } catch {}
        sock.end();
        drop();
        return;
      }
      if (op === 0x9) {
        // ping -> pong
        sock.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
        continue;
      }
      if (op === 0x1 || op === 0x0) {
        frag.push(payload);
        if (fin) {
          const text = Buffer.concat(frag).toString('utf8');
          frag = [];
          handleMessage(id, sock, text);
        }
      }
    }
  });
  sock.on('close', drop);
  sock.on('error', drop);
}

// ------------------------------------------------------------------ http
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = decodeURIComponent(url.pathname);

  if (p === '/lan-info.json') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ lan: true, port: PORT, path: PEER_PATH, urls: urls() }));
    return;
  }
  if (p.startsWith(PEER_PATH)) {
    // PeerJS asks for a random id when it isn't given one
    if (p.endsWith('/id')) {
      let id;
      do id = crypto.randomUUID();
      while (clients.has(id));
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
      res.end(id);
      return;
    }
    if (p.endsWith('/peers')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('[]');
      return;
    }
  }

  if (p.endsWith('/')) p += 'index.html';
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT + path.sep) || path.basename(file).startsWith('.') || file === __filename) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});
server.on('upgrade', upgrade);
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Try: node lan-server.js ${PORT + 1}`);
  else console.error(e);
  process.exit(1);
});
server.listen(PORT, '0.0.0.0', () => {
  const list = urls();
  console.log('\n  🏒  Puck Bros local party server is running!\n');
  if (list.length) {
    console.log('  Everyone on the same Wi-Fi opens:');
    for (const u of list) console.log('     ' + u);
  } else {
    console.log('  No network found — connect this computer to Wi-Fi.');
  }
  console.log(`  On this computer you can also use: http://localhost:${PORT}/`);
  console.log('\n  Then click "Online Party": one person hosts, everyone else joins with the code.');
  console.log('  Keep this window open while you play. Press Ctrl+C to stop.\n');
});
