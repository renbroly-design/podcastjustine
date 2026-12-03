// Service de mise en relation du podcast « À contre clichés » (Cloudflare Worker).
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

// ---------- Relais de secours (TURN), tous facultatifs et cumulables ----------
// Les participants commencent toujours en connexion directe (STUN) ; le relais
// n'est ajouté que si la connexion directe échoue (voir shared/mesh.js).

async function cloudflareTurn(env) {
  const r = await fetch(
    'https://rtc.live.cloudflare.com/v1/turn/keys/' + env.TURN_KEY_ID + '/credentials/generate-ice-servers',
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.TURN_KEY_API_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 86400 }),
    },
  );
  if (!r.ok) throw new Error('Cloudflare TURN ' + r.status);
  const data = await r.json();
  return Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
}

function staticTurn(env) {
  const urls = String(env.TURN_STATIC_URLS || '').split(',').map((u) => u.trim()).filter(Boolean);
  if (!urls.length || !env.TURN_STATIC_USERNAME || !env.TURN_STATIC_PASSWORD) return [];
  return [{ urls, username: env.TURN_STATIC_USERNAME, credential: env.TURN_STATIC_PASSWORD }];
}

async function iceServers(env) {
  const stun = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  const sources = [];
  if (env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN) sources.push(cloudflareTurn(env));
  const results = await Promise.allSettled(sources);
  let turn = staticTurn(env);
  for (const res of results) if (res.status === 'fulfilled') turn = turn.concat(res.value || []);
  // Le port 53 est souvent bloqué par les navigateurs, et seuls les serveurs TURN nous intéressent ici.
  turn = turn
    .filter(Boolean)
    .map((s) => ({ ...s, urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => /^turns?:/.test(u) && !/:53(\?|$)/.test(u)) }))
    .filter((s) => s.urls.length);
  const failed = results.some((r) => r.status === 'rejected');
  return json({ iceServers: [...stun, ...turn], ...(failed ? { warning: 'turn-partial' } : {}) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const parts = url.pathname.split('/').filter(Boolean);

    if (parts.length === 0) return text('Service du podcast À contre clichés.');
    if (parts[0] === 'health') return json({ ok: true, version: WORKER_VERSION });
    if (parts[0] === 'ice') return iceServers(env);
    // Filtre anti-bruit pour l'écoute (AudioWorklet) : petit module, le moteur RNNoise est chargé depuis jsDelivr.
    if (parts[0] === 'w' && parts.length === 2 && WORKLETS[parts[1]]) {
      return new Response(WORKLETS[parts[1]], {
        headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600', ...CORS },
      });
    }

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
        const paused = active && !!msg.paused;
        await this.ctx.storage.put('recording', active);
        await this.ctx.storage.put('paused', paused);
        for (const m of this.members()) if (m.ws !== ws) this.sendTo(m.ws, { type: 'recording', active, paused });
        break;
      }
      case 'kick': {
        // L'animatrice retire un invité ; « ban » : il ne pourra plus revenir avec ce lien
        // depuis ce navigateur.
        if (!me.joined || me.role !== 'host' || typeof msg.to !== 'string') return;
        const target = this.members().find((m) => m.a.id === msg.to && m.a.role === 'guest');
        if (!target) return;
        if (msg.ban && target.a.client) {
          const banned = ((await this.ctx.storage.get('banned')) || []).filter((c) => c !== target.a.client).concat(target.a.client).slice(-200);
          await this.ctx.storage.put('banned', banned);
        }
        this.sendTo(target.ws, { type: 'kicked', ban: !!msg.ban });
        this.leave(target.ws);
        try { target.ws.close(4006, 'kicked'); } catch (e) { /* ignore */ }
        break;
      }
      case 'lock': {
        // Canal verrouillé : seuls les invités déjà présents (même navigateur) peuvent se reconnecter.
        if (!me.joined || me.role !== 'host') return;
        const locked = !!msg.locked;
        await this.ctx.storage.put('locked', locked);
        await this.ctx.storage.put('allowed', locked ? this.members().filter((m) => m.a.role === 'guest' && m.a.client).map((m) => m.a.client) : []);
        for (const m of this.members()) this.sendTo(m.ws, { type: 'lock', locked });
        break;
      }
      case 'close-room': {
        if (!me.joined || me.role !== 'host') return;
        await this.ctx.storage.put('active', false);
        await this.ctx.storage.put('recording', false);
        await this.ctx.storage.delete('chat');
        await this.ctx.storage.delete('locked');
        await this.ctx.storage.delete('allowed');
        await this.ctx.storage.delete('banned');
        for (const m of this.members()) {
          if (m.ws === ws) continue;
          this.sendTo(m.ws, { type: 'room-closed' });
          try { m.ws.close(4005, 'room-closed'); } catch (e) { /* ignore */ }
        }
        break;
      }
      case 'mic': {
        if (!me.joined) return;
        const muted = !!msg.muted;
        ws.serializeAttachment({ ...me, muted });
        for (const m of this.members()) if (m.ws !== ws) this.sendTo(m.ws, { type: 'mic', id: me.id, muted });
        break;
      }
      case 'chat': {
        // Petit fil de discussion du canal (50 derniers messages conservés pour les arrivants).
        if (!me.joined || typeof msg.text !== 'string') return;
        const text = msg.text.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, 5000);
        if (!text) return;
        const entry = { from: me.name, role: me.role, id: me.id, text, at: Date.now() };
        const history = ((await this.ctx.storage.get('chat')) || []).concat(entry).slice(-50);
        await this.ctx.storage.put('chat', history);
        for (const m of this.members()) this.sendTo(m.ws, { type: 'chat', message: entry });
        break;
      }
      case 'host-mic': {
        // Seule l'animatrice peut couper le micro d'un invité (ou lui demander de le réactiver).
        if (!me.joined || me.role !== 'host' || typeof msg.to !== 'string') return;
        const target = this.members().find((m) => m.a.id === msg.to);
        if (target) this.sendTo(target.ws, { type: 'host-mic', muted: !!msg.muted });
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
    const client = typeof msg.client === 'string' ? msg.client.slice(0, 64) : '';
    if (role === 'guest') {
      if (client && ((await this.ctx.storage.get('banned')) || []).includes(client)) {
        this.sendTo(ws, { type: 'error', code: 'banned' });
        ws.close(4007, 'banned');
        return;
      }
      if ((await this.ctx.storage.get('locked')) && !(client && ((await this.ctx.storage.get('allowed')) || []).includes(client))) {
        this.sendTo(ws, { type: 'error', code: 'locked' });
        ws.close(4008, 'locked');
        return;
      }
    }

    const current = this.members();
    if (current.length >= MAX_PARTICIPANTS) {
      this.sendTo(ws, { type: 'error', code: 'full' });
      ws.close(4003, 'full');
      return;
    }

    const name = cleanName(msg.name) || (role === 'host' ? 'Animatrice' : 'Invité');
    const id = crypto.randomUUID();
    const muted = !!msg.muted;
    ws.serializeAttachment({ joined: true, id, role, name, muted, client });
    const recording = !!(await this.ctx.storage.get('recording'));
    const paused = recording && !!(await this.ctx.storage.get('paused'));
    this.sendTo(ws, {
      type: 'welcome',
      id,
      recording,
      paused,
      locked: !!(await this.ctx.storage.get('locked')),
      chat: (await this.ctx.storage.get('chat')) || [],
      peers: current.map((m) => ({ id: m.a.id, role: m.a.role, name: m.a.name, muted: !!m.a.muted })),
    });
    for (const m of current) this.sendTo(m.ws, { type: 'peer-joined', peer: { id, role, name, muted } });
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
