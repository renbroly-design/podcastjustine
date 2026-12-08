// Préparation du flou / fond de remplacement : une fenêtre invisible détecte la silhouette
// image par image (IA locale MediaPipe, sans Internet) et l'app enregistre un « masque »
// (vidéo en niveaux de gris, petite taille) gardé en cache. À l'export, FFmpeg s'en sert pour
// flouter ou remplacer le fond, et pour recadrer en vertical autour de la personne.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { BrowserWindow, ipcMain, protocol } = require('electron');
const { ffmpegPath } = require('./ffmpeg');

const MASK_W = 384; // plus fin qu'avant (256) : contour moins « en escalier »
const MASK_FPS = 25; // plus fréquent qu'avant (15) : moins de saccades sur le bord
const ROOT = path.join(__dirname, '..', '..', '..');
const ALLOWED = ['app/segment/', 'node_modules/@mediapipe/selfie_segmentation/'];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.tflite': 'application/octet-stream', '.binarypb': 'application/octet-stream', '.data': 'application/octet-stream' };

// À appeler avant que l'app soit prête.
function registerScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: 'acc', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
}

// À appeler quand l'app est prête : sert uniquement les fichiers de la détection.
function handleScheme() {
  protocol.handle('acc', (req) => {
    const u = new URL(req.url);
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    if (u.host !== 'app' || rel.includes('..') || !ALLOWED.some((a) => rel.startsWith(a))) return new Response('interdit', { status: 403 });
    try {
      const data = fs.readFileSync(path.join(ROOT, rel));
      return new Response(data, { headers: { 'content-type': TYPES[path.extname(rel)] || 'application/octet-stream' } });
    } catch (e) {
      return new Response('introuvable', { status: 404 });
    }
  });
}

let busy = Promise.resolve();

// Crée le masque d'une vidéo. Renvoie { file, json } (chemins). Une seule détection à la fois.
function createMask(video, outDir, info, onProgress, job = {}) {
  const run = busy.then(() => doCreate(video, outDir, info, onProgress, job));
  busy = run.catch(() => {});
  return run;
}

async function doCreate(video, outDir, info, onProgress, job) {
  // « v2 » : masque plus fin et plus fréquent (décembre 2026) ; les anciens sont recalculés.
  const jsonFile = path.join(outDir, 'masque-v2.json');
  const maskFile = path.join(outDir, 'masque-v2.mkv');
  if (fs.existsSync(jsonFile) && fs.existsSync(maskFile)) return { file: maskFile, json: jsonFile, cached: true };
  fs.mkdirSync(outDir, { recursive: true });
  const W = MASK_W;
  const H = Math.max(2, Math.round((MASK_W * (info.h || 9)) / (info.w || 16) / 2) * 2);
  const frameBytes = W * H * 4;
  const total = Math.max(1, Math.ceil((info.duration || 1) * MASK_FPS));
  const win = new BrowserWindow({
    show: false, width: 400, height: 300,
    webPreferences: { preload: path.join(ROOT, 'app', 'segment', 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false, offscreen: false },
  });
  const wc = win.webContents;
  const cleanup = [];
  const on = (ch, fn) => { const h = (e, ...a) => { if (e.sender === wc) fn(...a); }; ipcMain.on(ch, h); cleanup.push(() => ipcMain.removeListener(ch, h)); };
  let dec = null, enc = null;
  try {
    const ready = new Promise((resolve, reject) => {
      on('seg:ready', resolve);
      on('seg:error', (m) => reject(new Error('Détection de la silhouette : ' + m)));
      setTimeout(() => reject(new Error('La détection de la silhouette ne démarre pas (moteur graphique indisponible ?).')), 90000);
    });
    await win.loadURL('acc://app/app/segment/segment.html');
    await ready;
    const tmp = maskFile + '.part.mkv';
    enc = spawn(ffmpegPath(), ['-hide_banner', '-nostdin', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${W}x${H}`, '-r', String(MASK_FPS), '-i', 'pipe:0', '-c:v', 'ffv1', tmp], { stdio: ['pipe', 'ignore', 'pipe'] });
    dec = spawn(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', video, '-map', '0:v:0', '-vf', `fps=${MASK_FPS},scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
    if (job) job.procs = [dec, enc];
    const cx = [];
    await new Promise((resolve, reject) => {
      let buf = Buffer.alloc(0);
      let next = 0; // prochaine image à envoyer
      let written = 0; // prochaine image à écrire
      let decoded = 0;
      let ended = false;
      const done = new Map();
      const frames = [];
      const pump = () => {
        while (frames.length && next - written < 3) {
          const f = frames.shift();
          wc.send('seg:frame', { i: next++, w: W, h: H, data: f });
        }
        if (frames.length > 30) dec.stdout.pause(); else dec.stdout.resume();
        if (ended && written === decoded) { enc.stdin.end(); }
      };
      on('seg:error', (m) => reject(new Error('Détection de la silhouette : ' + m)));
      on('seg:mask', ({ i, mask, cx: x }) => {
        done.set(i, { mask, x });
        while (done.has(written)) {
          const d = done.get(written);
          done.delete(written);
          enc.stdin.write(Buffer.from(d.mask.buffer, d.mask.byteOffset, d.mask.byteLength));
          cx.push(d.x === null || d.x === undefined ? null : Math.round(d.x * 1000) / 1000);
          written++;
        }
        if (onProgress && written % 15 === 0) onProgress(Math.min(1, written / total));
        if (job.canceled) { reject(new Error('arrêté')); return; }
        pump();
      });
      dec.stdout.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= frameBytes) {
          frames.push(buf.subarray(0, frameBytes));
          buf = buf.subarray(frameBytes);
          decoded++;
        }
        pump();
      });
      dec.on('close', () => { ended = true; pump(); });
      enc.on('close', (code) => (code === 0 ? resolve() : reject(new Error('Écriture du masque impossible (' + code + ')'))));
      enc.on('error', reject);
      dec.on('error', reject);
    });
    fs.renameSync(tmp, maskFile);
    // Position horizontale de la personne, moyenne par seconde (recadrage vertical).
    const perSec = [];
    for (let s = 0; s * MASK_FPS < cx.length; s++) {
      const v = cx.slice(s * MASK_FPS, (s + 1) * MASK_FPS).filter((x) => x !== null);
      perSec.push(v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 1000) / 1000 : null);
    }
    fs.writeFileSync(jsonFile, JSON.stringify({ fps: MASK_FPS, w: W, h: H, frames: cx.length, cx: perSec }));
    if (onProgress) onProgress(1);
    return { file: maskFile, json: jsonFile, cached: false };
  } finally {
    for (const c of cleanup) c();
    for (const p of [dec, enc]) { if (p && p.exitCode === null) { try { p.kill('SIGKILL'); } catch (e) { /* déjà fini */ } } }
    if (!win.isDestroyed()) win.destroy();
  }
}

module.exports = { registerScheme, handleScheme, createMask, MASK_FPS };
