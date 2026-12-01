// Égaliseur de volume à l'écoute et dans les vidéos : chaque voix est remontée (ou baissée)
// doucement vers un même niveau, puis passe dans un limiteur qui empêche toute saturation.
// Le réglage suit le niveau moyen de la personne quand elle parle, sur quelques secondes :
// il ne « pompe » pas d'une syllabe à l'autre. Partagé entre l'app et la page invités.
/* exported VoiceLeveler */

class VoiceLeveler {
  constructor(ctx) {
    this.ctx = ctx;
    this.voices = new Map(); // id -> { analyser, buf, peakDb, energy, gainNode, gain }
    this.TARGET_DB = -20; // niveau moyen visé pendant la parole (dBFS)
    this.MAX_BOOST = 4; // +12 dB au plus
    this.MAX_CUT = 0.5; // -6 dB au plus
    this.SMOOTH = 0.005; // moyenne sur environ 4 s (pas de 20 ms)
    this.timer = setInterval(() => this.tick(), 20);
  }

  // Crée la chaîne « niveau → limiteur » à placer après le filtre anti-bruit.
  // input : nœud à alimenter ; output : nœud à brancher sur l'écoute et les vidéos.
  add(id, inputNode) {
    this.remove(id);
    const ctx = this.ctx;
    const gainNode = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.15;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    inputNode.connect(gainNode);
    inputNode.connect(analyser);
    gainNode.connect(limiter);
    this.voices.set(id, { analyser, buf: new Float32Array(analyser.fftSize), peakDb: -60, energy: 0, gainNode, limiter, gain: 1 });
    return limiter;
  }

  remove(id) {
    const v = this.voices.get(id);
    if (!v) return;
    for (const n of [v.analyser, v.gainNode, v.limiter]) { try { n.disconnect(); } catch (e) { /* ignore */ } }
    this.voices.delete(id);
  }

  tick() {
    for (const v of this.voices.values()) {
      v.analyser.getFloatTimeDomainData(v.buf);
      let e = 0;
      for (let i = 0; i < v.buf.length; i++) e += v.buf[i] * v.buf[i];
      e /= v.buf.length;
      const db = 10 * Math.log10(e + 1e-12);
      // Haut de la voix : suit les pics, redescend lentement.
      v.peakDb = Math.max(db, v.peakDb - 0.02, -60);
      // On ne mesure que la parole : ni silences, ni bruit résiduel, ni fins de mots.
      if (db < -55 || db < v.peakDb - 15) continue;
      v.energy = v.energy ? v.energy + (e - v.energy) * this.SMOOTH : e;
      const levelDb = 10 * Math.log10(v.energy + 1e-12);
      const want = Math.min(this.MAX_BOOST, Math.max(this.MAX_CUT, Math.pow(10, (this.TARGET_DB - levelDb) / 20)));
      if (Math.abs(want - v.gain) > 0.01) {
        v.gain = want;
        try { v.gainNode.gain.setTargetAtTime(want, this.ctx.currentTime, 1); } catch (err) { /* ignore */ }
      }
    }
  }

  stop() {
    clearInterval(this.timer);
    for (const id of [...this.voices.keys()]) this.remove(id);
  }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { VoiceLeveler };
