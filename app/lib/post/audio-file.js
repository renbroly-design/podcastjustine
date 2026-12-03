// Lecture d'un fichier WAV par morceaux, sans le charger en mémoire (séances de plusieurs heures).
// Formats : PCM 16, 24, 32 bits ou flottant 32 bits, mono ou multicanal (ramené en mono pour
// l'affichage et le montage de cette étape).
'use strict';
const fs = require('node:fs');

function parseWav(fd, size) {
  const head = Buffer.alloc(12);
  fs.readSync(fd, head, 0, 12, 0);
  if (head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error("Ce fichier n'est pas un WAV lisible.");
  }
  let pos = 12;
  let fmt = null;
  const hdr = Buffer.alloc(8);
  while (pos + 8 <= size) {
    fs.readSync(fd, hdr, 0, 8, pos);
    const id = hdr.toString('ascii', 0, 4);
    let len = hdr.readUInt32LE(4);
    if (id === 'fmt ') {
      const b = Buffer.alloc(Math.min(len, 40));
      fs.readSync(fd, b, 0, b.length, pos + 8);
      let format = b.readUInt16LE(0);
      const bits = b.readUInt16LE(14);
      if (format === 0xfffe && b.length >= 26) format = b.readUInt16LE(24); // WAVE_FORMAT_EXTENSIBLE
      fmt = { format, channels: b.readUInt16LE(2), rate: b.readUInt32LE(4), bits };
    } else if (id === 'data') {
      if (!fmt) throw new Error('Fichier WAV incomplet (format manquant).');
      // Taille inscrite parfois fausse (enregistrement interrompu) : on se fie au fichier.
      const real = size - (pos + 8);
      if (len === 0 || len > real || len === 0xffffffff) len = real;
      const bytes = fmt.bits / 8;
      const frameBytes = bytes * fmt.channels;
      const ok = (fmt.format === 1 && [16, 24, 32].includes(fmt.bits)) || (fmt.format === 3 && fmt.bits === 32);
      if (!ok) throw new Error(`Format WAV non pris en charge (${fmt.bits} bits, code ${fmt.format}).`);
      return { ...fmt, bytes, frameBytes, dataOffset: pos + 8, frames: Math.floor(len / frameBytes) };
    }
    pos += 8 + len + (len % 2);
  }
  throw new Error('Fichier WAV sans données audio.');
}

class AudioFile {
  constructor(path) {
    this.path = path;
    this.fd = fs.openSync(path, 'r');
    const st = fs.fstatSync(this.fd);
    this.size = st.size;
    this.mtimeMs = st.mtimeMs;
    Object.assign(this, parseWav(this.fd, st.size));
    this.duration = this.frames / this.rate;
    this.buf = Buffer.alloc(0);
  }

  // Lit `count` images à partir de `start` (en images du fichier) ; mono, valeurs -1..1.
  // Les images hors du fichier valent 0.
  read(start, count, out = new Float32Array(count)) {
    out.fill(0, 0, count);
    const from = Math.max(0, start);
    const to = Math.min(this.frames, start + count);
    if (to <= from) return out;
    const n = to - from;
    const need = n * this.frameBytes;
    if (this.buf.length < need) this.buf = Buffer.alloc(need);
    fs.readSync(this.fd, this.buf, 0, need, this.dataOffset + from * this.frameBytes);
    const ch = this.channels;
    const b = this.buf;
    const o = from - start;
    const inv = 1 / ch;
    for (let i = 0; i < n; i++) {
      let acc = 0;
      const base = i * this.frameBytes;
      for (let c = 0; c < ch; c++) {
        const p = base + c * this.bytes;
        let v;
        if (this.format === 3) v = b.readFloatLE(p);
        else if (this.bits === 16) v = b.readInt16LE(p) / 32768;
        else if (this.bits === 24) v = b.readIntLE(p, 3) / 8388608;
        else v = b.readInt32LE(p) / 2147483648;
        acc += v;
      }
      out[o + i] = acc * inv;
    }
    return out;
  }

  close() {
    try { fs.closeSync(this.fd); } catch (e) { /* déjà fermé */ }
  }
}

module.exports = { AudioFile, parseWav };
