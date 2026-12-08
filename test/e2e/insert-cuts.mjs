// Cas signalé par Justine (08/12) : coupes faites d'abord (0:44 → 1:10, 1:25 → 1:45), puis un
// générique de la bibliothèque et une vidéo d'intro insérés au début. Les coupes doivent suivre
// le podcast (décalées de la durée insérée), pas rester aux mêmes minutes de la timeline.
// Usage (Linux) : xvfb-run -a node test/e2e/insert-cuts.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const { WavWriter } = require(join(root, 'app/lib/wav.js'));
const ff = require(join(root, 'app/lib/post/ffmpeg.js')).ffmpegPath();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label) => { console.log(`${ok ? 'OK  ' : 'ÉCHEC'} ${label}`); if (!ok) failures++; };

// Séance de 150 s : chaque échantillon vaut (temps dans le fichier) / 1000 → on lit ce qui est joué.
const SEC = 150, RATE = 48000;
const tmp = fs.mkdtempSync(join(os.tmpdir(), 'acc-inscut-'));
const recDir = join(tmp, 'enregistrements');
const session = join(recDir, '2026-12-08_10h00_AContreCliches');
fs.mkdirSync(session, { recursive: true });
for (const name of ['Justine', 'Invite']) {
  const x = new Float32Array(SEC * RATE);
  for (let i = 0; i < x.length; i++) x[i] = 0.02 + (i / RATE) / 1000;
  for (const v of ['brut', 'filtre']) { const w = new WavWriter(join(session, `2026-12-08_AContreCliches_${name}_${v}.wav`), RATE); w.write(0, x); w.close(); }
}
const ramp = (file, sec) => { const x = new Float32Array(sec * RATE); for (let i = 0; i < x.length; i++) x[i] = 0.02 + (i / RATE) / 1000; const w = new WavWriter(file, RATE); w.write(0, x); w.close(); return file; };
const mk = (file, sec, src) => {
  const aud = ramp(join(tmp, 'son-' + Math.random().toString(36).slice(2) + '.wav'), sec);
  const r = spawnSync(ff, ['-hide_banner', '-y', '-f', 'lavfi', '-i', `${src}=s=640x360:r=30:d=${sec}`, '-i', aud,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s24le', '-shortest', file]);
  if (r.status !== 0) throw new Error(String(r.stderr));
  return file;
};
mk(join(session, '2026-12-08_AContreCliches_orateur.mkv'), SEC, 'testsrc2');
const src = join(tmp, 'sources'); fs.mkdirSync(src);
// Intro enregistrée avec l'app (onglet Production) : MKV écrit en direct, sans durée dans l'en-tête.
const intro = join(src, 'Introduction du sujet.mkv');
{
  const aud = ramp(join(tmp, 'son-intro.wav'), 90);
  const r = spawnSync(ff, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'smptebars=s=640x360:r=30:d=90', '-i', aud, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s24le', '-shortest', '-f', 'matroska', '-'], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(String(r.stderr));
  fs.writeFileSync(intro, r.stdout);
}
const generique = mk(join(src, 'Generique.mov'), 30, 'rgbtestsrc');

const userData = join(tmp, 'config', 'A contre cliche Studio');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(join(userData, 'reglages.json'), JSON.stringify({ recordingsDir: recDir, hostName: 'Justine', notesSeen: 'post-production-2026-12-c' }));

const app = spawn(join(root, 'node_modules/electron/dist/electron'), ['.', '--no-sandbox', '--remote-debugging-port=9336'], { cwd: root, env: { ...process.env, XDG_CONFIG_HOME: join(tmp, 'config') }, stdio: 'ignore' });
let electron;
try {
  for (let i = 0; i < 30 && !electron; i++) { try { electron = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9336', defaultViewport: null }); } catch { await sleep(1000); } }
  let page = null;
  for (let i = 0; i < 20 && !page; i++) { page = (await electron.pages()).find((p) => p.url().endsWith('index.html')); if (!page) await sleep(500); }
  page.on('pageerror', (e) => console.log('[app] erreur :', e.message));
  const wait = (fn, ...a) => page.waitForFunction(fn, { timeout: 60000, polling: 300 }, ...a);
  const st = () => page.evaluate(() => PostUI._state());
  const key = async (k, mods = []) => { for (const m of mods) await page.keyboard.down(m); await page.keyboard.press(k); for (const m of mods.slice().reverse()) await page.keyboard.up(m); await sleep(60); };

  await page.waitForSelector('#tab-post');
  await page.evaluate(() => { const d = document.querySelector('#notes-dialog'); if (d && d.open) d.close(); });
  await page.$eval('#tab-post', (b) => b.click());
  await wait(() => document.querySelectorAll('#post-sessions button').length > 0);
  await page.$eval('#post-sessions button', (b) => b.click());
  await wait(() => PostUI._state().project && PostUI._state().analyses.length >= 2 && PostUI._state().analyses.every(([, ok]) => ok));

  // Ce qu'on entend sur la piste de Justine à un instant du montage (temps dans le fichier, en s).
  const heard = (tl, who = 'Justine') => page.evaluate(async (tl, who) => {
    const s = PostUI._state();
    const t = s.project.tracks.find((x) => new RegExp(who).test(x.name));
    const buf = new Float32Array(await studio.post.render({ tracks: [{ id: t.id, name: t.name, file: t.file, gainDb: 0, silences: [], denoise: [], anchor: t.anchor === undefined || t.anchor === null ? undefined : t.anchor, offset: t.offset || 0, fadeIn: 0, fadeOut: 0 }], cuts: s.project.cuts, gaps: s.project.gaps || [], t0: tl, frames: 480, rate: 48000, bypass: true, key: 'test' }));
    return Math.round((buf[240] - 0.02) * 1000 * 10) / 10;
  }, tl, who);

  // Coupes de Justine : 0:44 → 1:10 puis 1:25 → 1:45 (temps du fichier).
  const cutAt = async (a, b) => {
    await page.evaluate((a) => PostUI._test.setPlayhead(a), a);
    await page.$eval('.lane-body[data-lane="master"]', (el) => el.focus());
    for (let i = 0; i < b - a; i++) await key('ArrowRight', ['Shift']);
    await key('Delete');
  };
  await cutAt(44, 70);
  await cutAt(85 - 26, 105 - 26); // 1:25 du fichier = 0:59 du montage après la première coupe
  let s = await st();
  check(JSON.stringify(s.project.cuts.map((c) => [c.s, c.e])) === JSON.stringify([[44, 70], [85, 105]]), `Coupes faites : ${JSON.stringify(s.project.cuts)}`);
  const probes = [10, 43, 45, 58, 60, 80];
  const before = [];
  for (const t of probes) before.push(await heard(t));
  check(JSON.stringify(before) === JSON.stringify([10, 43, 71, 84, 106, 126]), `Avant insertion, on entend : ${JSON.stringify(before)}`);

  // Générique ajouté à la bibliothèque comme le fait « Ajouter un générique… » (fondu enchaîné 1 s),
  // inséré au début avec le bouton rapide ; puis l'intro par « Insérer un fichier », au début, Insérer.
  await page.evaluate(async (g, i) => {
    await studio.post.libAdd('Générique', { mode: 'insert', fadeIn: '0', fadeOut: '1', xfade: '1' }, g);
    await studio.post.libAdd('Introduction', { mode: 'insert', fadeIn: '0', fadeOut: '0', xfade: '0' }, i);
  }, generique, intro);
  await page.evaluate(() => PostUI._test.run('library', 'master'));
  await wait(() => document.querySelector('#lib-dialog').open && document.querySelectorAll('#lib-list li').length === 2);
  const n0 = (await st()).project.tracks.length;
  await page.$eval('#lib-list li button', (b) => b.click()); // Insérer au début : Générique
  await wait((n) => PostUI._state().project.tracks.length === n + 1, n0);
  s = await st();
  const L1 = s.project.gaps.reduce((q, g) => q + g.e - g.s, 0);
  console.log('  après le générique :', JSON.stringify({ cuts: s.project.cuts, gaps: s.project.gaps }));
  const after1 = []; for (const t of probes) after1.push(await heard(t + L1));
  check(JSON.stringify(after1) === JSON.stringify(before), `Après le générique (${L1} s), le podcast est identique, décalé : ${JSON.stringify(after1)}`);

  await page.evaluate(() => PostUI._test.run('insert', 'master'));
  await wait(() => document.querySelector('#ins-dialog').open);
  await page.$eval('#ins-lib', (sel) => { sel.value = [...sel.options].find((o) => /Introduction/.test(o.textContent)).value; sel.dispatchEvent(new Event('change')); });
  await page.$eval('#ins-pos-start', (i) => i.click());
  await page.$eval('#ins-mode-insert', (i) => i.click());
  await page.$eval('#ins-go', (b) => b.click());
  await wait((n) => PostUI._state().project.tracks.length === n + 2, n0);
  s = await st();
  const L2 = s.project.gaps.reduce((q, g) => q + g.e - g.s, 0);
  console.log('  après l\'intro :', JSON.stringify({ cuts: s.project.cuts, gaps: s.project.gaps }));
  const after2 = []; for (const t of probes) after2.push(await heard(t + L2));
  await wait(() => PostUI._state().analyses.every(([, ok]) => ok));
  console.log('  pistes :', JSON.stringify((await st()).project.tracks.map((t) => [t.name, t.file, t.anchor])));
  const introH = [], genH = [];
  for (const t of [1, 30, 50, 75, 89]) introH.push(await heard(t, 'Introduction'));
  for (const t of [91, 100, 115]) genH.push(await heard(t, 'Générique'));
  check(JSON.stringify(introH) === JSON.stringify([1, 30, 50, 75, 89]), `Intro entendue en entier, sans coupe : ${JSON.stringify(introH)}`);
  check(JSON.stringify(genH) === JSON.stringify([1, 10, 25]), `Générique entendu en entier, sans coupe : ${JSON.stringify(genH)}`);
  check(JSON.stringify(after2) === JSON.stringify(before), `Après l'intro (${L2} s au total), le podcast est identique, décalé : ${JSON.stringify(after2)}`);

  // Déplacer l'intro juste après le générique, puis la remettre au début : le podcast ne bouge pas.
  const idOf = async (re) => (await st()).project.tracks.find((t) => new RegExp(re).test(t.name)).id;
  const introId = await idOf('Introduction'), genId = await idOf('Générique');
  await page.evaluate((a, b) => PostUI._test.run('clip-to:after:' + b, a), introId, genId);
  s = await st();
  const order = s.project.gaps.map((g) => s.project.tracks.find((t) => t.id === g.clipId).name).join(' > ');
  check(order === 'Générique > Introduction', `Intro déplacée après le générique : ${order}`);
  const mv = []; for (const t of probes) mv.push(await heard(t + L2));
  check(JSON.stringify(mv) === JSON.stringify(before), `Après le déplacement, podcast identique : ${JSON.stringify(mv)}`);
  await page.evaluate((a) => PostUI._test.run('clip-to:start', a), introId);
  s = await st();
  check(s.project.gaps[0].clipId === introId && s.project.gaps[0].s === 0, 'Intro remise tout au début');
  // Générique : superposé puis de nouveau inséré.
  await page.evaluate((a) => PostUI._test.run('clip-mode', a), genId);
  s = await st();
  check(s.project.gaps.length === 1, 'Générique passé en superposé : un seul passage inséré reste');
  await page.evaluate((a) => PostUI._test.run('clip-mode', a), genId);
  s = await st();
  const L3 = s.project.gaps.reduce((q, g) => q + g.e - g.s, 0);
  const back = []; for (const t of probes) back.push(await heard(t + L3));
  check(s.project.gaps.length === 2 && JSON.stringify(back) === JSON.stringify(before), `Générique de nouveau inséré, podcast identique : ${JSON.stringify(back)}`);

  // Erreur de Justine : une vidéo ajoutée comme « enregistrement de la séance » puis transformée en passage inséré.
  const jingle = mk(join(src, 'Jingle.mov'), 6, 'testsrc');
  const nT = (await st()).project.tracks.length;
  await page.evaluate((f) => PostUI._test.addFiles([f]), jingle);
  await wait((n) => PostUI._state().project.tracks.length === n + 1 && PostUI._state().analyses.every(([, ok]) => ok), nT);
  await sleep(1500);
  const jId = await idOf('Jingle');
  await page.evaluate((a) => PostUI._test.run('to-insert:start', a), jId);
  s = await st();
  const L4 = s.project.gaps.reduce((q, g) => q + g.e - g.s, 0);
  const jt = s.project.tracks.find((t) => t.id === jId);
  const tr4 = []; for (const t of probes) tr4.push(await heard(t + L4));
  check(jt.anchor === 0 && s.project.gaps[0].clipId === jId && Math.abs(s.project.gaps[0].e - 6) < 0.1 && JSON.stringify(tr4) === JSON.stringify(before), `Piste transformée en passage inséré au début (6 s), podcast identique : ${JSON.stringify(tr4)}`);
  await page.evaluate((a) => PostUI._test.run('clip-remove', a), jId);
  s = await st();
  check(!s.project.tracks.some((t) => t.id === jId), 'Passage retiré, la suite revient en place');

  // Projet rouvert depuis le disque : rien ne doit bouger.
  await sleep(1500);
  const disk = JSON.parse(fs.readFileSync(join(session, 'Post-production', 'projet.json'), 'utf8'));
  check(JSON.stringify(disk.cuts) === JSON.stringify(s.project.cuts), `Coupes enregistrées sur le disque : ${JSON.stringify(disk.cuts)}`);

  // Ce que montre la vidéo exportée : les morceaux d'image (mêmes calculs que l'export).
  const pieces = await page.evaluate(() => PostUI._test.videoPieces ? PostUI._test.videoPieces() : null);
  if (pieces) console.log('  morceaux vidéo :', JSON.stringify(pieces).slice(0, 600));
} catch (e) {
  console.log('ÉCHEC', e.stack || e.message); failures++;
} finally {
  try { await electron?.disconnect(); } catch {}
  app.kill('SIGKILL');
}
console.log(failures ? `${failures} échec(s)` : 'Tout est bon.');
process.exit(failures ? 1 : 0);
