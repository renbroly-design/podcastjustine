// Placement des voix dans l'espace pour l'export stéréo :
//  - panoramique à puissance constante (« stéréo avec placement des voix ») ;
//  - binaural 3D pour l'écoute au casque, d'après le modèle de tête sphérique de Brown et Duda
//    (différence de temps d'arrivée entre les oreilles + ombre de la tête sur les aigus).
//    Aucune donnée externe ni licence : tout est calculé.
'use strict';

// Panoramique : -1 (gauche) … 0 (centre) … +1 (droite). Le centre vaut -3 dB sur chaque côté.
function panGains(pan) {
  const p = Math.max(-1, Math.min(1, pan));
  const th = ((p + 1) * Math.PI) / 4;
  return [Math.cos(th), Math.sin(th)];
}

// Ajoute une voix mono dans un tampon stéréo entrelacé, placée par panoramique.
function addPanned(stereo, mono, pan) {
  const [gl, gr] = panGains(pan);
  for (let i = 0; i < mono.length; i++) { stereo[2 * i] += mono[i] * gl; stereo[2 * i + 1] += mono[i] * gr; }
}

const HEAD_RADIUS = 0.0875; // m
const SOUND_SPEED = 343; // m/s

// Une source placée à `azimuth` degrés (0 devant, -90 à gauche, +90 à droite).
class BinauralSource {
  constructor(azimuth, rate) {
    this.rate = rate;
    const az = (Math.max(-180, Math.min(180, azimuth)) * Math.PI) / 180;
    const w0 = SOUND_SPEED / HEAD_RADIUS;
    const K = 2 * rate;
    const ears = [-Math.PI / 2, Math.PI / 2]; // gauche, droite
    this.ears = ears.map((earAngle) => {
      // Angle entre la source et l'axe de l'oreille (0 = face à l'oreille, π = côté opposé).
      let th = Math.abs(az - earAngle);
      if (th > Math.PI) th = 2 * Math.PI - th;
      // Ombre de la tête : filtre du premier ordre, aigus renforcés côté source, atténués en face.
      const amin = 0.1, thmin = (150 * Math.PI) / 180;
      const alpha = (1 + amin / 2) + (1 - amin / 2) * Math.cos((th / thmin) * Math.PI);
      const b0 = 2 * w0 + alpha * K, b1 = 2 * w0 - alpha * K;
      const a0 = 2 * w0 + K, a1 = 2 * w0 - K;
      // Retard d'arrivée (formule de Brown et Duda, rendue positive).
      const tau = th < Math.PI / 2
        ? (-HEAD_RADIUS / SOUND_SPEED) * Math.cos(th)
        : (HEAD_RADIUS / SOUND_SPEED) * (th - Math.PI / 2);
      const delay = (tau + HEAD_RADIUS / SOUND_SPEED) * rate;
      return { b0: b0 / a0, b1: b1 / a0, a1: a1 / a0, x1: 0, y1: 0, delay };
    });
    this.maxDelay = Math.ceil(Math.max(...this.ears.map((e) => e.delay))) + 2;
    this.hist = new Float32Array(this.maxDelay); // dernières images de la source
    this.scale = Math.SQRT1_2; // même puissance qu'une voix au centre en panoramique
  }

  // Ajoute la source (mono) dans un tampon stéréo entrelacé.
  addTo(stereo, mono) {
    const D = this.maxDelay;
    const n = mono.length;
    const buf = new Float32Array(D + n);
    buf.set(this.hist, 0);
    buf.set(mono, D);
    for (let e = 0; e < 2; e++) {
      const ear = this.ears[e];
      const d = ear.delay, di = Math.floor(d), fr = d - di;
      let { x1, y1 } = ear;
      for (let i = 0; i < n; i++) {
        const p = D + i - di;
        const x = buf[p] * (1 - fr) + buf[p - 1] * fr;
        const y = ear.b0 * x + ear.b1 * x1 - ear.a1 * y1;
        x1 = x; y1 = y;
        stereo[2 * i + e] += y * this.scale;
      }
      ear.x1 = x1; ear.y1 = y1;
    }
    this.hist = buf.slice(n, n + D);
  }
}

// Répartition par défaut des voix : 2 voix à ±30 %, 3 voix gauche/centre/droite, etc.
function defaultSpread(count, max) {
  if (count <= 1) return [0];
  const span = Math.min(max, 25 * (count - 1));
  return Array.from({ length: count }, (_, i) => Math.round(-span + (2 * span * i) / (count - 1)));
}

module.exports = { panGains, addPanned, BinauralSource, defaultSpread };
