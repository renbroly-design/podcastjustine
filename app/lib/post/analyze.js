// Analyse d'une piste pour l'affichage : forme d'onde (min/max tous les 5 ms), spectrogramme
// (64 bandes tous les 20 ms) et passage le plus calme (« ambiance de la pièce »).
// Le résultat est gardé en cache : une séance de 2 h ne s'analyse qu'une fois.
// S'exécute dans un fil séparé (worker_threads) pour ne jamais bloquer l'app.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { isMainThread, parentPort, workerData } = require('node:worker_threads');
const { AudioFile } = require('./audio-file');

const PEAKS_PER_SEC = 200;
const SPEC_PER_SEC = 50;
const BANDS = 64;
const CACHE_VERSION = 1;

function fftFactory(n) {
  const levels = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let x = i, r = 0;
    for (let b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
  const re = new Float64Array(n), im = new Float64Array(n);
  // Renvoie le module au carré des n/2 premières raies.
  return (input, power) => {
    for (let i = 0; i < n; i++) { re[rev[i]] = input[i]; im[rev[i]] = 0; }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = i + j, b = a + half;
          const tr = re[b] * cos[k] - im[b] * sin[k];
          const ti = re[b] * sin[k] + im[b] * cos[k];
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
    for (let i = 0; i < n / 2; i++) power[i] = re[i] * re[i] + im[i] * im[i];
  };
}

function cacheBase(cacheDir, file) {
  const st = fs.statSync(file);
  const key = `${path.basename(file).replace(/[^\w.-]+/g, '_')}-${st.size}-${Math.round(st.mtimeMs)}-v${CACHE_VERSION}`;
  return path.join(cacheDir, key);
}

function analyze(file, cacheDir, onProgress) {
  const base = cacheBase(cacheDir, file);
  if (fs.existsSync(base + '.json')) {
    try { return { ...JSON.parse(fs.readFileSync(base + '.json', 'utf8')), base, cached: true }; } catch (e) { /* refait l'analyse */ }
  }
  const af = new AudioFile(file);
  try {
    const rate = af.rate;
    const peakLen = rate / PEAKS_PER_SEC; // fractionnaire si besoin
    const hop = Math.round(rate / SPEC_PER_SEC);
    let N = 1;
    while (N < rate * 0.021) N <<= 1;
    const fft = fftFactory(N);
    const win = new Float64Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
    // Bandes logarithmiques de 50 Hz à 16 kHz (ou la moitié de la fréquence d'échantillonnage).
    const fMax = Math.min(16000, rate / 2);
    const edges = [];
    for (let b = 0; b <= BANDS; b++) edges.push(Math.max(1, Math.round((50 * Math.pow(fMax / 50, b / BANDS) * N) / rate)));

    const nPeaks = Math.ceil(af.frames / peakLen);
    const nSpec = Math.ceil(af.frames / hop);
    const peaks = new Int16Array(nPeaks * 2);
    const spec = new Uint8Array(nSpec * BANDS);
    const CHUNK = rate * 10;
    const buf = new Float32Array(CHUNK + N);
    const frame = new Float64Array(N);
    const power = new Float64Array(N / 2);
    let pIndex = 0;
    let sIndex = 0;
    for (let start = 0; start < af.frames; start += CHUNK) {
      const count = Math.min(CHUNK, af.frames - start);
      af.read(start, count + N, buf); // N images de plus pour la dernière fenêtre
      // Forme d'onde.
      while (pIndex < nPeaks) {
        const a = Math.floor(pIndex * peakLen);
        const b = Math.min(af.frames, Math.floor((pIndex + 1) * peakLen));
        if (b > start + count) break;
        let mn = 0, mx = 0;
        for (let i = a - start; i < b - start; i++) { const v = buf[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
        peaks[pIndex * 2] = Math.round(Math.max(-1, mn) * 32767);
        peaks[pIndex * 2 + 1] = Math.round(Math.min(1, mx) * 32767);
        pIndex++;
      }
      // Spectrogramme.
      while (sIndex < nSpec) {
        const a = sIndex * hop - start;
        if (sIndex * hop >= start + count) break;
        for (let i = 0; i < N; i++) frame[i] = (buf[a + i] || 0) * win[i];
        fft(frame, power);
        for (let band = 0; band < BANDS; band++) {
          let e = 0;
          const lo = edges[band], hi = Math.max(edges[band] + 1, edges[band + 1]);
          for (let k = lo; k < hi && k < N / 2; k++) e += power[k];
          e /= hi - lo;
          const db = 10 * Math.log10(e / ((N / 4) * (N / 4)) + 1e-14);
          spec[sIndex * BANDS + band] = Math.max(0, Math.min(255, Math.round(((db + 110) / 90) * 255)));
        }
        sIndex++;
      }
      if (onProgress) onProgress(Math.min(1, (start + count) / af.frames));
    }

    // Passage le plus calme mais pas muet (0,5 s) : sert d'« ambiance de la pièce ».
    let roomTone = null;
    const W = PEAKS_PER_SEC / 2;
    let best = Infinity;
    for (let i = 0; i + W <= nPeaks; i += 10) {
      let mx = 0;
      for (let j = i; j < i + W; j++) mx = Math.max(mx, -peaks[j * 2], peaks[j * 2 + 1]);
      if (mx > 3 && mx < best) { best = mx; roomTone = { s: i / PEAKS_PER_SEC, len: W / PEAKS_PER_SEC }; }
    }

    const meta = {
      rate, channels: af.channels, bits: af.bits, frames: af.frames, duration: af.duration,
      peaksPerSec: PEAKS_PER_SEC, specPerSec: rate / hop, bands: BANDS, nPeaks, nSpec, roomTone,
    };
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(base + '.peaks', Buffer.from(peaks.buffer));
    fs.writeFileSync(base + '.spec', Buffer.from(spec.buffer));
    fs.writeFileSync(base + '.json', JSON.stringify(meta));
    return { ...meta, base, cached: false };
  } finally {
    af.close();
  }
}

function loadAnalysis(base) {
  const peaks = fs.readFileSync(base + '.peaks');
  const spec = fs.readFileSync(base + '.spec');
  return {
    peaks: peaks.buffer.slice(peaks.byteOffset, peaks.byteOffset + peaks.byteLength),
    spec: spec.buffer.slice(spec.byteOffset, spec.byteOffset + spec.byteLength),
  };
}

if (!isMainThread && workerData && workerData.task === 'analyze') {
  try {
    let last = 0;
    const meta = analyze(workerData.file, workerData.cacheDir, (r) => {
      const now = Date.now();
      if (now - last > 200 || r === 1) { last = now; parentPort.postMessage({ type: 'progress', ratio: r }); }
    });
    parentPort.postMessage({ type: 'done', meta });
  } catch (e) {
    parentPort.postMessage({ type: 'error', message: e.message });
  }
}

module.exports = { analyze, loadAnalysis, PEAKS_PER_SEC, BANDS };
