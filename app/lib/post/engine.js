// Moteur de rendu du montage : calcule le son d'un intervalle du montage à partir des fichiers
// d'origine (jamais modifiés), en appliquant :
//  - les coupes communes et les passages insérés (pendant lesquels les enregistrements se taisent) ;
//  - les pistes ancrées (fichier inséré ou superposé, voix off) et le recalage des pistes ;
//  - l'intensité du filtre anti-bruit par zone (mélange des versions brute et filtrée) ;
//  - les traitements de la piste (voix, sifflantes, ronflement, clics) ;
//  - les silences, les fondus (insertions, fondus enchaînés), le niveau d'export ;
//  - la musique qui baisse quand quelqu'un parle ;
//  - de courts fondus aux jonctions des coupes, pour éviter tout « clic ».
// « bypass » : écoute « avant » (son d'origine, sans traitements ni silences).
'use strict';
const { Timeline } = require('../../../shared/timeline');
const { AudioFile } = require('./audio-file');
const { FxChain, fxActive } = require('./fx');
const AFX = require('./afx');

const SILENCE_FADE = 0.01; // 10 ms de fondu à l'entrée et à la sortie d'un silence
const JOIN_FADE = 0.005; // 5 ms de part et d'autre d'une coupe
const PREROLL = 0.3; // amorce des traitements quand la lecture reprend ailleurs

class Engine {
  constructor() {
    this.files = new Map(); // chemin -> AudioFile
    this.tones = new Map(); // chemin -> Float32Array (ambiance de la pièce)
    this.chains = new Map(); // piste -> { chain, next } (continuité des traitements)
    this.ducks = new Map(); // piste -> { env, next }
    this.afx = new Map(); // piste -> état des effets audio (bibliothèque d'effets)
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
    this.chains.clear();
    this.ducks.clear();
    this.afx.clear();
  }

  // Lit [f0, f0 + n/rate) d'un fichier (en secondes du fichier), rééchantillonné à `rate` si besoin.
  readSource(f, f0, n, rate) {
    if (f.rate === rate) return f.read(Math.round(f0 * rate), n);
    const ratio = f.rate / rate;
    const first = Math.floor(f0 * f.rate);
    const raw = f.read(first, Math.ceil(n * ratio) + 2);
    const out = new Float32Array(n);
    const offset = f0 * f.rate - first;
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

  // Intensité du filtre anti-bruit à l'instant s du projet (0 = brut, 1 = filtré).
  denoiseAt(track, s) {
    for (const z of track.denoise || []) if (s >= z.s && s < z.e) return z.amount;
    return track.variant === 'brut' ? 0 : 1;
  }

  // Lit un morceau de piste, en mélangeant les versions brute et filtrée si une zone le demande.
  readPiece(track, p, n, rate, bypass) {
    const zones = !bypass && track.variants && track.variants.filtre && track.variants.brut
      ? (track.denoise || []).filter((z) => z.e > p.s0 && z.s < p.s1) : [];
    if (!zones.length) return this.readSource(this.file(track.path), p.f0, n, rate);
    const a = this.readSource(this.file(track.variants.filtre), p.f0, n, rate);
    const b = this.readSource(this.file(track.variants.brut), p.f0, n, rate);
    for (let i = 0; i < n; i++) {
      const k = this.denoiseAt(track, p.s0 + i / rate);
      a[i] = a[i] * k + b[i] * (1 - k);
    }
    return a;
  }

  // Son d'une piste sur [t0, t0 + frames/rate) du montage, avant traitements.
  renderTrackRaw(track, cuts, gaps, t0, frames, rate, bypass) {
    const out = new Float32Array(frames);
    let f;
    try { f = this.file(track.path); } catch (e) { return out; }
    const fileDur = f.duration;
    const t1 = t0 + frames / rate;
    const sil = bypass ? [] : (track.silences || []);
    const tone = sil.some((r) => r.kind === 'tone') ? this.tone(track, rate) : null;
    const anchored = Timeline.isAnchored(track);
    for (const g of Timeline.segments(Math.max(0, t0), t1, cuts)) {
      for (const p of Timeline.trackPieces(track, g.src0, g.src1, gaps, fileDur)) {
        const startI = Math.round((g.tl0 + (p.s0 - g.src0) - t0) * rate);
        const n = Math.min(frames - startI, Math.round((p.s1 - p.s0) * rate));
        if (n <= 0 || startI < 0) continue;
        const x = this.readPiece(track, p, n, rate, bypass);
        // Petit fondu du son de part et d'autre d'une coupe qui le demande (bibliothèque de transitions).
        const cin = (cuts || []).find((c) => c.af && Math.abs(c.e - g.src0) < 1e-4);
        const cout = (cuts || []).find((c) => c.af && Math.abs(c.s - g.src1) < 1e-4);
        if (cin || cout) {
          for (let i = 0; i < n; i++) {
            const s = p.s0 + i / rate;
            let gn = 1;
            if (cin && s < g.src0 + cin.af) gn = Math.max(0, (s - g.src0) / cin.af);
            if (cout && s > g.src1 - cout.af) gn = Math.min(gn, Math.max(0, (g.src1 - s) / cout.af));
            if (gn < 1) x[i] *= gn;
          }
        }
        // Fondus d'une piste ancrée (insertion, superposition, fondu enchaîné).
        if (anchored && (track.fadeIn || track.fadeOut)) {
          for (let i = 0; i < n; i++) {
            const ft = p.f0 + i / rate;
            let gn = 1;
            if (track.fadeIn && ft < track.fadeIn) gn = ft / track.fadeIn;
            if (track.fadeOut && ft > fileDur - track.fadeOut) gn = Math.min(gn, Math.max(0, (fileDur - ft) / track.fadeOut));
            x[i] *= gn * gn;
          }
        }
        // Pistes d'enregistrement : fondu avant et après un passage inséré (fondu enchaîné).
        if (!anchored) {
          for (const gp of gaps || []) {
            if (gp.fadeOut && p.s1 > gp.s - gp.fadeOut && p.s0 < gp.s) {
              for (let i = 0; i < n; i++) { const s = p.s0 + i / rate; if (s > gp.s - gp.fadeOut && s < gp.s) { const gn = (gp.s - s) / gp.fadeOut; x[i] *= gn * gn; } }
            }
            if (gp.fadeIn && p.s0 < gp.e + gp.fadeIn && p.s1 > gp.e) {
              for (let i = 0; i < n; i++) { const s = p.s0 + i / rate; if (s >= gp.e && s < gp.e + gp.fadeIn) { const gn = (s - gp.e) / gp.fadeIn; x[i] *= gn * gn; } }
            }
          }
        }
        // Silences (en temps du projet), avec 10 ms de fondu.
        for (const r of sil) {
          if (r.e + SILENCE_FADE <= p.s0 || r.s - SILENCE_FADE >= p.s1) continue;
          for (let i = 0; i < n; i++) {
            const s = p.s0 + i / rate;
            if (s < r.s - SILENCE_FADE || s > r.e + SILENCE_FADE) continue;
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
        out.set(x.subarray(0, n), startI);
      }
    }
    return out;
  }

  // Traitements (avec continuité d'un morceau à l'autre).
  applyFx(track, buf, cuts, gaps, t0, frames, rate, key) {
    if (!fxActive(track.fx)) return buf;
    const k = key + ':' + track.id + ':' + JSON.stringify(track.fx);
    let st = this.chains.get(k);
    if (!st || Math.abs(st.next - t0) > 1 / rate) {
      st = { chain: new FxChain(track.fx, rate) };
      // Amorce : on fait passer le son juste avant, pour que filtres et compresseur soient prêts.
      const pre = Math.min(PREROLL, Math.max(0, t0));
      if (pre > 0) st.chain.process(this.renderTrackRaw(track, cuts, gaps, t0 - pre, Math.round(pre * rate), rate, false));
      this.chains.set(k, st);
    }
    st.chain.process(buf);
    st.next = t0 + frames / rate;
    return buf;
  }

  // Temps du projet de chaque échantillon de [t0, t0 + frames/rate) du montage (NaN avant 0).
  srcTimes(cuts, t0, frames, rate) {
    const S = new Float64Array(frames).fill(NaN);
    for (const g of Timeline.segments(Math.max(0, t0), t0 + frames / rate, cuts)) {
      const a = Math.max(0, Math.round((g.tl0 - t0) * rate)), n = Math.round((g.src1 - g.src0) * rate);
      for (let i = 0; i < n && a + i < frames; i++) S[a + i] = g.src0 + i / rate;
    }
    return S;
  }

  // Bibliothèque d'effets audio (zones de la piste, en temps du projet).
  applyAfx(track, buf, cuts, gaps, t0, frames, rate, key) {
    const zones = AFX.active(track.afx);
    if (!zones.length) return buf;
    const k = key + ':afx:' + track.id;
    let st = this.afx.get(k);
    if (!st || Math.abs(st.next - t0) > 1 / rate) {
      st = { units: new Map() };
      // Amorce après un saut de lecture : les échos et réverbérations déjà lancés continuent.
      const S0 = Timeline.toSource(Math.max(0, t0), cuts);
      const pre = zones.some((z) => z.fx !== 'reverse' && z.s < S0 && z.e + 8 > S0) ? Math.min(3, Math.max(0, t0)) : 0;
      if (pre > 0) {
        const n = Math.round(pre * rate);
        const pb = this.renderTrackRaw(track, cuts, gaps, t0 - pre, n, rate, false);
        const S = this.srcTimes(cuts, t0 - pre, n, rate);
        AFX.applyZones(st, zones, pb, (i) => (Number.isNaN(S[i]) ? null : S[i]), rate);
      }
      this.afx.set(k, st);
    }
    const S = this.srcTimes(cuts, t0, frames, rate);
    AFX.applyZones(st, zones, buf, (i) => (Number.isNaN(S[i]) ? null : S[i]), rate);
    // Son à l'envers : la zone (20 s au plus) est lue de la fin vers le début.
    for (const z of zones.filter((x) => x.fx === 'reverse')) {
      const e = Math.min(z.e, z.s + AFX.MAX_REVERSE);
      const zs = Timeline.toTimeline(z.s, cuts).t, ze = Timeline.toTimeline(e, cuts).t;
      const a = Math.max(t0, zs), b = Math.min(t0 + frames / rate, ze);
      if (b - a < 1 / rate) continue;
      const n = Math.round((b - a) * rate), i0 = Math.round((a - t0) * rate);
      const m = this.renderTrackRaw(track, cuts, gaps, zs + ze - b, n, rate, false);
      const amt = Math.max(0, Math.min(1, z.amount === undefined ? 1 : +z.amount / 100));
      for (let i = 0; i < n && i0 + i < frames; i++) {
        const w = Number.isNaN(S[i0 + i]) ? 0 : AFX.envelope({ ...z, e }, S[i0 + i]) * amt;
        buf[i0 + i] = buf[i0 + i] * (1 - w) + m[n - 1 - i] * w;
      }
    }
    st.next = t0 + frames / rate;
    return buf;
  }

  // Rend [t0, t0 + frames/rate) du montage pour les pistes demandées, mixées en mono.
  render({ tracks, cuts, gaps, t0, frames, rate = 48000, bypass = false, key = 'lecture' }) {
    const out = new Float32Array(frames);
    const cutList = Timeline.normalize(cuts || []);
    const gapList = (gaps || []).slice().sort((a, b) => a.s - b.s);
    const ducked = [];
    const voices = new Float32Array(frames);
    for (const track of tracks) {
      let x = this.renderTrackRaw(track, cutList, gapList, t0, frames, rate, bypass);
      if (!bypass) x = this.applyFx(track, x, cutList, gapList, t0, frames, rate, key);
      if (!bypass && track.afx && track.afx.length) x = this.applyAfx(track, x, cutList, gapList, t0, frames, rate, key);
      const gain = bypass ? 1 : Math.pow(10, (track.gainDb || 0) / 20);
      if (!bypass && track.duck && track.duck.on) { ducked.push({ track, x, gain }); continue; }
      for (let i = 0; i < frames; i++) { const v = x[i] * gain; out[i] += v; voices[i] += v; }
    }
    // Musique qui baisse quand quelqu'un parle (détection sur les autres pistes).
    for (const { track, x, gain } of ducked) {
      const k = key + ':duck:' + track.id;
      let st = this.ducks.get(k);
      if (!st || Math.abs(st.next - t0) > 1 / rate) st = { env: 0, hold: 0 };
      const target = Math.pow(10, (track.duck.db || -12) / 20);
      const aA = Math.exp(-1 / (0.08 * rate)), aR = Math.exp(-1 / (0.6 * rate));
      const thr = Math.pow(10, -40 / 20);
      let lev = 0;
      const aL = Math.exp(-1 / (0.02 * rate));
      for (let i = 0; i < frames; i++) {
        lev = Math.max(Math.abs(voices[i]), lev * aL);
        if (lev > thr) st.hold = Math.round(0.3 * rate);
        const want = st.hold > 0 ? 1 : 0;
        if (st.hold > 0) st.hold--;
        st.env = want > st.env ? aA * st.env + (1 - aA) * want : aR * st.env + (1 - aR) * want;
        const g = 1 - st.env * (1 - target);
        out[i] += x[i] * gain * g;
      }
      st.next = t0 + frames / rate;
      this.ducks.set(k, st);
    }
    // Fondus très courts autour de chaque jonction de coupe.
    const t1 = t0 + frames / rate;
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
