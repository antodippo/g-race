// usage: node smoke.js ws://localhost:8787
// Verifies unknown-room rejection, create/join handshake, sender ID stamping, and host-only enforcement.
import WebSocket from 'ws';

const base = (process.argv[2] || '').replace(/\/+$/, '');
if (!base) {
  console.error('usage: node smoke.js <ws://host|wss://host>');
  process.exit(1);
}

const CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const room = Array.from({ length: 6 }, () => CHARS[Math.random() * CHARS.length | 0]).join('');
const ORIGIN = 'https://antodippo.com';

const timer = setTimeout(() => {
  console.error('smoke test timed out');
  process.exit(1);
}, 15000);

function connect(query) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base}/v1/room/${room}?${query}`, { origin: ORIGIN });
    const msgs = [];
    ws.on('message', (data) => {
      try { msgs.push(JSON.parse(String(data))); } catch (_) {}
    });
    ws.once('open', () => resolve({ ws, msgs }));
    ws.once('error', reject);
  });
}

function waitFor(conn, pred, label, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      const hit = conn.msgs.find(pred);
      if (hit) return resolve(hit);
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`timeout waiting for ${label}; got ${JSON.stringify(conn.msgs)}`));
      }
      setTimeout(check, 20);
    };
    check();
  });
}

function closeQuiet(conn) {
  return new Promise((resolve) => {
    if (!conn || !conn.ws || conn.ws.readyState >= 2) return resolve();
    conn.ws.once('close', resolve);
    try { conn.ws.close(1000, 'done'); } catch (_) { resolve(); }
  });
}

let a, b;
try {
  // 1. Joining an unknown room must return not_found
  const probe = await connect('mode=join&proto=1&nick=Probe');
  const err = await waitFor(probe, m => m.t === 'err', 'not_found err');
  if (err.reason !== 'not_found') {
    throw new Error(`expected not_found, got ${JSON.stringify(err)}`);
  }
  await closeQuiet(probe);

  // 2. Player A creates the room and becomes host
  a = await connect('mode=create&proto=1&nick=SmokeA');
  const wA = await waitFor(a, m => m.t === 'welcome', 'welcome A');
  if (wA.role !== 'driver' || wA.hostId !== wA.id) {
    throw new Error(`unexpected welcome A: ${JSON.stringify(wA)}`);
  }

  // 3. Player B joins the room and gets a distinct seat
  b = await connect('mode=join&proto=1&nick=SmokeB');
  const wB = await waitFor(b, m => m.t === 'welcome', 'welcome B');
  if (wB.role !== 'driver' || wB.seatId === wA.seatId || wB.hostId !== wA.id) {
    throw new Error(`unexpected welcome B: ${JSON.stringify(wB)}`);
  }

  // 4. Player A sends a ping; Player B receives it stamped with A's authoritative ID
  a.ws.send(JSON.stringify({ t: 'ping', id: 'ping-smoke', from: 'spoofed', t0: Date.now() }));
  const gotPing = await waitFor(b, m => m.t === 'ping' && m.id === 'ping-smoke', 'ping-smoke');
  if (gotPing.from !== wA.id) {
    throw new Error(`expected stamped from=${wA.id}, got ${gotPing.from}`);
  }

  // 5. Guest tries sending host-only 'go' (must be dropped) followed by allowed 'ping'
  b.ws.send(JSON.stringify({ t: 'go', raceId: 'fake-smoke' }));
  b.ws.send(JSON.stringify({ t: 'ping', id: 'guest-ping', t0: Date.now() }));
  const gotGuestPing = await waitFor(a, m => m.t === 'ping' && m.id === 'guest-ping', 'guest-ping');
  if (gotGuestPing.from !== wB.id) {
    throw new Error(`expected stamped from=${wB.id}, got ${gotGuestPing.from}`);
  }
  if (a.msgs.some(m => m.t === 'go')) {
    throw new Error('host-only go message leaked from guest');
  }

  console.log('relay OK');
} finally {
  clearTimeout(timer);
  await Promise.all([closeQuiet(a), closeQuiet(b)]);
}
process.exit(0);
