// Fil d'exécution séparé : applique RNNoise (le même type de filtre anti-bruit que
// les appels vocaux) à chaque piste brute et écrit la version « _filtre.wav ».
'use strict';
const fs = require('node:fs');
const { parentPort, workerData } = require('node:worker_threads');
const { readWavInfo, wavHeader, floatToInt24, BYTES } = require('./wav');

// RNNoise ne fonctionne que dans un environnement « navigateur » : on le lui simule ici,
// isolé dans ce fil d'exécution.
globalThis.window = globalThis;

// Décalage introduit par RNNoise (en échantillons), compensé pour que la piste filtrée
// reste parfaitement alignée avec la piste brute. Mesuré par test/unit/denoise.test.js.
const RNNOISE_DELAY = Number(process.env.RNNOISE_DELAY_OVERRIDE ?? 960);

async function run() {
  const { Rnnoise } = await import('@shiguredo/rnnoise-wasm');
  const rnnoise = await Rnnoise.load();
  const FRAME = rnnoise.frameSize; // 480 échantillons = 10 ms à 48 kHz
  const { jobs } = workerData;

  for (let j = 0; j < jobs.length; j++) {
    const { input, output } = jobs[j];
    const inFd = fs.openSync(input, 'r');
    const info = readWavInfo(inFd);
    if (info.format !== 1 || info.bits !== 24 || info.channels !== 1) {
      fs.closeSync(inFd);
      throw new Error('Format inattendu pour ' + input);
    }
    const total = Math.floor(info.dataBytes / BYTES);
    const outFd = fs.openSync(output, 'w');
    fs.writeSync(outFd, wavHeader(info.sampleRate, 1, total * BYTES), 0, 44, 0);
    const state = rnnoise.createDenoiseState();

    const CHUNK = FRAME * 200; // 2 secondes
    const raw = Buffer.alloc(CHUNK * BYTES);
    const frame = new Float32Array(FRAME);
    let readPos = 0; // échantillons lus (silence ajouté en fin pour vider le délai)
    let toSkip = RNNOISE_DELAY; // échantillons de sortie à ignorer en tête
    let written = 0;
    let lastReport = 0;
    const inputTotal = total + RNNOISE_DELAY;
    let carry = new Float32Array(0);

    while (readPos < inputTotal) {
      const want = Math.min(CHUNK, inputTotal - readPos);
      const block = new Float32Array(carry.length + want);
      block.set(carry, 0);
      const realLeft = Math.max(0, total - readPos);
      const realCount = Math.min(want, realLeft);
      if (realCount > 0) {
        fs.readSync(inFd, raw, 0, realCount * BYTES, info.dataOffset + readPos * BYTES);
        for (let i = 0; i < realCount; i++) block[carry.length + i] = raw.readIntLE(i * BYTES, BYTES) / 8388608;
      }
      readPos += want;

      const usable = block.length - (block.length % FRAME);
      const isLast = readPos >= inputTotal;
      const end = isLast ? block.length : usable;
      const out = new Float32Array(end);
      for (let f = 0; f < end; f += FRAME) {
        frame.fill(0);
        const n = Math.min(FRAME, end - f);
        for (let i = 0; i < n; i++) frame[i] = block[f + i] * 32768;
        state.processFrame(frame);
        for (let i = 0; i < n; i++) out[f + i] = frame[i] / 32768;
      }
      carry = isLast ? new Float32Array(0) : block.slice(usable);

      let start = 0;
      if (toSkip > 0) {
        start = Math.min(toSkip, out.length);
        toSkip -= start;
      }
      const keep = Math.min(out.length - start, total - written);
      if (keep > 0) {
        const buf = floatToInt24(out.subarray(start, start + keep));
        fs.writeSync(outFd, buf, 0, buf.length, 44 + written * BYTES);
        written += keep;
      }
      if (written - lastReport > info.sampleRate * 30 || written >= total) {
        lastReport = written;
        parentPort.postMessage({ type: 'progress', file: j, files: jobs.length, ratio: total ? written / total : 1, output });
      }
    }
    state.destroy();
    fs.closeSync(inFd);
    fs.closeSync(outFd);
  }
  parentPort.postMessage({ type: 'done' });
}

run().catch((err) => parentPort.postMessage({ type: 'error', message: String((err && err.message) || err) }));
