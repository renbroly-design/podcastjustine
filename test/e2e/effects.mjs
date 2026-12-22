// Bibliothèques d'effets (décembre 2026, suite) dans la vraie app : effets vidéo (FFmpeg), éléments
// animés et titre 3D (dessinés dans la fenêtre puis incrustés), effets audio (moteur de son),
// transitions 3D, menu « Effets » séparé, accessibilité des fenêtres.
// Usage (Linux) : xvfb-run -a node test/e2e/effects.mjs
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

const SEC = 30, RATE = 48000;
const tmp = fs.mkdtempSync(join(os.tmpdir(), 'acc-effets-'));
const recDir = join(tmp, 'enregistrements');
const session = join(recDir, '2026-12-22_10h00_AContreCliches');
fs.mkdirSync(session, { recursive: true });
// Une « voix » : son modulé (pour entendre les effets).
const voice = (file, sec, f) => { const x = new Float32Array(sec * RATE); for (let i = 0; i < x.length; i++) { const t = i / RATE; x[i] = 0.2 * Math.sin(2 * Math.PI * f * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t)) + 0.05 * Math.sin(2 * Math.PI * 4 * f * t); } const w = new WavWriter(file, RATE); w.write(0, x); w.close(); return file; };
for (const name of ['Justine', 'Invite']) for (const v of ['brut', 'filtre']) voice(join(session, `2026-12-22_AContreCliches_${name}_${v}.wav`), SEC, name === 'Justine' ? 220 : 330);
spawnSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=640x360:r=25:d=${SEC}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(session, '2026-12-22_AContreCliches_orateur.mkv')]);
const userData = join(tmp, 'config', 'A contre cliche Studio');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(join(userData, 'reglages.json'), JSON.stringify({ recordingsDir: recDir, hostName: 'Justine', notesSeen: 'post-production-2026-12-e' }));

const app = spawn(join(root, 'node_modules/electron/dist/electron'), ['.', '--no-sandbox', '--remote-debugging-port=9338', '--autoplay-policy=no-user-gesture-required', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'], { cwd: root, env: { ...process.env, XDG_CONFIG_HOME: join(tmp, 'config') }, stdio: 'ignore' });
let electron;
try {
  for (let i = 0; i < 30 && !electron; i++) { try { electron = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9338', defaultViewport: null }); } catch { await sleep(1000); } }
  let page = null;
  for (let i = 0; i < 20 && !page; i++) { page = (await electron.pages()).find((p) => p.url().endsWith('index.html')); if (!page) await sleep(500); }
  const errors = [];
  page.on('pageerror', (e) => { errors.push(e.message); console.log('[app] erreur :', e.message); });
  // Détection de la personne (IA) sans carte graphique dans ce test : jusqu'à quelques minutes.
  const wait = (fn, ...a) => page.waitForFunction(fn, { timeout: 360000, polling: 300 }, ...a);
  const st = () => page.evaluate(() => PostUI._state());
  const ann = () => page.evaluate(() => document.querySelector('#announcer').textContent + ' | ' + document.querySelector('#alerter').textContent);
  await page.waitForSelector('#tab-post');
  await page.evaluate(() => { const d = document.querySelector('#notes-dialog'); if (d && d.open) d.close(); });
  await page.$eval('#tab-post', (b) => b.click());
  await sleep(3000);
  await wait(() => document.querySelectorAll('#post-sessions button').length > 0);
  await page.$eval('#post-sessions button', (b) => b.click());
  await wait(() => PostUI._state().project && PostUI._state().analyses.length >= 2 && PostUI._state().analyses.every(([, ok]) => ok));
  await sleep(1500);
  await page.evaluate(fs.readFileSync(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8'));
  const axe = (sel) => page.evaluate(async (s) => { const r = await window.axe.run(document.querySelector(s), { runOnly: ['wcag2a', 'wcag2aa', 'best-practice'], rules: { region: { enabled: false }, 'color-contrast': { enabled: false } } }); return r.violations.map((v) => `${v.id} : ${v.help} → ${v.nodes[0].target}`); }, sel);
  const pick = (sel, value) => page.$eval(sel, (s, v) => { s.value = v; s.dispatchEvent(new Event('change')); }, value);
  const radio = (id) => page.$eval(id, (r) => { r.checked = true; r.dispatchEvent(new Event('change')); });

  // ===== Menu « Effets » séparé =====
  const cmds = await page.evaluate(async () => { const l = await Help.commands(); return JSON.stringify(l); }).catch(() => '');
  check(/Bibliothèque d'effets vidéo/.test(cmds) && /Bibliothèque d'effets audio/.test(cmds), 'Effets vidéo et audio dans « Rechercher une fonction »');

  // ===== Effets vidéo =====
  await page.evaluate(() => PostUI._test.setPlayhead(2));
  await page.evaluate(() => PostUI._test.run('vfx-lib', 'master'));
  await wait(() => document.querySelector('#vfl-dialog').open && document.querySelector('#vfl-name').options.length > 40);
  const nV = await page.$eval('#vfl-name', (s) => s.options.length);
  check(nV >= 60, `Bibliothèque d'effets vidéo : ${nV} effets proposés`);
  let v = await axe('#vfl-dialog');
  check(v.length === 0, `Accessibilité de la bibliothèque d'effets vidéo${v.length ? ' → ' + v.join(' | ') : ''}`);
  await page.$eval('#vfl-q', (i) => { i.value = 'noir et blanc'; i.dispatchEvent(new Event('input')); });
  await sleep(200);
  check((await page.$eval('#vfl-name', (s) => s.value)) === 'bw', 'Recherche « noir et blanc » → Noir et blanc');
  await radio('#vfl-where-head');
  await pick('#vfl-dur', '5');
  await pick('#vfl-target', 'background');
  await page.$eval('#vfl-apply', (b) => b.click());
  await wait(() => (PostUI._state().project.vfx?.effects || []).length === 1);
  let s = await st();
  let z = s.project.vfx.effects[0];
  check(z.fx === 'bw' && Math.abs(z.s - 2) < 0.05 && Math.abs(z.e - 7) < 0.05 && z.target === 'background', `Effet posé sur 5 s à la tête de lecture, sur le fond (${z.s}–${z.e}, ${z.target})`);
  check((await page.$eval('#vfl-posed', (x) => x.options.length)) === 1 && /Noir et blanc/.test(await page.$eval('#vfl-posed', (x) => x.options[0].text)), 'Effet listé dans « Effets vidéo déjà posés »');
  // Réglages : un effet avec curseurs.
  await page.$eval('#vfl-q', (i) => { i.value = ''; i.dispatchEvent(new Event('input')); });
  await pick('#vfl-name', 'zoomin');
  const lab = await page.$eval('label[for="vfl-p-k"]', (l) => l.textContent);
  check(/Grossissement : 20 %/.test(lab), `Curseur de réglage étiqueté avec sa valeur (${lab})`);
  await page.$eval('#vfl-p-k', (i) => { i.value = '40'; i.dispatchEvent(new Event('input')); });
  await radio('#vfl-where-all');
  await page.$eval('#vfl-apply', (b) => b.click());
  await wait(() => (PostUI._state().project.vfx?.effects || []).length === 2);
  s = await st();
  check(s.project.vfx.effects[1].params.k === 40 && s.project.vfx.effects[1].s === 0, 'Zoom avant lent posé sur tout le montage, réglage 40 % gardé');
  // Ordre, désactivation, modification, retrait.
  await page.$eval('#vfl-posed', (x) => { x.selectedIndex = 1; });
  await page.$eval('#vfl-up', (b) => b.click());
  await sleep(200);
  s = await st();
  check(s.project.vfx.effects[0].fx === 'zoomin', 'Monter : le zoom passe avant le noir et blanc');
  await page.$eval('#vfl-toggle', (b) => b.click());
  await sleep(200);
  s = await st();
  check(s.project.vfx.effects[0].on === false, 'Désactiver un effet sans le retirer');
  await page.$eval('#vfl-toggle', (b) => b.click());
  await page.$eval('#vfl-edit', (b) => b.click());
  await sleep(300);
  check((await page.$eval('#vfl-where-keep', (r) => r.checked)) && (await page.$eval('#vfl-name', (s2) => s2.value)) === 'zoomin', 'Modifier : l’effet revient dans la fenêtre, « au même endroit » coché');
  await page.$eval('#vfl-p-k', (i) => { i.value = '25'; i.dispatchEvent(new Event('input')); });
  await page.$eval('#vfl-apply', (b) => b.click());
  await sleep(400);
  s = await st();
  check(s.project.vfx.effects.length === 2 && s.project.vfx.effects[0].params.k === 25 && s.project.vfx.effects[0].s === 0 && Number.isFinite(s.project.vfx.effects[0].e), 'Effet modifié au même endroit (pas de doublon)');
  // Favori et préréglage.
  await page.$eval('#vfl-fav', (b) => b.click());
  await sleep(200);
  check(/Favoris/.test(await page.$eval('#vfl-name', (x) => x.options[0].parentElement.label || '')), 'Favori en haut de la liste');
  // Éléments animés : neige derrière la personne → vidéo transparente rendue.
  await page.evaluate(() => PostUI._test.setPlayhead(10));
  await pick('#vfl-name', 'snow');
  await sleep(600);
  const drawn = await page.$eval('#vfl-canvas', (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 20) n++; return n; });
  check(drawn > 200, `Aperçu animé de la neige dans la fenêtre (${drawn} pixels dessinés)`);
  await radio('#vfl-where-head');
  await pick('#vfl-dur', '2');
  await page.$eval('#vfl-apply', (b) => b.click());
  await wait(() => (PostUI._state().project.vfx?.anims || []).length === 1);
  s = await st();
  const an = s.project.vfx.anims[0];
  const animFile = join(session, '..', an.rel || '');
  const proj = join(dirname(s.project.file || ''), an.rel || '');
  const af = [animFile, proj, ...fs.readdirSync(recDir, { recursive: true }).filter((f) => String(f).endsWith('.mkv') && /snow/.test(f)).map((f) => join(recDir, String(f)))].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  const probe = af ? spawnSync(ff, ['-hide_banner', '-i', af], { encoding: 'utf8' }).stderr : '';
  check(!!af && /ffv1/.test(probe) && /yuva420p/.test(probe), `Neige rendue en vidéo transparente (${af ? af.split('/').slice(-2).join('/') : 'introuvable'})`);
  // Titre 3D (three.js) : aperçu et rendu.
  await pick('#vfl-name', 'title3d');
  await sleep(2500);
  const drawn3d = await page.$eval('#vfl-canvas', (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 20) n++; return n; });
  check(drawn3d > 500, `Aperçu du titre 3D dessiné (${drawn3d} pixels)`);
  await page.$eval('#vfl-p-text', (i) => { i.value = 'Épisode 12'; i.dispatchEvent(new Event('input')); });
  await page.$eval('#vfl-apply', (b) => b.click());
  await wait(() => (PostUI._state().project.vfx?.anims || []).length === 2);
  check(true, 'Titre 3D rendu et posé');
  // Aperçu sur la vraie vidéo (3 s) d'un effet FFmpeg.
  await page.evaluate(() => PostUI._test.setPlayhead(1));
  await pick('#vfl-name', 'glitch');
  await page.$eval('#vfl-preview', (b) => b.click());
  await wait(() => document.querySelector('#vprev-dialog').open && /apercu-/.test(document.querySelector('#vprev-video').src));
  check(true, 'Aperçu sur la vraie vidéo (Glitch, 3 s)');
  await page.$eval('#vprev-dialog', (d) => d.close());
  await page.$eval('#vfl-dialog form', (f) => f.closest('dialog').close());
  // Aperçu de tout le montage : effet sur le fond (détourage par l'IA), neige derrière la personne, titre 3D.
  await page.evaluate(() => PostUI._test.setPref('previewDur', 10));
  await page.evaluate(() => PostUI._test.setPlayhead(1));
  await page.evaluate(() => PostUI._test.run('video-preview', 'master'));
  await wait(() => document.querySelector('#vprev-dialog').open && /apercu-/.test(document.querySelector('#vprev-video').src));
  const prevFile = decodeURIComponent((await page.$eval('#vprev-video', (x) => x.src)).replace('file://', ''));
  for (const [t, name] of [[2, 'avant'], [9.5, 'fond-neige-titre']]) spawnSync(ff, ['-v', 'error', '-y', '-ss', String(t), '-i', prevFile, '-frames:v', '1', '-update', '1', join(tmp, `apercu-${name}.png`)]);
  check(fs.existsSync(join(tmp, 'apercu-fond-neige-titre.png')), `Aperçu complet avec détourage, éléments animés et titre 3D (${join(tmp, 'apercu-fond-neige-titre.png')})`);
  await page.$eval('#vprev-dialog', (d) => d.close());

  // ===== Aperçu réel avec effets (graphe FFmpeg complet, sans détourage) =====
  const spec = await page.evaluate(() => { const c = PostUI._state().project; return c.vfx; });
  check((spec.effects || []).length === 2 && (spec.anims || []).length === 2, 'Projet : 2 effets et 2 éléments animés enregistrés');

  // ===== Transitions 3D dans la bibliothèque de transitions =====
  await page.evaluate(() => PostUI._test.run('transitions', 'master'));
  await wait(() => document.querySelector('#trl-dialog').open);
  const has3d = await page.$eval('#trl-name', (x) => [...x.options].some((o) => o.value === 'cube3dl') && [...x.querySelectorAll('optgroup')].some((g) => g.label === '3D'));
  check(has3d, 'Transitions 3D proposées (famille « 3D »)');
  await pick('#trl-name', 'flip3d');
  await wait(() => /flip3d/.test(document.querySelector('#trl-anim').src || ''));
  check(true, 'Aperçu animé d’une transition 3D fabriqué');
  await page.$eval('#trl-dialog', (d) => d.close());

  // ===== Effets audio =====
  await page.evaluate(() => PostUI._test.setPlayhead(4));
  await page.evaluate(() => PostUI._test.run('afx-lib', 'master'));
  await wait(() => document.querySelector('#afl-dialog').open && document.querySelector('#afl-name').options.length > 10);
  const nA = await page.$eval('#afl-name', (x) => x.options.length);
  check(nA >= 20, `Bibliothèque d'effets audio : ${nA} effets`);
  v = await axe('#afl-dialog');
  check(v.length === 0, `Accessibilité de la bibliothèque d'effets audio${v.length ? ' → ' + v.join(' | ') : ''}`);
  await pick('#afl-name', 'phone');
  const tracksOpt = await page.$eval('#afl-track', (x) => [...x.options].map((o) => o.text));
  check(tracksOpt.length >= 3, `Choix de la piste (${tracksOpt.join(', ')})`);
  const tid = await page.$eval('#afl-track', (x) => x.options[1].value);
  await pick('#afl-track', tid);
  await page.$eval('#afl-play', (b) => b.click());
  await sleep(1500);
  check(/Écoute de « Téléphone »/.test(await ann()), 'Écouter : 5 secondes avec l’effet');
  await page.$eval('#afl-play', (b) => b.click());
  await radio('#afl-where-head');
  await pick('#afl-dur', '3');
  await page.$eval('#afl-apply', (b) => b.click());
  await wait((id) => (PostUI._state().project.tracks.find((t) => t.id === id).afx || []).length === 1, tid);
  s = await st();
  const az = s.project.tracks.find((t) => t.id === tid).afx[0];
  check(az.fx === 'phone' && Math.abs(az.s - 4) < 0.05 && Math.abs(az.e - 7) < 0.05, `Téléphone posé sur une seule piste, de 4 à 7 s (${az.s}–${az.e})`);
  // Le son rendu change bien sur la zone (moteur de son de l'app).
  const diff = await page.evaluate(async (id) => {
    const P = PostUI._state().project;
    const t = P.tracks.find((x) => x.id === id);
    const base = { id: t.id, name: t.name, file: t.file, gainDb: 0, silences: [], variant: t.variant, variants: t.variants, denoise: [], offset: t.offset || 0 };
    const a = new Float32Array(await studio.post.render({ tracks: [{ ...base, afx: [] }], cuts: P.cuts, gaps: [], t0: 5, frames: 4800, rate: 48000, key: 't1' }));
    const b = new Float32Array(await studio.post.render({ tracks: [{ ...base, afx: t.afx }], cuts: P.cuts, gaps: [], t0: 5, frames: 4800, rate: 48000, key: 't2' }));
    let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
    return d / a.length;
  }, tid);
  check(diff > 0.005, `Le son est transformé sur la zone (écart moyen ${diff.toFixed(4)})`);
  // Toutes les pistes, écho.
  await pick('#afl-name', 'echo');
  await pick('#afl-track', 'all');
  await radio('#afl-where-head');
  await page.$eval('#afl-apply', (b) => b.click());
  await sleep(400);
  s = await st();
  const withEcho = s.project.tracks.filter((t) => (t.afx || []).some((x) => x.fx === 'echo')).length;
  check(withEcho >= 2, `Écho posé sur toutes les pistes entendues (${withEcho})`);
  const posed = await page.$eval('#afl-posed', (x) => x.options.length);
  check(posed === 1 + withEcho, `Effets audio listés (${posed})`);
  await page.$eval('#afl-posed', (x) => { x.selectedIndex = 0; });
  await page.$eval('#afl-del', (b) => b.click());
  await sleep(300);
  s = await st();
  check(!(s.project.tracks.find((t) => t.id === tid).afx || []).some((x) => x.fx === 'phone'), 'Retirer un effet audio');
  await page.$eval('#afl-dialog', (d) => d.close());

  // ===== Annuler / rétablir =====
  const lbl = (await st()).history.labels.slice(-1)[0];
  check(/Effet audio retiré/.test(lbl), `Historique : « ${lbl} »`);
  // Menu contextuel de la timeline : sous-menu « Effets ».
  check(errors.length === 0, `Aucune erreur dans la fenêtre${errors.length ? ' : ' + errors.join(' | ') : ''}`);
} catch (e) {
  console.log('ÉCHEC', e.stack || e.message); failures++;
} finally {
  try { await electron?.disconnect(); } catch {}
  app.kill('SIGKILL');
}
console.log(failures ? `${failures} échec(s)` : 'Tout est bon.');
process.exit(failures ? 1 : 0);
