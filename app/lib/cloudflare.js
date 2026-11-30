// Installation automatique du service de mise en relation sur le compte Cloudflare de Justine.
'use strict';
const crypto = require('node:crypto');

const API = 'https://api.cloudflare.com/client/v4';
const SCRIPT_NAME = 'podcast-acontrecliche';

class CloudflareError extends Error {}

async function cf(path, token, { method = 'GET', body, headers = {} } = {}) {
  let r;
  try {
    r = await fetch(API + path, { method, body, headers: { Authorization: `Bearer ${token}`, ...headers } });
  } catch (e) {
    throw new CloudflareError("Impossible de joindre Cloudflare. Vérifiez la connexion Internet.");
  }
  let data = null;
  try { data = await r.json(); } catch (e) { /* réponse vide */ }
  if (!r.ok || !data || data.success === false) {
    const errors = (data && data.errors) || [];
    const err = new CloudflareError(errors.map((e) => `${e.message} (code ${e.code})`).join(' ; ') || `Erreur HTTP ${r.status}`);
    err.status = r.status;
    err.codes = errors.map((e) => e.code);
    throw err;
  }
  return data.result;
}

function explain(err, step) {
  if (err.status === 401 || err.status === 403 || (err.codes || []).includes(10000)) {
    return `${step} : Cloudflare refuse l'accès. Vérifiez l'identifiant du compte (information 1) et le jeton d'installation (information 2), créé avec le modèle « Edit Cloudflare Workers ».`;
  }
  return `${step} : ${err.message}`;
}

async function getOrCreateSubdomain(accountId, token) {
  try {
    const res = await cf(`/accounts/${accountId}/workers/subdomain`, token);
    if (res && res.subdomain) return res.subdomain;
  } catch (e) {
    if (e.status === 401 || e.status === 403) throw e;
  }
  const wanted = 'acontrecliches-' + crypto.randomBytes(3).toString('hex');
  const res = await cf(`/accounts/${accountId}/workers/subdomain`, token, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subdomain: wanted }),
  });
  return res.subdomain || wanted;
}

async function uploadScript({ accountId, apiToken, turnKeyId, turnApiToken, turnUrl, staticTurn, hostKey, code, withMigration }) {
  const metadata = {
    main_module: 'worker.js',
    compatibility_date: '2025-09-01',
    bindings: [
      { type: 'durable_object_namespace', name: 'ROOMS', class_name: 'Room' },
      { type: 'secret_text', name: 'HOST_KEY', text: hostKey },
    ],
  };
  if (turnKeyId && turnApiToken) {
    metadata.bindings.push(
      { type: 'secret_text', name: 'TURN_KEY_ID', text: turnKeyId },
      { type: 'secret_text', name: 'TURN_KEY_API_TOKEN', text: turnApiToken },
    );
  }
  if (turnUrl) metadata.bindings.push({ type: 'secret_text', name: 'TURN_CREDENTIALS_URL', text: turnUrl });
  if (staticTurn) {
    metadata.bindings.push(
      { type: 'secret_text', name: 'TURN_STATIC_URLS', text: staticTurn.urls.join(',') },
      { type: 'secret_text', name: 'TURN_STATIC_USERNAME', text: staticTurn.username },
      { type: 'secret_text', name: 'TURN_STATIC_PASSWORD', text: staticTurn.password },
    );
  }
  if (withMigration) metadata.migrations = { new_tag: 'v1', new_sqlite_classes: ['Room'] };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('worker.js', new Blob([code], { type: 'application/javascript+module' }), 'worker.js');
  return cf(`/accounts/${accountId}/workers/scripts/${SCRIPT_NAME}`, apiToken, { method: 'PUT', body: form });
}

async function waitForHealth(url, version, timeoutMs = 90000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(url + '/health', { cache: 'no-store' });
      if (r.ok) {
        const data = await r.json();
        if (!version || data.version === version) return true;
      }
    } catch (e) { /* pas encore disponible */ }
    await new Promise((res) => setTimeout(res, 3000));
  }
  return false;
}

/**
 * Installe (ou met à jour) le service. `onStep` reçoit des messages en français.
 * Renvoie { workerUrl, hostKey, ready }.
 */
function validTurnUrl(u) {
  return /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+\/api\/v1\/turn\/credentials\?apiKey=[^\s]+$/i.test(u);
}

// Serveur TURN à identifiants fixes (ExpressTURN, par exemple « free.expressturn.com:3478 »).
function staticTurnUrls(server) {
  const cleaned = String(server || '').trim().replace(/^turns?:/i, '').replace(/^\/\//, '').replace(/[/?].*$/, '');
  const m = /^([a-z0-9.-]+\.[a-z]{2,})(?::(\d{2,5}))?$/i.exec(cleaned);
  if (!m) return null;
  const host = m[1];
  const port = m[2] || '3478';
  return [`turn:${host}:${port}?transport=udp`, `turn:${host}:${port}?transport=tcp`];
}

async function deploy({ accountId, apiToken, turnKeyId, turnApiToken, turnUrl, staticServer, staticUser, staticPass, hostKey }, bundle, onStep = () => {}) {
  staticServer = String(staticServer || '').trim();
  staticUser = String(staticUser || '').trim();
  staticPass = String(staticPass || '').trim();
  let staticTurn = null;
  if (staticServer || staticUser || staticPass) {
    if (!staticServer || !staticUser || !staticPass) {
      throw new CloudflareError("Pour le relais ExpressTURN, il faut les trois informations : serveur, nom d'utilisateur et mot de passe.");
    }
    const urls = staticTurnUrls(staticServer);
    if (!urls) throw new CloudflareError("Le serveur ExpressTURN doit ressembler à free.expressturn.com:3478 (copiez-le depuis le tableau de bord ExpressTURN).");
    staticTurn = { urls, username: staticUser, password: staticPass };
  }
  turnUrl = String(turnUrl || '').trim();
  if (turnUrl && !validTurnUrl(turnUrl)) {
    throw new CloudflareError("L'adresse du relais Metered doit ressembler à https://votre-app.metered.live/api/v1/turn/credentials?apiKey=… (copiez-la en entier depuis le tableau de bord Metered).");
  }
  accountId = String(accountId || '').trim();
  apiToken = String(apiToken || '').trim();
  turnKeyId = String(turnKeyId || '').trim();
  turnApiToken = String(turnApiToken || '').trim();
  if (!/^[0-9a-f]{32}$/i.test(accountId)) {
    throw new CloudflareError("L'identifiant du compte (information 1) doit comporter 32 lettres et chiffres.");
  }
  if (!apiToken) throw new CloudflareError("Le jeton d'installation (information 2) est nécessaire.");
  // Le relais TURN est facultatif : sans lui, les connexions directes (STUN) suffisent dans la plupart des cas.
  if (!turnKeyId !== !turnApiToken) {
    throw new CloudflareError('Pour le relais de secours, il faut les deux informations 3 et 4, ou aucune des deux.');
  }
  hostKey = hostKey || crypto.randomBytes(32).toString('base64url');

  onStep('Vérification du compte Cloudflare…');
  let subdomain;
  try {
    subdomain = await getOrCreateSubdomain(accountId, apiToken);
  } catch (e) {
    throw new CloudflareError(explain(e, 'Vérification du compte'));
  }

  onStep('Installation du service de mise en relation…');
  const args = { accountId, apiToken, turnKeyId, turnApiToken, turnUrl, staticTurn, hostKey, code: bundle.code };
  try {
    await uploadScript({ ...args, withMigration: true });
  } catch (e) {
    // Service déjà installé auparavant : la migration a déjà eu lieu.
    if (/migration|tag/i.test(e.message)) {
      try {
        await uploadScript({ ...args, withMigration: false });
      } catch (e2) {
        throw new CloudflareError(explain(e2, 'Installation du service'));
      }
    } else {
      throw new CloudflareError(explain(e, 'Installation du service'));
    }
  }

  onStep("Activation de l'adresse publique du service…");
  try {
    await cf(`/accounts/${accountId}/workers/scripts/${SCRIPT_NAME}/subdomain`, apiToken, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, previews_enabled: false }),
    });
  } catch (e) {
    throw new CloudflareError(explain(e, "Activation de l'adresse"));
  }

  const workerUrl = `https://${SCRIPT_NAME}.${subdomain}.workers.dev`;
  onStep('Vérification que le service répond (cela peut prendre une minute)…');
  const ready = await waitForHealth(workerUrl, bundle.version);
  return { workerUrl, hostKey, ready };
}

async function remoteVersion(workerUrl) {
  try {
    const r = await fetch(workerUrl + '/health', { cache: 'no-store' });
    if (!r.ok) return null;
    return (await r.json()).version || null;
  } catch (e) {
    return null;
  }
}

module.exports = { deploy, remoteVersion, validTurnUrl, staticTurnUrls, CloudflareError, SCRIPT_NAME };
