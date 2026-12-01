// Fil d'exécution séparé : crée la version « _filtre.wav » de chaque piste.
// Trois traitements, la piste brute n'étant jamais modifiée :
//  1. RNNoise : suppression du bruit de fond (même famille de filtre que les appels vocaux) ;
//  2. porte de voix : entre les phrases, le reste de bruit et la fin de réverbération sont atténués ;
//  3. anti-écho (« diaphonie ») : quand un autre participant parle, sa voix captée en écho
//     dans le micro de quelqu'un d'autre (haut-parleurs, pièce) est atténuée sur cette piste ;
//  4. normalisation du volume à -16 LUFS (norme des podcasts) avec un limiteur à -1 dBFS :
//     toutes les voix arrivent au même niveau, sans saturation.
// Toutes les pistes sont analysées ensemble, puisqu'elles sont alignées au même instant.
'use strict';
const fs = require('node:fs');
const { parentPort, workerData } = require('node:worker_threads');
const { readWavInfo, wavHeader, floatToInt24, BYTES } = require('./wav');
const { LoudnessMeter, normalizationGain, applyGainLimiter } = require('./loudness');

// RNNoise ne fonctionne que dans un environnement « navigateur » : on le lui simule ici.
globalThis.window = globalThis;

// Décalage introduit par RNNoise (en échantillons, multiple de 480), compensé pour que la
// piste filtrée reste parfaitement alignée avec la piste brute.
const RNNOISE_DELAY = Number(process.env.RNNOISE_DELAY_OVERRIDE ?? 960);

// Réglages de la porte et de l'anti-écho (trames de 10 ms).
const FLOOR = 0.1; // atténuation maximale : -20 dB
const VAD_OPEN = 0.6; // probabilité de voix à partir de laquelle la porte est ouverte
const VAD_CLOSED = 0.2;
const CROSSTALK_DB = 12; // une piste 12 dB sous la voix d'un autre participant est considérée comme de l'écho
const CROSSTALK_OPEN_DB = 6; // il faut parler à moins de 6 dB de l'autre pour rouvrir (vraie prise de parole)
const CROSSTALK_WINDOW = 50; // 500 ms : l'écho arrive avec le retard du réseau
const LOOKAHEAD = 3; // ouverture 30 ms en avance, pour ne pas couper le début des mots
const HOLD = 15; // 150 ms de maintien avant de refermer
const RELEASE = 0.89; // refermeture progressive (environ -20 dB en 200 ms)
const PRE_TARGET_LUFS = -24; // niveau minimal d'une voix avant le filtre

let RnnoiseClass;

async function engine() {
  if (!RnnoiseClass) ({ Rnnoise: RnnoiseClass } = await import('@shiguredo/rnnoise-wasm'));
  return RnnoiseClass.load();
}

function openTrack(path) {
  const fd = fs.openSync(path, 'r');
  const info = readWavInfo(fd);
  if (info.format !== 1 || info.bits !== 24 || info.channels !== 1) {
    fs.closeSync(fd);
    throw new Error('Format inattendu pour ' + path);
  }
  return { fd, info, total: Math.floor(info.dataBytes / BYTES) };
}

// Sonie de la piste brute : un micro très faible est remonté AVANT le filtre, sinon RNNoise
// reconnaît mal la voix et la porte la couperait en partie.
function measureRaw(track) {
  const meter = new LoudnessMeter(track.info.sampleRate);
  const CHUNK = track.info.sampleRate * 10;
  const raw = Buffer.alloc(CHUNK * BYTES);
  const x = new Float32Array(CHUNK);
  for (let start = 0; start < track.total; start += CHUNK) {
    const n = Math.min(CHUNK, track.total - start);
    fs.readSync(track.fd, raw, 0, n * BYTES, track.info.dataOffset + start * BYTES);
    for (let i = 0; i < n; i++) x[i] = raw.readIntLE(i * BYTES, BYTES) / 8388608;
    meter.push(n === CHUNK ? x : x.subarray(0, n));
  }
  return meter.integrated();
}

// Gain d'entrée : seulement pour remonter un micro trop faible (jamais pour baisser).
function inputGain(lufs) {
  return Math.max(1, normalizationGain(lufs, PRE_TARGET_LUFS));
}

// Passe RNNoise sur une piste. Appelle onFrame(indexDeTrameEnSortie, trame, probabilitéDeVoix)
// avec des trames déjà recalées (le délai de RNNoise est compensé).
function runRnnoise(rnnoise, track, onFrame) {
  const pre = (track.preGain || 1) * 32768;
  const FRAME = rnnoise.frameSize;
  const state = rnnoise.createDenoiseState();
  const delayFrames = RNNOISE_DELAY / FRAME;
  const framesIn = Math.ceil((track.total + RNNOISE_DELAY) / FRAME);
  const CHUNK_FRAMES = 200;
  const raw = Buffer.alloc(CHUNK_FRAMES * FRAME * BYTES);
  const frame = new Float32Array(FRAME);
  for (let f0 = 0; f0 < framesIn; f0 += CHUNK_FRAMES) {
    const nFrames = Math.min(CHUNK_FRAMES, framesIn - f0);
    const startSample = f0 * FRAME;
    const realCount = Math.max(0, Math.min(nFrames * FRAME, track.total - startSample));
    if (realCount > 0) fs.readSync(track.fd, raw, 0, realCount * BYTES, track.info.dataOffset + startSample * BYTES);
    for (let k = 0; k < nFrames; k++) {
      for (let i = 0; i < FRAME; i++) {
        const idx = k * FRAME + i;
        frame[i] = idx < realCount ? (raw.readIntLE(idx * BYTES, BYTES) / 8388608) * pre : 0;
      }
      const vad = state.processFrame(frame);
      const outIndex = f0 + k - delayFrames;
      if (outIndex >= 0) {
        for (let i = 0; i < FRAME; i++) frame[i] /= 32768;
        onFrame(outIndex, frame, vad);
      }
    }
  }
  state.destroy();
}

// Centile (0 à 1) d'une liste de valeurs.
function percentile(values, q) {
  if (!values.length) return 0;
  const s = Float64Array.from(values).sort();
  return s[Math.min(s.length - 1, Math.floor(s.length * q))];
}

const toDb = (x) => (x > 1e-9 ? 20 * Math.log10(x) : -180);

// Calcule le gain de chaque trame de chaque piste à partir de l'analyse (voix et niveau).
function computeGains(analysis, nFrames) {
  const T = analysis.length;
  // Niveau normalisé : par rapport au niveau de la voix de la personne sur sa propre piste.
  // On prend le haut de la distribution (90e centile) : l'écho des autres, plus faible,
  // ne doit pas servir de référence.
  const norm = analysis.map((a) => {
    const speech = [];
    for (let k = 0; k < nFrames; k++) if (a.vad[k] > 0.85 && a.rms[k] > 0) speech.push(a.rms[k]);
    let ref = percentile(speech, 0.9);
    if (!ref) { for (let k = 0; k < nFrames; k++) ref = Math.max(ref, a.rms[k]); }
    const n = new Float32Array(nFrames);
    for (let k = 0; k < nFrames; k++) n[k] = toDb(a.rms[k] / (ref || 1));
    return n;
  });
  // Niveau « en train de parler » (sinon très bas), puis maximum glissant sur la fenêtre d'écho.
  const recentMax = analysis.map((a, t) => {
    const m = new Float32Array(nFrames);
    const dq = [];
    const val = (k) => (a.vad[k] > VAD_OPEN ? norm[t][k] : -180);
    for (let k = 0; k < nFrames; k++) {
      const v = val(k);
      while (dq.length && val(dq[dq.length - 1]) <= v) dq.pop();
      dq.push(k);
      if (dq[0] <= k - CROSSTALK_WINDOW) dq.shift();
      m[k] = val(dq[0]);
    }
    return m;
  });

  return analysis.map((a, t) => {
    const target = new Float32Array(nFrames);
    let echo = false; // état anti-écho, avec hystérésis pour éviter les ouvertures sur un pic d'écho
    for (let k = 0; k < nFrames; k++) {
      const v = a.vad[k];
      let g = v >= VAD_OPEN ? 1 : v <= VAD_CLOSED ? FLOOR : FLOOR + ((v - VAD_CLOSED) / (VAD_OPEN - VAD_CLOSED)) * (1 - FLOOR);
      if (T > 1) {
        let others = -180;
        for (let o = 0; o < T; o++) if (o !== t && recentMax[o][k] > others) others = recentMax[o][k];
        if (norm[t][k] < others - CROSSTALK_DB) echo = true;
        else if (norm[t][k] > others - CROSSTALK_OPEN_DB) echo = false;
        if (echo) g = Math.min(g, FLOOR);
      }
      target[k] = g;
    }
    const gains = new Float32Array(nFrames);
    let g = FLOOR;
    let hold = 0;
    for (let k = 0; k < nFrames; k++) {
      let want = target[k];
      for (let j = 1; j <= LOOKAHEAD && k + j < nFrames; j++) want = Math.max(want, target[k + j]);
      if (want >= g) { g = want; hold = HOLD; }
      else if (hold > 0) hold--;
      else g = Math.max(want, g * RELEASE);
      gains[k] = g;
    }
    return gains;
  });
}

async function run() {
  const rnnoise = await engine();
  const FRAME = rnnoise.frameSize; // 480 échantillons = 10 ms à 48 kHz
  const tracks = workerData.jobs.map((j) => ({ ...openTrack(j.input), ...j }));
  const steps = tracks.length * 3;
  let step = 0;
  const report = (ratio) => parentPort.postMessage({ type: 'progress', file: step, files: steps, ratio });

  // Passe 0 : niveau des pistes brutes (micro trop faible remonté avant le filtre).
  for (const tr of tracks) tr.preGain = inputGain(measureRaw(tr));

  // Passe 1 : analyse (probabilité de voix et niveau après débruitage, trame par trame).
  const analysis = [];
  for (const tr of tracks) {
    const n = Math.ceil(tr.total / FRAME);
    const a = { vad: new Float32Array(n), rms: new Float32Array(n) };
    runRnnoise(rnnoise, tr, (k, frame, vad) => {
      if (k >= n) return;
      let e = 0;
      for (let i = 0; i < FRAME; i++) e += frame[i] * frame[i];
      a.vad[k] = vad;
      a.rms[k] = Math.sqrt(e / FRAME);
    });
    analysis.push(a);
    report(1);
    step++;
  }
  const nFrames = Math.min(...analysis.map((a) => a.vad.length));
  const gains = computeGains(analysis.map((a) => ({ vad: a.vad.subarray(0, nFrames), rms: a.rms.subarray(0, nFrames) })), nFrames);

  // Passe 2 : débruitage, puis application des gains (variation progressive dans chaque trame).
  for (let t = 0; t < tracks.length; t++) {
    const tr = tracks[t];
    const outFd = fs.openSync(tr.output, 'w');
    fs.writeSync(outFd, wavHeader(tr.info.sampleRate, 1, tr.total * BYTES), 0, 44, 0);
    const g = gains[t];
    const meter = new LoudnessMeter(tr.info.sampleRate);
    tr.meter = meter;
    let written = 0;
    let lastReport = 0;
    const pending = [];
    let pendingLen = 0;
    const flush = () => {
      if (!pendingLen) return;
      const merged = new Float32Array(pendingLen);
      let o = 0;
      for (const p of pending) { merged.set(p, o); o += p.length; }
      const buf = floatToInt24(merged);
      fs.writeSync(outFd, buf, 0, buf.length, 44 + written * BYTES);
      written += pendingLen;
      pending.length = 0;
      pendingLen = 0;
    };
    runRnnoise(rnnoise, tr, (k, frame) => {
      const remaining = tr.total - (written + pendingLen);
      if (remaining <= 0) return;
      const cur = k < nFrames ? g[k] : (nFrames ? g[nFrames - 1] : 1);
      const prev = k > 0 && k - 1 < nFrames ? g[k - 1] : cur;
      const n = Math.min(FRAME, remaining);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = frame[i] * (prev + ((cur - prev) * i) / FRAME);
      meter.push(out);
      pending.push(out);
      pendingLen += n;
      if (pendingLen >= FRAME * 400) flush();
      if (written - lastReport > tr.info.sampleRate * 30) { lastReport = written; report(written / tr.total); }
    });
    flush();
    fs.closeSync(outFd);
    step++;
    report(1);
  }
  for (const tr of tracks) fs.closeSync(tr.fd);

  // Passe 3 : volume amené à -16 LUFS, avec limiteur.
  const levels = [];
  for (const tr of tracks) {
    const lufs = tr.meter.integrated();
    const gain = normalizationGain(lufs);
    const { peak } = applyGainLimiter(tr.output, { dataOffset: 44, total: tr.total, sampleRate: tr.info.sampleRate }, gain, (ratio) => report(ratio));
    levels.push({ output: tr.output, lufsBefore: lufs, gainDb: 20 * Math.log10(gain), peak });
    step++;
    report(1);
  }
  parentPort.postMessage({ type: 'done', levels });
}

if (parentPort && workerData) {
  run().catch((err) => parentPort.postMessage({ type: 'error', message: String((err && err.message) || err) }));
} else {
  module.exports = { computeGains, runRnnoise, openTrack, engine };
}
