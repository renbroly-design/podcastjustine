// Test de bout en bout avec la vraie app Electron (processus principal compris) :
// un invité rejoint, on enregistre, puis on vérifie les fichiers réellement écrits sur le disque.
// Usage (Linux) : xvfb-run -a node test/e2e/electron.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const REC_SECONDS = Number(process.env.REC_SECONDS || 6); // durée d'enregistrement (test d'endurance : REC_SECONDS=900)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label) => { console.log(`${ok ? 'OK  ' : 'ÉCHEC'} ${label}`); if (!ok) failures++; };

const wr = spawn('npx', ['wrangler', 'dev', '--config', 'worker/wrangler.toml', '--port', '8787'], { cwd: root, stdio: 'ignore' });
for (let i = 0; i < 60; i++) {
  try { if ((await fetch('http://localhost:8787/health')).ok) break; } catch (e) { /* attente */ }
  await sleep(1000);
}

const tmp = fs.mkdtempSync(join(os.tmpdir(), 'acc-electron-'));
const recDir = join(tmp, 'enregistrements');
const userData = join(tmp, 'config', 'A contre cliche Studio');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(join(userData, 'reglages.json'), JSON.stringify({
  workerUrl: 'http://localhost:8787',
  hostKey: { plain: 'cle-de-test-locale' },
  roomId: 'salon-electron-' + Date.now(),
  hostName: 'Justine',
  notesSeen: 'post-production-2026-12-b',
  recordingsDir: recDir,
}));

// APP_BIN : tester l'app empaquetée (ex. dist/linux-unpacked/acontrecliche-studio) plutôt que les sources.
const electronBin = process.env.APP_BIN || join(root, 'node_modules/electron/dist/electron');
const appArgs = process.env.APP_BIN ? [] : ['.'];
let appLog = '';
function launchApp() {
  const proc = spawn(electronBin, [...appArgs, '--no-sandbox', '--remote-debugging-port=9333', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], {
    cwd: root,
    env: { ...process.env, XDG_CONFIG_HOME: join(tmp, 'config') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', (d) => { appLog += d; });
  proc.stderr.on('data', (d) => { appLog += d; });
  return proc;
}
let app = launchApp();

let electron; let guestBrowser;
try {
  for (let i = 0; i < 30; i++) {
    try { electron = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null }); break; } catch (e) { await sleep(1000); }
  }
  check(!!electron, "L'app Electron démarre");
  let page = null;
  for (let i = 0; i < 20 && !page; i++) {
    page = (await electron.pages()).find((p) => p.url().endsWith('index.html'));
    if (!page) await sleep(500);
  }
  page.on('pageerror', (e) => console.log('[app] erreur :', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('[app]', m.text()); });
  const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 30000, polling: 300 }, ...args);
  await wait(() => /Service connecté/.test(document.querySelector('#service-state').textContent));
  check(true, "L'app se connecte au service local");
  const themeBg = async (v) => {
    await page.$eval('#theme-select', (el, val) => { el.value = val; el.dispatchEvent(new Event('change')); }, v);
    await sleep(800);
    return page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  };
  const light = await themeBg('light');
  const dark = await themeBg('dark');
  check(light === 'rgb(246, 244, 241)' && dark === 'rgb(22, 21, 20)', `Thème clair puis sombre appliqués (${light} / ${dark})`);
  await themeBg('system');
  const link = await page.$eval('#invite-link', (el) => el.value);

  guestBrowser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  const marc = await guestBrowser.newPage();
  await marc.goto(link);
  await marc.type('#name', 'Marc');
  await marc.$eval('#join-btn', (el) => el.click());
  await wait(() => /Marc : connecté/.test(document.querySelector('#people').textContent));
  check(true, "Marc est connecté dans l'app");
  await wait(() => { const v = document.querySelector('#videos video'); return v && v.videoWidth > 0; });

  await page.$eval('#rec-btn', (el) => el.click());
  await wait(() => /Arrêter/.test(document.querySelector('#rec-btn').textContent));
  await sleep(REC_SECONDS * 1000);
  await page.$eval('#rec-btn', (el) => el.click());
  await page.waitForFunction(() => /Enregistrement terminé/.test(document.querySelector('#rec-status').textContent), { timeout: 60000 + REC_SECONDS * 2000, polling: 500 });
  check(true, 'Enregistrement arrêté et versions filtrées créées');

  const sessions = fs.readdirSync(recDir);
  check(sessions.length === 1 && /_AContreCliches$/.test(sessions[0]), 'Dossier de séance créé : ' + sessions.join(', '));
  const files = fs.readdirSync(join(recDir, sessions[0])).sort();
  console.log('  Fichiers :', files.join(', '));
  const sizes = Object.fromEntries(files.map((f) => [f, fs.statSync(join(recDir, sessions[0], f)).size]));
  for (const re of [/_Justine_brut\.wav$/, /_Justine_filtre\.wav$/, /_Marc_brut\.wav$/, /_Marc_filtre\.wav$/, /_Marc_video\.(mkv|webm)$/, /_mosaique\.(mkv|webm)$/]) {
    const f = files.find((n) => re.test(n));
    check(f && sizes[f] > 20000, `Fichier ${re.source} (${f ? Math.round(sizes[f] / 1024) + ' Ko' : 'absent'})`);
  }
  const wavs = files.filter((f) => f.endsWith('.wav'));
  const lens = new Set(wavs.map((f) => sizes[f]));
  check(lens.size === 1, 'Toutes les pistes WAV ont exactement la même durée');
  const seconds = (sizes[wavs[0]] - 44) / 3 / 48000;
  check(seconds > REC_SECONDS - 1 && seconds < REC_SECONDS + 4, `Durée des pistes : ${seconds.toFixed(2)} s`);
  const journal = fs.readFileSync(join(recDir, sessions[0], 'journal.txt'), 'utf8');
  check(/enregistrement démarré/.test(journal) && /mesures :/.test(journal), 'Journal de séance écrit (démarrage, mesures)');
  if (REC_SECONDS > 120) console.log(journal.split('\n').filter((l) => /mesures/.test(l)).join('\n'));

  // Plantage de la fenêtre pendant un enregistrement : l'app se relance seule et sauve les pistes.
  await page.$eval('#rec-btn', (el) => el.click());
  await wait(() => /Arrêter/.test(document.querySelector('#rec-btn').textContent));
  await sleep(5000);
  const before = new Set(fs.readdirSync(recDir));
  await page.goto('chrome://crash').catch(() => {});
  let page2 = null;
  for (let i = 0; i < 40 && !page2; i++) {
    await sleep(500);
    for (const p of await electron.pages()) {
      if (!p.url().endsWith('index.html')) continue;
      try { if (await p.evaluate(() => /redémarré/.test(document.querySelector('#rec-status').textContent))) page2 = p; } catch (e) { /* fenêtre en cours de relance */ }
    }
  }
  check(!!page2, "Après le plantage, l'app se relance et annonce que l'enregistrement est sauvegardé");
  const crashDir = fs.readdirSync(recDir).find((d) => !before.has(d)) || fs.readdirSync(recDir).sort().pop();
  for (let i = 0; i < 60; i++) {
    if (fs.readdirSync(join(recDir, crashDir)).filter((f) => /_filtre\.wav$/.test(f)).length >= 2) break;
    await sleep(500);
  }
  const crashFiles = fs.readdirSync(join(recDir, crashDir));
  const brut = crashFiles.filter((f) => /_brut\.wav$/.test(f));
  const crashSecs = brut.map((f) => (fs.statSync(join(recDir, crashDir, f)).size - 44) / 3 / 48000);
  check(brut.length === 2 && crashSecs.every((x) => x > 3), `Pistes sauvées après le plantage : ${crashSecs.map((x) => x.toFixed(1) + ' s').join(', ')}`);
  check(crashFiles.filter((f) => /_filtre\.wav$/.test(f)).length === 2, 'Versions filtrées créées après la relance');
  check(/fenêtre arrêtée/.test(fs.readFileSync(join(recDir, crashDir, 'journal.txt'), 'utf8')), 'Le plantage est noté dans le journal');

  // App tuée net pendant un enregistrement (comme un redémarrage forcé de l'ordinateur) :
  // à la réouverture, la séance est retrouvée, réparée et filtrée.
  await page2.waitForFunction(() => /Service connecté/.test(document.querySelector('#service-state').textContent), { timeout: 30000, polling: 300 });
  await page2.waitForFunction(() => /Marc/.test(document.querySelector('#people').textContent), { timeout: 30000, polling: 300 });
  await page2.$eval('#rec-btn', (el) => el.click());
  await page2.waitForFunction(() => /Arrêter/.test(document.querySelector('#rec-btn').textContent), { timeout: 30000, polling: 300 });
  await sleep(7000);
  const before2 = new Set(fs.readdirSync(recDir));
  await electron.disconnect();
  app.kill('SIGKILL');
  await sleep(1500);
  const killedDir = [...fs.readdirSync(recDir)].sort().pop();
  check(fs.existsSync(join(recDir, killedDir, 'enregistrement-en-cours.txt')), 'Séance interrompue : marqueur présent avant la réouverture');
  app = launchApp();
  electron = null;
  for (let i = 0; i < 30 && !electron; i++) {
    try { electron = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null }); } catch (e) { await sleep(1000); }
  }
  let page3 = null;
  for (let i = 0; i < 60 && !page3; i++) {
    await sleep(500);
    for (const p of await electron.pages()) {
      if (!p.url().endsWith('index.html')) continue;
      try { if (await p.evaluate(() => /interrompu/.test(document.querySelector('#rec-status').textContent))) page3 = p; } catch (e) { /* chargement */ }
    }
  }
  check(!!page3, "À la réouverture, l'app annonce l'enregistrement interrompu retrouvé");
  for (let i = 0; i < 60; i++) {
    if (fs.readdirSync(join(recDir, killedDir)).filter((f) => /_filtre\.wav$/.test(f)).length >= 2) break;
    await sleep(500);
  }
  const kFiles = fs.readdirSync(join(recDir, killedDir));
  const kBrut = kFiles.filter((f) => /_brut\.wav$/.test(f));
  const kSecs = kBrut.map((f) => (fs.statSync(join(recDir, killedDir, f)).size - 44) / 3 / 48000);
  check(kBrut.length === 2 && kSecs.every((x) => x > 4) && new Set(kSecs).size === 1, `Pistes réparées après l'arrêt brutal : ${kSecs.map((x) => x.toFixed(1) + ' s').join(', ')}`);
  check(kFiles.filter((f) => /_filtre\.wav$/.test(f)).length === 2 && !kFiles.includes('enregistrement-en-cours.txt'), 'Versions filtrées créées, marqueur retiré');
  check(kFiles.some((f) => /_video\.(mkv|webm)$/.test(f) && fs.statSync(join(recDir, killedDir, f)).size > 20000), 'Vidéo conservée jusqu\'à l\'arrêt');
  void before2;
} catch (e) {
  failures++;
  console.log('ÉCHEC', e.message);
  console.log(appLog.split('\n').slice(-15).join('\n'));
} finally {
  if (guestBrowser) await guestBrowser.close();
  if (electron) await electron.disconnect();
  app.kill();
  wr.kill();
}
console.log(failures ? `\n${failures} échec(s).` : '\nTest avec la vraie app Electron réussi.');
process.exit(failures ? 1 : 0);
