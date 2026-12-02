// Une séance d'enregistrement : un dossier, une piste WAV brute par participant,
// les fichiers vidéo, puis la création des versions filtrées.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { WavWriter, wavHeader, BYTES } = require('./wav');

// Présent dans le dossier tant que l'enregistrement n'est pas terminé proprement.
const MARKER = 'enregistrement-en-cours.txt';
const { sessionFolderName, safeName, fileBase, uniqueName } = require('./naming');

class RecordingSession {
  constructor(baseDir, sampleRate = 48000) {
    this.date = new Date();
    this.sampleRate = sampleRate;
    fs.mkdirSync(baseDir, { recursive: true });
    let dir = path.join(baseDir, sessionFolderName(this.date));
    let i = 2;
    while (fs.existsSync(dir)) dir = path.join(baseDir, `${sessionFolderName(this.date)}-${i++}`);
    fs.mkdirSync(dir);
    this.dir = dir;
    fs.writeFileSync(path.join(dir, MARKER), "Enregistrement en cours. Si l'app s'est arrêtée brusquement, elle réparera ces pistes à sa prochaine ouverture.\n");
    this.tracks = new Map(); // clé -> { writer, name }
    this.usedNames = new Set();
    this.files = new Map(); // id -> { fd, path }
    this.usedFiles = new Set();
    this.nextFileId = 1;
  }

  // Ouvre (ou retrouve) la piste d'un participant. Un invité qui se reconnecte
  // avec le même prénom continue la même piste.
  openAudio(key, displayName) {
    const existing = this.tracks.get(key);
    if (existing) return { key, name: existing.name };
    const name = uniqueName(safeName(displayName), this.usedNames);
    const file = path.join(this.dir, `${fileBase(this.date, name)}_brut.wav`);
    this.tracks.set(key, { writer: new WavWriter(file, this.sampleRate), name });
    return { key, name };
  }

  trackName(key) {
    const t = this.tracks.get(key);
    return t ? t.name : null;
  }

  writeAudio(key, offset, samples) {
    const t = this.tracks.get(key);
    if (t) t.writer.write(offset, samples);
  }

  // Fichier binaire (vidéo) écrit au fil de l'eau.
  openFile(suffix, ext, name) {
    const base = `${fileBase(this.date, name ? safeName(name) : '')}`.replace(/_$/, '');
    let candidate = `${base}_${suffix}.${ext}`;
    let i = 2;
    while (this.usedFiles.has(candidate)) candidate = `${base}_${suffix}-${i++}.${ext}`;
    this.usedFiles.add(candidate);
    const p = path.join(this.dir, candidate);
    const id = this.nextFileId++;
    this.files.set(id, { fd: fs.openSync(p, 'w'), path: p });
    return id;
  }

  appendFile(id, data) {
    const f = this.files.get(id);
    if (f && f.fd !== null) {
      fs.writeSync(f.fd, Buffer.from(data));
      // Écriture forcée sur le disque toutes les 5 s (protection contre un arrêt forcé).
      const now = Date.now();
      if (!f.synced || now - f.synced > 5000) { f.synced = now; try { fs.fsyncSync(f.fd); } catch (e) { /* ignore */ } }
    }
  }

  closeFile(id) {
    const f = this.files.get(id);
    if (f && f.fd !== null) {
      fs.closeSync(f.fd);
      f.fd = null;
    }
  }

  // Termine les pistes : toutes ont la même durée, pour un alignement parfait dans GarageBand.
  finish(totalFrames) {
    for (const id of this.files.keys()) this.closeFile(id);
    const done = [];
    // Toutes les pistes ont exactement la même longueur.
    const target = Math.max(totalFrames || 0, ...[...this.tracks.values()].map((t) => t.writer.frames));
    for (const t of this.tracks.values()) {
      t.writer.padTo(target);
      t.writer.close();
      done.push(t.writer.path);
    }
    try { fs.unlinkSync(path.join(this.dir, MARKER)); } catch (e) { /* déjà retiré */ }
    return done;
  }
}

// Au démarrage de l'app : répare les séances interrompues brutalement (app bloquée,
// ordinateur redémarré de force). La durée inscrite dans chaque piste est recalculée
// d'après ce qui est réellement sur le disque, et toutes les pistes sont remises à la même longueur.
function repairInterrupted(baseDir) {
  const repaired = [];
  let dirs = [];
  try { dirs = fs.readdirSync(baseDir); } catch (e) { return repaired; }
  for (const d of dirs) {
    const dir = path.join(baseDir, d);
    if (!fs.existsSync(path.join(dir, MARKER))) continue;
    const raw = fs.readdirSync(dir).filter((f) => /_brut\.wav$/.test(f)).map((f) => path.join(dir, f));
    const lengths = raw.map((p) => Math.max(0, Math.floor((fs.statSync(p).size - 44) / BYTES)));
    const target = Math.max(0, ...lengths);
    raw.forEach((p, i) => {
      const fd = fs.openSync(p, 'r+');
      try {
        const sampleRate = readRate(fd);
        const pad = target - lengths[i];
        if (pad > 0) fs.writeSync(fd, Buffer.alloc(pad * BYTES), 0, pad * BYTES, 44 + lengths[i] * BYTES);
        fs.ftruncateSync(fd, 44 + target * BYTES);
        fs.writeSync(fd, wavHeader(sampleRate, 1, target * BYTES), 0, 44, 0);
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
    });
    try { fs.unlinkSync(path.join(dir, MARKER)); } catch (e) { /* ignore */ }
    repaired.push({ dir, raw, seconds: target / 48000 });
  }
  return repaired;
}

function readRate(fd) {
  const h = Buffer.alloc(44);
  fs.readSync(fd, h, 0, 44, 0);
  const r = h.toString('ascii', 0, 4) === 'RIFF' ? h.readUInt32LE(24) : 0;
  return r > 0 ? r : 48000;
}

// Crée les versions « _filtre.wav » (anti-bruit RNNoise) dans un fil d'exécution séparé.
function denoiseFiles(rawPaths, onProgress) {
  return new Promise((resolve, reject) => {
    const workerPath = path.join(__dirname, 'denoise-worker.js').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
    const jobs = rawPaths.map((input) => ({ input, output: input.replace(/_brut\.wav$/, '_filtre.wav') }));
    const worker = new Worker(workerPath, { workerData: { jobs } });
    worker.on('message', (m) => {
      if (m.type === 'progress' && onProgress) onProgress(m);
      if (m.type === 'done') resolve(jobs.map((j) => j.output));
      if (m.type === 'error') reject(new Error(m.message));
    });
    worker.on('error', reject);
    worker.on('exit', (code) => { if (code !== 0) reject(new Error('Filtre interrompu (' + code + ')')); });
  });
}

module.exports = { RecordingSession, denoiseFiles, repairInterrupted, MARKER };
