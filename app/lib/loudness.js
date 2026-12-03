// Normalisation du volume des pistes filtrées (norme des podcasts) :
//  - mesure de la sonie intégrée selon la recommandation UIT-R BS.1770 (en LUFS) ;
//  - gain pour amener la piste à -16 LUFS ;
//  - limiteur à anticipation (5 ms) pour qu'aucun échantillon ne dépasse -1 dBFS.
'use strict';
const fs = require('node:fs');
const { floatToInt24, BYTES } = require('./wav');

const TARGET_LUFS = -16;
const CEILING = Math.pow(10, -1 / 20); // -1 dBFS
const MAX_BOOST_DB = 20;
const MAX_CUT_DB = -12;

// Filtre biquad (forme directe II transposée).
function biquad(b0, b1, b2, a0, a1, a2) {
  const B0 = b0 / a0, B1 = b1 / a0, B2 = b2 / a0, A1 = a1 / a0, A2 = a2 / a0;
  let z1 = 0, z2 = 0;
  return (x) => {
    const y = B0 * x + z1;
    z1 = B1 * x - A1 * y + z2;
    z2 = B2 * x - A2 * y;
    return y;
  };
}

// Pondération « K » de BS.1770 : plateau aigu de +4 dB puis passe-haut à 38 Hz.
function kWeighting(sr) {
  if (sr === 48000) {
    // Coefficients publiés dans BS.1770 pour 48 kHz (fréquence des enregistrements).
    const shelf48 = biquad(1.53512485958697, -2.69169618940638, 1.19839281085285, 1, -1.69065929318241, 0.73248077421585);
    const hp48 = biquad(1, -2, 1, 1, -1.99004745483398, 0.99007225036621);
    return (x) => hp48(shelf48(x));
  }
  // Autres fréquences : approximation par les mêmes filtres recalculés.
  let w = (2 * Math.PI * 1681.974450955533) / sr;
  let A = Math.pow(10, 3.999843853973347 / 40);
  let alpha = Math.sin(w) / (2 * 0.7071752369554196);
  const c = Math.cos(w), sA = 2 * Math.sqrt(A) * alpha;
  const shelf = biquad(
    A * ((A + 1) + (A - 1) * c + sA), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - sA),
    (A + 1) - (A - 1) * c + sA, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - sA,
  );
  w = (2 * Math.PI * 38.13547087602444) / sr;
  alpha = Math.sin(w) / (2 * 0.5003270373238773);
  const c2 = Math.cos(w);
  const hp = biquad(1, -2, 1, 1 + alpha, -2 * c2, 1 - alpha);
  return (x) => hp(shelf(x));
}

// Mesure de la sonie intégrée, alimentée au fil de l'eau.
class LoudnessMeter {
  constructor(sr) {
    this.k = kWeighting(sr);
    this.seg = Math.round(sr / 10); // segments de 100 ms (blocs de 400 ms, recouvrement 75 %)
    this.acc = 0;
    this.n = 0;
    this.segments = [];
  }

  push(samples) {
    for (let i = 0; i < samples.length; i++) {
      const y = this.k(samples[i]);
      this.acc += y * y;
      if (++this.n === this.seg) { this.segments.push(this.acc / this.seg); this.acc = 0; this.n = 0; }
    }
  }

  // Sonie intégrée en LUFS (-Infinity si la piste est muette).
  integrated() {
    return integratedFromSegments(this.segments);
  }
}

// Sonie de plusieurs canaux (stéréo) : les énergies des canaux s'additionnent (BS.1770).
function combinedIntegrated(meters) {
  if (meters.length === 1) return meters[0].integrated();
  const n = Math.min(...meters.map((m) => m.segments.length));
  const seg = new Array(n).fill(0);
  for (const m of meters) for (let i = 0; i < n; i++) seg[i] += m.segments[i];
  return integratedFromSegments(seg);
}

function integratedFromSegments(s) {
  {
    const blocks = [];
    for (let i = 0; i + 3 < s.length; i++) blocks.push((s[i] + s[i + 1] + s[i + 2] + s[i + 3]) / 4);
    const lufs = (z) => -0.691 + 10 * Math.log10(z);
    const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
    const abs = blocks.filter((z) => z > 0 && lufs(z) > -70);
    if (!abs.length) return -Infinity;
    const rel = lufs(mean(abs)) - 10;
    const kept = abs.filter((z) => lufs(z) > rel);
    return lufs(mean(kept.length ? kept : abs));
  }
}

// Gain (linéaire) pour amener une piste à la sonie visée.
function normalizationGain(lufs, target = TARGET_LUFS) {
  if (!Number.isFinite(lufs)) return 1;
  const db = Math.min(MAX_BOOST_DB, Math.max(MAX_CUT_DB, target - lufs));
  return Math.pow(10, db / 20);
}

// Applique gain + limiteur à un fichier WAV 24 bits mono, sur place.
// Principe du limiteur : pour chaque échantillon, le gain nécessaire est connu 5 ms à l'avance ;
// il est atteint progressivement (pas de clic) puis relâché en douceur (~100 ms).
function applyGainLimiter(path, { dataOffset, total, sampleRate }, gain, onProgress) {
  const L = Math.max(1, Math.round(sampleRate * 0.005));
  const release = 1 - Math.exp(-1 / (0.1 * sampleRate));
  const CHUNK = sampleRate * 10;
  const fd = fs.openSync(path, 'r+');
  const raw = Buffer.alloc((CHUNK + L) * BYTES);
  const x = new Float32Array(CHUNK + L);
  const need = new Float32Array(CHUNK + L);
  const dq = new Int32Array(CHUNK + L);
  const ring = new Float32Array(L).fill(1); // L dernières valeurs du gain lissé (moyenne glissante)
  let ringPos = 0;
  let ringSum = L;
  let h = 1;
  let peakOut = 0;
  try {
    for (let start = 0; start < total; start += CHUNK) {
      const count = Math.min(CHUNK, total - start);
      const avail = Math.min(count + L - 1, total - start);
      fs.readSync(fd, raw, 0, avail * BYTES, dataOffset + start * BYTES);
      for (let i = 0; i < avail; i++) {
        x[i] = raw.readIntLE(i * BYTES, BYTES) / 8388608;
        const a = Math.abs(x[i] * gain);
        need[i] = a > CEILING ? CEILING / a : 1;
      }
      for (let i = avail; i < count + L - 1; i++) need[i] = 1;
      // Minimum glissant sur les L échantillons à venir (file monotone).
      let head = 0, tail = 0;
      const out = new Float32Array(count);
      for (let i = 0; i < count + L - 1; i++) {
        while (tail > head && need[dq[tail - 1]] >= need[i]) tail--;
        dq[tail++] = i;
        const n = i - L + 1;
        if (n < 0) continue;
        if (dq[head] < n) head++;
        const s = need[dq[head]];
        h = s < h ? s : h + (s - h) * release;
        ringSum += h - ring[ringPos];
        ring[ringPos] = h;
        ringPos = (ringPos + 1) % L;
        let v = x[n] * gain * Math.min(1, ringSum / L);
        if (v > CEILING) v = CEILING; else if (v < -CEILING) v = -CEILING;
        if (Math.abs(v) > peakOut) peakOut = Math.abs(v);
        out[n] = v;
      }
      const buf = floatToInt24(out);
      fs.writeSync(fd, buf, 0, buf.length, dataOffset + start * BYTES);
      if (onProgress) onProgress(Math.min(1, (start + count) / total));
    }
  } finally {
    fs.closeSync(fd);
  }
  return { peak: peakOut };
}

// Limiteur à anticipation en flux continu (plusieurs canaux liés) : même principe que
// applyGainLimiter, pour l'export (le son sort avec un retard de `look` images).
class StreamLimiter {
  constructor(channels, sampleRate, ceiling = CEILING, gain = 1) {
    this.ch = channels;
    this.ceiling = ceiling;
    this.gain = gain;
    this.L = Math.max(1, Math.round(sampleRate * 0.005));
    this.release = 1 - Math.exp(-1 / (0.1 * sampleRate));
    const L = this.L;
    this.delay = new Float32Array(L * channels); // dernières images reçues
    this.dqIdx = new Float64Array(L + 1);
    this.dqVal = new Float32Array(L + 1);
    this.head = 0; this.tail = 0; this.size = 0;
    this.ring = new Float32Array(L).fill(1);
    this.ringPos = 0;
    this.ringSum = L;
    this.h = 1;
    this.n = 0; // images reçues
    this.peak = 0;
  }

  // Entrée et sortie entrelacées ; renvoie les images prêtes (retardées de L - 1).
  process(input) {
    const ch = this.ch, L = this.L, cap = L + 1;
    const frames = input.length / ch;
    const out = new Float32Array(frames * ch);
    let o = 0;
    for (let i = 0; i < frames; i++) {
      let a = 0;
      for (let c = 0; c < ch; c++) { const v = Math.abs(input[i * ch + c] * this.gain); if (v > a) a = v; }
      const need = a > this.ceiling ? this.ceiling / a : 1;
      const n = this.n++;
      // File monotone (minimum glissant sur les L images à venir).
      while (this.size && this.dqVal[(this.tail - 1 + cap) % cap] >= need) { this.tail = (this.tail - 1 + cap) % cap; this.size--; }
      this.dqIdx[this.tail] = n; this.dqVal[this.tail] = need; this.tail = (this.tail + 1) % cap; this.size++;
      const slot = n % L;
      // Image qui sort : celle reçue il y a L - 1 images.
      const m = n - L + 1;
      if (m >= 0) {
        while (this.size && this.dqIdx[this.head] < m) { this.head = (this.head + 1) % cap; this.size--; }
        const sNeed = this.dqVal[this.head];
        this.h = sNeed < this.h ? sNeed : this.h + (sNeed - this.h) * this.release;
        this.ringSum += this.h - this.ring[this.ringPos];
        this.ring[this.ringPos] = this.h;
        this.ringPos = (this.ringPos + 1) % L;
        const g = this.gain * Math.min(1, this.ringSum / L);
        const ms = m % L;
        for (let c = 0; c < ch; c++) {
          let v = this.delay[ms * ch + c] * g;
          if (v > this.ceiling) v = this.ceiling; else if (v < -this.ceiling) v = -this.ceiling;
          if (Math.abs(v) > this.peak) this.peak = Math.abs(v);
          out[o++] = v;
        }
      }
      for (let c = 0; c < ch; c++) this.delay[slot * ch + c] = input[i * ch + c];
    }
    return o === out.length ? out : out.subarray(0, o);
  }

  // Fin du flux : rend les dernières images.
  flush() {
    return this.process(new Float32Array((this.L - 1) * this.ch));
  }
}

module.exports = { LoudnessMeter, normalizationGain, applyGainLimiter, kWeighting, combinedIntegrated, StreamLimiter, TARGET_LUFS, CEILING };
