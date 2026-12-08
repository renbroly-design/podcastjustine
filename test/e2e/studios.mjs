// Nouveautés de décembre 2026 dans la vraie app : studio de miniature (tous les réseaux), studio de
// générique (rendu animé avec musique), bibliothèque de transitions, photos insérées, bruitages.
// Usage (Linux) : xvfb-run -a node test/e2e/studios.mjs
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
const media = require(join(root, 'app/lib/post/media.js'));
const ff = require(join(root, 'app/lib/post/ffmpeg.js')).ffmpegPath();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label) => { console.log(`${ok ? 'OK  ' : 'ÉCHEC'} ${label}`); if (!ok) failures++; };

const SEC = 40, RATE = 48000;
const tmp = fs.mkdtempSync(join(os.tmpdir(), 'acc-studios-'));
const recDir = join(tmp, 'enregistrements');
const session = join(recDir, '2026-12-08_10h00_AContreCliches');
fs.mkdirSync(session, { recursive: true });
const tone = (file, sec, f, a = 0.2) => { const x = new Float32Array(sec * RATE); for (let i = 0; i < x.length; i++) x[i] = a * Math.sin(2 * Math.PI * f * i / RATE); const w = new WavWriter(file, RATE); w.write(0, x); w.close(); return file; };
for (const name of ['Justine', 'Invite']) for (const v of ['brut', 'filtre']) tone(join(session, `2026-12-08_AContreCliches_${name}_${v}.wav`), SEC, name === 'Justine' ? 220 : 330);
spawnSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=640x360:r=25:d=${SEC}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(session, '2026-12-08_AContreCliches_orateur.mkv')]);
const src = join(tmp, 'sources'); fs.mkdirSync(src);
const photo = (n, c) => { const f = join(src, `${n}.png`); spawnSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${c}:s=800x600`, '-frames:v', '1', f]); return f; };
const p1 = photo('Invitee', 'orange'), p2 = photo('Livre', 'teal');
const music = tone(join(src, 'Musique.wav'), 6, 440, 0.15);

const userData = join(tmp, 'config', 'A contre cliche Studio');
fs.mkdirSync(join(userData, 'bruitages', 'SWSH'), { recursive: true });
tone(join(userData, 'bruitages', 'SWSH', '1796.wav'), 1, 880);
fs.writeFileSync(join(userData, 'bruitages', 'catalogue.json'), JSON.stringify({ sounds: [{ id: '1796', name: 'Whoosh #4', cat: 'SWSH', file: join('SWSH', '1796.wav'), source: 'BigSoundBank' }] }));
fs.writeFileSync(join(userData, 'reglages.json'), JSON.stringify({ recordingsDir: recDir, hostName: 'Justine', notesSeen: 'post-production-2026-12-d' }));

const app = spawn(join(root, 'node_modules/electron/dist/electron'), ['.', '--no-sandbox', '--remote-debugging-port=9337', '--autoplay-policy=no-user-gesture-required'], { cwd: root, env: { ...process.env, XDG_CONFIG_HOME: join(tmp, 'config') }, stdio: 'ignore' });
let electron;
try {
  for (let i = 0; i < 30 && !electron; i++) { try { electron = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9337', defaultViewport: null }); } catch { await sleep(1000); } }
  let page = null;
  for (let i = 0; i < 20 && !page; i++) { page = (await electron.pages()).find((p) => p.url().endsWith('index.html')); if (!page) await sleep(500); }
  const errors = [];
  page.on('pageerror', (e) => { errors.push(e.message); console.log('[app] erreur :', e.message); });
  const wait = (fn, ...a) => page.waitForFunction(fn, { timeout: 90000, polling: 300 }, ...a);
  const st = () => page.evaluate(() => PostUI._state());
  const ann = () => page.evaluate(() => document.querySelector('#announcer').textContent + ' | ' + document.querySelector('#alerter').textContent);
  await page.waitForSelector('#tab-post');
  await page.evaluate(() => { const d = document.querySelector('#notes-dialog'); if (d && d.open) d.close(); });
  await page.$eval('#tab-post', (b) => b.click());
  await sleep(3000);
  await wait(() => document.querySelectorAll('#post-sessions button').length > 0);
  await page.$eval('#post-sessions button', (b) => b.click());
  await wait(() => PostUI._state().project && PostUI._state().analyses.length >= 2 && PostUI._state().analyses.every(([, ok]) => ok));
  await wait(() => !!document.querySelector('#post-preview') && document.querySelector('#post-preview').readyState >= 1).catch(() => {});
  await sleep(1500);
  await page.evaluate(fs.readFileSync(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8'));
  const axe = (sel) => page.evaluate(async (s) => { const r = await window.axe.run(document.querySelector(s), { runOnly: ['wcag2a', 'wcag2aa', 'best-practice'], rules: { region: { enabled: false }, 'color-contrast': { enabled: false } } }); return r.violations.map((v) => `${v.id} : ${v.help} → ${v.nodes[0].target}`); }, sel);

  // ===== Studio de miniature =====
  await page.evaluate(() => PostUI._test.run('thumb-studio', 'master'));
  await wait(() => document.querySelector('#ts-dialog') && document.querySelector('#ts-dialog').open);
  let v = await axe('#ts-dialog');
  check(v.length === 0, `Accessibilité du studio de miniature${v.length ? ' → ' + v.join(' | ') : ''}`);
  await page.$eval('#ts-a-text', (b) => b.click());
  await page.$eval('#ts-a-emoji', (b) => b.click());
  let n = await page.$eval('#ts-layers', (s) => s.options.length);
  check(n === 3, `Titre, texte et émoji dans la liste des éléments (${n})`);
  await page.$eval('#ts-canvas', (c) => c.focus());
  await page.keyboard.down('Shift'); await page.keyboard.press('ArrowRight'); await page.keyboard.up('Shift');
  await sleep(200);
  check(/55 %/.test(await ann()), `Flèche + Maj : élément déplacé et position annoncée (${(await ann()).slice(0, 60)})`);
  await page.$eval('#ts-a-undo', (b) => b.click());
  await sleep(150);
  check(/Annulé/.test(await ann()), 'Annuler dans le studio');
  await page.$eval('#ts-net', (s) => { s.value = 'shorts'; s.dispatchEvent(new Event('change')); });
  const cw = await page.$eval('#ts-canvas', (c) => `${c.width}x${c.height}`);
  check(cw === '1080x1920', `Format Shorts : ${cw}`);
  await page.$eval('#ts-export-all', (b) => b.click());
  await wait(() => /miniatures exportées/.test(document.querySelector('#announcer').textContent));
  const jpgs = fs.readdirSync(join(session, 'Post-production', 'Exports')).filter((f) => /miniature/.test(f) && f.endsWith('.jpg'));
  check(jpgs.length === 5, `Une miniature par réseau (${jpgs.length})`);
  const big = jpgs.map((f) => fs.statSync(join(session, 'Post-production', 'Exports', f)).size).every((x) => x < 2 * 1024 * 1024);
  check(big, 'Miniatures sous la limite de taille');
  await page.$eval('#ts-dialog form button[value="close"]', (b) => b.click());

  // ===== Studio de générique =====
  await page.evaluate(() => PostUI._test.run('credits-studio', 'master'));
  await wait(() => document.querySelector('#gs-dialog') && document.querySelector('#gs-dialog').open);
  v = await axe('#gs-dialog');
  check(v.length === 0, `Accessibilité du studio de générique${v.length ? ' → ' + v.join(' | ') : ''}`);
  await page.$eval('#gs-dur', (i) => { i.value = '3'; i.dispatchEvent(new Event('change')); });
  await page.$eval('#gs-name', (i) => { i.value = 'Générique essai'; i.dispatchEvent(new Event('change')); });
  await page.$eval('#gs-a-scroll', (b) => b.click());
  await page.$eval('#gs-sfxq', (i) => { i.value = 'transition'; i.dispatchEvent(new Event('input')); });
  await wait(() => document.querySelector('#gs-sfxlist').options.length > 0);
  await page.$eval('#gs-sfxlist', (s) => { s.selectedIndex = 0; });
  await page.$eval('#gs-sfxadd', (b) => b.click());
  check((await page.$eval('#gs-sounds', (s) => s.options.length)) === 1, 'Bruitage « whoosh » (recherche « transition ») placé dans le générique');
  await page.$eval('#gs-save', (b) => b.click());
  await wait(() => /enregistré dans la bibliothèque/.test(document.querySelector('#announcer').textContent + document.querySelector('#alerter').textContent));
  const gdir = join(userData, 'generiques');
  const mp4 = fs.readdirSync(gdir).find((f) => f.endsWith('.mp4'));
  const info = mp4 ? media.probe(join(gdir, mp4)) : null;
  check(info && Math.abs(info.duration - 3) < 0.3 && info.audio && info.video, `Générique vidéo de 3 s avec son (${info && info.duration})`);
  check(fs.existsSync(join(gdir, mp4.replace('.mp4', '.studio.json'))), 'Projet du générique gardé pour le modifier');
  await page.$eval('#gs-dialog form button[value="close"]', (b) => b.click());
  // Insertion depuis la bibliothèque, puis « Modifier dans le Studio ».
  await page.evaluate(() => PostUI._test.run('library', 'master'));
  await wait(() => document.querySelector('#lib-dialog').open && [...document.querySelectorAll('#lib-list button')].some((b) => /Studio/.test(b.textContent)));
  check(true, '« Modifier dans le Studio de générique » proposé dans la bibliothèque');
  await page.$eval('#lib-list li button', (b) => b.click());
  await wait(() => PostUI._state().project.gaps && PostUI._state().project.gaps.length === 1);
  check(true, 'Générique du studio inséré au début');

  // ===== Transitions =====
  await page.evaluate(() => PostUI._test.setPlayhead(15));
  await page.$eval('.lane-body[data-lane="master"]', (el) => el.focus());
  for (let i = 0; i < 2; i++) { await page.keyboard.down('Shift'); await page.keyboard.press('ArrowRight'); await page.keyboard.up('Shift'); }
  await page.keyboard.press('Delete');
  await sleep(300);
  await page.evaluate(() => PostUI._test.setPlayhead(15));
  await page.evaluate(() => PostUI._test.run('transitions', 'master'));
  await wait(() => document.querySelector('#trl-dialog').open && document.querySelector('#trl-name').options.length > 20);
  v = await axe('#trl-dialog');
  check(v.length === 0, `Accessibilité de la bibliothèque de transitions${v.length ? ' → ' + v.join(' | ') : ''}`);
  await page.$eval('#trl-name', (s) => { s.value = 'wipeleft'; s.dispatchEvent(new Event('change')); });
  await page.$eval('#trl-where-here', (i) => i.click());
  await page.$eval('#trl-dialog form button[value="ok"]', (b) => b.click());
  await sleep(300);
  let s = await st();
  check(s.project.cuts.some((c) => c.vtr && c.vtr.name === 'wipeleft'), 'Balayage appliqué à la coupe la plus proche');

  // ===== Photos =====
  await page.evaluate(() => PostUI._test.run('photos', 'master'));
  await wait(() => document.querySelector('#photos-dialog').open);
  const urls = await page.evaluate(async (a, b) => [a, b].map((f) => ({ rel: f, name: f.split('/').pop().replace('.png', ''), url: 'file://' + f })), p1, p2);
  await page.evaluate((list) => PostUI._test.photosAdd(list), urls);
  v = await axe('#photos-dialog');
  check(v.length === 0, `Accessibilité de « Insérer des photos »${v.length ? ' → ' + v.join(' | ') : ''}`);
  await page.$eval('#photos-dur', (x) => { x.value = '2'; x.dispatchEvent(new Event('change')); });
  await page.$eval('#photos-pos', (x) => { x.value = 'end'; x.dispatchEvent(new Event('change')); });
  const nT = (await st()).project.tracks.length;
  await page.$eval('#photos-go', (b) => b.click());
  await wait((k) => PostUI._state().project.tracks.length === k + 1, nT);
  s = await st();
  const ph = s.project.tracks.find((t) => /^Photos \(2\)/.test(t.name));
  const g = ph && s.project.gaps.find((x) => x.clipId === ph.id);
  check(!!g && Math.abs(g.e - g.s - 4) < 0.3, `Diaporama de 2 photos inséré à la fin (${g && (g.e - g.s).toFixed(2)} s)`);

  // ===== Bruitages =====
  await page.evaluate(() => PostUI._test.setPlayhead(5));
  await page.evaluate(() => PostUI._test.run('sfx', 'master'));
  await wait(() => document.querySelector('#sfx-dialog').open && document.querySelector('#sfx-list').options.length === 1);
  v = await axe('#sfx-dialog');
  check(v.length === 0, `Accessibilité de la bibliothèque de bruitages${v.length ? ' → ' + v.join(' | ') : ''}`);
  await page.$eval('#sfx-q', (i) => { i.value = 'whoosh'; i.dispatchEvent(new Event('input')); });
  await sleep(500);
  await page.$eval('#sfx-go', (b) => b.click());
  await wait(() => PostUI._state().project.tracks.some((t) => /^Bruitage/.test(t.name)));
  s = await st();
  const bt = s.project.tracks.find((t) => /^Bruitage/.test(t.name));
  check(bt && bt.anchor > 0 && !s.project.gaps.some((x) => x.clipId === bt.id) && bt.gainDb === -6, `Bruitage superposé à la tête de lecture, volume −6 dB (ancre ${bt && bt.anchor})`);
  check(errors.length === 0, `Aucune erreur dans la fenêtre${errors.length ? ' : ' + errors.join(' | ') : ''}`);
} catch (e) {
  console.log('ÉCHEC', e.stack || e.message); failures++;
} finally {
  try { await electron?.disconnect(); } catch {}
  app.kill('SIGKILL');
}
console.log(failures ? `${failures} échec(s)` : 'Tout est bon.');
process.exit(failures ? 1 : 0);
