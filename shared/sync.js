// Synchronisation automatique de deux enregistrements du même moment (ex. un invité qui s'est
// aussi enregistré sur son téléphone, ou une vidéo légèrement décalée de son son) :
// on compare leurs enveloppes de volume par intercorrélation (FFT) et on cherche le décalage
// qui les fait le mieux coïncider. Partagé entre la fenêtre et les tests.
/* exported AutoSync */

const AutoSync = (() => {
  function fft(re, im, inverse) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = ((inverse ? 2 : -2) * Math.PI) / len;
      const wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2;
          const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
          const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  // Enveloppe comparable : volume en échelle logarithmique, centré et normalisé.
  function prepare(env) {
    const out = new Float64Array(env.length);
    let mean = 0;
    for (let i = 0; i < env.length; i++) { out[i] = Math.log10(env[i] + 1e-4); mean += out[i]; }
    mean /= env.length || 1;
    let sd = 0;
    for (let i = 0; i < out.length; i++) { out[i] -= mean; sd += out[i] * out[i]; }
    sd = Math.sqrt(sd / (out.length || 1)) || 1;
    for (let i = 0; i < out.length; i++) out[i] /= sd;
    return out;
  }

  // ref, sig : enveloppes (valeurs ≥ 0) échantillonnées à `rate` par seconde.
  // Renvoie { lag, confidence } : `sig` doit commencer à `lag` secondes de `ref`
  // (négatif : sig commence avant ref). confidence : rapport entre le meilleur pic et le suivant.
  function findOffset(ref, sig, rate, maxLag) {
    const a = prepare(ref), b = prepare(sig);
    let n = 1;
    while (n < a.length + b.length) n <<= 1;
    const ar = new Float64Array(n), ai = new Float64Array(n), br = new Float64Array(n), bi = new Float64Array(n);
    ar.set(a); br.set(b);
    fft(ar, ai, false);
    fft(br, bi, false);
    // Corrélation : A · conj(B)
    for (let i = 0; i < n; i++) {
      const r = ar[i] * br[i] + ai[i] * bi[i];
      const im = ai[i] * br[i] - ar[i] * bi[i];
      ar[i] = r; ai[i] = im;
    }
    fft(ar, ai, true);
    const limit = maxLag ? Math.round(maxLag * rate) : n;
    let best = -Infinity, bestK = 0;
    const score = (k) => ar[(k + n) % n];
    for (let k = -Math.min(limit, b.length - 1); k <= Math.min(limit, a.length - 1); k++) {
      const v = score(k);
      if (v > best) { best = v; bestK = k; }
    }
    // Deuxième meilleur pic, loin du premier (au moins 1 s).
    let second = -Infinity;
    const gap = Math.round(rate);
    for (let k = -Math.min(limit, b.length - 1); k <= Math.min(limit, a.length - 1); k += 1) {
      if (Math.abs(k - bestK) < gap) continue;
      const v = score(k);
      if (v > second) second = v;
    }
    return { lag: bestK / rate, confidence: second > 0 ? best / second : best > 0 ? 10 : 0, score: best };
  }

  return { findOffset };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = { AutoSync };
