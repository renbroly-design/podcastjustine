// Écriture et lecture de fichiers WAV (PCM 24 bits, mono, 48 kHz), en flux continu.
'use strict';
const fs = require('node:fs');

const BITS = 24;
const BYTES = BITS / 8;
const MAX_INT = 8388607;

function wavHeader(sampleRate, channels, dataBytes) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(Math.min(36 + dataBytes, 0xffffffff), 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * channels * BYTES, 28);
  h.writeUInt16LE(channels * BYTES, 32);
  h.writeUInt16LE(BITS, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(Math.min(dataBytes, 0xffffffff), 40);
  return h;
}

function floatToInt24(samples, start = 0) {
  const n = samples.length - start;
  const buf = Buffer.alloc(Math.max(0, n) * BYTES);
  for (let i = 0; i < n; i++) {
    let v = samples[start + i];
    if (!(v > -1)) v = v <= -1 ? -1 : 0; // NaN et saturation négative
    else if (v > 1) v = 1;
    buf.writeIntLE(Math.round(v * MAX_INT), i * BYTES, BYTES);
  }
  return buf;
}

class WavWriter {
  constructor(path, sampleRate = 48000) {
    this.path = path;
    this.sampleRate = sampleRate;
    this.fd = fs.openSync(path, 'w');
    this.frames = 0;
    this.lastHeaderUpdate = 0;
    fs.writeSync(this.fd, wavHeader(sampleRate, 1, 0), 0, 44, 0);
  }

  // Écrit des échantillons qui commencent à la position `offset` (en échantillons depuis le début).
  // Comble les trous par du silence et ignore ce qui chevauche déjà l'écrit.
  write(offset, samples) {
    if (this.fd === null) return;
    if (offset > this.frames) this.writeSilence(offset - this.frames);
    const skip = Math.max(0, this.frames - offset);
    if (skip >= samples.length) return;
    const buf = floatToInt24(samples, skip);
    fs.writeSync(this.fd, buf, 0, buf.length, 44 + this.frames * BYTES);
    this.frames += samples.length - skip;
    if (this.frames - this.lastHeaderUpdate > this.sampleRate * 5) this.updateHeader();
  }

  writeSilence(count) {
    const chunk = Buffer.alloc(Math.min(count, this.sampleRate) * BYTES);
    let left = count;
    while (left > 0) {
      const n = Math.min(left, chunk.length / BYTES);
      fs.writeSync(this.fd, chunk, 0, n * BYTES, 44 + this.frames * BYTES);
      this.frames += n;
      left -= n;
    }
  }

  padTo(frames) {
    if (frames > this.frames) this.writeSilence(frames - this.frames);
  }

  updateHeader() {
    fs.writeSync(this.fd, wavHeader(this.sampleRate, 1, this.frames * BYTES), 0, 44, 0);
    this.lastHeaderUpdate = this.frames;
    // Écriture forcée sur le disque toutes les 5 s : même si l'ordinateur est éteint de force,
    // la piste reste lisible jusqu'aux dernières secondes.
    try { fs.fsyncSync(this.fd); } catch (e) { /* disque réseau : sans effet */ }
  }

  close() {
    if (this.fd === null) return;
    this.updateHeader();
    fs.closeSync(this.fd);
    this.fd = null;
  }
}

// Lit l'en-tête d'un WAV PCM et renvoie la position et la taille des données.
function readWavInfo(fd) {
  const head = Buffer.alloc(12);
  fs.readSync(fd, head, 0, 12, 0);
  if (head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Fichier WAV invalide');
  }
  let pos = 12;
  let fmt = null;
  const size = fs.fstatSync(fd).size;
  while (pos + 8 <= size) {
    const ch = Buffer.alloc(8);
    fs.readSync(fd, ch, 0, 8, pos);
    const id = ch.toString('ascii', 0, 4);
    let len = ch.readUInt32LE(4);
    if (id === 'fmt ') {
      const f = Buffer.alloc(16);
      fs.readSync(fd, f, 0, 16, pos + 8);
      fmt = { format: f.readUInt16LE(0), channels: f.readUInt16LE(2), sampleRate: f.readUInt32LE(4), bits: f.readUInt16LE(14) };
    } else if (id === 'data') {
      if (!fmt) throw new Error('En-tête WAV incomplet');
      // Taille non mise à jour (enregistrement interrompu) : on prend la fin du fichier.
      if (len === 0 || pos + 8 + len > size) len = size - pos - 8;
      return { ...fmt, dataOffset: pos + 8, dataBytes: len };
    }
    pos += 8 + len + (len % 2);
  }
  throw new Error('Données WAV introuvables');
}

module.exports = { WavWriter, wavHeader, floatToInt24, readWavInfo, BYTES, MAX_INT };
