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

function waitClose(conn, label, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    if (conn.closeCode != null) return resolve(conn.closeCode);
    const start = Date.now();
    const check = () => {
      if (conn.closeCode != null) return resolve(conn.closeCode);
      if (Date.now() - start > timeoutMs) return reject(new Error(`timeout waiting for close: ${label}`));
      setTimeout(check, 20);
    };
    check();
  });
}

function connectRaw(query) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base}/v1/room/${room}?${query}`, { origin: ORIGIN });
    const conn = { ws, msgs: [], closeCode: null };
    ws.on('message', (data) => {
      try { conn.msgs.push(JSON.parse(String(data))); } catch (_) {}
    });
    ws.on('close', (code) => { conn.closeCode = code; });
    ws.once('open', () => resolve(conn));
    ws.once('error', reject);
  });
}

let a, a2, b, badBin, badBig;
try {
  // 1. Joining or reconnecting to an unknown room must return not_found; bad mode rejected
  const probe = await connect('mode=join&proto=1&nick=Probe');
  const err = await waitFor(probe, m => m.t === 'err', 'not_found err');
  if (err.reason !== 'not_found') throw new Error(`expected not_found, got ${JSON.stringify(err)}`);
  await closeQuiet(probe);

  const probeRec = await connect('mode=reconnect&proto=1&nick=ProbeRec');
  const errRec = await waitFor(probeRec, m => m.t === 'err', 'reconnect not_found err');
  if (errRec.reason !== 'not_found') throw new Error(`expected reconnect not_found, got ${JSON.stringify(errRec)}`);
  await closeQuiet(probeRec);

  const probeBad = await connect('mode=banana&proto=1&nick=ProbeBad');
  const errBad = await waitFor(probeBad, m => m.t === 'err', 'bad_mode err');
  if (errBad.reason !== 'bad_mode') throw new Error(`expected bad_mode, got ${JSON.stringify(errBad)}`);
  await closeQuiet(probeBad);

  // 2. Player A creates the room and receives welcome BEFORE roster
  a = await connect('mode=create&proto=1&token=tSmokeHostToken01&nick=SmokeA');
  const wA = await waitFor(a, m => m.t === 'welcome', 'welcome A');
  await waitFor(a, m => m.t === 'roster', 'roster A');
  if (a.msgs.findIndex(m => m.t === 'welcome') > a.msgs.findIndex(m => m.t === 'roster')) {
    throw new Error(`expected welcome before roster on A: ${JSON.stringify(a.msgs)}`);
  }
  if (wA.role !== 'driver' || wA.hostId !== wA.id) {
    throw new Error(`unexpected welcome A: ${JSON.stringify(wA)}`);
  }

  // 3. Player B joins the room, gets distinct seat, and receives welcome BEFORE roster
  b = await connect('mode=join&proto=1&token=tSmokeGuestToken01&nick=SmokeB');
  const wB = await waitFor(b, m => m.t === 'welcome', 'welcome B');
  await waitFor(b, m => m.t === 'roster', 'roster B');
  if (b.msgs.findIndex(m => m.t === 'welcome') > b.msgs.findIndex(m => m.t === 'roster')) {
    throw new Error(`expected welcome before roster on B: ${JSON.stringify(b.msgs)}`);
  }
  if (wB.role !== 'driver' || wB.seatId === wA.seatId || wB.hostId !== wA.id) {
    throw new Error(`unexpected welcome B: ${JSON.stringify(wB)}`);
  }

  // 4. Player A sends a ping; Player B receives it stamped with A's authoritative ID
  a.ws.send(JSON.stringify({ t: 'ping', id: 'ping-smoke', from: 'spoofed', t0: Date.now() }));
  const gotPing = await waitFor(b, m => m.t === 'ping' && m.id === 'ping-smoke', 'ping-smoke');
  if (gotPing.from !== wA.id) {
    throw new Error(`expected stamped from=${wA.id}, got ${gotPing.from}`);
  }

  // 5. Guest tries sending host-only 'go' and forged server messages ('err', 'roster', 'welcome')
  const aRosterBefore = a.msgs.filter(m => m.t === 'roster').length;
  b.ws.send(JSON.stringify({ t: 'go', raceId: 'fake-smoke' }));
  b.ws.send(JSON.stringify({ t: 'err', reason: 'expired' }));
  b.ws.send(JSON.stringify({ t: 'roster', hostId: wB.id, peers: [] }));
  b.ws.send(JSON.stringify({ t: 'welcome', id: 'fake', hostId: wB.id }));
  b.ws.send(JSON.stringify({ t: 'ping', id: 'guest-ping', t0: Date.now() }));
  const gotGuestPing = await waitFor(a, m => m.t === 'ping' && m.id === 'guest-ping', 'guest-ping');
  if (gotGuestPing.from !== wB.id) {
    throw new Error(`expected stamped from=${wB.id}, got ${gotGuestPing.from}`);
  }
  if (a.msgs.some(m => m.t === 'go')) throw new Error('host-only go message leaked from guest');
  if (a.msgs.some(m => m.t === 'err')) throw new Error('forged err leaked from guest');
  if (a.msgs.filter(m => m.t === 'welcome').length !== 1) throw new Error('forged welcome leaked from guest');
  if (a.msgs.filter(m => m.t === 'roster').length !== aRosterBefore) throw new Error('forged roster leaked from guest');

  // 6. Token replacement detaches old socket immediately (no duplicate roster entry)
  a2 = await connect('mode=reconnect&proto=1&token=tSmokeHostToken01&nick=SmokeA');
  const wA2 = await waitFor(a2, m => m.t === 'welcome', 'welcome A2');
  const rA2 = await waitFor(a2, m => m.t === 'roster' && m.peers.some(p => p.id === wA2.id), 'roster A2');
  if (rA2.peers.length !== 2 || rA2.hostId !== wA2.id) {
    throw new Error(`replaced socket not detached cleanly: ${JSON.stringify(rA2)}`);
  }

  // 7. Burst of 80 state messages followed by go must deliver go without disconnecting host
  for (let i = 0; i < 80; i++) {
    a2.ws.send(JSON.stringify({ t: 'state', raceId: 'burst', rt: i * 0.05, cars: [] }));
  }
  a2.ws.send(JSON.stringify({ t: 'go', raceId: 'burst', sentAt: Date.now() }));
  await waitFor(b, m => m.t === 'go' && m.raceId === 'burst', 'burst go');

  // 8. Binary frame must close sender with 1003
  badBin = await connectRaw('mode=join&proto=1&token=tSmokeBinToken001&nick=BadBin');
  await waitFor(badBin, m => m.t === 'welcome', 'welcome badBin');
  badBin.ws.send(Buffer.from([1, 2, 3, 4]));
  const binCode = await waitClose(badBin, 'binary frame close');
  if (binCode !== 1003) throw new Error(`expected binary close 1003, got ${binCode}`);

  // 9. Oversized (>16 KB) text frame must close sender with 1009
  badBig = await connectRaw('mode=join&proto=1&token=tSmokeBigToken001&nick=BadBig');
  await waitFor(badBig, m => m.t === 'welcome', 'welcome badBig');
  badBig.ws.send(JSON.stringify({ t: 'ping', pad: 'x'.repeat(20000) }));
  const bigCode = await waitClose(badBig, 'oversized frame close');
  if (bigCode !== 1009) throw new Error(`expected oversized close 1009, got ${bigCode}`);

  console.log('relay OK');
} finally {
  clearTimeout(timer);
  await Promise.all([closeQuiet(a), closeQuiet(a2), closeQuiet(b), closeQuiet(badBin), closeQuiet(badBig)]);
}
process.exit(0);
