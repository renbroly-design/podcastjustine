// Anti-écho à l'écoute (« ducking ») : si le micro d'un participant renvoie la voix de
// quelqu'un d'autre (haut-parleurs, pièce), on baisse ce participant tant que l'autre parle
// nettement plus fort. Partagé entre l'app et la page invités.
/* exported EchoDucker */

class EchoDucker {
  constructor(ctx) {
    this.ctx = ctx;
    this.sources = new Map(); // id -> { analyser, buf, refDb, levelDb, history[], gain?, echo }
    this.timer = setInterval(() => this.tick(), 20);
    this.FLOOR = 0.15;
    this.ECHO_DB = 12;
    this.OPEN_DB = 6;
    this.WINDOW = 35; // 35 × 20 ms = 700 ms : l'écho revient avec le retard du réseau
  }

  // gainNode : nœud de gain du son ÉCOUTÉ de ce participant (absent pour son propre micro).
  add(id, sourceNode, gainNode) {
    this.remove(id);
    const analyser = this.ctx.createAnalyser();
    analyser.fftSize = 1024;
    sourceNode.connect(analyser);
    this.sources.set(id, { analyser, buf: new Float32Array(analyser.fftSize), refDb: -30, levelDb: -120, history: [], gain: gainNode || null, echo: false });
  }

  remove(id) {
    const s = this.sources.get(id);
    if (!s) return;
    try { s.analyser.disconnect(); } catch (e) { /* ignore */ }
    if (s.gain) { try { s.gain.gain.setTargetAtTime(1, this.ctx.currentTime, 0.05); } catch (e) { /* ignore */ } }
    this.sources.delete(id);
  }

  tick() {
    for (const s of this.sources.values()) {
      s.analyser.getFloatTimeDomainData(s.buf);
      let e = 0;
      for (let i = 0; i < s.buf.length; i++) e += s.buf[i] * s.buf[i];
      const db = 10 * Math.log10(e / s.buf.length + 1e-12);
      s.levelDb = db;
      // Niveau habituel de la voix : suit les pics, redescend lentement (1 dB/s).
      s.refDb = Math.max(db, s.refDb - 0.02, -60);
      const norm = db - s.refDb;
      s.history.push(db > -60 ? norm : -120);
      if (s.history.length > this.WINDOW) s.history.shift();
    }
    for (const [id, s] of this.sources) {
      if (!s.gain) continue;
      let others = -120;
      for (const [oid, o] of this.sources) {
        if (oid === id) continue;
        for (const v of o.history) if (v > others) others = v;
      }
      const norm = s.levelDb - s.refDb;
      if (norm < others - this.ECHO_DB) s.echo = true;
      else if (norm > others - this.OPEN_DB) s.echo = false;
      const target = s.echo ? this.FLOOR : 1;
      try { s.gain.gain.setTargetAtTime(target, this.ctx.currentTime, target < 1 ? 0.03 : 0.01); } catch (e) { /* ignore */ }
    }
  }

  stop() {
    clearInterval(this.timer);
    for (const id of [...this.sources.keys()]) this.remove(id);
  }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { EchoDucker };
