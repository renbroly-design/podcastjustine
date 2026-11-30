// Service de mise en relation du podcast « À contre cliché » (Cloudflare Worker).
// - /r/<salon>   : page web des invités
// - /ws/<salon>  : canal de signalisation (WebSocket vers un Durable Object par salon)
// - /ice         : serveurs STUN/TURN temporaires
// - /health      : vérification de version
// Le son et la vidéo ne passent jamais par ce service.
// GUEST_HTML et WORKER_VERSION sont injectés par scripts/build-worker.mjs.

import { DurableObject } from 'cloudflare:workers';

const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_PARTICIPANTS = 4;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  });
}

function text(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...CORS } });
}

function cleanName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

// Relais gratuit Metered (Open Relay) : l'adresse complète des identifiants, clé comprise.
async function meteredServers(env, fallback) {
  try {
    const r = await fetch(env.TURN_CREDENTIALS_URL, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('Metered ' + r.status);
    let servers = await r.json();
    if (servers && !Array.isArray(servers)) servers = servers.iceServers;
    if (!Array.isArray(servers) || !servers.length) throw new Error('Réponse vide');
    return json({ iceServers: [...fallback, ...servers] });
  } catch (e) {
    return json({ iceServers: fallback, warning: 'turn-unavailable' });
  }
}

async function iceServers(env) {
  const fallback = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) {
    if (env.TURN_CREDENTIALS_URL) return meteredServers(env, fallback);
    return json({ iceServers: fallback });
  }
  try {
    const r = await fetch(
      'https://rtc.live.cloudflare.com/v1/turn/keys/' + env.TURN_KEY_ID + '/credentials/generate-ice-servers',
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.TURN_KEY_API_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: 86400 }),
      },
    );
    if (!r.ok) throw new Error('TURN ' + r.status);
    const data = await r.json();
    let servers = data.iceServers;
    if (!Array.isArray(servers)) servers = [servers];
    // Le port 53 est souvent bloqué par les navigateurs : on l'écarte.
    servers = servers
      .filter(Boolean)
      .map((s) => ({ ...s, urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !/:53(\?|$)/.test(u)) }))
      .filter((s) => s.urls.length);
    return json({ iceServers: servers.length ? servers : fallback });
  } catch (e) {
    return json({ iceServers: fallback, warning: 'turn-unavailable' });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const parts = url.pathname.split('/').filter(Boolean);

    if (parts.length === 0) return text('Service du podcast À contre cliché.');
    if (parts[0] === 'health') return json({ ok: true, version: WORKER_VERSION });
    if (parts[0] === 'ice') return iceServers(env);

    if (parts[0] === 'r' && parts.length === 2 && ROOM_ID_RE.test(parts[1])) {
      return new Response(GUEST_HTML, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
          'permissions-policy': 'camera=(self), microphone=(self), screen-wake-lock=(self)',
        },
      });
    }

    if (parts[0] === 'ws' && parts.length === 2 && ROOM_ID_RE.test(parts[1])) {
      if (request.headers.get('Upgrade') !== 'websocket') return text('WebSocket attendu', 426);
      const stub = env.ROOMS.get(env.ROOMS.idFromName(parts[1]));
      return stub.fetch(request);
    }

    return text('Page introuvable.', 404);
  },
};

export class Room extends DurableObject {
  async fetch() {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ joined: false });
    return new Response(null, { status: 101, webSocket: client });
  }

  members() {
    return this.ctx
      .getWebSockets()
      .map((ws) => ({ ws, a: ws.deserializeAttachment() || {} }))
      .filter((m) => m.a.joined);
  }

  sendTo(ws, msg) {
    try { ws.send(JSON.stringify(msg)); } catch (e) { /* socket fermé */ }
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 100000) return;
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    const me = ws.deserializeAttachment() || {};

    switch (msg.type) {
      case 'join':
        await this.onJoin(ws, me, msg);
        break;
      case 'signal': {
        if (!me.joined || typeof msg.to !== 'string') return;
        const target = this.members().find((m) => m.a.id === msg.to);
        if (target) this.sendTo(target.ws, { type: 'signal', from: me.id, data: msg.data });
        break;
      }
      case 'recording': {
        if (!me.joined || me.role !== 'host') return;
        const active = !!msg.active;
        await this.ctx.storage.put('recording', active);
        for (const m of this.members()) if (m.ws !== ws) this.sendTo(m.ws, { type: 'recording', active });
        break;
      }
      case 'close-room': {
        if (!me.joined || me.role !== 'host') return;
        await this.ctx.storage.put('active', false);
        await this.ctx.storage.put('recording', false);
        for (const m of this.members()) {
          if (m.ws === ws) continue;
          this.sendTo(m.ws, { type: 'room-closed' });
          try { m.ws.close(4005, 'room-closed'); } catch (e) { /* ignore */ }
        }
        break;
      }
      case 'ping':
        this.sendTo(ws, { type: 'pong' });
        break;
      default:
        break;
    }
  }

  async onJoin(ws, me, msg) {
    if (me.joined) return;
    const role = msg.role === 'host' ? 'host' : 'guest';

    if (role === 'host') {
      if (!this.env.HOST_KEY || msg.key !== this.env.HOST_KEY) {
        this.sendTo(ws, { type: 'error', code: 'unauthorized' });
        ws.close(4001, 'unauthorized');
        return;
      }
      await this.ctx.storage.put('active', true);
      for (const m of this.members()) {
        if (m.a.role === 'host') {
          this.sendTo(m.ws, { type: 'error', code: 'replaced' });
          this.leave(m.ws);
          try { m.ws.close(4002, 'replaced'); } catch (e) { /* ignore */ }
        }
      }
    } else if (!(await this.ctx.storage.get('active'))) {
      this.sendTo(ws, { type: 'error', code: 'invalid-room' });
      ws.close(4004, 'invalid-room');
      return;
    }

    const current = this.members();
    if (current.length >= MAX_PARTICIPANTS) {
      this.sendTo(ws, { type: 'error', code: 'full' });
      ws.close(4003, 'full');
      return;
    }

    const name = cleanName(msg.name) || (role === 'host' ? 'Animatrice' : 'Invité');
    const id = crypto.randomUUID();
    ws.serializeAttachment({ joined: true, id, role, name });
    const recording = !!(await this.ctx.storage.get('recording'));
    this.sendTo(ws, {
      type: 'welcome',
      id,
      recording,
      peers: current.map((m) => ({ id: m.a.id, role: m.a.role, name: m.a.name })),
    });
    for (const m of current) this.sendTo(m.ws, { type: 'peer-joined', peer: { id, role, name } });
  }

  leave(ws) {
    const a = ws.deserializeAttachment();
    if (!a || !a.joined) return;
    ws.serializeAttachment({ ...a, joined: false });
    for (const m of this.members()) if (m.ws !== ws) this.sendTo(m.ws, { type: 'peer-left', id: a.id });
  }

  async webSocketClose(ws) {
    this.leave(ws);
    try { ws.close(1000, 'bye'); } catch (e) { /* ignore */ }
  }

  async webSocketError(ws) {
    this.leave(ws);
  }
}
