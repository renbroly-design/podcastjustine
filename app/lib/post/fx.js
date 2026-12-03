// Traitements audio d'une piste (tous facultatifs), appliqués à l'écoute et à l'export :
//  - suppression des clics ;
//  - suppression du ronflement électrique (50 ou 60 Hz et harmoniques) ;
//  - préréglages de voix : « chaude », « claire », « radio » (égaliseur + compresseur) ;
//  - réduction des sifflantes (« s » trop forts).
// Les filtres gardent leur état d'un morceau à l'autre pour que la lecture reste continue.
'use strict';

class Biquad {
  constructor(c) { this.c = c; this.z1 = 0; this.z2 = 0; }
  process(x) {
    const { b0, b1, b2, a1, a2 } = this.c;
    const y = b0 * x + this.z1;
    this.z1 = b1 * x - a1 * y + this.z2;
    this.z2 = b2 * x - a2 * y;
    return y;
  }
}

// Coefficients « RBJ audio EQ cookbook ».
function coeffs(type, f, rate, q = 0.7071, gainDb = 0) {
  const A = Math.pow(10, gainDb / 40);
  const w = (2 * Math.PI * Math.min(f, rate * 0.45)) / rate;
  const cw = Math.cos(w), sw = Math.sin(w);
  const alpha = sw / (2 * q);
  let b0, b1, b2, a0, a1, a2;
  switch (type) {
    case 'hp': b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'lp': b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'notch': b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'bp': b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'peak': b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A; break;
    case 'lowshelf': {
      const s2 = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) - (A - 1) * cw + s2); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - s2);
      a0 = (A + 1) + (A - 1) * cw + s2; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - s2;
      break;
    }
    case 'highshelf': {
      const s2 = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) + (A - 1) * cw + s2); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - s2);
      a0 = (A + 1) - (A - 1) * cw + s2; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - s2;
      break;
    }
    default: throw new Error('filtre inconnu ' + type);
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

const PRESETS = {
  warm: { eq: [['hp', 70, 0.7], ['lowshelf', 200, 0.7, 3], ['peak', 3000, 1, -1], ['highshelf', 7000, 0.7, -2]], comp: { th: -22, ratio: 2.5, att: 0.008, rel: 0.15, makeup: 3 } },
  clear: { eq: [['hp', 100, 0.7], ['lowshelf', 250, 0.7, -2], ['peak', 4000, 0.9, 3], ['highshelf', 10000, 0.7, 2]], comp: { th: -22, ratio: 2.5, att: 0.008, rel: 0.15, makeup: 3 } },
  radio: { eq: [['hp', 80, 0.7], ['lowshelf', 150, 0.7, 2], ['peak', 3000, 1, 3], ['highshelf', 9000, 0.7, 1]], comp: { th: -26, ratio: 4, att: 0.005, rel: 0.12, makeup: 7 } },
};

class FxChain {
  // fx : { preset: 'none'|'warm'|'clear'|'radio', deess: bool, hum: 'off'|'50'|'60', declick: bool }
  constructor(fx, rate) {
    this.fx = fx || {};
    this.rate = rate;
    this.stages = [];
    const f = this.fx;
    if (f.hum === '50' || f.hum === '60') {
      const base = Number(f.hum);
      for (let k = 1; k <= 4; k++) this.stages.push(new Biquad(coeffs('notch', base * k, rate, 30)));
    }
    const p = PRESETS[f.preset];
    if (p) for (const [type, freq, q, g] of p.eq) this.stages.push(new Biquad(coeffs(type, freq, rate, q, g || 0)));
    this.comp = p ? { ...p.comp, env: 0, aA: Math.exp(-1 / (p.comp.att * rate)), aR: Math.exp(-1 / (p.comp.rel * rate)), mk: Math.pow(10, p.comp.makeup / 20) } : null;
    if (f.deess) {
      this.deHp = new Biquad(coeffs('hp', 4500, rate, 0.7));
      this.deDet = new Biquad(coeffs('bp', 6500, rate, 1.2));
      this.deEnv = 0; this.deFull = 0;
      this.deA = Math.exp(-1 / (0.002 * rate)); this.deR = Math.exp(-1 / (0.06 * rate));
    }
    this.prev = 0; this.prev2 = 0;
  }

  get active() { return this.stages.length > 0 || !!this.comp || !!this.deHp || !!this.fx.declick; }

  process(x) {
    if (this.fx.declick) declick(x, this.rate);
    const st = this.stages;
    const c = this.comp;
    for (let i = 0; i < x.length; i++) {
      let v = x[i];
      for (let k = 0; k < st.length; k++) v = st[k].process(v);
      if (this.deHp) {
        // Réduction des sifflantes : on baisse les aigus quand la bande 5-9 kHz domine.
        const hi = this.deHp.process(v);
        const det = Math.abs(this.deDet.process(v));
        const full = Math.abs(v);
        this.deEnv = det > this.deEnv ? this.deA * this.deEnv + (1 - this.deA) * det : this.deR * this.deEnv + (1 - this.deR) * det;
        this.deFull = full > this.deFull ? this.deA * this.deFull + (1 - this.deA) * full : this.deR * this.deFull + (1 - this.deR) * full;
        const ratio = this.deEnv / (this.deFull + 1e-6);
        const g = ratio > 0.45 && this.deEnv > 0.01 ? Math.max(0.3, 0.45 / ratio) : 1;
        v = v - hi + hi * g;
      }
      if (c) {
        const a = Math.abs(v);
        c.env = a > c.env ? c.aA * c.env + (1 - c.aA) * a : c.aR * c.env + (1 - c.aR) * a;
        const lev = 20 * Math.log10(c.env + 1e-9);
        const over = lev - c.th;
        const red = over > 0 ? over * (1 - 1 / c.ratio) : 0;
        v = v * Math.pow(10, -red / 20) * c.mk;
      }
      x[i] = v;
    }
    return x;
  }
}

// Clics : un échantillon qui saute bien plus que ses voisins est remplacé par une interpolation.
function declick(x, rate) {
  const n = x.length;
  if (n < 8) return;
  const w = Math.max(2, Math.round(rate * 0.0005));
  let avg = 0;
  for (let i = 1; i < Math.min(n, 256); i++) avg += Math.abs(x[i] - x[i - 1]);
  avg /= Math.min(n, 256);
  for (let i = 2; i < n - 2; i++) {
    const d = Math.abs(x[i] - (x[i - 1] + x[i + 1]) / 2);
    avg = avg * 0.995 + Math.abs(x[i] - x[i - 1]) * 0.005;
    if (d > 0.08 && d > avg * 12) {
      const a = Math.max(0, i - w), b = Math.min(n - 1, i + w);
      for (let k = a + 1; k < b; k++) x[k] = x[a] + ((x[b] - x[a]) * (k - a)) / (b - a);
      i = b;
    }
  }
}

function fxActive(fx) {
  return !!fx && ((fx.preset && fx.preset !== 'none') || fx.deess || (fx.hum && fx.hum !== 'off') || fx.declick);
}

module.exports = { FxChain, coeffs, Biquad, fxActive, PRESETS };
