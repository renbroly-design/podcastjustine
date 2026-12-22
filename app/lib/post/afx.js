// Bibliothèque d'effets audio : effets posés sur une zone d'une piste (temps du projet), entendus à
// l'écoute et à l'export. Voix (téléphone, radio, talkie-walkie, mégaphone, robot, plus grave / plus
// aiguë), espace (écho, réverbérations, sous l'eau, à travers un mur, voix lointaine) et style
// (distorsion, vieux disque, 8 bits, trémolo, chorus, son à l'envers).
// Chaque zone a une intensité (mélange avec le son d'origine) et des fondus d'entrée et de sortie.
// Les échos et réverbérations continuent un peu après la zone, comme dans une vraie pièce.
'use strict';
const { Biquad, coeffs } = require('./fx');

const MIN_FADE = 0.015;
const MAX_REVERSE = 20;

const chain = (rate, list) => list.map(([t, f, q, g]) => new Biquad(coeffs(t, f, rate, q || 0.7071, g || 0)));
const runChain = (fs, x) => { for (const f of fs) x = f.process(x); return x; };
const sat = (x, k) => Math.tanh(x * k) / Math.tanh(k);

class Delay {
  constructor(n) { this.b = new Float32Array(Math.max(4, n | 0)); this.i = 0; }
  push(x) { this.b[this.i] = x; this.i = (this.i + 1) % this.b.length; }
  // Échantillon d'il y a d échantillons (interpolé).
  tap(d) {
    const n = this.b.length;
    d = Math.max(1, Math.min(n - 2, d));
    const p = this.i - d, k = Math.floor(p), fr = p - k;
    const a = this.b[((k % n) + n) % n], b = this.b[(((k + 1) % n) + n) % n];
    return a + (b - a) * fr;
  }
}

// Réverbération de type « Freeverb » (8 filtres en peigne, 4 passe-tout), en mono.
class Reverb {
  constructor(rate, size, damp) {
    const sc = rate / 44100;
    this.combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map((n) => ({ b: new Float32Array(Math.round(n * sc)), i: 0, f: 0 }));
    this.aps = [556, 441, 341, 225].map((n) => ({ b: new Float32Array(Math.round(n * sc)), i: 0 }));
    this.fb = 0.7 + 0.28 * size; this.d = damp;
  }
  process(x) {
    let out = 0;
    const inp = x * 0.015;
    for (const c of this.combs) {
      const y = c.b[c.i];
      c.f = y * (1 - this.d) + c.f * this.d;
      c.b[c.i] = inp + c.f * this.fb;
      c.i = (c.i + 1) % c.b.length;
      out += y;
    }
    for (const a of this.aps) {
      const b = a.b[a.i];
      a.b[a.i] = out + b * 0.5;
      a.i = (a.i + 1) % a.b.length;
      out = b - out;
    }
    return out;
  }
}

// Changement de hauteur sans changer le rythme (deux têtes de lecture qui se relaient).
class Pitch {
  constructor(rate, semis) {
    this.r = Math.pow(2, semis / 12);
    this.N = Math.round(rate * 0.045);
    this.d = new Delay(this.N * 2 + 8);
    this.ph = 0;
  }
  process(x) {
    this.d.push(x);
    this.ph = (this.ph + (1 - this.r) / this.N + 1) % 1;
    const p2 = (this.ph + 0.5) % 1;
    const w1 = Math.sin(Math.PI * this.ph), w2 = Math.sin(Math.PI * p2);
    return this.d.tap(1 + this.ph * this.N) * w1 * w1 + this.d.tap(1 + p2 * this.N) * w2 * w2;
  }
}

// Petit générateur pseudo-aléatoire (le même son à chaque écoute).
function rng(seed) { let s = seed >>> 0 || 1; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

// Fabrique d'un effet. kind : 'insert' (remplace le son, mélangé selon l'intensité) ou 'send'
// (ajouté au son, avec une traîne). tail : durée de la traîne en secondes.
function makeUnit(id, P, rate) {
  P = P || {};
  const k = (key, def) => (P[key] === undefined || P[key] === '' ? def : +P[key]);
  let t = 0;
  const dt = 1 / rate;
  switch (id) {
    case 'phone': { const f = chain(rate, [['hp', 320], ['hp', 320], ['lp', 3300], ['lp', 3300], ['peak', 1500, 1, 4]]); return { kind: 'insert', process: (x) => sat(runChain(f, x) * 1.6, 1.6) * 0.9 }; }
    case 'radio': { const f = chain(rate, [['hp', 450], ['lp', 4200], ['peak', 1800, 0.9, 6]]); return { kind: 'insert', process: (x) => sat(runChain(f, x) * 2, 2.5) * 0.8 }; }
    case 'walkie': {
      const f = chain(rate, [['hp', 800], ['hp', 800], ['lp', 2600], ['lp', 2600], ['peak', 1700, 1, 6]]);
      const rnd = rng(7);
      return { kind: 'insert', process: (x) => { const y = sat(runChain(f, x) * 4, 3) * 0.7; return Math.round(y * 48) / 48 + (rnd() - 0.5) * 0.01; } };
    }
    case 'megaphone': { const f = chain(rate, [['hp', 700], ['hp', 700], ['lp', 3000], ['lp', 3000], ['peak', 1500, 1.2, 9]]); return { kind: 'insert', process: (x) => sat(runChain(f, x) * 5, 5) * 0.75 }; }
    case 'robot': {
      const fr = k('k', 55), d = new Delay(Math.round(rate * 0.012));
      return { kind: 'insert', process: (x) => { t += dt; const y = x * Math.sin(2 * Math.PI * fr * t) * 1.6; const c = y + d.tap(rate * 0.009) * 0.55; d.push(c); return c * 0.8; } };
    }
    case 'pitchdown': { const p = new Pitch(rate, -k('k', 4)); return { kind: 'insert', process: (x) => p.process(x) }; }
    case 'pitchup': { const p = new Pitch(rate, k('k', 4)); return { kind: 'insert', process: (x) => p.process(x) }; }
    case 'echo': {
      const ms = k('k', 320), fb = k('fb', 45) / 100;
      const d = new Delay(Math.round(rate * ms / 1000) + 4), lp = chain(rate, [['lp', 5000]]);
      return { kind: 'send', tail: Math.min(8, (ms / 1000) * Math.log(0.001) / Math.log(Math.max(0.05, fb))), process: (x) => { const y = d.tap(rate * ms / 1000); d.push(x + runChain(lp, y) * fb); return y * 0.9; } };
    }
    case 'room': { const r = new Reverb(rate, 0.45, 0.45); return { kind: 'send', tail: 1.2, process: (x) => r.process(x) * 0.6 }; }
    case 'hall': { const r = new Reverb(rate, 0.82, 0.3); return { kind: 'send', tail: 3, process: (x) => r.process(x) * 0.7 }; }
    case 'cathedral': { const r = new Reverb(rate, 0.96, 0.18); return { kind: 'send', tail: 6, process: (x) => r.process(x) * 0.8 }; }
    case 'underwater': {
      const f = chain(rate, [['lp', 520], ['lp', 520]]), d = new Delay(Math.round(rate * 0.02)), r = new Reverb(rate, 0.6, 0.6);
      return { kind: 'insert', process: (x) => { t += dt; d.push(runChain(f, x)); const y = d.tap(rate * (0.006 + 0.004 * Math.sin(2 * Math.PI * 0.9 * t))); return (y * 1.4 + r.process(y) * 0.5); } };
    }
    case 'wall': { const f = chain(rate, [['lp', 280], ['lp', 280], ['lowshelf', 120, 0.7, 3]]); return { kind: 'insert', match: false, process: (x) => runChain(f, x) * 0.75 }; }
    case 'far': {
      const f = chain(rate, [['hp', 250], ['lp', 2600]]), r = new Reverb(rate, 0.85, 0.35);
      return { kind: 'insert', match: false, tail: 3, process: (x) => { const y = runChain(f, x); return y * 0.6 + r.process(y) * 2.2; } };
    }
    case 'distortion': { const g = 1 + k('k', 50) / 4, f = chain(rate, [['lp', 6500]]); return { kind: 'insert', process: (x) => runChain(f, sat(x, g)) * 0.7 }; }
    case 'vinyl': {
      const f = chain(rate, [['hp', 180], ['lp', 5500], ['peak', 2500, 0.8, 2]]), rnd = rng(42);
      let click = 0;
      return { kind: 'insert', process: (x) => {
        if (rnd() < 9 / rate) click = (rnd() - 0.5) * 0.5;
        const c = click; click *= 0.35;
        return sat(runChain(f, x) * 1.3, 1.5) * 0.85 + c + (rnd() - 0.5) * 0.006;
      } };
    }
    case 'crusher': {
      const q = k('k', 50) / 100, hold = Math.max(1, Math.round(1 + q * 11)), levels = Math.round(Math.pow(2, 12 - q * 8));
      let n = 0, h = 0;
      return { kind: 'insert', process: (x) => { if (n++ % hold === 0) h = Math.round(x * levels) / levels; return h; } };
    }
    case 'tremolo': { const fr = k('k', 6); return { kind: 'insert', match: false, process: (x) => { t += dt; return x * (1 - 0.8 * (0.5 + 0.5 * Math.sin(2 * Math.PI * fr * t))); } }; }
    case 'chorus': {
      const d = new Delay(Math.round(rate * 0.05));
      return { kind: 'insert', process: (x) => { t += dt; d.push(x); const a = d.tap(rate * (0.02 + 0.004 * Math.sin(2 * Math.PI * 0.8 * t))), b = d.tap(rate * (0.026 + 0.005 * Math.sin(2 * Math.PI * 1.1 * t + 1))); return x * 0.6 + (a + b) * 0.45; } };
    }
    default: return null;
  }
}

// Enveloppe d'une zone : 0 en dehors, montée et descente selon les fondus (jamais brutales).
function envelope(z, S) {
  if (S < z.s || S > z.e) return 0;
  const fi = Math.max(MIN_FADE, +z.fadeIn || 0), fo = Math.max(MIN_FADE, +z.fadeOut || 0);
  let w = 1;
  if (S < z.s + fi) w = (S - z.s) / fi;
  if (S > z.e - fo) w = Math.min(w, (z.e - S) / fo);
  return Math.max(0, Math.min(1, w));
}

const active = (list) => (list || []).filter((z) => z && z.on !== false && Number.isFinite(+z.s) && Number.isFinite(+z.e) && z.e > z.s);

// Effets d'une piste sur un morceau du montage. `x` : son de la piste (déjà traité), `srcAt(i)` :
// temps du projet de l'échantillon i (ou null s'il est coupé). L'état des effets est gardé d'un
// morceau à l'autre (st) ; `pre` sert à amorcer les échos après un saut de lecture.
function applyZones(st, zones, x, srcAt, rate) {
  for (const z of zones) {
    if (z.fx === 'reverse') continue;
    const key = z.id + ':' + z.fx + ':' + JSON.stringify(z.params || {});
    let u = st.units.get(key);
    if (!u) { u = makeUnit(z.fx, z.params, rate); if (!u) continue; u.a = Math.exp(-1 / (0.3 * rate)); st.units.set(key, u); }
    const amt = Math.max(0, Math.min(1, z.amount === undefined ? 1 : +z.amount / 100));
    const tail = u.tail || (u.kind === 'send' ? 3 : 0.05);
    for (let i = 0; i < x.length; i++) {
      const S = srcAt(i);
      if (S === null || S < z.s - 0.01 || S > z.e + tail) continue;
      const w = envelope(z, S) * amt;
      if (u.kind === 'send') x[i] += u.process(x[i] * w) * amt;
      else if (S <= z.e + 0.001) {
        let y = u.process(x[i]);
        // Même niveau sonore qu'avant l'effet (les effets saturés seraient sinon bien plus forts).
        if (u.match !== false) {
          u.mi = (u.mi || 1e-6) * u.a + x[i] * x[i] * (1 - u.a);
          u.mo = (u.mo || 1e-6) * u.a + y * y * (1 - u.a);
          const g = Math.max(0.2, Math.min(2.5, Math.sqrt((u.mi + 1e-9) / (u.mo + 1e-9))));
          u.g = u.g === undefined ? g : u.g * 0.999 + g * 0.001;
          y *= u.g;
        }
        x[i] = x[i] * (1 - w) + y * w;
      } else if (u.tail) x[i] += u.process(0) * amt;
    }
  }
}

module.exports = { makeUnit, envelope, applyZones, active, MAX_REVERSE, Reverb, Pitch };
