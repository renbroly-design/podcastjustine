// Moteur de rendu du montage : calcule le son d'un intervalle du montage à partir des fichiers
// d'origine (jamais modifiés), en appliquant les coupes communes, les silences de chaque piste,
// le niveau d'export de chaque piste et de courts fondus pour éviter tout « clic ».
// Sert à l'écoute pendant le montage, et servira à l'export.
'use strict';
const { Timeline } = require('../../../shared/timeline');
const { AudioFile } = require('./audio-file');

const SILENCE_FADE = 0.01; // 10 ms de fondu à l'entrée et à la sortie d'un silence
const JOIN_FADE = 0.005; // 5 ms de part et d'autre d'une coupe

class Engine {
  constructor() {
    this.files = new Map(); // chemin -> AudioFile
    this.tones = new Map(); // chemin -> Float32Array (ambiance de la pièce)
  }

  file(p) {
    let f = this.files.get(p);
    if (!f) { f = new AudioFile(p); this.files.set(p, f); }
    return f;
  }

  closeAll() {
    for (const f of this.files.values()) f.close();
    this.files.clear();
    this.tones.clear();
  }

  // Lit [src0, src0 + n/rate) d'un fichier, rééchantillonné à `rate` si besoin.
  readSource(f, src0, n, rate) {
    if (f.rate === rate) return f.read(Math.round(src0 * rate), n);
    const ratio = f.rate / rate;
    const first = Math.floor(src0 * f.rate);
    const raw = f.read(first, Math.ceil(n * ratio) + 2);
    const out = new Float32Array(n);
    const offset = src0 * f.rate - first;
    for (let i = 0; i < n; i++) {
      const x = offset + i * ratio;
      const k = Math.floor(x);
      const fr = x - k;
      out[i] = (raw[k] || 0) * (1 - fr) + (raw[k + 1] || 0) * fr;
    }
    return out;
  }

  tone(track, rate) {
    if (!track.roomTone) return null;
    const key = track.path + '@' + rate;
    let t = this.tones.get(key);
    if (!t) {
      const f = this.file(track.path);
      t = this.readSource(f, track.roomTone.s, Math.max(1, Math.round(track.roomTone.len * rate)), rate);
      // Fondu enchaîné de la boucle sur elle-même pour qu'elle ne « saute » pas.
      const x = Math.min(Math.floor(t.length / 4), Math.round(0.05 * rate));
      for (let i = 0; i < x; i++) {
        const g = i / x;
        t[i] = t[i] * g + t[t.length - x + i] * (1 - g);
      }
      t = t.subarray(0, t.length - x);
      this.tones.set(key, t);
    }
    return t;
  }

  // Rend [t0, t0 + frames/rate) du montage pour les pistes demandées, mixées en mono.
  // tracks : [{ path, gainDb, silences: [{s, e, kind}], roomTone }]
  render({ tracks, cuts, t0, frames, rate = 48000 }) {
    const out = new Float32Array(frames);
    const cutList = Timeline.normalize(cuts || []);
    const t1 = t0 + frames / rate;
    const segs = Timeline.segments(t0, t1, cutList);
    for (const track of tracks) {
      let f;
      try { f = this.file(track.path); } catch (e) { continue; }
      const gain = Math.pow(10, (track.gainDb || 0) / 20);
      const sil = (track.silences || []).slice().sort((a, b) => a.s - b.s);
      const tone = sil.some((r) => r.kind === 'tone') ? this.tone(track, rate) : null;
      for (const g of segs) {
        const startI = Math.round((g.tl0 - t0) * rate);
        const n = Math.min(frames - startI, Math.round((g.src1 - g.src0) * rate));
        if (n <= 0) continue;
        const x = this.readSource(f, g.src0, n, rate);
        // Silences (en temps d'origine) qui touchent ce morceau.
        for (const r of sil) {
          if (r.e + SILENCE_FADE <= g.src0 || r.s - SILENCE_FADE >= g.src1) continue;
          for (let i = 0; i < n; i++) {
            const s = g.src0 + i / rate;
            if (s < r.s - SILENCE_FADE || s > r.e + SILENCE_FADE) continue;
            // 1 hors du silence, 0 dedans, rampe de 10 ms à chaque bord (côté extérieur).
            let env;
            if (s < r.s) env = (r.s - s) / SILENCE_FADE;
            else if (s > r.e) env = (s - r.e) / SILENCE_FADE;
            else env = 0;
            env = Math.min(1, env);
            let fill = 0;
            if (r.kind === 'tone' && tone && tone.length) {
              const k = Math.floor((s - r.s) * rate);
              fill = tone[((k % tone.length) + tone.length) % tone.length];
            }
            x[i] = x[i] * env + fill * (1 - env);
          }
        }
        for (let i = 0; i < n; i++) out[startI + i] += x[i] * gain;
      }
    }
    // Fondus très courts autour de chaque jonction de coupe.
    for (const j of Timeline.joins(cutList)) {
      if (j < t0 - JOIN_FADE || j > t1 + JOIN_FADE) continue;
      const a = Math.max(0, Math.floor((j - JOIN_FADE - t0) * rate));
      const b = Math.min(frames, Math.ceil((j + JOIN_FADE - t0) * rate));
      for (let i = a; i < b; i++) {
        const d = Math.abs(t0 + i / rate - j);
        out[i] *= Math.min(1, d / JOIN_FADE);
      }
    }
    return out;
  }
}

module.exports = { Engine, SILENCE_FADE, JOIN_FADE };
