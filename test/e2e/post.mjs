// Test de bout en bout de l'onglet Post-production avec la vraie app Electron :
// ouverture d'une séance, analyse, coupe, silence, marqueurs, annuler / rétablir, lecture,
// pistes masquées, enregistrement du projet sur le disque, rapport de diagnostic, accessibilité.
// Usage (Linux) : xvfb-run -a node test/e2e/post.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const { WavWriter, readWavInfo, BYTES } = require(join(root, 'app/lib/wav.js'));
const T_isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label) => { console.log(`${ok ? 'OK  ' : 'ÉCHEC'} ${label}`); if (!ok) failures++; };

function loadVoice(name) {
  const fd = fs.openSync(join(root, 'test/fixtures', name), 'r');
  const info = readWavInfo(fd);
  const buf = Buffer.alloc(info.dataBytes);
  fs.readSync(fd, buf, 0, info.dataBytes, info.dataOffset);
  fs.closeSync(fd);
  const out = new Float32Array(info.dataBytes / BYTES);
  for (let i = 0; i < out.length; i++) out[i] = buf.readIntLE(i * BYTES, BYTES) / 8388607;
  return out;
}

// Séance factice : Justine parle d'abord, Théo ensuite.
const tmp = fs.mkdtempSync(join(os.tmpdir(), 'acc-post-'));
const recDir = join(tmp, 'enregistrements');
const session = join(recDir, '2026-12-03_10h00_AContreCliches');
fs.mkdirSync(session, { recursive: true });
const va = loadVoice('voix-a.wav');
const vb = loadVoice('voix-b.wav');
const N = va.length + vb.length + 48000 * 2;
for (const [name, voice, at] of [['Justine', va, 24000], ['Théo', vb, va.length + 48000]]) {
  const x = new Float32Array(N);
  x.set(voice, at);
  for (const v of ['brut', 'filtre']) {
    const w = new WavWriter(join(session, `2026-12-03_AContreCliches_${name}_${v}.wav`), 48000);
    w.write(0, x);
    w.close();
  }
}
const totalSec = N / 48000;
// Vidéo « plan de l'orateur » comme celles de l'app (MKV, H.264 + Opus), même durée.
{
  const { spawnSync } = await import('node:child_process');
  const ff = require(join(root, 'app/lib/post/ffmpeg.js')).ffmpegPath();
  const r = spawnSync(ff, ['-hide_banner', '-y', '-f', 'lavfi', '-i', `testsrc2=s=640x360:r=30:d=${totalSec.toFixed(2)}`, '-f', 'lavfi', '-i', `sine=f=440:d=${totalSec.toFixed(2)}:sample_rate=48000`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'libopus', join(session, '2026-12-03_AContreCliches_orateur.mkv')]);
  if (r.status !== 0) throw new Error('vidéo de test : ' + r.stderr);
}

const userData = join(tmp, 'config', 'A contre cliche Studio');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(join(userData, 'reglages.json'), JSON.stringify({ recordingsDir: recDir, hostName: 'Justine' }));
// Transcription : doublure de whisper-cli et faux modèle « recommandé » déjà téléchargé.
process.env.ACC_WHISPER_BIN = join(root, 'test/fixtures/fake-whisper.js');
process.env.ACC_WHISPER_DEVICES = JSON.stringify([{ name: 'CPU', description: 'Processeur', kind: 'cpu', gpu: -1, total: 0 }, { name: 'Vulkan0', description: 'NVIDIA GeForce RTX 3060', kind: 'gpu', gpu: 0, total: 12e9, backend: 'Vulkan' }, { name: 'Vulkan1', description: 'NVIDIA GeForce RTX 5060 Ti', kind: 'gpu', gpu: 1, total: 16e9, backend: 'Vulkan' }]);
fs.mkdirSync(join(userData, 'whisper'), { recursive: true });
fs.writeFileSync(join(userData, 'whisper', 'ggml-large-v3-turbo-q5_0.bin'), Buffer.alloc(2e6));

const electronBin = process.env.APP_BIN || join(root, 'node_modules/electron/dist/electron');
const appArgs = process.env.APP_BIN ? [] : ['.'];
const app = spawn(electronBin, [...appArgs, '--no-sandbox', '--remote-debugging-port=9334', '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], {
  cwd: root,
  env: { ...process.env, XDG_CONFIG_HOME: join(tmp, 'config') },
  stdio: 'ignore',
});

let electron;
try {
  for (let i = 0; i < 30 && !electron; i++) {
    try { electron = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9334', defaultViewport: null }); } catch (e) { await sleep(1000); }
  }
  let page = null;
  for (let i = 0; i < 20 && !page; i++) {
    page = (await electron.pages()).find((p) => p.url().endsWith('index.html'));
    if (!page) await sleep(500);
  }
  const errors = [];
  page.on('pageerror', (e) => { errors.push(e.message); console.log('[app] erreur :', e.message, (e.stack || '').split('\n').slice(0, 4).join(' <- ')); });
  page.on('console', (m) => { if (m.type() === 'error') console.log('[app]', m.text()); });
  const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 30000, polling: 300 }, ...args);
  const state = () => page.evaluate(() => PostUI._state());
  const click = (sel) => page.$eval(sel, (el) => el.click());
  const focusLane = (id) => page.$eval(`.lane-body[data-lane="${id}"]`, (el) => el.focus());
  const key = async (k, mods = []) => {
    for (const m of mods) await page.keyboard.down(m);
    await page.keyboard.press(k);
    for (const m of mods.slice().reverse()) await page.keyboard.up(m);
    await sleep(120);
  };
  const announced = () => page.evaluate(() => document.querySelector('#announcer').textContent + ' | ' + document.querySelector('#alerter').textContent);

  await page.waitForSelector('#tab-post');
  // Toutes les annonces faites au lecteur d'écran sont gardées pour les vérifications.
  await page.evaluate(() => {
    window.__ann = [];
    for (const id of ['announcer', 'alerter']) {
      const el = document.getElementById(id);
      new MutationObserver(() => { if (el.textContent) window.__ann.push(el.textContent); }).observe(el, { childList: true, characterData: true, subtree: true });
    }
  });
  const announcedAll = () => page.evaluate(() => window.__ann.join(' | '));
  // Nouveautés : affichées une seule fois, au premier lancement de la grosse mise à jour.
  await page.waitForFunction(() => document.querySelector('#notes-dialog').open, { timeout: 15000, polling: 200 });
  check(/Post-production/.test(await page.$eval('#notes-content', (d) => d.textContent)), 'Nouveautés affichées au premier lancement');
  await page.$eval('#notes-dialog form button[value="close"]', (b) => b.click());
  check(JSON.parse(fs.readFileSync(join(userData, 'reglages.json'), 'utf8')).notesSeen === 'post-production-2026-12-d', 'Nouveautés marquées comme vues (plus affichées ensuite)');
  await click('#tab-post');
  await wait(() => !document.querySelector('#post-panel').hidden);
  check(true, 'Onglet Post-production affiché');
  await wait(() => document.querySelectorAll('#post-sessions button').length > 0);
  const sessionLabel = await page.$eval('#post-sessions button', (b) => b.textContent);
  check(/2026-12-03_10h00/.test(sessionLabel), `Séance récente proposée : « ${sessionLabel} »`);

  await click('#post-sessions button');
  await wait(() => document.querySelectorAll('.lane').length === 4);
  check(true, 'Projet ouvert : timeline générale + 1 vidéo + 2 pistes');
  await wait(() => PostUI._state().analyses.every(([, ok]) => ok));
  check(true, 'Analyse des pistes terminée');
  const projFile = join(session, 'Post-production', 'projet.json');
  check(fs.existsSync(projFile), 'Projet créé dans le sous-dossier « Post-production » de la séance');
  const names = await page.$$eval('.lane-head h3', (hs) => hs.map((h) => h.textContent));
  check(names.join('|') === "Timeline générale (toutes les pistes incluses)|Plan de l'orateur (vidéo et son)|Justine — version filtrée|Théo — version filtrée", `Ordre des timelines : ${names.join(', ')}`);
  await wait(() => !!document.querySelector('#post-dock #post-preview-card'));
  check(true, 'Vidéo préparée : aperçu vidéo proposé');
  const thumbsDrawn = await page.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 800));
    const c = document.querySelector('.lane.video canvas');
    const g = c.getContext('2d');
    const d = g.getImageData(Math.floor(c.width / 2), 5, 1, 1).data;
    return d[0] + d[1] + d[2] > 30;
  });
  check(thumbsDrawn, 'Vignettes de la vidéo dessinées dans sa timeline');
  await page.waitForFunction(() => document.querySelector('#post-preview').readyState >= 2, { timeout: 15000, polling: 300 }).catch(() => {});
  const pv = await page.evaluate(() => { const v = document.querySelector('#post-preview'); return { rs: v.readyState, w: v.videoWidth, err: v.error && v.error.message }; });
  check(pv.rs >= 2 && pv.w > 0, `Aperçu vidéo chargé (${JSON.stringify(pv)})`);
  const mixDefault = await page.evaluate(() => PostUI._state().project.tracks.find((t) => t.kind === 'video').mixAudio);
  check(mixDefault === false, "Son de la vidéo de séance hors de la timeline générale par défaut (il double les voix)");
  const dur0 = await page.$eval('#post-duration', (e) => e.textContent);

  // Axe : accessibilité de l'onglet (le script est injecté sans passer par la politique de sécurité).
  await page.evaluate(fs.readFileSync(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8'));
  const violations = await page.evaluate(async () => {
    const r = await window.axe.run(document.querySelector('#post-panel'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'], rules: { region: { enabled: false } } });
    return r.violations.map((v) => `${v.id} (${v.nodes.length}) : ${v.help} → ${v.nodes[0].target}`);
  });
  check(violations.length === 0, `Accessibilité de la post-production${violations.length ? ' → ' + violations.join(' | ') : ''}`);

  // Coupe de 2 s au début, sur la timeline générale, au clavier.
  await focusLane('master');
  await key('Home');
  await key('ArrowRight', ['Shift']);
  await key('ArrowRight', ['Shift']);
  let st = await state();
  check(st.sel && Math.abs(Math.abs(st.sel.b - st.sel.a) - 2) < 1e-6, 'Maj + flèches : sélection de 2 s');
  await key('Delete');
  st = await state();
  check(st.project.cuts.length === 1 && Math.abs(st.project.cuts[0].e - st.project.cuts[0].s - 2) < 1e-6, 'Suppr sur la timeline générale : coupe de 2 s sur toutes les pistes');
  const dur1 = await page.$eval('#post-duration', (e) => e.textContent);
  check(dur0 !== dur1, `Durée du montage raccourcie (${dur0} → ${dur1})`);
  await sleep(200);
  check(/Coupe de 2,00 s/.test(await announcedAll()), 'Coupe annoncée au lecteur d\'écran');

  // Silence sur la piste de Théo seulement, sans décalage.
  await key('ArrowDown');
  await key('ArrowDown');
  await key('ArrowDown');
  st = await state();
  check(st.focusLane !== 'master', 'Flèche bas : passage aux timelines des pistes');
  await key('ArrowRight');
  await key('ArrowRight', ['Shift']);
  await key('s');
  st = await state();
  const theo = st.project.tracks.find((t) => t.name === 'Théo');
  const just = st.project.tracks.find((t) => t.name === 'Justine');
  check(theo.silences.length === 1 && Math.abs(theo.silences[0].s - 3) < 1e-6 && just.silences.length === 0, `S : silence sur Théo seulement, en temps d'origine (${JSON.stringify(theo.silences)})`);
  check(st.project.cuts.length === 1, 'Le silence ne coupe rien (aucun décalage)');

  // Marqueur et chapitre.
  await key('m');
  st = await state();
  check(st.project.markers.length === 1 && st.project.markers[0].kind === 'edit', 'M : marqueur de montage posé');
  await key('M', ['Shift']);
  await wait(() => document.querySelector('#post-chapter-dialog').open);
  await page.$eval('#post-chapter-input', (i) => { i.value = 'Introduction'; });
  await page.$eval('#post-chapter-form button[value="ok"]', (b) => b.click());
  await sleep(300);
  st = await state();
  check(st.project.markers.some((m) => m.kind === 'chapter' && m.title === 'Introduction'), 'Maj + M : chapitre « Introduction » posé');

  // Annuler / Rétablir, avec le nom de l'action.
  const undoLabel = await page.$eval('#post-undo', (b) => b.getAttribute('aria-label'));
  check(/Annuler : Chapitre « Introduction »/.test(undoLabel), `Bouton « ${undoLabel} »`);
  await click('#post-undo');
  st = await state();
  check(st.project.markers.length === 1, 'Annuler retire le chapitre');
  await click('#post-redo');
  st = await state();
  check(st.project.markers.length === 2, 'Rétablir le remet');

  // Sauvegarde automatique sur le disque.
  await sleep(800);
  const saved = JSON.parse(fs.readFileSync(projFile, 'utf8'));
  check(saved.cuts.length === 1 && saved.markers.length === 2 && saved.tracks.find((t) => t.name === 'Théo').silences.length === 1, 'Projet enregistré automatiquement après chaque action');
  check(fs.existsSync(join(session, 'Post-production', 'projet.historique.json')), 'Historique enregistré (annuler possible après un plantage)');
  const origBefore = fs.statSync(join(session, '2026-12-03_AContreCliches_Théo_filtre.wav')).mtimeMs;

  // Lecture (Espace) : la tête de lecture avance.
  await focusLane('master');
  await key('Escape');
  await key('Home');
  await key(' ');
  await sleep(1500);
  st = await state();
  check(st.playhead > 0.5, `Espace : lecture, la tête avance (${st.playhead.toFixed(2)} s)`);
  const pvt = await page.evaluate(() => document.querySelector('#post-preview').currentTime);
  check(pvt > 0.3, `L'aperçu vidéo suit la lecture (${pvt.toFixed(2)} s)`);
  await key(' ');
  const p1 = (await state()).playhead;
  await sleep(500);
  check(Math.abs((await state()).playhead - p1) < 0.05, 'Espace : pause');

  // Exclure une piste la masque ; la réafficher.
  await page.$eval('.lane[data-lane] input[type="checkbox"]', (c) => c.click());
  await wait(() => document.querySelectorAll('.lane').length === 3);
  check(/Pistes masquées \(1\)/.test(await page.$eval('#post-hidden-btn', (b) => b.textContent)), 'Piste exclue : masquée, compteur « Pistes masquées (1) »');
  await click('#post-hidden-btn');
  await page.$eval('#post-hidden-list button', (b) => b.click());
  await wait(() => document.querySelectorAll('.lane').length === 4);
  check(true, 'Piste réaffichée depuis « Pistes masquées »');

  // Spectrogramme.
  await page.$eval('.lane:not(.master):not(.video) [data-icon="audio-waveform"]', (b) => b.click());
  st = await state();
  check(st.project.tracks.some((t) => t.view === 'spectro'), 'Affichage spectrogramme');

  if (process.env.SHOT) {
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluate(() => { document.querySelector('#post-lanes-title').scrollIntoView(); });
    await sleep(600);
    await page.screenshot({ path: process.env.SHOT });
  }

  // Réglages mémorisés.
  await page.$eval('#pref-announce', (s) => { s.value = 'brief'; s.dispatchEvent(new Event('change')); });
  await sleep(800);
  const cfg = JSON.parse(fs.readFileSync(join(userData, 'reglages.json'), 'utf8'));
  check(cfg.post && cfg.post.announce === 'brief' && cfg.post.lastTab === 'post', 'Réglages de post-production mémorisés');

  // Nouvelle version.
  await page.evaluate(() => PostUI.menu('save-version'));
  await sleep(800);
  check(fs.existsSync(join(session, 'Post-production', 'projet - version 2.json')), 'Nouvelle version du projet enregistrée');

  // Export : fenêtre accessible, choix mémorisés, fichiers créés et vérifiés.
  await page.evaluate(() => PostUI.menu('export'));
  await wait(() => document.querySelector('#post-export-dialog').open);
  const dlgViolations = await page.evaluate(async () => {
    const r = await window.axe.run(document.querySelector('#post-export-dialog'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'], rules: { region: { enabled: false } } });
    return r.violations.map((v) => `${v.id} (${v.nodes.length}) : ${v.help} → ${v.nodes[0].target}`);
  });
  check(dlgViolations.length === 0, `Accessibilité de la fenêtre d'export${dlgViolations.length ? ' → ' + dlgViolations.join(' | ') : ''}`);
  await page.$eval('#exp-what-both', (r) => r.click());
  await page.$eval('#exp-channels', (s) => { s.value = 'placement'; s.dispatchEvent(new Event('change')); });
  check(!(await page.$eval('#exp-placement', (f) => f.hidden)) && (await page.$$('#exp-placement-list input')).length === 2, 'Placement des voix proposé pour 2 pistes');
  check((await page.$eval('#exp-preset', (s) => s.value)) === 'podcast-stereo', 'Préréglage reconnu : « Podcast stéréo »');
  await page.$eval('#exp-binaural-extra', (c) => c.click());
  check((await page.$$('#exp-placement-bin input')).length === 2, 'Version casque en plus : angles proposés pour 2 voix');
  const summary = await page.$eval('#exp-summary', (p) => p.textContent);
  check(/4 fichiers MP3/.test(summary), `Résumé : « ${summary} »`);
  check((await page.$eval('#exp-title-input', (i) => i.value)) === 'À contre clichés du 3 décembre 2026', 'Titre proposé : « À contre clichés du 3 décembre 2026 »');
  if (process.env.SHOT) {
    await page.setViewport({ width: 1280, height: 1000 });
    await sleep(300);
    await page.screenshot({ path: process.env.SHOT.replace('.png', '-export.png') });
  }
  await page.$eval('#exp-episode', (i) => { i.value = '12'; });
  await page.$eval('#exp-go', (b) => b.click());
  await wait(() => document.querySelector('#post-exports li'));
  await page.waitForFunction(() => /Terminé|Erreur/.test(document.querySelector('#post-exports .exp-status').textContent), { timeout: 120000, polling: 300 });
  const expStatus = await page.$eval('#post-exports li', (li) => li.textContent);
  check(/Terminé et vérifié/.test(expStatus), `Export terminé : ${expStatus.slice(0, 300)}`);
  const exportDir = join(session, 'Post-production', 'Exports');
  const made = fs.existsSync(exportDir) ? fs.readdirSync(exportDir) : [];
  check(made.filter((f) => f.endsWith('.mp3')).length === 4 && made.some((f) => /casque \(binaural\)\.mp3$/.test(f)), `Fichiers créés (dont la version casque) : ${made.join(', ')}`);
  check(made.some((f) => /chapitres YouTube/.test(f)), 'Liste des chapitres YouTube créée');
  await sleep(300);
  check(/Export terminé/.test(await announcedAll()), "Fin de l'export annoncée");
  const cfg2 = JSON.parse(fs.readFileSync(join(userData, 'reglages.json'), 'utf8'));
  check(cfg2.post.export && cfg2.post.export.channels === 'placement' && cfg2.post.export.what === 'both', 'Choix d\'export mémorisés');

  // Export vidéo : découpée selon le montage, son d'origine, MP4.
  await page.evaluate(() => PostUI.menu('export-video'));
  await wait(() => document.querySelector('#post-video-dialog').open);
  const vxViol = await page.evaluate(async () => {
    const r = await window.axe.run(document.querySelector('#post-video-dialog'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'], rules: { region: { enabled: false } } });
    return r.violations.map((v) => `${v.id} (${v.nodes.length}) : ${v.help} → ${v.nodes[0].target}`);
  });
  check(vxViol.length === 0, `Accessibilité de la fenêtre d'export vidéo${vxViol.length ? ' → ' + vxViol.join(' | ') : ''}`);
  await page.$eval('#vx-res', (s) => { s.value = '480'; s.dispatchEvent(new Event('change')); });
  await page.$eval('#vx-quality', (s) => { s.value = 'light'; s.dispatchEvent(new Event('change')); });
  await page.$eval('#vx-go', (b) => b.click());
  await page.waitForFunction(() => [...document.querySelectorAll('#post-exports .exp-status')].some((p) => /vidéo/.test(p.closest('li').textContent) && /Terminé|Erreur/.test(p.textContent)), { timeout: 180000, polling: 500 });
  const vStatus = await page.$eval('#post-exports li', (li) => li.textContent);
  check(/Terminé et vérifié/.test(vStatus), `Export vidéo : ${vStatus.slice(0, 260)}`);
  const vFiles = fs.readdirSync(join(session, 'Post-production', 'Exports')).filter((f) => f.endsWith('.mp4'));
  check(vFiles.length === 1, `Vidéo MP4 créée : ${vFiles.join(', ')}`);

  // ===== Étape 4 =====
  const st4 = () => page.evaluate(() => PostUI._state().project);
  const libDir = join(tmp, 'sources');
  fs.mkdirSync(libDir, { recursive: true });
  const tone = (file, sec, f) => { const x = new Float32Array(Math.round(48000 * sec)); for (let i = 0; i < x.length; i++) x[i] = 0.2 * Math.sin(2 * Math.PI * f * i / 48000); const w = new WavWriter(file, 48000); w.write(0, x); w.close(); return file; };
  const genFile = tone(join(libDir, 'Générique.wav'), 3, 523);
  const musFile = tone(join(libDir, 'Musique.wav'), 4, 330);
  // Bibliothèque : deux génériques (fichiers choisis directement, sans la fenêtre du système).
  await page.evaluate(async (g, m) => {
    await studio.post.libAdd('Générique de début', { mode: 'insert', fadeIn: '0', fadeOut: '0', xfade: '0' }, g);
    await studio.post.libAdd('Musique de fond', { mode: 'overlay', duck: true, duckDb: '-12' }, m);
  }, genFile, musFile);
  const before4 = await st4();
  const dur4 = await page.evaluate(() => document.querySelector('#post-duration').textContent);
  await page.evaluate(() => PostUI._test.run('library', 'master'));
  await wait(() => document.querySelector('#lib-dialog').open && document.querySelectorAll('#lib-list li').length === 2);
  const libViol = await page.evaluate(async () => {
    const r = await window.axe.run(document.querySelector('#lib-dialog'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'], rules: { region: { enabled: false } } });
    return r.violations.map((v) => `${v.id} : ${v.help} → ${v.nodes[0].target}`);
  });
  check(libViol.length === 0, `Accessibilité de la bibliothèque${libViol.length ? ' → ' + libViol.join(' | ') : ''}`);
  await page.$eval('#lib-list li button', (b) => b.click()); // « Insérer au début » du premier
  await page.waitForFunction((n) => PostUI._state().project.tracks.length === n + 1, { timeout: 30000, polling: 300 }, before4.tracks.length);
  let p4 = await st4();
  const gen = p4.tracks.find((t) => t.name === 'Générique de début');
  check(p4.gaps && p4.gaps.length === 1 && Math.abs(p4.gaps[0].e - p4.gaps[0].s - 3) < 0.05 && gen && gen.anchor === 0, `Générique inséré au début : passage de 3 s, tout le reste décalé (${JSON.stringify(p4.gaps)})`);
  check(Math.abs(p4.markers[0].src - before4.markers[0].src - 3) < 1e-6, 'Les marqueurs ont suivi le décalage');
  await page.waitForFunction((d) => document.querySelector('#post-duration').textContent !== d, { timeout: 30000, polling: 300 }, dur4);
  // Superposition de la musique avec baisse pendant la parole, par la fenêtre d'insertion.
  await page.evaluate(() => PostUI._test.run('insert', 'master'));
  await wait(() => document.querySelector('#ins-dialog').open);
  const insViol = await page.evaluate(async () => {
    const r = await window.axe.run(document.querySelector('#ins-dialog'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'], rules: { region: { enabled: false } } });
    return r.violations.map((v) => `${v.id} : ${v.help} → ${v.nodes[0].target}`);
  });
  check(insViol.length === 0, `Accessibilité de la fenêtre d'insertion${insViol.length ? ' → ' + insViol.join(' | ') : ''}`);
  await page.$eval('#ins-lib', (s) => { s.value = s.options[2].value; s.dispatchEvent(new Event('change')); });
  check((await page.$eval('#ins-mode-overlay', (i) => i.checked)) && (await page.$eval('#ins-duck', (i) => i.checked)), 'Réglages du générique repris (superposer, baisser quand on parle)');
  await page.$eval('#ins-pos-start', (i) => i.click());
  await page.$eval('#ins-go', (b) => b.click());
  await page.waitForFunction(() => PostUI._state().project.tracks.some((t) => t.name === 'Musique de fond'), { timeout: 30000, polling: 300 });
  p4 = await st4();
  const mus = p4.tracks.find((t) => t.name === 'Musique de fond');
  check(mus.anchor === 0 && mus.duck && mus.duck.on && p4.gaps.length === 1, 'Musique superposée au début, sans décalage, baisse pendant la parole');
  // Traitements d'une piste.
  await page.$eval('.lane[data-lane] .lane-controls button', (b) => b.click());
  await page.$$eval('.lane', (ls) => ls);
  const fxBtn = await page.evaluateHandle(() => [...document.querySelectorAll('.lane-controls button')].find((b) => /Traitements de Justine/.test(b.getAttribute('aria-label'))));
  if (await page.evaluate(() => document.querySelector('#fx-dialog').open)) await page.$eval('#fx-form button[value="cancel"]', (b) => b.click());
  await fxBtn.evaluate((b) => b.click());
  await wait(() => document.querySelector('#fx-dialog').open);
  await page.$eval('#fx-preset', (s) => { s.value = 'radio'; });
  await page.$eval('#fx-hum', (s) => { s.value = '50'; });
  await page.$eval('#fx-form button[value="ok"]', (b) => b.click());
  await sleep(300);
  p4 = await st4();
  check(JSON.stringify(p4.tracks.find((t) => t.name === 'Justine').fx) === JSON.stringify({ preset: 'radio', deess: false, hum: '50', declick: false }), 'Traitements appliqués à Justine (voix radio, ronflement 50 Hz)');
  // Écoute avant / après.
  await focusLane('master');
  await key('c');
  check(await page.$eval('#post-compare', (b) => b.getAttribute('aria-pressed')) === 'true', 'C : écoute « avant » activée');
  await key('c');
  // Intensité du filtre par zone (sélection sur la timeline de Justine).
  const justId = p4.tracks.find((t) => t.name === 'Justine').id;
  await focusLane(justId);
  await key('Home');
  await key('ArrowRight', ['Shift']);
  await page.evaluate(() => PostUI._test.run('denoise-zone'));
  await wait(() => document.querySelector('#dn-dialog').open);
  await page.$eval('#dn-amount', (i) => { i.value = 30; i.dispatchEvent(new Event('input')); });
  await page.$eval('#dn-form button[value="ok"]', (b) => b.click());
  await sleep(300);
  p4 = await st4();
  const dz = p4.tracks.find((t) => t.name === 'Justine').denoise || [];
  check(dz.length === 1 && Math.abs(dz[0].amount - 0.3) < 1e-6, `Filtre anti-bruit à 30 % sur la sélection (${JSON.stringify(dz)})`);
  // Synchronisation automatique d'un enregistrement fait à part (Justine, commencé 1,5 s après).
  {
    const fd = fs.openSync(join(session, '2026-12-03_AContreCliches_Justine_filtre.wav'), 'r');
    const info = readWavInfo(fd); const buf = Buffer.alloc(info.dataBytes); fs.readSync(fd, buf, 0, info.dataBytes, info.dataOffset); fs.closeSync(fd);
    const all = new Float32Array(info.dataBytes / BYTES); for (let i = 0; i < all.length; i++) all[i] = buf.readIntLE(i * BYTES, BYTES) / 8388607;
    const w = new WavWriter(join(libDir, 'Telephone Justine.wav'), 48000); w.write(0, all.subarray(72000)); w.close();
  }
  await page.evaluate((f) => PostUI._test.addFiles([f]), join(libDir, 'Telephone Justine.wav'));
  await page.waitForFunction(() => PostUI._state().project.tracks.some((t) => t.name === 'Telephone Justine'), { timeout: 30000, polling: 300 });
  await page.waitForFunction(() => PostUI._state().analyses.every(([, ok]) => ok), { timeout: 60000, polling: 300 });
  const telId = (await st4()).tracks.find((t) => t.name === 'Telephone Justine').id;
  await page.evaluate((id) => PostUI._test.run('sync', id), telId);
  await wait(() => document.querySelector('#sync-dialog').open);
  await page.$eval('#sync-ref', (s) => { s.value = [...s.options].find((o) => o.textContent === 'Justine').value; });
  await page.$eval('#sync-form button[value="auto"]', (b) => b.click());
  await page.waitForFunction((id) => PostUI._state().project.tracks.find((t) => t.id === id).offset, { timeout: 30000, polling: 300 }, telId);
  const off = (await st4()).tracks.find((t) => t.id === telId).offset;
  check(Math.abs(off - 1.5) < 0.02, `Synchronisation automatique : décalage trouvé ${off.toFixed(3)} s (attendu 1,5 s)`);
  // Voix off (micro factice de test).
  await page.evaluate(() => PostUI._test.run('voiceover'));
  await wait(() => document.querySelector('#vo-dialog').open);
  await page.$eval('#vo-mode-overlay', (i) => i.click());
  await page.$eval('#vo-start', (b) => b.click());
  await page.waitForFunction(() => !document.querySelector('#vo-stop').disabled, { timeout: 15000, polling: 200 });
  await sleep(2500);
  await page.$eval('#vo-stop', (b) => b.click());
  await page.waitForFunction(() => PostUI._state().project.tracks.some((t) => /^Voix off/.test(t.name)), { timeout: 90000, polling: 500 });
  p4 = await st4();
  const voice = p4.tracks.find((t) => /^Voix off/.test(t.name));
  check(voice && voice.variants && voice.variant === 'filtre' && T_isNum(voice.anchor), `Voix off enregistrée, placée, version filtrée créée (${voice && voice.file})`);
  // Supprimer le générique inséré : la suite revient en place.
  await page.evaluate((id) => PostUI._test.run('clip-remove', id), gen.id);
  await sleep(300);
  p4 = await st4();
  check(p4.gaps.length === 0 && Math.abs(p4.markers[0].src - before4.markers[0].src) < 1e-6, 'Générique supprimé : passage retiré, tout revient en place');
  await page.$eval('#post-undo', (b) => b.click());
  check((await st4()).gaps.length === 1, 'Annuler : le générique revient');
  if (process.env.SHOT) {
    await page.setViewport({ width: 1280, height: 1400 });
    await page.evaluate(() => document.querySelector('#post-lanes-title').scrollIntoView());
    await sleep(800);
    await page.screenshot({ path: process.env.SHOT.replace('.png', '-step4.png') });
  }

  // ===== Étape 5 : traitement de l'image =====
  const axeOn = (sel) => page.evaluate(async (s) => {
    const r = await window.axe.run(document.querySelector(s), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'], rules: { region: { enabled: false } } });
    return r.violations.map((v) => `${v.id} (${v.nodes.length}) : ${v.help} → ${v.nodes[0].target}`);
  }, sel);
  {
    const { spawnSync } = await import('node:child_process');
    const ff = require(join(root, 'app/lib/post/ffmpeg.js')).ffmpegPath();
    const pv = join(libDir, '2026-12-03_AContreCliches_Justine_video.mkv');
    const r = spawnSync(ff, ['-hide_banner', '-y', '-f', 'lavfi', '-i', `color=c=0x00ff00:s=640x360:r=25:d=${totalSec.toFixed(2)}`, '-loop', '1', '-i', join(root, 'test/fixtures/astronaut.png'), '-filter_complex', '[1]scale=220:220[a];[0][a]overlay=x=210:y=140:shortest=1,format=yuv420p', '-t', totalSec.toFixed(2), '-c:v', 'libx264', '-preset', 'ultrafast', pv]);
    if (r.status !== 0) throw new Error('vidéo de test : ' + r.stderr);
    await page.evaluate((f) => PostUI._test.addFiles([f]), pv);
  }
  await page.waitForFunction(() => { const t = PostUI._state().project.tracks.find((x) => x.name === 'Vidéo de Justine'); return t && document.querySelector(`#post-preview-source option[value="${t.id}"]`); }, { timeout: 90000, polling: 500 });
  const st5 = () => page.evaluate(() => PostUI._state().project);
  const jusVid = (await st5()).tracks.find((t) => t.name === 'Vidéo de Justine').id;
  // Effets : fond remplacé par une couleur (détection de la personne par l'IA).
  await page.evaluate((id) => PostUI._test.run('vfx', id), jusVid);
  await wait(() => document.querySelector('#vfx-dialog').open);
  let v5 = await axeOn('#vfx-dialog');
  check(v5.length === 0, `Accessibilité des effets de la vidéo${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  await page.$eval('#vfx-bg', (s) => { s.value = 'color'; s.dispatchEvent(new Event('change')); });
  check(!(await page.$eval('#vfx-color-wrap', (d) => d.hidden)) && (await page.$eval('#vfx-strength-wrap', (d) => d.hidden)), 'Champs adaptés au choix (couleur affichée, intensité du flou masquée)');
  await page.$eval('#vfx-color', (i) => { i.value = '#ff0000'; });
  await page.$eval('#vfx-color-mode', (s) => { s.value = 'auto'; s.dispatchEvent(new Event('change')); });
  await page.$eval('#vfx-form button[value="ok"]', (b) => b.click());
  await wait(() => PostUI._state().project.vfx);
  let p5 = await st5();
  check(p5.vfx.cams[jusVid].bg.mode === 'color' && p5.vfx.cams[jusVid].adj.color.mode === 'auto', 'Fond de couleur et couleurs automatiques enregistrés dans le projet');
  await page.waitForFunction(() => /Personne détectée/.test(window.__ann.join(' ')), { timeout: 240000, polling: 1000 });
  const masks = join(session, 'Post-production', '.cache', 'masques');
  check(fs.existsSync(masks) && fs.readdirSync(masks).length === 1, 'Personne détectée par l\'IA locale (masque gardé en cache)');
  // Aperçu de 5 secondes.
  await page.evaluate(() => PostUI._test.run('video-preview'));
  await page.waitForFunction(() => document.querySelector('#vprev-dialog').open && document.querySelector('#vprev-video').src, { timeout: 120000, polling: 500 });
  check(true, 'Aperçu de 5 secondes affiché');
  await page.$eval('#vprev-dialog form button', (b) => b.click());
  // Multicaméra automatique selon qui parle.
  await page.evaluate(() => PostUI._test.run('multicam'));
  await wait(() => document.querySelector('#mc-dialog').open);
  v5 = await axeOn('#mc-dialog');
  check(v5.length === 0, `Accessibilité du multicaméra${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  const voiceSel = await page.$eval(`#mc-voice-${jusVid}`, (s) => s.selectedOptions[0].textContent);
  check(voiceSel === 'Justine', `Voix associée automatiquement : « ${voiceSel} »`);
  await page.$eval('#mc-form button[value="ok"]', (b) => b.click());
  await wait(() => PostUI._state().project.vfx.multicam);
  p5 = await st5();
  check(p5.vfx.multicam.on && p5.vfx.multicam.shots.length >= 1 && p5.vfx.multicam.shots[0].s === 0, `Multicaméra : ${p5.vfx.multicam.shots.length} plan(s) créés automatiquement`);
  await page.evaluate(() => PostUI._test.run('shot-grid'));
  check((await st5()).vfx.multicam.shots.some((s) => s.cam === 'grid'), 'Plan manuel « grille » ajouté à la tête de lecture');
  // Bandeau de nom.
  await page.evaluate(() => PostUI._test.run('add-banner'));
  await wait(() => document.querySelector('#ov-dialog').open);
  v5 = await axeOn('#ov-dialog');
  check(v5.length === 0, `Accessibilité du bandeau${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  await page.$eval('#ov-name', (i) => { i.value = 'Justine'; });
  await page.$eval('#ov-sub', (i) => { i.value = 'Animatrice'; });
  await page.$eval('#ov-start', (i) => { i.value = '0.5'; });
  await page.$eval('#ov-go', (b) => b.click());
  await page.waitForFunction(() => (PostUI._state().project.vfx.overlays || []).length === 1, { timeout: 15000, polling: 200 });
  p5 = await st5();
  check(p5.vfx.overlays[0].png && fs.existsSync(join(session, 'Post-production', p5.vfx.overlays[0].png)), 'Bandeau de nom dessiné et enregistré dans le projet');
  // Habillage : transitions en fondu enchaîné.
  await page.evaluate(() => PostUI._test.run('dress'));
  await wait(() => document.querySelector('#dress-dialog').open);
  v5 = await axeOn('#dress-dialog');
  check(v5.length === 0, `Accessibilité de l'habillage${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  check((await page.$$eval('#dress-list option', (o) => o.length)) === 1, 'Bandeau listé dans l\'habillage');
  await page.$eval('#tr-kind', (s) => { s.value = 'crossfade'; s.dispatchEvent(new Event('change')); });
  await page.$eval('#fade-end', (s) => { s.value = '1'; });
  await page.$eval('#dress-form button[value="ok"]', (b) => b.click());
  await wait(() => PostUI._state().project.vfx.transition);
  p5 = await st5();
  check(p5.vfx.transition.kind === 'crossfade' && p5.vfx.fade.end === 1, 'Fondu enchaîné et fondu au noir final enregistrés');
  // Carton de titre au début (la suite est décalée).
  const gapsBefore = p5.gaps.length;
  await page.evaluate(() => PostUI._test.run('card'));
  await wait(() => document.querySelector('#card-dialog').open);
  v5 = await axeOn('#card-dialog');
  check(v5.length === 0, `Accessibilité du carton de titre${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  await page.$eval('#card-dur', (s) => { s.value = '3'; });
  await page.$eval('#card-zoom', (s) => { s.value = 'in'; });
  await page.$eval('#card-form button[value="ok"]', (b) => b.click());
  await page.waitForFunction((n) => PostUI._state().project.gaps.length === n + 1, { timeout: 20000, polling: 300 }, gapsBefore);
  p5 = await st5();
  const cardTrack = p5.tracks.find((t) => /^Carton/.test(t.name));
  check(cardTrack && cardTrack.videoFill.imageRel && cardTrack.videoFill.zoom === 'in' && Math.abs(p5.vfx.overlays[0].s - 3.5) < 0.01, 'Carton inséré au début (image, zoom) ; le bandeau est décalé avec le reste');
  // Ralenti sur une sélection.
  await page.evaluate(() => PostUI._test.run('select-all'));
  await page.evaluate(() => PostUI._test.run('speed'));
  await wait(() => document.querySelector('#speed-dialog').open);
  await page.$eval('#speed-form button[value="ok"]', (b) => b.click());
  await sleep(500);
  check(((await st5()).vfx.speed || []).length >= 1, 'Ralenti appliqué à la sélection');
  await page.$eval('#post-undo', (b) => b.click());
  await sleep(300);
  check(!((await st5()).vfx.speed || []).length, 'Annuler : ralenti retiré');
  await page.evaluate(() => PostUI._test.run('clear-sel'));
  // Miniature YouTube.
  await page.evaluate(() => PostUI._test.run('thumbnail'));
  await wait(() => document.querySelector('#thumb-dialog').open);
  v5 = await axeOn('#thumb-dialog');
  check(v5.length === 0, `Accessibilité de la miniature${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  await page.$eval('#thumb-go', (b) => b.click());
  await page.waitForFunction(() => /enregistrée|impossible/.test(document.querySelector('#thumb-help').textContent), { timeout: 60000, polling: 300 });
  const thumbs = fs.readdirSync(join(session, 'Post-production', 'Exports')).filter((f) => f.endsWith('.jpg'));
  check(thumbs.length === 1 && fs.statSync(join(session, 'Post-production', 'Exports', thumbs[0])).size < 2 * 1024 * 1024, `Miniature créée (moins de 2 Mo) : ${thumbs.join(', ')}`);
  await page.$eval('#thumb-form button[value="cancel"]', (b) => b.click());
  // Export vertical du montage multicaméra, recadré sur la personne.
  await page.evaluate(() => PostUI.menu('export-video'));
  await wait(() => document.querySelector('#post-video-dialog').open);
  check((await page.$eval('#vx-source', (s) => s.value)) === '__mc' || (await page.$$eval('#vx-source option', (o) => o.some((x) => x.value === '__mc'))), 'Export : « Montage multicaméra » proposé');
  await page.$eval('#vx-source', (s) => { s.value = '__mc'; s.dispatchEvent(new Event('change')); });
  await page.$eval('#vx-aspect', (s) => { s.value = '9:16'; s.dispatchEvent(new Event('change')); });
  check(!(await page.$eval('#vx-reframe-wrap', (d) => d.hidden)) && /multicaméra/.test(await page.$eval('#vx-effects-summary', (p) => p.textContent)), 'Cadrage vertical et résumé des effets affichés');
  await page.$eval('#vx-res', (s) => { s.value = '480'; s.dispatchEvent(new Event('change')); });
  await page.$eval('#vx-go', (b) => b.click());
  await page.waitForFunction(() => [...document.querySelectorAll('#post-exports li')].some((li) => /vertical/.test(li.textContent) && /Terminé|Erreur/.test(li.querySelector('.exp-status').textContent)), { timeout: 400000, polling: 1000 });
  const vertStatus = await page.$$eval('#post-exports li', (lis) => lis.find((li) => /vertical/.test(li.textContent)).textContent);
  check(/Terminé et vérifié/.test(vertStatus), `Export vertical multicaméra : ${vertStatus.slice(0, 260)}`);
  const vert = fs.readdirSync(join(session, 'Post-production', 'Exports')).find((f) => /vertical\.mp4$/.test(f));
  const vi = vert && require(join(root, 'app/lib/post/media.js')).probe(join(session, 'Post-production', 'Exports', vert));
  check(vi && vi.video.w === 480 && vi.video.h === 854, `Vidéo verticale ${vi ? vi.video.w + '×' + vi.video.h : '?'}`);
  // Audiogramme.
  await page.evaluate(() => PostUI._test.run('audiogram'));
  await wait(() => document.querySelector('#ag-dialog').open);
  v5 = await axeOn('#ag-dialog');
  check(v5.length === 0, `Accessibilité de l'audiogramme${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  await page.$eval('#ag-res', (s) => { s.value = '720'; });
  await page.$eval('#ag-go', (b) => b.click());
  await page.waitForFunction(() => [...document.querySelectorAll('#post-exports li')].some((li) => /audiogramme/.test(li.textContent) && /Terminé|Erreur/.test(li.querySelector('.exp-status').textContent)), { timeout: 300000, polling: 1000 });
  const agStatus = await page.$$eval('#post-exports li', (lis) => lis.find((li) => /audiogramme/.test(li.textContent)).textContent);
  check(/Terminé et vérifié/.test(agStatus), `Audiogramme : ${agStatus.slice(0, 200)}`);
  const cfg5 = JSON.parse(fs.readFileSync(join(userData, 'reglages.json'), 'utf8'));
  check(cfg5.post.videoExport.aspect === '9:16' && cfg5.post.agLast && cfg5.post.ovLast, 'Choix vidéo mémorisés (format, audiogramme, bandeau)');
  if (process.env.SHOT) {
    await page.evaluate(() => PostUI._test.run('dress'));
    await wait(() => document.querySelector('#dress-dialog').open);
    await sleep(400);
    await page.screenshot({ path: process.env.SHOT.replace('.png', '-step5.png') });
    await page.$eval('#dress-form button[value="cancel"]', (b) => b.click());
  }

  // ===== Étape 6 : transcription, texte, sous-titres, repérage, audiodescription =====
  await page.evaluate(() => PostUI._test.run('transcribe'));
  await page.waitForFunction(() => document.querySelector('#tr-dialog').open && document.querySelector('#tr-model').options.length === 3, { timeout: 15000, polling: 200 });
  v5 = await axeOn('#tr-dialog');
  check(v5.length === 0, `Accessibilité de « Transcrire »${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  await page.$eval('#tr-model', (s) => { s.value = 'recommande'; s.dispatchEvent(new Event('change')); });
  const trInfo = await page.evaluate(() => ({ go: document.querySelector('#tr-go').disabled, n: document.querySelectorAll('#tr-tracks input:checked').length, names: [...document.querySelectorAll('#tr-tracks input:checked')].map((c) => c.labels[0].textContent).join(', '), st: document.querySelector('#tr-model-status').textContent, eng: document.querySelector('#tr-engine').textContent }));
  check(!trInfo.go && trInfo.n === 3 && /présent/.test(trInfo.st), `Transcrire : modèle présent, ${trInfo.n} pistes cochées : ${trInfo.names}`);
  const devTxt = await page.$eval('#tr-device', (s) => s.selectedOptions[0].textContent);
  check(/Automatique : NVIDIA GeForce RTX 5060 Ti/.test(devTxt) && (await page.$$('#tr-device option')).length === 4, `Carte graphique choisie d'office : ${devTxt}`);
  await page.$eval('#tr-form button[value="ok"]', (b) => b.click());
  await page.waitForFunction(() => /Transcription terminée/.test(window.__ann.join(' ')), { timeout: 60000, polling: 500 });
  const trDir = join(session, 'Post-production', 'transcriptions');
  const trFiles = fs.existsSync(trDir) ? fs.readdirSync(trDir) : [];
  const tr0 = trFiles.length ? JSON.parse(fs.readFileSync(join(trDir, trFiles[0]), 'utf8')) : null;
  check(trFiles.length === 3 && tr0.segments[1].hidden && tr0.segments[0].words.length === 6, `3 pistes transcrites, phrase inventée exclue (${trFiles.join(', ')})`);
  // Texte : chercher, corriger, exclure, exporter.
  await page.evaluate(() => PostUI._test.run('text'));
  await wait(() => document.querySelector('#txt-dialog').open);
  v5 = await axeOn('#txt-dialog');
  check(v5.length === 0, `Accessibilité du texte de l'épisode${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  const nAll = await page.$$eval('#txt-list option', (o) => o.length);
  await page.$eval('#txt-search', (i) => { i.value = 'podcast'; i.dispatchEvent(new Event('input')); });
  const nFound = await page.$$eval('#txt-list option', (o) => o.length);
  check(nAll === 6 && nFound === 3, `Recherche d'un mot : ${nFound} passages sur ${nAll}`);
  await page.$eval('#txt-edit', (t) => { t.value = 'Bonjour et bienvenue dans le podcast À contre clichés.'; });
  await page.$eval('#txt-apply', (b) => b.click());
  await sleep(400);
  check(/corrigé/.test(await page.$eval('#txt-list', (s) => s.selectedOptions[0].textContent)), 'Correction enregistrée');
  await page.$eval('#txt-names', (c) => { c.checked = true; });
  await page.$eval('#txt-srt', (b) => b.click());
  await page.$eval('#txt-text', (b) => b.click());
  await sleep(800);
  const ex6 = join(session, 'Post-production', 'Exports');
  const srtF = fs.readdirSync(ex6).find((f) => /sous-titres\.srt$/.test(f));
  const srtTxt = srtF ? fs.readFileSync(join(ex6, srtF), 'utf8') : '';
  check(/^\ufeff?1\n\d\d:\d\d:\d\d,\d{3} --> /.test(srtTxt) && !/Sous-titrage/.test(srtTxt) && / : /.test(srtTxt), `Sous-titres .srt exportés (noms, sans la phrase inventée) : ${srtTxt.slice(0, 80).replace(/\n/g, ' ')}`);
  check(fs.readdirSync(ex6).some((f) => /texte\.txt$/.test(f)), "Texte de l'épisode exporté");
  await page.$eval('#txt-form button[value="close"]', (b) => b.click());
  // Repérer.
  await page.evaluate(() => PostUI._test.run('find'));
  await wait(() => document.querySelector('#find-dialog').open);
  v5 = await axeOn('#find-dialog');
  check(v5.length === 0, `Accessibilité de « Repérer »${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  await page.$eval('#find-run', (b) => b.click());
  await sleep(500);
  const finds = await page.$$eval('#find-list option', (o) => o.map((x) => x.textContent));
  check(finds.length > 0 && finds.some((f) => /Long silence/.test(f)), `Repérage : ${finds.length} passages (${finds.slice(0, 3).join(' | ')})`);
  const cutsBefore = (await st5()).cuts.length;
  await page.$eval('#find-shorten-all', (b) => b.click());
  await sleep(500);
  check((await st5()).cuts.length >= cutsBefore + 1, 'Tous les longs silences raccourcis en une action');
  await page.$eval('#find-form button[value="close"]', (b) => b.click());
  await page.$eval('#post-undo', (b) => b.click());
  await sleep(300);
  check((await st5()).cuts.length === cutsBefore, 'Annuler : hésitations rétablies');
  // Audiodescription : une piste marquée, export audio avec version audiodécrite en plus.
  const adId = (await st5()).tracks.find((t) => t.kind !== 'video' && (t.anchor === undefined || t.anchor === null) && t.included !== false).id;
  await page.evaluate((id) => PostUI._test.run('ad-toggle', id), adId);
  check((await st5()).tracks.find((t) => t.id === adId).ad === true, 'Piste marquée comme audiodescription');
  await page.evaluate(() => PostUI.menu('export'));
  await wait(() => document.querySelector('#post-export-dialog').open);
  check(await page.$eval('#exp-ad-extra', (c) => c.checked && !c.disabled), 'Export : version audiodécrite proposée');
  await page.$eval('#exp-what-mix', (r) => r.click());
  await page.$eval('#exp-go', (b) => b.click());
  await page.waitForFunction(() => [...document.querySelectorAll('#post-exports > li')].some((li) => /Terminé|Erreur/.test((li.querySelector('.exp-status') || {}).textContent || '') && /audiodécrit/.test(li.textContent)), { timeout: 120000, polling: 500 });
  check(fs.readdirSync(ex6).some((f) => /podcast audiodécrit\.mp3$/.test(f)), 'Version audiodécrite créée en plus');
  await page.evaluate((id) => PostUI._test.run('ad-toggle', id), adId);
  // Vidéo avec sous-titres incrustés et fichier .srt.
  await page.evaluate(() => PostUI.menu('export-video'));
  await wait(() => document.querySelector('#post-video-dialog').open);
  await page.$eval('#vx-aspect', (s) => { s.value = '16:9'; s.dispatchEvent(new Event('change')); });
  await page.$eval('#vx-subs', (s) => { s.value = 'burn-file'; s.dispatchEvent(new Event('change')); });
  check(/Incrustés/.test(await page.$eval('#vx-subs-help', (p) => p.textContent)), 'Explication du choix des sous-titres');
  await page.$eval('#vx-res', (s) => { s.value = '480'; s.dispatchEvent(new Event('change')); });
  const nLi = await page.$$eval('#post-exports li', (l) => l.length);
  await page.$eval('#vx-go', (b) => b.click());
  await page.waitForFunction((n) => { const lis = [...document.querySelectorAll('#post-exports li')]; return lis.length > n && /Terminé|Erreur/.test(lis[0].querySelector('.exp-status').textContent); }, { timeout: 400000, polling: 1000 }, nLi);
  const vsStatus = await page.$eval('#post-exports li', (li) => li.textContent);
  check(/Terminé et vérifié/.test(vsStatus), `Vidéo sous-titrée : ${vsStatus.slice(0, 200)}`);
  check(fs.readdirSync(ex6).filter((f) => /\.srt$/.test(f)).length >= 2, 'Fichier .srt à côté de la vidéo');

  // ===== Étape 7 : aide =====
  const axe7 = (sel) => page.evaluate(async (x) => {
    const r = await window.axe.run(document.querySelector(x), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'], rules: { region: { enabled: false } } });
    return r.violations.map((v) => `${v.id} (${v.nodes.length}) : ${v.help} → ${v.nodes[0].target}`);
  }, sel);
  await page.evaluate(() => window.AppMenu('manual'));
  await wait(() => document.querySelector('#manual-dialog').open);
  let v7 = await axe7('#manual-dialog');
  check(v7.length === 0, `Accessibilité du manuel${v7.length ? ' → ' + v7.join(' | ') : ''}`);
  const nToc = await page.$$eval('#man-toc option', (o) => o.length);
  await page.$eval('#man-search', (i) => { i.value = 'sous-titres'; i.dispatchEvent(new Event('input')); });
  const man = await page.evaluate(() => ({ n: document.querySelectorAll('#man-toc option').length, marks: document.querySelectorAll('#man-content mark').length, count: document.querySelector('#man-count').textContent }));
  check(nToc >= 15 && man.n >= 1 && man.n < nToc && man.marks > 0, `Manuel : ${nToc} sections, recherche « sous-titres » : ${man.count} (${man.marks} surlignés)`);
  await page.$eval('#manual-dialog form button[value="close"]', (b) => b.click());
  // F1 dans une fenêtre : la bonne page du manuel.
  await page.evaluate(() => PostUI._test.run('find'));
  await wait(() => document.querySelector('#find-dialog').open);
  await page.evaluate(() => window.AppMenu('help-context'));
  await wait(() => document.querySelector('#manual-dialog').open);
  check(/Menu Texte/.test(await page.$eval('#man-section-title', (h) => h.textContent)), `F1 dans « Repérer » : page du menu Texte (${await page.$eval('#man-section-title', (h) => h.textContent)} ; ouvertes : ${await page.evaluate(() => [...document.querySelectorAll('dialog[open]')].map((d) => d.id).join(', '))})`);
  await page.$eval('#manual-dialog form button[value="close"]', (b) => b.click());
  await page.$eval('#find-form button[value="close"]', (b) => b.click());
  // Rechercher une fonction.
  await page.evaluate(() => window.AppMenu('command-search'));
  await wait(() => document.querySelector('#cmd-dialog').open);
  v7 = await axe7('#cmd-dialog');
  check(v7.length === 0, `Accessibilité de « Rechercher une fonction »${v7.length ? ' → ' + v7.join(' | ') : ''}`);
  const nCmd = await page.$$eval('#cmd-list option', (o) => o.length);
  await page.focus('#cmd-search');
  await page.keyboard.type('audiogr');
  const cmdFound = await page.$$eval('#cmd-list option', (o) => o.map((x) => x.textContent));
  check(nCmd > 60 && cmdFound.length >= 1 && /audiogramme/i.test(cmdFound[0]), `Recherche de fonction : ${nCmd} fonctions, « audiogr » → ${cmdFound[0]}`);
  await page.keyboard.press('Enter');
  await wait(() => document.querySelector('#ag-dialog').open);
  check(true, 'Entrée lance la fonction trouvée (audiogramme)');
  await page.$eval('#ag-form button[value="cancel"]', (b) => b.click());
  // Personnaliser les raccourcis : lettre de timeline et raccourci de menu.
  await page.evaluate(() => window.AppMenu('shortcuts-edit'));
  await wait(() => document.querySelector('#keys-dialog').open);
  v7 = await axe7('#keys-dialog');
  check(v7.length === 0, `Accessibilité des raccourcis${v7.length ? ' → ' + v7.join(' | ') : ''}`);
  await page.$eval('#keys-list', (s) => { s.value = 'key:marker'; });
  await page.$eval('#keys-change', (b) => b.click());
  await wait(() => document.activeElement && document.activeElement.id === 'keys-capture');
  await page.keyboard.press('KeyQ');
  await sleep(300);
  check(/Q/.test(await page.$eval('#keys-status', (p) => p.textContent)), `Lettre changée : ${await page.$eval('#keys-status', (p) => p.textContent)}`);
  await page.$eval('#keys-list', (s) => { s.value = 'post:find'; });
  await page.$eval('#keys-change', (b) => b.click());
  await wait(() => document.activeElement && document.activeElement.id === 'keys-capture');
  await page.keyboard.down('Control'); await page.keyboard.down('Alt'); await page.keyboard.press('KeyK'); await page.keyboard.up('Alt'); await page.keyboard.up('Control');
  await sleep(500);
  const cmds7 = await page.evaluate(() => studio.commands());
  check(cmds7.find((c) => c.action === 'post:find').accelerator === 'CmdOrCtrl+Alt+K', 'Raccourci de menu changé (Ctrl + Alt + K pour Repérer), menu reconstruit');
  await page.$eval('#keys-form button[value="close"]', (b) => b.click());
  const mBefore = (await st5()).markers.length;
  await focusLane('master');
  await key('q');
  await sleep(300);
  check((await st5()).markers.length === mBefore + 1, 'La nouvelle lettre Q pose un marqueur');
  await page.evaluate(() => window.AppMenu('shortcuts'));
  await wait(() => document.querySelector('#shortcuts-dialog').open);
  check(/Ctrl \+ Alt \+ K/.test(await page.$eval('#shortcuts-list', (d) => d.textContent)), 'La liste des raccourcis montre les raccourcis personnalisés');
  await page.evaluate(() => document.querySelector('#shortcuts-dialog').close());
  await page.evaluate(() => window.AppMenu('shortcuts-edit'));
  await wait(() => document.querySelector('#keys-dialog').open);
  await page.$eval('#keys-reset', (b) => b.click());
  await sleep(400);
  const cmds8 = await page.evaluate(() => studio.commands());
  check(cmds8.find((c) => c.action === 'post:find').accelerator === 'CmdOrCtrl+Alt+D' && (await page.evaluate(() => PostUI.keymap().find((k) => k.id === 'marker').key)) === 'M', "Tout remis d'origine");
  await page.$eval('#keys-form button[value="close"]', (b) => b.click());

  // ===== Exporter le projet complet =====
  const pkgDest = join(tmp, 'cle-usb');
  fs.mkdirSync(pkgDest, { recursive: true });
  await page.evaluate((d) => PostUI._test.setPref('pkg', { dir: d, exports: false }), pkgDest);
  await page.evaluate(() => PostUI._test.run('package'));
  await page.waitForFunction(() => document.querySelector('#pkg-dialog').open && /fichiers/.test(document.querySelector('#pkg-summary').textContent), { timeout: 15000, polling: 200 });
  v7 = await axe7('#pkg-dialog');
  check(v7.length === 0, `Accessibilité de l'export du projet complet${v7.length ? ' → ' + v7.join(' | ') : ''}`);
  check(/\d+ fichiers, .*à copier/.test(await page.$eval('#pkg-summary', (p) => p.textContent)), `Taille annoncée : ${await page.$eval('#pkg-summary', (p) => p.textContent)}`);
  await page.$eval('#pkg-go', (b) => b.click());
  await page.waitForFunction(() => /créé|impossible|Pas assez/.test(document.querySelector('#pkg-summary').textContent), { timeout: 120000, polling: 500 });
  const pkgTxt = await page.$eval('#pkg-summary', (p) => p.textContent);
  const pkgDir = fs.readdirSync(pkgDest).map((n) => join(pkgDest, n))[0];
  const pkgProj = pkgDir && join(pkgDir, 'Post-production', 'projet.json');
  let allThere = false;
  if (pkgProj && fs.existsSync(pkgProj)) {
    const PP = require(join(root, 'app/lib/post/project.js'));
    const pj = JSON.parse(fs.readFileSync(pkgProj, 'utf8'));
    allThere = pj.tracks.every((t) => (/^\.cache\//.test(t.file) || fs.existsSync(PP.trackPath(pkgProj, t.file))) && (!t.video || fs.existsSync(PP.trackPath(pkgProj, t.video))));
  }
  check(/Projet complet créé/.test(pkgTxt) && allThere && fs.existsSync(join(pkgDir, 'LISEZ-MOI.txt')) && !fs.existsSync(join(pkgDir, 'Post-production', '.cache')), `Projet complet exporté, tous les fichiers présents (${pkgTxt.slice(0, 120)})`);
  await page.$eval('#pkg-form button[value="close"]', (b) => b.click());


  // ===== Interface allégée : icônes, panneaux, timelines, modifications, suite, générique =====
  const cfgNow = () => JSON.parse(fs.readFileSync(join(userData, 'reglages.json'), 'utf8')).post || {};
  const unnamed = await page.$$eval('.ib', (bs) => bs.filter((b) => !b.getAttribute('aria-label') || !b.dataset.tip).map((b) => b.id || b.className));
  check(unnamed.length === 0, `Boutons à icônes : nom complet et info-bulle sur chacun${unnamed.length ? ' → ' + unnamed.join(', ') : ''}`);
  check(await page.evaluate(() => !document.querySelector('#post-dock').textContent.includes('Raccourcis')), "Plus de liste de raccourcis ni de barre de boutons en double dans la fenêtre");
  await page.focus('#post-back');
  await key('Tab');
  const tip = await page.evaluate(() => { const t = document.getElementById('ui-tip'); return t && !t.hidden ? t.textContent : ''; });
  check(tip === await page.$eval('#post-play', (b) => b.getAttribute('aria-label')), `Info-bulle au passage du clavier : « ${tip} »`);
  await page.evaluate(() => PostUI.menu('toggle-labels'));
  await sleep(500);
  check(await page.evaluate(() => document.body.classList.contains('labels-text')) && cfgNow().labels === 'text', 'Affichage : icônes et texte (mémorisé)');
  await page.evaluate(() => PostUI.menu('toggle-labels'));
  await page.evaluate(() => PostUI.menu('toggle-transport'));
  await sleep(500);
  check(await page.evaluate(() => !document.querySelector('#post-dock [data-panel="transport"]')) && cfgNow().transport === false, 'Barre de lecture masquée (mémorisé)');
  await page.evaluate(() => PostUI.menu('toggle-transport'));
  await sleep(300);
  const tH = await page.$eval('#post-dock .transport-panel', (e) => e.getBoundingClientRect().height);
  check(tH > 0 && tH < 90, `Barre de lecture réaffichée, compacte (${Math.round(tH)} px)`);
  // Réglages dans une fenêtre à part.
  await page.evaluate(() => PostUI.menu('settings'));
  await wait(() => document.querySelector('#post-settings-dialog').open);
  const setViol = await page.evaluate(async () => {
    const r = await window.axe.run(document.querySelector('#post-settings-dialog'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'], rules: { region: { enabled: false } } });
    return r.violations.map((v) => `${v.id} : ${v.help} → ${v.nodes[0].target}`);
  });
  check(setViol.length === 0, `Réglages de la post-production (fenêtre)${setViol.length ? ' → ' + setViol.join(' | ') : ''}`);
  await page.$eval('#post-settings-dialog button[value="close"]', (b) => b.click());
  // Panneaux : clavier (F6), séparations au clavier, déplacement, mémorisation, retour d'origine.
  await focusLane('master');
  await page.evaluate(() => PostUI.menu('panel-next'));
  await sleep(200);
  const inPanel = await page.evaluate(() => { const p = document.activeElement.closest('.panel'); return p ? p.dataset.panel : ''; });
  check(inPanel && inPanel !== 'timelines', `F6 : panneau suivant (${inPanel})`);
  const spl = await page.$('.dock-splitter');
  await spl.focus();
  const v0 = await spl.evaluate((e) => +e.getAttribute('aria-valuenow'));
  await key('ArrowRight');
  const v1 = await spl.evaluate((e) => +e.getAttribute('aria-valuenow'));
  check(v1 === v0 + 5, `Séparation réglée au clavier (${v0} % → ${v1} %)`);
  await page.evaluate(() => Layout.movePanel('exports', { edge: 'left' }));
  await sleep(1000);
  const lay = cfgNow().layouts || {};
  check(lay.single && JSON.stringify(lay.single.tree).includes('exports') && (await page.evaluate(() => document.querySelector('#post-dock .dock-split').firstElementChild.dataset.panel)) === 'exports', 'Panneau déplacé à gauche, disposition « un écran » mémorisée');
  await page.evaluate(() => PostUI.menu('layout:montage'));
  await sleep(300);
  check(await page.evaluate(() => document.querySelector('#post-dock .dock-split').firstElementChild.dataset.panel) === 'transport', "Retour à la disposition d'origine");
  // Panneau détaché dans sa propre fenêtre, puis écran « débranché » : il revient tout seul.
  await page.evaluate(() => PostUI.menu('detach:exports'));
  await sleep(1500);
  const detached = await page.evaluate(() => Layout.windows().length === 1 && !!Layout.windows()[0].document.getElementById('post-exports') && !document.querySelector('#post-dock #post-exports'));
  check(detached, 'Panneau « Exports » détaché dans sa propre fenêtre');
  await page.evaluate(() => Layout._displays([{ bounds: { x: 0, y: 0, width: 300, height: 300 }, workArea: { x: 0, y: 0, width: 300, height: 300 } }]));
  await sleep(800);
  check(await page.evaluate(() => Layout.windows().length === 0 && !!document.querySelector('#post-dock #post-exports')) && /remis dans la fenêtre principale/.test(await announcedAll()), "Écran absent : le panneau revient dans la fenêtre principale (pas de fenêtre fantôme), annoncé");
  await page.evaluate(() => Layout._displays([{ bounds: { x: 0, y: 0, width: 1600, height: 1000 }, workArea: { x: 0, y: 0, width: 1600, height: 1000 } }]));
  // Timelines : hauteur propre à chacune, ajustement à la fenêtre, règle graduée.
  await focusLane('master');
  const hm0 = await page.$eval('.lane-body[data-lane="master"]', (b) => b.clientHeight);
  await key('ArrowDown', ['Alt']);
  const hm1 = await page.$eval('.lane-body[data-lane="master"]', (b) => b.clientHeight);
  const ho = await page.$$eval('.lane:not(.master) .lane-body', (bs) => bs.map((b) => b.clientHeight).join(','));
  check(hm1 > hm0, `Alt + flèche bas : seule la timeline générale grandit (${hm0} → ${hm1} px ; autres : ${ho})`);
  const rulerDrawn = await page.evaluate(() => {
    const c = document.querySelector('.lane-body[data-lane="master"] canvas');
    const g = c.getContext('2d');
    const y = c.height - 3;
    let dark = 0;
    for (let x = 0; x < c.width; x += 1) { const d = g.getImageData(x, y, 1, 1).data; if (d[0] + d[1] + d[2] < 300) dark++; }
    return dark;
  });
  check(rulerDrawn >= 3, `Règle graduée dessinée en bas de la timeline (${rulerDrawn} graduations/pixels)`);
  await page.evaluate(() => PostUI.menu('toggle-compact'));
  await page.evaluate(() => PostUI.menu('fit-heights'));
  await sleep(500);
  const nLanes = await page.$$eval('.lane', (l) => l.length);
  const fitOk = await page.$eval('#post-lanes', (b) => b.scrollHeight <= b.clientHeight + 2);
  check(fitOk || /au minimum de hauteur/.test(await announced()), `Ajuster toutes les timelines à la fenêtre (${nLanes} timelines, mode compact) : ${fitOk ? 'tout est visible sans défiler' : 'minimum atteint, annoncé'}`);
  await page.evaluate(() => PostUI.menu('toggle-compact'));
  // Générique inséré depuis la timeline générale : appliqué aux timelines incluses.
  let p9 = (await state()).project;
  const gen9 = p9.tracks.find((t) => t.name === 'Générique de début');
  const recIds = p9.tracks.filter((t) => ['Justine', 'Théo', "Plan de l'orateur"].includes(t.name)).map((t) => t.id);
  check(gen9 && Array.isArray(gen9.targets) && recIds.every((id) => gen9.targets.includes(id)), 'Générique : appliqué à toutes les timelines incluses (vidéo : image et son ; audio : son)');
  // Liste des modifications, navigation entre modifications, retrait d'une seule.
  await page.evaluate(() => PostUI._test.setPlayhead(0));
  await focusLane('master');
  await key(']');
  check(/Insertion|Coupe|Silence|Superposition/.test(await announced()), `] : modification suivante annoncée (${(await announced()).slice(0, 90)})`);
  await page.evaluate(() => PostUI.menu('changes'));
  await wait(() => document.querySelector('#post-changes-dialog').open && document.querySelectorAll('#post-changes-list option').length > 0);
  const chViol = await page.evaluate(async () => {
    const r = await window.axe.run(document.querySelector('#post-changes-dialog'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'], rules: { region: { enabled: false } } });
    return r.violations.map((v) => `${v.id} : ${v.help} → ${v.nodes[0].target}`);
  });
  check(chViol.length === 0, `Accessibilité de la liste des modifications${chViol.length ? ' → ' + chViol.join(' | ') : ''}`);
  const nGaps9 = p9.gaps.length;
  await page.$eval('#post-changes-list', (s) => { const o = [...s.options].find((x) => /Insertion de « Générique de début »/.test(x.textContent)); s.value = o.value; s.focus(); });
  await key('Delete');
  p9 = (await state()).project;
  check(p9.gaps.length === nGaps9 - 1 && !p9.tracks.some((t) => t.name === 'Générique de début'), 'Suppr : seule cette insertion est retirée, la suite revient en place');
  await page.$eval('#post-changes-dialog button[value="close"]', (b) => b.click());
  await page.$eval('#post-undo', (b) => b.click());
  await sleep(300);
  p9 = (await state()).project;
  check(p9.gaps.length === nGaps9 && p9.tracks.some((t) => t.name === 'Générique de début'), 'Annuler remet l’insertion');
  // Ajouter une séance à la suite (après un arrêt) : rattachement par le prénom, vérification, ajout.
  const s2 = join(recDir, '2026-12-03_10h20_AContreCliches');
  fs.mkdirSync(s2, { recursive: true });
  for (const [nm, vars] of [['Justine', ['brut', 'filtre']], ['Théo', ['filtre']], ['Inès', ['filtre']]]) {
    for (const v of vars) { const w = new WavWriter(join(s2, `2026-12-03_AContreCliches_${nm}_${v}.wav`), 48000); w.write(0, va.subarray(0, 48000)); w.close(); }
  }
  const durA = (await state()).project ? await page.evaluate(() => document.querySelector('#post-duration').textContent) : '';
  await page.evaluate(() => PostUI.menu('append'));
  await wait(() => document.querySelector('#post-append-dialog').open);
  await page.evaluate((files) => PostUI._test.appendPick('files', files), fs.readdirSync(s2).map((f) => join(s2, f)));
  await wait(() => !document.querySelector('#post-append-review').hidden);
  const targets = await page.$$eval('#post-append-list select', (ss) => ss.map((x) => x.selectedOptions[0].textContent).join(' | '));
  check(/Timeline « Justine »/.test(targets) && /Timeline « Théo »/.test(targets) && /Nouvelle timeline/.test(targets), `Fichiers rattachés par prénom : ${targets}`);
  const apViol = await page.evaluate(async () => {
    const r = await window.axe.run(document.querySelector('#post-append-dialog'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'], rules: { region: { enabled: false } } });
    return r.violations.map((v) => `${v.id} : ${v.help} → ${v.nodes[0].target}`);
  });
  check(apViol.length === 0, `Accessibilité de « Ajouter à la suite »${apViol.length ? ' → ' + apViol.join(' | ') : ''}`);
  await page.$eval('#post-append-go', (b) => b.click());
  await page.waitForFunction(() => !document.querySelector('#post-append-dialog').open, { timeout: 120000, polling: 500 });
  const p10 = (await state()).project;
  const jt = p10.tracks.find((t) => t.name === 'Justine');
  check(/suite/.test(jt.file) && /suite/.test(jt.variants.brut) && p10.tracks.some((t) => t.name === 'Inès'), `Suite ajoutée : Justine prolongée (versions brute et filtrée), Inès en nouvelle timeline`);
  await wait(() => PostUI._state().analyses.every(([, ok]) => ok));
  const durB = await page.evaluate(() => document.querySelector('#post-duration').textContent);
  check(durB !== durA, `Durée du montage prolongée (${durA} → ${durB})`);
  await page.$eval('#post-undo', (b) => b.click());
  await sleep(400);
  check(!(await state()).project.tracks.some((t) => t.name === 'Inès'), 'Annuler retire la suite en une fois');


  // ===== Montage par le texte, extraits, Chef assistant, modèles, coupes adoucies, YouTube =====
  await wait(() => !!document.querySelector('#post-dock #post-te-text') && document.querySelector('#post-te-text').value.length > 10);
  const teText = await page.$eval('#post-te-text', (t) => t.value);
  check(/bienvenue/.test(teText) && / : /.test(teText), `Montage par le texte : panneau affiché (${teText.slice(0, 70).replace(/\n/g, ' ')}…)`);
  v5 = await axeOn('#post-text-panel');
  check(v5.length === 0, `Accessibilité du montage par le texte${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  const nPod = (teText.match(/podcast/g) || []).length;
  const cutsTe = (await st5()).cuts.length;
  await page.$eval('#post-te-text', (t) => { const i = t.value.indexOf('podcast'); t.focus(); t.setSelectionRange(i, i + 7); });
  await key('Delete');
  await sleep(500);
  const teText2 = await page.$eval('#post-te-text', (t) => t.value);
  check((await st5()).cuts.length > cutsTe && (teText2.match(/podcast/g) || []).length < nPod && /Coupé|Coupe par le texte/.test(await announced()), `Suppr sur un mot sélectionné : coupé sur toutes les pistes (${(await announced()).slice(0, 80)})`);
  await page.$eval('#post-undo', (b) => b.click());
  await sleep(400);
  check((await st5()).cuts.length === cutsTe && ((await page.$eval('#post-te-text', (t) => t.value)).match(/podcast/g) || []).length === nPod, 'Annuler : le mot revient dans le texte et le son');
  await page.evaluate(() => PostUI.menu('cut-fillers'));
  await sleep(400);
  check(/hésitation/.test(await announced()), `Couper toutes les hésitations : ${(await announced()).slice(0, 90)}`);
  if ((await st5()).cuts.length > cutsTe) { await page.$eval('#post-undo', (b) => b.click()); await sleep(300); }
  await page.evaluate(() => PostUI.menu('toggle-text-edit'));
  await sleep(300);
  check(await page.evaluate(() => !document.querySelector('#post-dock #post-te-text')) && cfgNow().textEdit === false, 'Montage par le texte désactivable (option retenue)');
  await page.evaluate(() => PostUI.menu('toggle-text-edit'));
  await sleep(300);
  // Extrait pour les réseaux depuis le texte.
  await page.$eval('#post-te-text', (t) => { const i = t.value.indexOf('Bonjour'); t.focus(); t.setSelectionRange(i, i + 30); });
  await page.evaluate(() => PostUI.menu('clip'));
  await wait(() => document.querySelector('#post-video-dialog').open);
  const clipUi = await page.evaluate(() => ({ sel: document.querySelector('#vx-range-sel').checked, aspect: document.querySelector('#vx-aspect').value, subs: document.querySelector('#vx-subs').value, title: document.querySelector('#vx-title-input').value }));
  check(clipUi.sel && clipUi.aspect === '9:16' && clipUi.subs === 'burn' && /extrait/.test(clipUi.title), `Extrait pour les réseaux : sélection, vertical 9:16, sous-titres incrustés (${clipUi.title})`);
  await page.$eval('#vx-form', (f) => f.closest('dialog').close());
  // Chef assistant.
  check(await page.$eval('#chef-btn', (b) => /Chef assistant/.test(b.textContent) && /Chef assistant/.test(b.getAttribute('aria-label')) && !!b.querySelector('img[alt=""]')), 'Bouton « Chef assistant » (logo + nom) en haut de la fenêtre');
  await page.$eval('#chef-btn', (b) => b.click());
  await wait(() => document.querySelector('#chef-dialog').open && document.activeElement.id === 'chef-input');
  await page.type('#chef-input', 'comment enlever un bout ?');
  await key('Enter');
  await sleep(300);
  const chef1 = await page.$eval('#chef-log', (l) => l.lastElementChild.textContent);
  check(/[Cc]oup/.test(chef1) && /Ouvrir le manuel/.test(chef1), `Chef assistant comprend « enlever un bout » : ${chef1.slice(0, 160)}`);
  await page.type('#chef-input', 'je voudrais voir la liste des modifs');
  await key('Enter');
  await sleep(300);
  const chef2 = await page.$eval('#chef-log', (l) => l.lastElementChild.textContent);
  check(/Liste des modifications/.test(chef2) && /Lancer/.test(chef2), `Chef assistant propose la fonction et son raccourci : ${chef2.slice(0, 160)}`);
  v5 = await axeOn('#chef-dialog');
  check(v5.length === 0, `Accessibilité du Chef assistant${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  await page.evaluate(() => [...document.querySelectorAll('#chef-log .chef-msg:last-child button')].find((b) => /Lancer : Liste des modifications/.test(b.textContent)).click());
  await wait(() => !document.querySelector('#chef-dialog').open && document.querySelector('#post-changes-dialog').open);
  check(true, '« Lancer » ouvre la fonction (Liste des modifications)');
  await page.$eval('#post-changes-dialog button[value="close"]', (b) => b.click());
  // Modèles d'épisode.
  await page.evaluate(() => PostUI.menu('templates'));
  await wait(() => document.querySelector('#tpl-dialog').open);
  v5 = await axeOn('#tpl-dialog');
  check(v5.length === 0, `Accessibilité des modèles d'épisode${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  check(/début : /.test(await page.$eval('#tpl-summary', (p) => p.textContent)), `Modèle tiré du projet : ${await page.$eval('#tpl-summary', (p) => p.textContent)}`);
  await page.$eval('#tpl-name', (i) => { i.value = 'Épisode classique'; });
  await page.$eval('#tpl-save', (b) => b.click());
  await wait(() => document.querySelectorAll('#tpl-list option').length === 1);
  const nTr = (await st5()).tracks.length;
  const hLen = await page.evaluate(() => PostUI._state().history || 0);
  await page.$eval('#tpl-auto', (c) => c.click());
  await sleep(200);
  check(JSON.parse(fs.readFileSync(join(userData, 'reglages.json'), 'utf8')).episodeTemplateAuto, 'Modèle appliqué automatiquement aux nouvelles séances (retenu)');
  await page.$eval('#tpl-apply', (b) => b.click());
  await page.waitForFunction(() => /Modèle d'épisode « Épisode classique »/.test(document.querySelector('#post-undo').getAttribute('aria-label')), { timeout: 30000, polling: 300 });
  const nTr2 = (await st5()).tracks.length;
  check(nTr2 > nTr && /Annuler : Modèle d'épisode/.test(await page.$eval('#post-undo', (b) => b.getAttribute('aria-label'))), `Modèle appliqué en une seule étape (${nTr2 - nTr} fichier(s) ajouté(s))`);
  await page.$eval('#post-undo', (b) => b.click());
  await sleep(400);
  check((await st5()).tracks.length === nTr, 'Annuler retire tout le modèle en une fois');
  void hLen;
  // Coupes adoucies.
  await page.evaluate(() => PostUI.menu('smooth-cuts'));
  await sleep(200);
  check(((await st5()).vfx || {}).transition && (await st5()).vfx.transition.kind === 'smooth', 'Coupes adoucies activées (export vidéo)');
  await page.evaluate(() => PostUI.menu('smooth-cuts'));
  // YouTube.
  await page.evaluate(() => PostUI.menu('youtube'));
  await wait(() => document.querySelector('#yt-dialog').open);
  v5 = await axeOn('#yt-dialog');
  check(v5.length === 0, `Accessibilité de « Publier sur YouTube »${v5.length ? ' → ' + v5.join(' | ') : ''}`);
  check(/Pas encore reliée/.test(await page.$eval('#yt-conn', (p) => p.textContent)) && await page.$eval('#yt-go', (b) => b.disabled), 'YouTube : pas encore reliée, « Publier » inactif');
  await page.$eval('#yt-client-id', (i) => { i.value = 'pas-un-identifiant'; });
  await page.$eval('#yt-save-setup', (b) => b.click());
  await sleep(200);
  check(/apps\.googleusercontent\.com/.test(await announced()), 'Identifiant client vérifié');
  await page.$eval('#yt-client-id', (i) => { i.value = '123-test.apps.googleusercontent.com'; });
  await page.$eval('#yt-client-secret', (i) => { i.value = 'GOCSPX-valeur-de-test-0123456789'; });
  await page.$eval('#yt-save-setup', (b) => b.click());
  await sleep(300);
  const ytCfg = fs.readFileSync(join(userData, 'reglages.json'), 'utf8');
  check(/Pas encore connectée/.test(await page.$eval('#yt-conn', (p) => p.textContent)) && /"ytClientSecret": \{\s*"(enc|plain)"/.test(ytCfg), `Projet Google enregistré, code secret rangé comme les autres secrets (${/"enc"/.test(ytCfg) ? 'chiffré' : 'trousseau du système absent dans ce test : en clair, comme les jetons Cloudflare'})`);
  check(/Chapitres :\n00:00/.test(await page.$eval('#yt-desc', (t) => t.value)), 'Description YouTube avec les chapitres');
  await page.$eval('#yt-form button[value="close"]', (b) => b.click());

  // Rapport de diagnostic.
  await page.evaluate(() => PostUI.menu('diagnostic'));
  await wait(() => document.querySelector('#post-report-dialog').open && /Théo/.test(document.querySelector('#post-report-text').value));
  check(true, 'Rapport de diagnostic affiché (projet, pistes, journal)');
  await page.$eval('#post-report-dialog form button', (b) => b.click());

  check(fs.statSync(join(session, '2026-12-03_AContreCliches_Théo_filtre.wav')).mtimeMs === origBefore, 'Fichiers d\'origine jamais modifiés');
  check(fs.existsSync(join(session, 'Post-production', 'journal.txt')), 'Journal de post-production écrit');
  check(errors.length === 0, `Aucune erreur dans la fenêtre${errors.length ? ' : ' + errors.join(' | ') : ''}`);
  console.log(`  Durée de la séance factice : ${totalSec.toFixed(1)} s`);
} catch (e) {
  check(false, e.message);
} finally {
  try { if (electron) await electron.disconnect(); } catch (e) { /* ignore */ }
  app.kill('SIGKILL');
}
console.log(failures ? `\n${failures} échec(s).` : '\nTest de la post-production réussi.');
process.exit(failures ? 1 : 0);
