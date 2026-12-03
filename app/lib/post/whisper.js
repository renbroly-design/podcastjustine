// Transcription locale avec Whisper (whisper.cpp, licence MIT) : gratuite, sans compte, sans
// envoi du son sur Internet. Seul le modèle est téléchargé une fois (depuis Hugging Face),
// puis gardé sur l'ordinateur. Sur Mac (puce Apple), le calcul passe par la carte graphique.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { ffmpegPath } = require('./ffmpeg');

const MODELS = {
  rapide: { file: 'ggml-small-q5_1.bin', label: 'Rapide (petit modèle, 190 Mo)', bytes: 190085487 },
  recommande: { file: 'ggml-large-v3-turbo-q5_0.bin', label: 'Recommandé (grand modèle compressé, 550 Mo)', bytes: 574041195 },
  precis: { file: 'ggml-large-v3-turbo.bin', label: 'Le plus précis (grand modèle, 1,6 Go)', bytes: 1624555275 },
};
const BASE_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/';
// Phrases que Whisper « invente » parfois dans les silences (génériques de vidéos).
const HALLU = /(sous-titr|amara\.org|merci d'avoir regard|abonnez-vous|n'oubliez pas de vous abonner|♪|^\s*\[.*\]\s*$|^\s*\(.*\)\s*$)/i;
const FILLERS = /^(euh+|heu+|hum+|hmm+|mmh+|hein|bah|ben|beh|euhm+|ehm+)$/i;

// Emplacement du programme : variable d'environnement (tests), app installée, ou dossier de développement.
function binPath() {
  if (process.env.ACC_WHISPER_BIN) return process.env.ACC_WHISPER_BIN;
  const exe = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
  const candidates = [];
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'whisper', exe));
  candidates.push(path.join(__dirname, '..', '..', '..', 'vendor', 'whisper', `${process.platform}-${process.arch}`, exe));
  return candidates.find((c) => fs.existsSync(c)) || null;
}

// Moyens de calcul (cartes graphiques, processeur), listés par « acc-devices » (une fois par lancement).
let devicesCache = null;
function listDevices({ force } = {}) {
  if (process.env.ACC_WHISPER_DEVICES) return Promise.resolve(JSON.parse(process.env.ACC_WHISPER_DEVICES));
  if (devicesCache && !force) return Promise.resolve(devicesCache);
  const bin = binPath();
  const exe = bin && path.join(path.dirname(bin), process.platform === 'win32' ? 'acc-devices.exe' : 'acc-devices');
  if (!exe || !fs.existsSync(exe)) return Promise.resolve((devicesCache = []));
  return new Promise((resolve) => {
    const p = spawn(exe, [], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, cwd: path.dirname(exe) });
    let out = '';
    const t = setTimeout(() => { try { p.kill(); } catch (e) { /* fini */ } }, 20000);
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => { clearTimeout(t); resolve((devicesCache = [])); });
    p.on('close', () => {
      clearTimeout(t);
      try { devicesCache = JSON.parse(out.trim() || '[]'); } catch (e) { devicesCache = []; }
      resolve(devicesCache);
    });
  });
}
// La carte la plus puissante : carte dédiée avant carte intégrée, puis la plus grande mémoire.
function bestGpu(devices) {
  const gpus = (devices || []).filter((d) => d.gpu >= 0);
  if (!gpus.length) return null;
  return gpus.slice().sort((a, b) => (b.kind === 'gpu') - (a.kind === 'gpu') || (b.total || 0) - (a.total || 0))[0];
}
// Option « device » : 'auto' (meilleure carte), 'cpu', ou le numéro d'une carte.
function deviceArgs(devices, device) {
  if (device === 'cpu') return { args: ['-ng'], label: 'processeur' };
  const gpus = (devices || []).filter((d) => d.gpu >= 0);
  let g = device === 'auto' || device === undefined || device === null ? bestGpu(devices) : gpus.find((d) => d.gpu === Number(device)) || bestGpu(devices);
  if (!g) {
    // Liste indisponible : le moteur prend sa première carte s'il en trouve une.
    return devices && devices.length ? { args: ['-ng'], label: 'processeur' } : { args: [], label: 'automatique' };
  }
  return { args: ['-dev', String(g.gpu)], label: `${g.description || g.name} (${g.backend || 'carte graphique'})`, gpu: g };
}

function modelPath(dir, key) {
  const m = MODELS[key];
  return m ? path.join(dir, m.file) : null;
}

function modelsStatus(dir) {
  const out = {};
  for (const [k, m] of Object.entries(MODELS)) {
    const f = path.join(dir, m.file);
    let size = 0;
    try { size = fs.statSync(f).size; } catch (e) { /* absent */ }
    out[k] = { ...m, present: size > 1e6, size };
  }
  return { models: out, engine: !!binPath(), dir };
}

// Téléchargement du modèle (reprise impossible : on recommence ; vérification SHA-256 si fournie).
async function downloadModel(dir, key, { fetchImpl, onProgress, job = {} }) {
  const m = MODELS[key];
  if (!m) throw new Error('Modèle inconnu.');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, m.file);
  const part = dest + '.part';
  const res = await fetchImpl(BASE_URL + m.file + '?download=true');
  if (!res.ok) throw new Error(`Téléchargement refusé (${res.status}).`);
  const total = Number(res.headers.get('content-length')) || m.bytes;
  const expected = (res.headers.get('x-linked-etag') || '').replace(/"/g, '');
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(part);
  let got = 0, last = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      if (job.canceled) throw new Error('arrêté');
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      hash.update(value);
      if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
      if (onProgress && got - last > 2e6) { last = got; onProgress(got / total, got, total); }
    }
    await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  } catch (e) {
    out.destroy();
    try { fs.unlinkSync(part); } catch (x) { /* rien */ }
    throw e;
  }
  if (got < total * 0.99) { fs.unlinkSync(part); throw new Error('Téléchargement incomplet, réessayez.'); }
  if (/^[0-9a-f]{64}$/.test(expected) && hash.digest('hex') !== expected) { fs.unlinkSync(part); throw new Error('Fichier abîmé pendant le téléchargement, réessayez.'); }
  fs.renameSync(part, dest);
  if (onProgress) onProgress(1, got, total);
  return dest;
}

// Lecture de la sortie JSON complète de whisper-cli : segments et mots (temps du fichier, en s).
function parseJson(json) {
  const out = [];
  for (const seg of json.transcription || []) {
    const s = (seg.offsets && seg.offsets.from || 0) / 1000;
    const e = (seg.offsets && seg.offsets.to || 0) / 1000;
    const words = [];
    let cur = null;
    for (const tk of seg.tokens || []) {
      const tx = tk.text || '';
      if (/^\s*(\[_|<\|)/.test(tx)) continue;
      const ts = tk.offsets ? tk.offsets.from / 1000 : s;
      const te = tk.offsets ? tk.offsets.to / 1000 : e;
      if (!cur || /^\s/.test(tx)) {
        if (cur) words.push(cur);
        cur = { w: tx.trim(), s: ts, e: te, p: tk.p ?? 1, n: 1 };
      } else {
        cur.w += tx; cur.e = te; cur.p += tk.p ?? 1; cur.n++;
      }
    }
    if (cur) words.push(cur);
    const ws = words.filter((w) => w.w).map((w) => ({ w: w.w, s: Math.round(w.s * 100) / 100, e: Math.round(Math.max(w.e, w.s) * 100) / 100, p: Math.round((w.p / w.n) * 100) / 100 }));
    const text = String(seg.text || '').trim();
    if (!text) continue;
    out.push({ s: Math.round(s * 100) / 100, e: Math.round(e * 100) / 100, text, words: ws });
  }
  return out;
}

const isFiller = (w) => FILLERS.test(String(w).toLowerCase().replace(/[.,!?;:…«»"]/g, ''));

// Transcrit un fichier son. Renvoie { segments, language, seconds }.
function transcribe(file, { modelFile, lang = 'fr', threads, prompt, onProgress, job = {}, log = () => {}, device = 'auto' }) {
  const bin = binPath();
  if (!bin) return Promise.reject(new Error("Le moteur de transcription n'est pas inclus dans cette version."));
  if (!modelFile || !fs.existsSync(modelFile)) return Promise.reject(new Error("Le modèle n'est pas encore téléchargé."));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-whisper-'));
  const wav = path.join(tmp, 'son.wav');
  const t0 = Date.now();
  const run = (cmd, args, onErr) => new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    job.procs = [p];
    let err = '';
    p.stdout.on('data', () => {});
    p.stderr.on('data', (d) => { const s = String(d); err = (err + s).slice(-4000); if (onErr) onErr(s); });
    p.on('error', reject);
    p.on('close', (code) => (job.canceled ? reject(new Error('arrêté')) : code === 0 ? resolve() : reject(new Error(err.split('\n').filter(Boolean).slice(-2).join(' / ') || `code ${code}`))));
  });
  return (async () => {
    try {
      // Whisper attend du 16 kHz mono.
      await run(ffmpegPath(), ['-hide_banner', '-nostdin', '-y', '-i', file, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
      const devices = await listDevices();
      let dev = deviceArgs(devices, device);
      const cpuThreads = Math.max(2, Math.min(16, os.cpus().length - 1));
      const go = async (d) => {
        // Sur carte graphique, peu de fils suffisent ; sur processeur, on les utilise presque tous.
        const th = threads || (d.args.includes('-ng') ? cpuThreads : Math.min(4, cpuThreads));
        const args = ['-m', modelFile, '-f', wav, '-l', lang, '-t', String(th), '-ojf', '-of', path.join(tmp, 'texte'), '-pp', '-sns', ...d.args];
        if (prompt) args.push('--prompt', prompt);
        log(`transcription : ${path.basename(file)} (${path.basename(modelFile)}, calcul : ${d.label}, ${th} fils)`);
        await run(bin, args, (s) => {
          if (onProgress) for (const m of s.matchAll(/progress\s*=\s*(\d+)%/g)) onProgress(Math.min(1, Number(m[1]) / 100));
        });
      };
      try {
        await go(dev);
      } catch (e) {
        if (job.canceled || dev.args.includes('-ng')) throw e;
        // La carte graphique a échoué (pilote, mémoire) : on recommence sur le processeur.
        log(`transcription sur carte graphique impossible (${e.message}) : reprise sur le processeur`);
        dev = { args: ['-ng'], label: 'processeur (après échec de la carte graphique)' };
        if (onProgress) onProgress(0);
        await go(dev);
      }
      const json = JSON.parse(fs.readFileSync(path.join(tmp, 'texte.json'), 'utf8'));
      return { segments: parseJson(json), language: (json.result && json.result.language) || lang, seconds: Math.round((Date.now() - t0) / 1000), device: dev.label };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  })();
}

module.exports = { listDevices, bestGpu, deviceArgs, MODELS, binPath, modelPath, modelsStatus, downloadModel, parseJson, transcribe, isFiller, HALLU, FILLERS, BASE_URL };
