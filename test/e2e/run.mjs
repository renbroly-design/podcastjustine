// Test de bout en bout : service local (wrangler) + app de l'animatrice (dans Chrome, avec un faux
// « studio ») + deux invités. Vérifie la connexion, l'enregistrement de chaque piste, les vidéos,
// et l'accessibilité des pages (axe-core).
// Usage : CHROME=/chemin/vers/chrome npm run test:e2e
import { spawn } from 'node:child_process';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const WORKER = 'http://localhost:8787';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'OK  ' : 'ÉCHEC'} ${label}`);
  if (!ok) failures++;
};

// ---- Service local ----
const wr = spawn('npx', ['wrangler', 'dev', '--config', 'worker/wrangler.toml', '--port', '8787'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let wrLog = '';
wr.stdout.on('data', (d) => { wrLog += d; });
wr.stderr.on('data', (d) => { wrLog += d; });
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(WORKER + '/health')).ok) break; } catch (e) { /* attente */ }
  await sleep(1000);
}

// ---- Serveur des fichiers de l'app (sans la politique CSP, pour joindre le service local en http) ----
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer(async (req, res) => {
  try {
    const p = join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    let body = await readFile(p);
    if (p.endsWith('index.html')) body = Buffer.from(body.toString().replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''));
    res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' });
    res.end(body);
  } catch (e) {
    res.writeHead(404); res.end();
  }
}).listen(8090);

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-media-suspend'],
});

async function axe(page, label) {
  await page.addScriptTag({ path: join(root, 'node_modules/axe-core/axe.min.js') });
  const res = await page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] });
    return r.violations.map((v) => `${v.id} (${v.nodes.length}) : ${v.help} → ${v.nodes.map((n) => n.target).join(', ')}`);
  });
  check(res.length === 0, `Accessibilité ${label}${res.length ? ' → ' + res.join(' | ') : ''}`);
}

const press = (page, sel) => page.$eval(sel, (el) => el.click());
const waitText = (page, sel, re, timeout = 20000) => page.waitForFunction(
  (s, src) => { const el = document.querySelector(s); return el && new RegExp(src).test(el.textContent || el.value); },
  { timeout, polling: 300 }, sel, re.source,
);

try {
  // ---- App de l'animatrice ----
  const host = await browser.newPage();
  host.on('console', (m) => { if (m.type() === 'error') console.log('[hôte]', m.text()); });
  host.on('pageerror', (e) => console.log('[hôte] erreur :', e.message));
  host.on('response', (r) => { if (r.status() >= 400) console.log('[hôte] ' + r.status() + ' ' + r.url()); });
  await host.evaluateOnNewDocument(() => {
    const st = { audio: {}, files: {}, opened: [], stopped: null, nextFile: 1 };
    window.__rec = st;
    window.studio = {
      platform: 'linux',
      getConfig: async () => ({ configured: true, workerUrl: 'http://localhost:8787', hostName: 'Justine', recordingsDir: '/tmp/test', volume: 80, micId: '', outputId: '', hasTokens: true }),
      setConfig: async (v) => ({ configured: true, workerUrl: 'http://localhost:8787', hostName: 'Justine', recordingsDir: '/tmp/test', volume: 80, ...v }),
      credentials: async () => ({ workerUrl: 'http://localhost:8787', hostKey: 'cle-de-test-locale', roomId: 'salon-de-test-' + Math.random().toString(36).slice(2, 10), hostName: 'Justine' }),
      newRoom: async () => 'salon-de-test-' + Math.random().toString(36).slice(2, 10),
      deploy: async () => ({ ok: true }),
      checkService: async () => ({ ok: true }),
      copy: async (t) => { st.copied = t; },
      chooseDir: async () => null,
      openPath: async () => '',
      rec: {
        start: async () => ({ dir: '/tmp/test/seance' }),
        openAudio: async (key, name) => { st.opened.push(key); st.audio[key] = st.audio[key] || { name, samples: 0, end: 0, energy: 0 }; return { key, name }; },
        audio: (key, offset, data) => {
          const a = st.audio[key]; if (!a) return;
          a.samples += data.length; a.end = Math.max(a.end, offset + data.length);
          for (let i = 0; i < data.length; i += 16) a.energy += Math.abs(data[i]);
        },
        openFile: async (suffix, ext, name) => { const id = st.nextFile++; st.files[id] = { suffix, ext, name, bytes: 0, closed: false }; return id; },
        file: (id, buf) => { st.files[id].bytes += buf.byteLength; },
        closeFile: async (id) => { st.files[id].closed = true; },
        stop: async (total) => { st.stopped = total; return { dir: '/tmp/test/seance', raw: Object.keys(st.audio) }; },
        denoise: async () => ({ ok: true, files: [] }),
      },
      quit: async () => {},
      onMenu: (cb) => { window.__menu = cb; },
      onDeployStep: () => {},
      onDenoiseProgress: () => {},
      onUpdateStatus: () => {},
      checkUpdates: async () => {},
      setTheme: async (v) => ({ theme: v, name: v }),
      version: async () => '0.0.0-test',
      log: () => {},
      post: {
        sessions: async () => [], recent: async () => [], tab: () => {}, undoLabels: () => {}, log: () => {},
        onProgress: () => {}, close: async () => {}, save: async () => ({ ok: true }),
      },
    };
  });
  await host.goto('http://localhost:8090/app/renderer/index.html');
  await waitText(host, '#service-state', /Service connecté/);
  check(true, "L'app se connecte au service");
  const link = await host.$eval('#invite-link', (el) => el.value);
  check(/\/r\/salon-de-test-/.test(link), "Lien d'invitation affiché : " + link);

  // ---- Premier invité ----
  const marc = await browser.newPage();
  marc.on('pageerror', (e) => console.log('[Marc] erreur :', e.message));
  await marc.goto(link);
  await axe(marc, 'page invité (formulaire)');
  await press(marc, '#join-btn');
  await waitText(marc, '#name-error', /prénom/);
  check(await marc.$eval('#name', (el) => el.getAttribute('aria-invalid') === 'true' && document.activeElement === el), 'Prénom manquant : erreur annoncée et focus sur le champ');
  await marc.type('#name', 'Marc');
  await press(marc, '#join-btn');
  await waitText(marc, '#state', /Connexion active/);
  check(true, 'Invité 1 : « Connexion active » affiché');
  await waitText(host, '#people', /Marc : connecté\(e\), micro activé/);
  check(true, "L'app voit Marc connecté");
  await host.waitForFunction(() => [...document.querySelectorAll('#videos figure:not(#host-figure) video')].some((v) => v.videoWidth > 0), { timeout: 40000, polling: 300 });
  check(true, 'La vidéo de Marc arrive dans l\'app');
  check(await host.$eval('#host-figure video', (v) => v.videoWidth > 0), "La caméra de l'animatrice est affichée");
  await marc.waitForFunction(() => { const v = document.querySelector('#mosaic'); return v && v.videoWidth > 0 && !document.querySelector('#mosaic-wrap').hidden; }, { timeout: 30000, polling: 300 });
  check(await marc.$eval('#mosaic', (v) => v.videoWidth <= 640), "L'invité reçoit la mosaïque de tous les participants (" + await marc.$eval('#mosaic', (v) => v.videoWidth + '×' + v.videoHeight) + ')');
  check(await host.$eval('#diag-btn', (el) => el.textContent.includes('diagnostic')) && await marc.$eval('#diag-btn', (el) => !!el), 'Bouton « Copier le diagnostic » présent (app et invité)');
  await press(host, '#diag-btn');
  await host.waitForFunction(() => window.__rec.copied, { timeout: 5000, polling: 200 });
  const diag = await host.evaluate(() => window.__rec.copied);
  console.log('  ' + diag.split('\n').slice(0, 3).join('\n  '));
  check(/Marc : connexion connected/.test(diag) && /Marc \(guest\) : médias \[audio sendrecv/.test(diag) && /reçu son [1-9]/.test(diag) && /chemin host\/udp -> host\/udp|chemin \w+\/\w+ -> /.test(diag), 'Diagnostic : état et chemin de connexion indiqués');
  await axe(marc, 'page invité (en ligne)');
  await axe(host, "app de l'animatrice");

  // ---- Enregistrement ----
  await press(host, '#rec-btn');
  const recStartWall = Date.now();
  await waitText(host, '#rec-btn', /Arrêter/);
  await waitText(marc, '#recording-state', /Enregistrement en cours/);
  check(await marc.$eval('#recording-state', (el) => !el.hidden), "L'invité est prévenu que l'enregistrement a commencé");
  await sleep(3000);

  // ---- Deuxième invité pendant l'enregistrement ----
  const lea = await browser.newPage();
  await lea.goto(link);
  await lea.$eval('#name', (el) => { el.value = ''; });
  await lea.type('#name', 'Léa');
  await press(lea, '#join-btn');
  await waitText(lea, '#state', /Connexion active/);
  await waitText(host, '#people', /Léa : connecté/);
  check(await lea.$eval('#recording-state', (el) => !el.hidden), 'Léa arrive pendant l\'enregistrement et en est informée');
  await lea.waitForFunction(() => document.querySelectorAll('#audio-sink audio').length === 2, { timeout: 15000, polling: 300 });
  check(true, 'Léa entend l\'animatrice et Marc (2 sources audio)');
  await sleep(4000);

  // ---- Pause puis reprise ----
  await press(host, '#pause-btn');
  await waitText(marc, '#recording-state', /en pause/);
  check(await host.$eval('#pause-btn', (el) => /Reprendre/.test(el.textContent) && el.getAttribute('aria-pressed') === 'true'), "Pause : bouton « Reprendre » et invités prévenus");
  const pausedAt = await host.$eval('#timer', (el) => el.textContent);
  await sleep(3000);
  check(await host.$eval('#timer', (el) => el.textContent) === pausedAt, 'Pause : la durée ne progresse plus (' + pausedAt + ')');
  await press(host, '#pause-btn');
  await waitText(marc, '#recording-state', /en cours/);
  check(true, 'Reprise : les invités sont prévenus');
  await sleep(1500);

  // Marc coupe son micro avec le raccourci clavier
  await marc.bringToFront();
  await marc.keyboard.down('Alt'); await marc.keyboard.down('Shift'); await marc.keyboard.press('KeyM');
  await marc.keyboard.up('Shift'); await marc.keyboard.up('Alt');
  check(await marc.$eval('#mute-btn', (el) => el.getAttribute('aria-pressed') === 'true' && /Réactiver/.test(el.textContent)), 'Raccourci Alt+Maj+M : micro coupé, bouton mis à jour');
  await waitText(host, '#people', /Marc : connecté\(e\), micro coupé/);
  check(true, "L'app indique que Marc a coupé son micro");
  // L'animatrice demande à Marc de réactiver son micro, puis le lui coupe.
  await host.evaluate(() => [...document.querySelectorAll('#people button')].find((b) => /réactiver son micro/.test(b.textContent)).click());
  await waitText(marc, '#alerter', /vous invite à réactiver/);
  check(true, "Marc reçoit la demande de réactiver son micro");
  await press(marc, '#mute-btn');
  await waitText(host, '#people', /Marc : connecté\(e\), micro activé/);
  await host.evaluate(() => [...document.querySelectorAll('#people button')].find((b) => /Couper le micro de Marc/.test(b.textContent)).click());
  await marc.waitForFunction(() => document.querySelector('#mute-btn').getAttribute('aria-pressed') === 'true', { timeout: 10000, polling: 200 });
  await waitText(host, '#people', /Marc : connecté\(e\), micro coupé/);
  check(true, "L'animatrice coupe le micro de Marc à distance");
  // ---- Messages ----
  await marc.$eval('#chat-input', (el) => { el.value = "Bonjour, je n'entends rien"; });
  await press(marc, '#chat-send');
  await waitText(host, '#chat-list', /Marc, \d\d h \d\d :\s*Bonjour, je n'entends rien/);
  check(await host.$eval('#announcer', (el) => /Message de Marc/.test(el.textContent)), "Message de l'invité reçu et annoncé dans l'app");
  await press(host, '#chat-diag');
  await waitText(marc, '#chat-list', /Diagnostic de connexion :[\s\S]*Rôle : host/);
  check(true, "Diagnostic de l'animatrice envoyé dans les messages");
  const late = await browser.newPage();
  late.on('dialog', (d) => d.accept());
  await late.goto(link);
  await late.$eval('#name', (el) => { el.value = ''; });
  await late.type('#name', 'Zoé');
  await press(late, '#join-btn');
  await waitText(late, '#chat-list', /Bonjour, je n'entends rien/);
  check(true, 'Un invité arrivé après voit les messages précédents');
  await press(late, '#leave-btn');

  await press(host, '#rec-btn');
  const recWall = (Date.now() - recStartWall) / 1000;
  await waitText(host, '#rec-status', /Enregistrement terminé/, 30000);
  const st = await host.evaluate(() => window.__rec);
  const sr = 48000;
  console.log('  Pistes :', JSON.stringify(st.audio));
  console.log('  Fichiers :', JSON.stringify(st.files));
  console.log('  Durée totale (échantillons) :', st.stopped);
  const recSec = st.stopped / sr;
  check(recSec > recWall - 4.5 && recSec < recWall - 2.2, `Durée enregistrée ${recSec.toFixed(1)} s pour ${recWall.toFixed(1)} s écoulées : la pause de 3 s est retirée`);
  for (const [k, a] of Object.entries(st.audio)) check(a.end <= st.stopped + sr * 0.5, `Piste ${k} sans le passage en pause (fin ${(a.end / sr).toFixed(1)} s)`);
  check(await host.evaluate(() => window.__denoise) === 'ready', "Filtre anti-bruit d'écoute actif dans l'app");
  const dn = await host.evaluate(async () => {
    // 1) Le moteur se charge bien dans l'AudioWorklet (contexte en temps réel).
    const ac = new AudioContext({ sampleRate: 48000 });
    await ac.audioWorklet.addModule('../../shared/worklets/shim.js');
    await ac.audioWorklet.addModule('../../shared/worklets/denoise.js');
    const probe = new AudioWorkletNode(ac, 'denoise', { outputChannelCount: [1] });
    const status = await new Promise((res) => { probe.port.onmessage = (e) => res(String(e.data)); setTimeout(() => res('délai dépassé'), 15000); });
    await ac.close();
    // 2) Mesure hors temps réel, une fois le moteur chargé (il est partagé dans le contexte).
    const sr = 48000; const secs = 4;
    const run = async (filter) => {
      const oc = new OfflineAudioContext(1, sr * secs, sr);
      await oc.audioWorklet.addModule('../../shared/worklets/shim.js');
      await oc.audioWorklet.addModule('../../shared/worklets/denoise.js');
      const buf = oc.createBuffer(1, sr * secs, sr);
      const d = buf.getChannelData(0);
      let seed = 3;
      for (let i = 0; i < d.length; i++) { seed = (seed * 16807) % 2147483647; d[i] = (seed / 2147483647 - 0.5) * 0.2; }
      const src = oc.createBufferSource(); src.buffer = buf;
      if (filter) {
        const n = new AudioWorkletNode(oc, 'denoise', { outputChannelCount: [1] });
        await new Promise((res) => { n.port.onmessage = res; setTimeout(res, 15000); });
        src.connect(n); n.connect(oc.destination);
      } else src.connect(oc.destination);
      src.start();
      const out = (await oc.startRendering()).getChannelData(0);
      let e = 0; for (let i = sr * 2; i < out.length; i++) e += out[i] * out[i];
      return e;
    };
    return { status, raw: await run(false), filtered: await run(true) };
  });
  console.log('  Moteur RNNoise dans l\'AudioWorklet :', dn.status);
  check(dn.filtered < dn.raw * 0.2, `Filtre d'écoute : souffle atténué (${dn.raw.toFixed(1)} → ${dn.filtered.toFixed(2)})`);
  for (const key of ['animatrice', 'invite:marc', 'invite:léa']) {
    const a = st.audio[key];
    check(a && a.samples > sr * 2 && a.energy > 1, `Piste ${key} enregistrée avec du son (${a ? (a.samples / sr).toFixed(1) : 0} s)`);
  }
  check(st.audio['invite:léa'].end - st.audio['invite:léa'].samples > sr * 2, 'Piste de Léa décalée de son heure d\'arrivée (alignement)');
  const vids = Object.values(st.files);
  check(vids.some((f) => f.suffix === 'video' && f.name === 'Marc' && f.bytes > 10000 && f.closed), 'Vidéo de Marc enregistrée');
  check(vids.some((f) => f.suffix === 'video' && f.name === 'Léa' && f.bytes > 10000 && f.closed), 'Vidéo de Léa enregistrée');
  check(vids.some((f) => f.suffix === 'mosaique' && f.bytes > 10000 && f.closed), 'Mosaïque enregistrée');
  check(vids.some((f) => f.suffix === 'orateur' && f.bytes > 10000 && f.closed), "Plan de l'orateur enregistré");
  check(vids.some((f) => f.suffix === 'video' && f.name === 'Justine' && f.bytes > 10000 && f.closed), "Vidéo de l'animatrice enregistrée (caméra)");
  console.log('  Filtre côté invité :', await marc.evaluate(() => window.__denoise));
  console.log('  Format vidéo :', vids[0] && vids[0].ext);

  // ---- Relais de secours : la bascule fonctionne dans le navigateur ----
  const relay = await lea.evaluate(async () => {
    const m = new PodcastMesh({ baseUrl: location.origin, roomId: 'x'.repeat(20), role: 'guest', name: 'T', localStream: new MediaStream() });
    m.iceServers = [{ urls: ['stun:stun.l.google.com:19302'] }, { urls: ['turn:turn.exemple.fr:3478?transport=udp'], username: 'u', credential: 'p' }];
    m.directServers = [m.iceServers[0]];
    m.hasRelay = true;
    m.send = () => {};
    m.addPeer({ id: 'p1', role: 'host', name: 'H' }, true);
    const e = m.peers.get('p1');
    const before = JSON.stringify(e.pc.getConfiguration().iceServers);
    m.escalate(e, true);
    const after = JSON.stringify(e.pc.getConfiguration().iceServers);
    const diag = await m.diagnostics();
    m.stop();
    return { before, after, diag };
  });
  check(!/turn:/.test(relay.before) && /turn:/.test(relay.after) && /relais tenté : oui/.test(relay.diag), 'Relais de secours : absent au départ, ajouté lors de la bascule');

  // ---- Départ d'un invité ----
  await press(lea, '#leave-btn');
  await waitText(lea, '#end-title', /quitté/);
  await waitText(host, '#people', /^(?![\s\S]*Léa)/);
  check(true, "Léa quitte : l'app la retire de la liste");

  // ---- Verrouiller le canal, retirer un invité ----
  const ctxB = await (browser.createBrowserContext ? browser.createBrowserContext() : browser.createIncognitoBrowserContext());
  const joinAs = async (page, name) => { await page.goto(link); await page.$eval('#name', (el) => { el.value = ''; }); await page.type('#name', name); await press(page, '#join-btn'); };
  await press(host, '#lock-btn');
  await waitText(host, '#lock-status', /Canal verrouillé/);
  check(await host.$eval('#lock-btn', (b) => b.getAttribute('aria-pressed') === 'true' && /Déverrouiller/.test(b.textContent)), 'Canal verrouillé : bouton et état mis à jour');
  const intrus = await ctxB.newPage();
  await joinAs(intrus, 'Intrus');
  await waitText(intrus, '#end-msg', /verrouillé/);
  check(true, "Canal verrouillé : un nouveau venu ne peut pas entrer");
  const marc2 = await browser.newPage();
  marc2.on('dialog', (d) => d.accept());
  await joinAs(marc2, 'Marcus');
  await waitText(marc2, '#state', /Connexion active/);
  check(true, "Canal verrouillé : un invité déjà présent (même navigateur) peut se reconnecter");
  await waitText(host, '#people', /Marcus/);
  await host.evaluate(() => [...document.querySelectorAll('#people button')].find((b) => /Retirer Marcus/.test(b.textContent)).click());
  await host.waitForFunction(() => document.querySelector('#kick-dialog').open);
  await axe(host, 'fenêtre « Retirer un invité »');
  await host.$eval('#kick-dialog button[value="ban"]', (b) => b.click());
  await waitText(marc2, '#end-msg', /ne fonctionnera plus/);
  await waitText(host, '#people', /^(?![\s\S]*Marcus)/);
  check(true, "Invité retiré et empêché de revenir ; l'app le retire de la liste");
  await press(host, '#lock-btn');
  await waitText(host, '#lock-status', /Canal ouvert/);
  await joinAs(intrus, 'Invitée');
  await waitText(intrus, '#state', /Connexion active/);
  check(true, 'Canal déverrouillé : le lien fonctionne de nouveau');
  await waitText(host, '#people', /Invitée/);
  await host.evaluate(() => [...document.querySelectorAll('#people button')].find((b) => /Retirer Invitée/.test(b.textContent)).click());
  await host.waitForFunction(() => document.querySelector('#kick-dialog').open);
  await host.$eval('#kick-dialog button[value="kick"]', (b) => b.click());
  await waitText(intrus, '#end-msg', /retiré\(e\) du canal\. Vous pouvez/);
  check(true, 'Invité retiré (sans blocage)');
  const marc3 = await browser.newPage();
  await joinAs(marc3, 'Marcus');
  await waitText(marc3, '#end-msg', /ne fonctionne plus pour vous/);
  check(true, "L'invité bloqué ne peut pas revenir avec le lien");
  await marc3.close(); await marc2.close(); await ctxB.close();

  // ---- Nouveau lien : l'ancien ne fonctionne plus ----
  host.on('dialog', (d) => d.accept());
  await press(host, '#new-link');
  await waitText(marc, '#end-msg', /fermé ce canal/);
  check(true, 'Nouveau lien : Marc est prévenu que le canal est fermé');
  const old = await browser.newPage();
  await old.goto(link);
  await old.$eval('#name', (el) => { el.value = ''; });
  await old.type('#name', 'Tom');
  await press(old, '#join-btn');
  await waitText(old, '#end-msg', /plus valide/);
  check(true, "L'ancien lien affiche « Ce lien n'est plus valide »");
} catch (e) {
  failures++;
  console.log('ÉCHEC', e.message);
  try {
    const pages = await browser.pages();
    for (const pg of pages) console.log('  [état]', pg.url(), await pg.evaluate(() => JSON.stringify({
      videos: [...document.querySelectorAll('video')].map((v) => [v.id, v.videoWidth, v.readyState, v.paused, v.srcObject && v.srcObject.getTracks().map((t) => t.kind + ':' + t.readyState + ':' + t.muted)]),
      people: (document.querySelector('#people') || {}).textContent,
      state: (document.querySelector('#state') || document.querySelector('#service-state') || {}).textContent,
    })));
  } catch (e2) { console.log('  (état indisponible)', e2.message); }
} finally {
  await browser.close();
  server.close();
  wr.kill();
}
console.log(failures ? `\n${failures} échec(s).` : '\nTous les tests de bout en bout sont passés.');
process.exit(failures ? 1 : 0);
