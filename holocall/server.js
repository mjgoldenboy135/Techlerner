// HoloCall relay: serves the page and forwards video/audio between host and guest in a room.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PAGE = path.join(__dirname, 'index.html');
const rooms = new Map(); // code -> { host, guest }

const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.end('ok'); return; }
  fs.readFile(PAGE, (err, buf) => {
    if (err) { res.writeHead(500); res.end('missing page'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
    res.end(buf);
  });
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2 * 1024 * 1024 });

wss.on('connection', (ws, req) => {
  const u = new URL(req.url, 'http://x');
  const room = (u.searchParams.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  const role = u.searchParams.get('role');
  if (!room || (role !== 'host' && role !== 'guest')) { ws.close(4001, 'bad request'); return; }

  let r = rooms.get(room);
  if (!r) { r = {}; rooms.set(room, r); }
  if (r[role] && r[role] !== ws) { try { r[role].close(4000, 'replaced'); } catch (e) {} }
  r[role] = ws;
  const other = role === 'host' ? 'guest' : 'host';
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  const notify = () => {
    const msg = JSON.stringify({ t: 'peers', host: !!r.host, guest: !!r.guest });
    for (const k of ['host', 'guest']) if (r[k] && r[k].readyState === 1) r[k].send(msg);
  };
  notify();

  ws.on('message', (data, isBinary) => {
    const o = r[other];
    if (!o || o.readyState !== 1) return;
    // binary: first byte 1 = video frame (droppable), 2 = audio (always forwarded)
    if (isBinary && data[0] === 1 && o.bufferedAmount > 1_000_000) return;
    o.send(data, { binary: isBinary });
  });

  ws.on('close', () => {
    if (r[role] === ws) delete r[role];
    if (!r.host && !r.guest) rooms.delete(room); else notify();
  });
});

setInterval(() => {
  for (const c of wss.clients) {
    if (!c.isAlive) { c.terminate(); continue; }
    c.isAlive = false;
    try { c.ping(); } catch (e) {}
  }
}, 25000);

server.listen(process.env.PORT || 10000, () => console.log('HoloCall relay listening'));
