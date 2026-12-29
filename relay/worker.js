import { DurableObject } from 'cloudflare:workers';

const PROTO = 1;
const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
const SEATS = [
  'mercer0', 'mercer1',
  'rossa0', 'rossa1',
  'redbison0', 'redbison1',
  'mclorne0', 'mclorne1',
  'arden0', 'arden1',
];
const HOST_ONLY = new Set(['lobby', 'race_init', 'go', 'sync_race', 'result', 'back_to_lobby']);
const MAX_DRIVERS = 10;
const MAX_SPECS = 10;
const MAX_MSG_BYTES = 16384;
const MAX_MSG_PER_SEC = 60;
const IDLE_MS = 10 * 60 * 1000;
const MAX_MS = 3 * 60 * 60 * 1000;
const encoder = new TextEncoder();

// Per-isolate fallback rate limiter (used when JOIN_LIMIT binding is unavailable)
const isolateLimits = new Map();

function cleanNick(v) {
  return String(v || '').replace(/[^\w .'\-]/g, '').trim().slice(0, 12) || 'Driver';
}

function cleanToken(v) {
  return String(v || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 32);
}

function originAllowed(origin, allowedRaw) {
  if (!origin) return false;
  const list = String(allowedRaw || '').split(',').map(s => s.trim()).filter(Boolean);
  for (const entry of list) {
    if (origin === entry) return true;
    if (entry === 'http://localhost' && /^http:\/\/localhost:\d+$/.test(origin)) return true;
    if (entry === 'http://127.0.0.1' && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return true;
  }
  return false;
}

function wsReject(code, reason, extra = {}) {
  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair);
  server.accept();
  try {
    server.send(JSON.stringify({ t: 'err', reason, ...extra }));
    server.close(code, reason);
  } catch (_) {}
  return new Response(null, { status: 101, webSocket: client });
}

function fallbackRateLimit(key, limit = 20, windowMs = 60000) {
  const now = Date.now();
  let bucket = isolateLimits.get(key);
  if (!bucket || now - bucket.start >= windowMs) {
    bucket = { start: now, count: 0 };
    isolateLimits.set(key, bucket);
  }
  bucket.count++;
  // Bound memory in case of IP spray
  if (isolateLimits.size > 5000) {
    for (const [k, v] of isolateLimits) {
      if (now - v.start >= windowMs) isolateLimits.delete(k);
    }
  }
  return bucket.count <= limit;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response('ok', { status: 200 });
    }

    const m = url.pathname.match(/^\/v1\/room\/([A-Za-z0-9]{6})$/);
    if (!m) {
      return new Response('Not found', { status: 404 });
    }
    const code = m[1].toUpperCase();
    if (!CODE_RE.test(code)) {
      return new Response('Invalid room code', { status: 400 });
    }

    if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return new Response('Upgrade Required', { status: 426 });
    }

    const origin = request.headers.get('Origin') || '';
    if (!originAllowed(origin, env.ALLOWED_ORIGINS)) {
      return new Response('Forbidden origin', { status: 403 });
    }

    const ip = request.headers.get('CF-Connecting-IP') || '127.0.0.1';
    let allowed = true;
    try {
      if (env.JOIN_LIMIT && typeof env.JOIN_LIMIT.limit === 'function') {
        const res = await env.JOIN_LIMIT.limit({ key: ip });
        allowed = !!res.success;
      } else {
        allowed = fallbackRateLimit(ip);
      }
    } catch (_) {
      allowed = fallbackRateLimit(ip);
    }
    if (!allowed) {
      console.log(JSON.stringify({ event: 'join_rejected', reason: 'rate_limited' }));
      return wsReject(4429, 'rate_limited');
    }

    const proto = Number(url.searchParams.get('proto') || '1');
    if (proto !== PROTO) {
      console.log(JSON.stringify({ event: 'join_rejected', reason: 'version' }));
      return wsReject(4426, 'version', { proto: PROTO });
    }

    const id = env.ROOMS.idFromName(code);
    return env.ROOMS.get(id).fetch(request);
  },
};

export class RaceRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rates = new Map();
    this.lastAlarmTouch = 0;
    this.lastHostId = null;
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('{"t":"ka"}', '{"t":"ka_ack"}')
    );
  }

  getSocketEntries(excludeWs = null, includeEntry = null) {
    const entries = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === excludeWs) continue;
      const att = ws.deserializeAttachment();
      if (!att) continue;
      entries.push([ws, att]);
    }
    if (includeEntry) {
      entries.push(includeEntry);
    }
    return entries;
  }

  sortPeers(entries) {
    const cmp = (a, b) => a[1].joinedAt - b[1].joinedAt || a[1].id.localeCompare(b[1].id);
    const drivers = entries.filter(e => e[1].role === 'driver').sort(cmp);
    const specs = entries.filter(e => e[1].role !== 'driver').sort(cmp);
    return [...drivers, ...specs];
  }

  async touchActivity(meta, now, forceAlarm = false) {
    if (!meta) return;
    meta.lastActiveAt = now;
    if (forceAlarm || now - this.lastAlarmTouch >= 60000) {
      this.lastAlarmTouch = now;
      await this.ctx.storage.put('meta', meta);
      const nextAt = Math.min(meta.createdAt + MAX_MS, now + IDLE_MS);
      await this.ctx.storage.setAlarm(nextAt);
    }
  }

  broadcastRoster(meta, excludeWs = null, includeEntry = null) {
    const sorted = this.sortPeers(this.getSocketEntries(excludeWs, includeEntry));
    const hostId = sorted.length ? sorted[0][1].id : null;
    if (this.lastHostId && hostId && hostId !== this.lastHostId) {
      console.log(JSON.stringify({ event: 'host_change' }));
    }
    this.lastHostId = hostId;
    const payload = JSON.stringify({
      t: 'roster',
      hostId,
      inRace: !!(meta && meta.inRace),
      peers: sorted.map(([, a]) => ({
        id: a.id,
        nick: a.nick,
        seatId: a.seatId,
        role: a.role,
        joinedAt: a.joinedAt,
      })),
    });
    for (const [ws] of sorted) {
      try {
        ws.send(payload);
      } catch (_) {}
    }
    return { sorted, hostId };
  }

  async fetch(request) {
    const url = new URL(request.url);
    const mode = url.searchParams.get('mode') || 'join';
    const nick = cleanNick(url.searchParams.get('nick'));
    const reqSeat = url.searchParams.get('seat') || '';
    const rawTok = cleanToken(url.searchParams.get('token'));
    const token = rawTok || ('t' + crypto.randomUUID().replace(/-/g, '').slice(0, 16));
    const now = Date.now();

    let meta = await this.ctx.storage.get('meta');
    const existing = this.getSocketEntries();

    if (mode === 'join' && !meta) {
      console.log(JSON.stringify({ event: 'join_rejected', reason: 'not_found' }));
      return wsReject(4404, 'not_found');
    }

    if (mode === 'create' && meta && existing.length > 0) {
      const sameToken = existing.some(([, a]) => a.token === token);
      if (!sameToken) {
        return wsReject(4409, 'exists');
      }
    }

    if (!meta) {
      meta = { createdAt: now, lastActiveAt: now, inRace: false, raceSeats: null };
      await this.ctx.storage.put('meta', meta);
      console.log(JSON.stringify({ event: 'room_opened' }));
    }

    // Replace duplicate connection from the same player token (reconnect / reload)
    let prevJoinedAt = null;
    let prevSeat = null;
    const active = [];
    for (const [oldWs, oldAtt] of existing) {
      if (oldAtt.token === token) {
        prevJoinedAt = oldAtt.joinedAt;
        prevSeat = oldAtt.seatId;
        this.rates.delete(oldWs);
        try {
          oldWs.close(4401, 'replaced');
        } catch (_) {}
      } else {
        active.push([oldWs, oldAtt]);
      }
    }

    const drivers = active.filter(([, a]) => a.role === 'driver');
    const specs = active.filter(([, a]) => a.role !== 'driver');
    const takenSeats = new Set(drivers.map(([, a]) => a.seatId).filter(Boolean));

    if (drivers.length + specs.length >= MAX_DRIVERS + MAX_SPECS) {
      console.log(JSON.stringify({ event: 'join_rejected', reason: 'full' }));
      return wsReject(4409, 'full');
    }

    let role = 'driver';
    let seatId = null;
    const reclaimedSeat = (
      meta.inRace &&
      meta.raceSeats &&
      meta.raceSeats[token] &&
      !takenSeats.has(meta.raceSeats[token])
    ) ? meta.raceSeats[token] : null;

    if (reclaimedSeat) {
      role = 'driver';
      seatId = reclaimedSeat;
    } else if (meta.inRace) {
      if (specs.length >= MAX_SPECS) {
        console.log(JSON.stringify({ event: 'join_rejected', reason: 'full' }));
        return wsReject(4409, 'full');
      }
      role = 'spectator';
      seatId = null;
    } else {
      if (reqSeat === 'spectate' && specs.length < MAX_SPECS) {
        role = 'spectator';
        seatId = null;
      } else if (drivers.length < MAX_DRIVERS) {
        role = 'driver';
        const pref = (SEATS.includes(reqSeat) && !takenSeats.has(reqSeat))
          ? reqSeat
          : (prevSeat && SEATS.includes(prevSeat) && !takenSeats.has(prevSeat) ? prevSeat : null);
        seatId = pref || SEATS.find(s => !takenSeats.has(s)) || SEATS[0];
      } else if (specs.length < MAX_SPECS) {
        role = 'spectator';
        seatId = null;
      } else {
        console.log(JSON.stringify({ event: 'join_rejected', reason: 'full' }));
        return wsReject(4409, 'full');
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const id = 'p' + crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    const att = {
      id,
      token,
      nick,
      seatId,
      role,
      joinedAt: prevJoinedAt || now,
    };

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(att);
    await this.touchActivity(meta, now, true);

    const { hostId } = this.broadcastRoster(meta, null, null);
    try {
      server.send(JSON.stringify({
        t: 'welcome',
        id,
        role,
        seatId,
        hostId,
        inRace: !!meta.inRace,
        proto: PROTO,
      }));
    } catch (_) {}

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string') return;
    if (encoder.encode(raw).byteLength > MAX_MSG_BYTES) return;

    const now = Date.now();
    const sec = (now / 1000) | 0;
    let rt = this.rates.get(ws);
    if (!rt || rt.sec !== sec) {
      rt = { sec, n: 0 };
      this.rates.set(ws, rt);
    }
    if (++rt.n > MAX_MSG_PER_SEC) {
      if (rt.n > 180) {
        try { ws.close(4429, 'flood'); } catch (_) {}
      }
      return;
    }

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (_) {
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;

    const att = ws.deserializeAttachment();
    if (!att) return;

    let meta = await this.ctx.storage.get('meta');
    await this.touchActivity(meta, now, false);

    const sorted = this.sortPeers(this.getSocketEntries());
    const hostId = sorted.length ? sorted[0][1].id : null;

    if (msg.t === 'nick') {
      att.nick = cleanNick(msg.nick);
      ws.serializeAttachment(att);
      this.broadcastRoster(meta);
      return;
    }

    if (msg.t === 'seat') {
      if (meta && meta.inRace) return;
      const reqSeat = String(msg.seatId || '');
      const otherDrivers = sorted.filter(([s, a]) => s !== ws && a.role === 'driver');
      const otherSpecs = sorted.filter(([s, a]) => s !== ws && a.role !== 'driver');
      const taken = new Set(otherDrivers.map(([, a]) => a.seatId).filter(Boolean));
      if (reqSeat === 'spectate') {
        if (otherSpecs.length < MAX_SPECS) {
          att.role = 'spectator';
          att.seatId = null;
        }
      } else if (SEATS.includes(reqSeat) && !taken.has(reqSeat) && otherDrivers.length < MAX_DRIVERS) {
        att.role = 'driver';
        att.seatId = reqSeat;
      }
      ws.serializeAttachment(att);
      this.broadcastRoster(meta);
      return;
    }

    if (msg.t === 'leave') {
      this.rates.delete(ws);
      try { ws.close(1000, 'leave'); } catch (_) {}
      this.broadcastRoster(meta, ws);
      return;
    }

    if (HOST_ONLY.has(msg.t) && att.id !== hostId) {
      return;
    }

    let rosterAfter = false;
    if (msg.t === 'race_init' && meta) {
      meta.inRace = true;
      meta.raceSeats = {};
      for (const [, a] of sorted) {
        if (a.role === 'driver' && a.seatId) {
          meta.raceSeats[a.token] = a.seatId;
        }
      }
      await this.touchActivity(meta, now, true);
    } else if (msg.t === 'back_to_lobby' && meta) {
      meta.inRace = false;
      meta.raceSeats = null;
      const taken = new Set(
        sorted.filter(([, a]) => a.role === 'driver' && a.seatId).map(([, a]) => a.seatId)
      );
      for (const [sWs, sAtt] of sorted) {
        if (sAtt.role !== 'driver' && taken.size < MAX_DRIVERS) {
          const free = SEATS.find(s => !taken.has(s));
          if (free) {
            sAtt.role = 'driver';
            sAtt.seatId = free;
            taken.add(free);
            sWs.serializeAttachment(sAtt);
          }
        }
      }
      await this.touchActivity(meta, now, true);
      rosterAfter = true;
    }

    // Stamp sender ID authoritatively so clients cannot impersonate others
    msg.from = att.id;
    const out = JSON.stringify(msg);

    if (typeof msg.to === 'string') {
      for (const [targetWs, targetAtt] of sorted) {
        if (targetAtt.id === msg.to) {
          try { targetWs.send(out); } catch (_) {}
          break;
        }
      }
    } else {
      for (const [otherWs] of sorted) {
        if (otherWs !== ws) {
          try { otherWs.send(out); } catch (_) {}
        }
      }
    }

    if (rosterAfter) {
      this.broadcastRoster(meta);
    }
  }

  async webSocketClose(ws) {
    this.rates.delete(ws);
    try { ws.close(); } catch (_) {}
    const meta = await this.ctx.storage.get('meta');
    const { sorted } = this.broadcastRoster(meta, ws);
    if (sorted.length === 0 && meta) {
      await this.touchActivity(meta, Date.now(), true);
    }
  }

  async webSocketError(ws) {
    this.rates.delete(ws);
    try { ws.close(); } catch (_) {}
    const meta = await this.ctx.storage.get('meta');
    const { sorted } = this.broadcastRoster(meta, ws);
    if (sorted.length === 0 && meta) {
      await this.touchActivity(meta, Date.now(), true);
    }
  }

  async alarm() {
    const meta = await this.ctx.storage.get('meta');
    if (!meta) return;
    const now = Date.now();
    const sockets = this.ctx.getWebSockets();
    const ageExceed = now - meta.createdAt >= MAX_MS;
    const lastSeen = Math.max(meta.lastActiveAt || 0, this.lastAlarmTouch || 0);
    const idleExceed = now - meta.lastActiveAt >= IDLE_MS && (sockets.length === 0 || now - lastSeen >= IDLE_MS);
    if (ageExceed || idleExceed) {
      for (const ws of sockets) {
        try { ws.close(4408, 'expired'); } catch (_) {}
      }
      await this.ctx.storage.deleteAll();
      console.log(JSON.stringify({ event: 'room_closed', reason: ageExceed ? 'max_age' : 'idle' }));
    } else {
      await this.ctx.storage.setAlarm(Math.min(meta.createdAt + MAX_MS, lastSeen + IDLE_MS));
    }
  }
}
