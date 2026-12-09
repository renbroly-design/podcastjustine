// Publication directe sur YouTube (API YouTube Data v3, gratuite).
// Connexion : OAuth 2.0 « application de bureau » avec PKCE et adresse de retour locale
// (127.0.0.1) : la personne se connecte elle-même dans son navigateur ; l'app ne voit jamais
// son mot de passe. L'identifiant client (et son secret, qui n'en est pas vraiment un pour une
// application de bureau) viennent du projet Google Cloud de la personne ; le jeton de
// renouvellement est chiffré par le système (safeStorage).
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/youtube/v3';
const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3';
const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.force-ssl'];
const CHUNK = 8 * 1024 * 1024;

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function create({ store, fetch, openExternal, log = () => {} }) {
  // store : { get(): {clientId, clientSecret, refreshToken, channel}, set(patch) }
  let access = null; // { token, until }

  function status() {
    const s = store.get();
    return { configured: !!(s.clientId && s.clientSecret), connected: !!s.refreshToken, channel: s.channel || '' };
  }

  async function tokenRequest(params) {
    const r = await fetch(TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(explain(j.error, j.error_description || `Google a refusé (${r.status}).`));
    return j;
  }

  // Messages de Google traduits en ce qu'il faut faire (guide pas à pas, étapes 1 à 5).
  function explain(code, fallback) {
    const c = String(code || '');
    if (/access_denied/.test(c)) return "Google a refusé l'accès. Le plus souvent, le compte utilisé n'est pas dans « Utilisateurs test » : étape 3 de l'assistant (Google Auth Platform › Cible › Utilisateurs test › Add users), puis réessayez.";
    if (/invalid_client|unauthorized_client/.test(c)) return "Google ne reconnaît pas l'ID client ou le code secret : recopiez-les (étape 4), sans espace, puis « Enregistrer ».";
    if (/redirect_uri_mismatch/.test(c)) return "Le client Google n'est pas du bon type : créez-en un de type « Application de bureau » (étape 4).";
    if (/invalid_grant/.test(c)) return "L'autorisation n'est plus valable : reconnectez-vous (« Se connecter à YouTube »).";
    if (/accessNotConfigured|SERVICE_DISABLED|has not been used|is disabled/.test(c)) return "« YouTube Data API v3 » n'est pas activée dans ce projet Google Cloud : étape 2 de l'assistant.";
    return fallback || c;
  }

  // Ouvre la page de connexion Google dans le navigateur et attend le retour.
  let pending = null; // connexion en attente (pour pouvoir l'annuler depuis l'app)
  function cancelConnect() { if (pending) pending(new Error('Connexion annulée.')); }
  function connect({ timeoutMs = 15 * 60 * 1000 } = {}) {
    const s = store.get();
    if (!s.clientId || !s.clientSecret) return Promise.reject(new Error("Renseignez d'abord l'identifiant client et le code secret du client (projet Google Cloud)."));
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    return new Promise((resolve, reject) => {
      let done = false;
      const server = http.createServer(async (req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1');
        if (u.pathname !== '/oauth') { res.writeHead(404); res.end(); return; }
        const esc = (x) => String(x).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
        const page = (msg, detail) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><html lang="fr"><meta charset="utf-8"><title>À contre clichés Studio</title><body style="font-family:system-ui;padding:2rem;max-width:40rem"><h1>${esc(msg)}</h1>${detail ? `<p>${esc(detail)}</p>` : ''}<p>Vous pouvez fermer cet onglet et revenir dans l'app À contre clichés Studio.</p></body></html>`); };
        if (u.searchParams.get('state') !== state) { page('Réponse inattendue', 'Recommencez depuis l’app : « Se connecter à YouTube ».'); return; }
        if (u.searchParams.get('error')) { const m = explain(u.searchParams.get('error'), 'Connexion refusée dans le navigateur.'); page('Connexion refusée', m); finish(new Error(m)); return; }
        const granted = String(u.searchParams.get('scope') || '');
        if (granted && !SCOPES.every((sc) => granted.includes(sc))) {
          const m = "Toutes les autorisations n'ont pas été cochées : recommencez et cochez TOUTES les cases proposées par Google (gérer et envoyer des vidéos YouTube).";
          page('Autorisations incomplètes', m); finish(new Error(m)); return;
        }
        const code = u.searchParams.get('code');
        try {
          const j = await tokenRequest({ code, client_id: s.clientId, client_secret: s.clientSecret, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect });
          if (!j.refresh_token) throw new Error("Google n'a pas donné d'autorisation durable : retirez l'accès de l'app dans votre compte Google puis recommencez.");
          access = { token: j.access_token, until: Date.now() + (j.expires_in - 60) * 1000 };
          store.set({ refreshToken: j.refresh_token });
          let channel = '';
          try { channel = await channelName(); } catch (e) { channel = ''; }
          store.set({ channel });
          page('Connecté à YouTube', channel ? `Chaîne : ${channel}.` : '');
          finish(null, { channel });
        } catch (err) { page('La connexion a échoué', err.message); finish(err); }
      });
      let redirect = '';
      const timer = setTimeout(() => finish(new Error('Temps dépassé (15 minutes) : la connexion dans le navigateur n’a pas été terminée. Recommencez l’étape 5 jusqu’à la page « Connecté à YouTube ».')), timeoutMs);
      pending = (err) => finish(err);
      function finish(err, val) {
        if (done) return;
        done = true;
        pending = null;
        clearTimeout(timer);
        setTimeout(() => server.close(), 500);
        if (err) reject(err); else resolve(val);
      }
      server.listen(0, '127.0.0.1', () => {
        redirect = `http://127.0.0.1:${server.address().port}/oauth`;
        const url = `${AUTH}?${new URLSearchParams({ client_id: s.clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', code_challenge: challenge, code_challenge_method: 'S256', state }).toString()}`;
        log('youtube : ouverture de la connexion dans le navigateur');
        openExternal(url);
      });
    });
  }

  function disconnect() { access = null; store.set({ refreshToken: '', channel: '' }); }

  async function token() {
    if (access && Date.now() < access.until) return access.token;
    const s = store.get();
    if (!s.refreshToken) throw new Error("Pas connecté à YouTube : « Se connecter à YouTube » d'abord.");
    try {
      const j = await tokenRequest({ client_id: s.clientId, client_secret: s.clientSecret, refresh_token: s.refreshToken, grant_type: 'refresh_token' });
      access = { token: j.access_token, until: Date.now() + (j.expires_in - 60) * 1000 };
      return access.token;
    } catch (err) {
      if (/invalid_grant|expired|revoked/i.test(err.message)) { store.set({ refreshToken: '' }); throw new Error("L'autorisation YouTube a expiré (en mode « test », Google la limite à 7 jours) : reconnectez-vous."); }
      throw err;
    }
  }

  async function api(url, opts = {}) {
    const r = await fetch(url, { ...opts, headers: { authorization: `Bearer ${await token()}`, ...(opts.headers || {}) } });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      const msg = j.error && (j.error.errors && j.error.errors[0] ? `${j.error.message} (${j.error.errors[0].reason})` : j.error.message);
      const reason = j.error && j.error.errors && j.error.errors[0] ? j.error.errors[0].reason : '';
      const ex = explain(`${reason} ${msg || ''}`, '');
      throw new Error(ex && ex !== `${reason} ${msg || ''}` ? ex : `YouTube : ${msg || r.status}`);
    }
    return r;
  }

  async function channelName() {
    const r = await api(`${API}/channels?part=snippet&mine=true`);
    const j = await r.json();
    return j.items && j.items[0] ? j.items[0].snippet.title : '';
  }

  // Envoi « reprenable » par morceaux de 8 Mo, avec progression.
  async function upload(opts, onProgress = () => {}, signal = {}) {
    const size = fs.statSync(opts.file).size;
    const meta = {
      snippet: { title: String(opts.title || path.basename(opts.file)).slice(0, 100), description: String(opts.description || '').slice(0, 5000), tags: (opts.tags || []).slice(0, 30), categoryId: opts.categoryId || '22', defaultLanguage: opts.language || 'fr', defaultAudioLanguage: opts.language || 'fr' },
      status: { privacyStatus: opts.privacy || 'private', selfDeclaredMadeForKids: !!opts.madeForKids },
    };
    const init = await api(`${UPLOAD}/videos?uploadType=resumable&part=snippet,status`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(size), 'x-upload-content-type': opts.mime || 'video/*' },
      body: JSON.stringify(meta),
    });
    const where = init.headers.get('location');
    if (!where) throw new Error("YouTube n'a pas donné d'adresse d'envoi.");
    const fd = fs.openSync(opts.file, 'r');
    let sent = 0, video = null;
    try {
      while (sent < size) {
        if (signal.canceled) throw new Error('Envoi annulé.');
        const n = Math.min(CHUNK, size - sent);
        const buf = Buffer.alloc(n);
        fs.readSync(fd, buf, 0, n, sent);
        // Pas d'en-tête « content-length » : Chromium (net.fetch d'Electron) le calcule lui-même et
        // refuse la requête s'il est donné (net::ERR_INVALID_ARGUMENT, signalé par Justine le 09/12).
        const r = await fetch(where, { method: 'PUT', headers: { authorization: `Bearer ${await token()}`, 'content-range': `bytes ${sent}-${sent + n - 1}/${size}` }, body: buf });
        if (r.status === 308) {
          const range = r.headers.get('range');
          sent = range ? Number(range.split('-')[1]) + 1 : sent + n;
        } else if (r.ok) {
          video = await r.json();
          sent = size;
        } else {
          const j = await r.json().catch(() => ({}));
          throw new Error(`YouTube : ${(j.error && j.error.message) || r.status}`);
        }
        onProgress(sent / size);
      }
    } finally { fs.closeSync(fd); }
    if (!video || !video.id) throw new Error("YouTube n'a pas confirmé l'envoi.");
    log(`youtube : vidéo envoyée (${video.id})`);
    const out = { id: video.id, url: `https://youtu.be/${video.id}`, warnings: [] };
    if (opts.captions) {
      try { await captions(video.id, opts.captions, opts.language || 'fr'); } catch (err) { out.warnings.push(`Sous-titres non envoyés : ${err.message}`); }
    }
    if (opts.thumbnail) {
      try { await thumbnail(video.id, opts.thumbnail); } catch (err) { out.warnings.push(`Miniature non envoyée : ${err.message} (une chaîne doit être validée par téléphone pour les miniatures personnalisées).`); }
    }
    return out;
  }

  async function captions(videoId, srtText, language) {
    const boundary = 'acc' + crypto.randomBytes(8).toString('hex');
    const meta = JSON.stringify({ snippet: { videoId, language, name: 'Français', isDraft: false } });
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: application/octet-stream\r\n\r\n`),
      Buffer.from(srtText, 'utf8'),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    await api(`${UPLOAD}/captions?uploadType=multipart&part=snippet`, { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body });
  }

  async function thumbnail(videoId, file) {
    const ext = path.extname(file).toLowerCase();
    const type = ext === '.png' ? 'image/png' : 'image/jpeg';
    await api(`${UPLOAD}/thumbnails/set?videoId=${encodeURIComponent(videoId)}`, { method: 'POST', headers: { 'content-type': type }, body: fs.readFileSync(file) });
  }

  return { status, connect, cancelConnect, disconnect, upload, channelName, explain, _token: token };
}

module.exports = { create, SCOPES };
