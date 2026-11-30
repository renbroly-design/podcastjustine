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
  recordingsDir: recDir,
}));

// APP_BIN : tester l'app empaquetée (ex. dist/linux-unpacked/acontrecliche-studio) plutôt que les sources.
const electronBin = process.env.APP_BIN || join(root, 'node_modules/electron/dist/electron');
const appArgs = process.env.APP_BIN ? [] : ['.'];
const app = spawn(electronBin, [...appArgs, '--no-sandbox', '--remote-debugging-port=9333', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], {
  cwd: root,
  env: { ...process.env, XDG_CONFIG_HOME: join(tmp, 'config') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let appLog = '';
app.stdout.on('data', (d) => { appLog += d; });
app.stderr.on('data', (d) => { appLog += d; });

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
  await sleep(6000);
  await page.$eval('#rec-btn', (el) => el.click());
  await page.waitForFunction(() => /Enregistrement terminé/.test(document.querySelector('#rec-status').textContent), { timeout: 60000, polling: 500 });
  check(true, 'Enregistrement arrêté et versions filtrées créées');

  const sessions = fs.readdirSync(recDir);
  check(sessions.length === 1 && /_AContreCliches$/.test(sessions[0]), 'Dossier de séance créé : ' + sessions.join(', '));
  const files = fs.readdirSync(join(recDir, sessions[0])).sort();
  console.log('  Fichiers :', files.join(', '));
  const sizes = Object.fromEntries(files.map((f) => [f, fs.statSync(join(recDir, sessions[0], f)).size]));
  for (const re of [/_Justine_brut\.wav$/, /_Justine_filtre\.wav$/, /_Marc_brut\.wav$/, /_Marc_filtre\.wav$/, /_Marc_video\.(mp4|webm)$/, /_mosaique\.(mp4|webm)$/]) {
    const f = files.find((n) => re.test(n));
    check(f && sizes[f] > 20000, `Fichier ${re.source} (${f ? Math.round(sizes[f] / 1024) + ' Ko' : 'absent'})`);
  }
  const wavs = files.filter((f) => f.endsWith('.wav'));
  const lens = new Set(wavs.map((f) => sizes[f]));
  check(lens.size === 1, 'Toutes les pistes WAV ont exactement la même durée');
  const seconds = (sizes[wavs[0]] - 44) / 3 / 48000;
  check(seconds > 5 && seconds < 10, `Durée des pistes : ${seconds.toFixed(2)} s`);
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
