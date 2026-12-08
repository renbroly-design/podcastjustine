// Vidéo et formats variés avec FFmpeg :
//  - analyse d'un fichier (durée, image, son) ;
//  - préparation d'une vidéo pour le montage, en une seule passe : aperçu allégé (360p, une
//    image clé par seconde, pour une lecture fluide), vignettes toutes les 2 s, son extrait en WAV ;
//  - conversion de n'importe quel fichier audio en WAV ;
//  - détection des encodeurs vidéo matériels (puce vidéo du Mac, carte NVIDIA, Intel, AMD).
// Tout est rangé dans le cache du projet : rien n'est fait deux fois.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { ffmpegPath } = require('./ffmpeg');

const THUMB_INTERVAL = 2; // secondes entre deux vignettes
const THUMB_HEIGHT = 90;
const PROXY_HEIGHT = 360;
const PROXY_FPS = 25;
const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'mts', 'm2ts', '3gp', 'wmv', 'mpg', 'mpeg', 'flv', 'ogv'];

function parseClock(s) {
  const m = /(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(s);
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0;
}

// Description d'un fichier : { duration, video: {w, h, fps, codec, rotate} | null, audio: {rate, channels} | null }
function probe(file) {
  const r = spawnSync(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', file], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const txt = r.stderr || '';
  const dur = /Duration: (\d+:\d+:\d+(?:\.\d+)?)/.exec(txt);
  let video = null, audio = null;
  for (const line of txt.split('\n')) {
    if (!video && /Stream #\d+:\d+.*: Video: /.test(line) && !/attached pic/.test(line)) {
      const size = / (\d{2,5})x(\d{2,5})[ ,\]]/.exec(line);
      const fps = /([\d.]+) fps/.exec(line) || /([\d.]+) tbr/.exec(line);
      const codec = /Video: (\w+)/.exec(line);
      video = { w: size ? +size[1] : 0, h: size ? +size[2] : 0, fps: fps ? +fps[1] : 0, codec: codec ? codec[1] : '' };
    }
    if (!audio && /Stream #\d+:\d+.*: Audio: /.test(line)) {
      const rate = /(\d+) Hz/.exec(line);
      const ch = /Hz, (mono|stereo|[\d.]+(?:\(\w+\))?|\d+ channels)/.exec(line);
      audio = { rate: rate ? +rate[1] : 0, channels: ch ? (ch[1] === 'mono' ? 1 : ch[1] === 'stereo' ? 2 : parseInt(ch[1], 10) || 2) : 2 };
    }
  }
  const rot = /rotation of (-?[\d.]+) degrees/.exec(txt) || /rotate\s*:\s*(-?\d+)/.exec(txt);
  if (video && rot) video.rotate = Math.round(+rot[1]);
  if (!dur && !video && !audio) throw new Error("Ce fichier n'est pas un fichier audio ou vidéo lisible.");
  let duration = dur ? parseClock(dur[1]) : 0;
  // Fichier écrit en direct (MKV ou WebM enregistré par l'app, par un navigateur…) : la durée
  // n'est pas inscrite dans l'en-tête (« Duration: N/A »). On la mesure en lisant le fichier.
  if (!(duration > 0)) duration = measureDuration(file);
  return { duration, video, audio, measured: !dur };
}

// Durée réelle d'un fichier sans durée dans son en-tête : lecture complète sans décodage
// (quelques secondes, même pour une longue vidéo) ; 0 si elle reste introuvable.
function measureDuration(file) {
  const r = spawnSync(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', file, '-map', '0', '-c', 'copy', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const txt = r.stderr || '';
  let last = 0;
  const re = /time=(\d+:\d+:\d+(?:\.\d+)?)/g;
  let m;
  while ((m = re.exec(txt))) last = parseClock(m[1]);
  return last > 0 ? last : 0;
}

// Réécrit un fichier sans durée dans son en-tête (MKV écrit en direct) pour que tous les
// logiciels la lisent : copie sans réencodage, puis remplacement. Sans effet si la durée est déjà là.
function fixDuration(file) {
  try {
    const head = spawnSync(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', file], { encoding: 'utf8' }).stderr || '';
    if (/Duration: \d+:\d+:\d+/.test(head)) return false;
    const ext = path.extname(file);
    const tmp = file.slice(0, -ext.length) + '.reecriture' + ext;
    const r = spawnSync(ffmpegPath(), ['-hide_banner', '-nostdin', '-y', '-i', file, '-map', '0', '-c', 'copy', tmp], { encoding: 'utf8' });
    if (r.status !== 0 || !fs.existsSync(tmp) || fs.statSync(tmp).size < 1024) { try { fs.unlinkSync(tmp); } catch (e) { /* rien */ } return false; }
    fs.renameSync(tmp, file);
    return true;
  } catch (e) { return false; }
}

function isVideoFile(file) {
  if (!VIDEO_EXT.includes(path.extname(file).slice(1).toLowerCase())) {
    try { return !!probe(file).video; } catch (e) { return false; }
  }
  return true;
}

// Lance FFmpeg en suivant sa progression (temps traité / durée totale).
function runFfmpeg(args, duration, onProgress, onSpawn) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath(), ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    if (onSpawn) onSpawn(proc);
    let err = '';
    let out = '';
    proc.stdout.on('data', (d) => {
      out = (out + d).slice(-2000);
      const m = [...out.matchAll(/out_time_us=(\d+)/g)].pop();
      if (m && duration > 0 && onProgress) onProgress(Math.min(1, +m[1] / 1e6 / duration));
    });
    proc.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    proc.on('error', reject);
    proc.on('close', (code, signal) => {
      if (code === 0) { if (onProgress) onProgress(1); resolve(); }
      else reject(new Error(signal ? 'arrêté' : `FFmpeg a échoué (code ${code}) : ${err.split('\n').filter(Boolean).slice(-2).join(' / ')}`));
    });
  });
}

function cacheKey(file) {
  const st = fs.statSync(file);
  return `${path.basename(file).replace(/[^\w.-]+/g, '_')}-${st.size}-${Math.round(st.mtimeMs)}`;
}

// Prépare une vidéo pour le montage. `audioOut` : où écrire le son (WAV 48 kHz).
async function prepareVideo(file, cacheDir, audioOut, onProgress) {
  const dir = path.join(cacheDir, 'video', cacheKey(file));
  const metaFile = path.join(dir, 'video.json');
  if (fs.existsSync(metaFile) && fs.existsSync(audioOut)) {
    try { return { ...JSON.parse(fs.readFileSync(metaFile, 'utf8')), dir, cached: true }; } catch (e) { /* on refait */ }
  }
  fs.mkdirSync(path.join(dir, 'vignettes'), { recursive: true });
  fs.mkdirSync(path.dirname(audioOut), { recursive: true });
  const info = probe(file);
  if (!info.video) throw new Error("Ce fichier ne contient pas d'image vidéo.");
  const proxy = path.join(dir, 'apercu.mp4');
  const args = [
    '-i', file,
    // Aperçu allégé : cadence fixe, une image clé par seconde (recherche rapide pendant le montage).
    '-map', '0:v:0', '-vf', `fps=${PROXY_FPS},scale=-2:${PROXY_HEIGHT}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30',
    '-g', String(PROXY_FPS), '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', proxy,
    // Vignettes pour la timeline.
    '-map', '0:v:0', '-vf', `fps=1/${THUMB_INTERVAL},scale=-2:${THUMB_HEIGHT}`, '-q:v', '6', path.join(dir, 'vignettes', '%06d.jpg'),
  ];
  if (info.audio) args.push('-map', '0:a:0', '-vn', '-ar', '48000', '-c:a', 'pcm_s24le', audioOut);
  await runFfmpeg(args, info.duration, onProgress);
  if (!info.audio) {
    // Vidéo muette : piste de silence de la même durée, pour que tout le montage fonctionne.
    await runFfmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', String(info.duration || 1), '-c:a', 'pcm_s24le', audioOut], 0);
  }
  const thumbs = fs.readdirSync(path.join(dir, 'vignettes')).filter((f) => f.endsWith('.jpg')).length;
  const pi = probe(proxy);
  const meta = {
    source: path.basename(file), duration: pi.duration || info.duration, w: info.video.w, h: info.video.h, fps: info.video.fps,
    proxyW: pi.video ? pi.video.w : 0, proxyH: pi.video ? pi.video.h : PROXY_HEIGHT,
    thumbs, thumbInterval: THUMB_INTERVAL, hasAudio: !!info.audio, proxy,
  };
  fs.writeFileSync(metaFile, JSON.stringify(meta));
  return { ...meta, dir, cached: false };
}

function readThumb(dir, index) {
  const f = path.join(dir, 'vignettes', `${String(index + 1).padStart(6, '0')}.jpg`);
  try { const b = fs.readFileSync(f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } catch (e) { return null; }
}

// Conversion de n'importe quel fichier audio (ou du son d'une vidéo) en WAV 48 kHz 24 bits.
async function convertAudio(file, out, onProgress) {
  const info = probe(file);
  if (!info.audio) throw new Error('Ce fichier ne contient pas de son.');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = out + '.part.wav';
  await runFfmpeg(['-i', file, '-map', '0:a:0', '-vn', '-ar', '48000', '-c:a', 'pcm_s24le', tmp], info.duration, onProgress);
  fs.renameSync(tmp, out);
  return info;
}

// Encodeurs vidéo matériels disponibles (essai réel sur une image de test).
let encoderCache = null;
function detectEncoders() {
  if (encoderCache) return encoderCache;
  const candidates = process.platform === 'darwin'
    ? ['h264_videotoolbox', 'hevc_videotoolbox']
    : ['h264_nvenc', 'hevc_nvenc', 'h264_qsv', 'hevc_qsv', 'h264_amf', 'hevc_amf'];
  const ok = new Set(['libx264', 'libx265', 'libvpx-vp9']);
  for (const enc of candidates) {
    const r = spawnSync(ffmpegPath(), ['-hide_banner', '-nostdin', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:d=0.3', '-c:v', enc, '-f', 'null', '-'], { timeout: 15000 });
    if (r.status === 0) ok.add(enc);
  }
  encoderCache = ok;
  return ok;
}

// Même chose sans bloquer l'app (vidéos longues, juste après un enregistrement).
function fixDurationAsync(file) {
  return new Promise((resolve) => {
    try {
      const head = spawnSync(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', file], { encoding: 'utf8' }).stderr || '';
      if (/Duration: \d+:\d+:\d+/.test(head)) { resolve(false); return; }
      const ext = path.extname(file);
      const tmp = file.slice(0, -ext.length) + '.reecriture' + ext;
      const p = spawn(ffmpegPath(), ['-hide_banner', '-nostdin', '-y', '-i', file, '-map', '0', '-c', 'copy', tmp], { stdio: 'ignore' });
      p.on('error', () => resolve(false));
      p.on('close', (code) => {
        try {
          if (code === 0 && fs.existsSync(tmp) && fs.statSync(tmp).size > 1024) { fs.renameSync(tmp, file); resolve(true); return; }
          fs.unlinkSync(tmp);
        } catch (e) { /* rien */ }
        resolve(false);
      });
    } catch (e) { resolve(false); }
  });
}

module.exports = { probe, measureDuration, fixDuration, fixDurationAsync, isVideoFile, prepareVideo, readThumb, convertAudio, detectEncoders, runFfmpeg, VIDEO_EXT, THUMB_INTERVAL };
