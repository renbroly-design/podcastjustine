// Montage non destructif : correspondance entre le temps du montage (« timeline ») et le temps
// des fichiers d'origine (« source »). Les coupes sont communes à toutes les pistes du projet :
// une coupe retire le même passage partout, ce qui garantit qu'aucune piste ne se décale.
// Les silences, propres à une piste, ne changent jamais les durées.
// Toutes les valeurs sont en secondes. Partagé entre la fenêtre et le processus principal.
/* exported Timeline */

const Timeline = (() => {
  const EPS = 1e-9;

  // Trie et fusionne des intervalles [s, e).
  function normalize(list) {
    const sorted = list
      .filter((c) => c && c.e - c.s > EPS)
      .map((c) => ({ ...c, s: Math.max(0, c.s), e: c.e }))
      .sort((a, b) => a.s - b.s);
    const out = [];
    for (const c of sorted) {
      const last = out[out.length - 1];
      if (last && c.s <= last.e + EPS) last.e = Math.max(last.e, c.e);
      else out.push({ ...c });
    }
    return out;
  }

  // Durée du montage pour une durée d'origine donnée.
  function duration(sourceDuration, cuts) {
    let d = sourceDuration;
    for (const c of cuts) {
      if (c.s >= sourceDuration) break;
      d -= Math.min(c.e, sourceDuration) - c.s;
    }
    return Math.max(0, d);
  }

  // Temps du montage → temps d'origine. Une jonction renvoie au début de ce qui suit la coupe.
  function toSource(t, cuts) {
    let src = t;
    for (const c of cuts) {
      if (c.s <= src + EPS) src += c.e - c.s;
      else break;
    }
    return src;
  }

  // Temps d'origine → temps du montage. Un instant coupé renvoie à la jonction (inCut : true).
  function toTimeline(src, cuts) {
    let removed = 0;
    for (const c of cuts) {
      if (c.e <= src + EPS) removed += c.e - c.s;
      else if (c.s < src) return { t: c.s - removed, inCut: true };
      else break;
    }
    return { t: src - removed, inCut: false };
  }

  // Morceaux d'origine qui composent l'intervalle [t0, t1) du montage.
  function segments(t0, t1, cuts) {
    const out = [];
    let tl = t0;
    let src = toSource(t0, cuts);
    let i = 0;
    while (i < cuts.length && cuts[i].e <= src + EPS) i++;
    while (tl < t1 - EPS) {
      const next = i < cuts.length ? cuts[i] : null;
      const room = next ? next.s - src : Infinity;
      const len = Math.min(t1 - tl, room);
      if (len > EPS) out.push({ src0: src, src1: src + len, tl0: tl });
      tl += len;
      src += len;
      if (next && src >= next.s - EPS) { src = next.e; i++; }
    }
    return out;
  }

  // Positions des jonctions dans le montage (là où une coupe a eu lieu).
  function joins(cuts) {
    const out = [];
    let removed = 0;
    for (const c of cuts) {
      out.push(c.s - removed);
      removed += c.e - c.s;
    }
    return out;
  }

  // Ajoute une coupe donnée en temps du montage.
  function addCut(cuts, t0, t1) {
    const parts = segments(Math.min(t0, t1), Math.max(t0, t1), cuts).map((g) => ({ s: g.src0, e: g.src1 }));
    return normalize(cuts.concat(parts));
  }

  // Retire [s, e) (temps d'origine) d'une liste d'intervalles.
  function subtract(ranges, s, e) {
    const out = [];
    for (const r of ranges) {
      if (r.e <= s || r.s >= e) { out.push(r); continue; }
      if (r.s < s) out.push({ ...r, e: s });
      if (r.e > e) out.push({ ...r, s: e });
    }
    return out;
  }

  // Fusionne les intervalles qui se touchent et sont de même nature.
  function mergeSameKind(ranges) {
    const out = [];
    for (const r of ranges.slice().sort((a, b) => a.s - b.s)) {
      const last = out[out.length - 1];
      if (last && r.s <= last.e + EPS && last.kind === r.kind) last.e = Math.max(last.e, r.e);
      else out.push({ ...r });
    }
    return out.filter((r) => r.e - r.s > EPS);
  }

  // Ajoute des intervalles (silences) donnés en temps du montage, convertis en temps d'origine.
  // Le plus récent remplace ce qu'il recouvre.
  function addRanges(ranges, t0, t1, cuts, extra) {
    const parts = segments(Math.min(t0, t1), Math.max(t0, t1), cuts).map((g) => ({ s: g.src0, e: g.src1, ...(extra || {}) }));
    let out = ranges.map((r) => ({ ...r }));
    for (const p of parts) out = subtract(out, p.s, p.e);
    return mergeSameKind(out.concat(parts));
  }

  // Retire des intervalles la partie [t0, t1) du montage (rétablir le son).
  function removeRanges(ranges, t0, t1, cuts) {
    let out = ranges.map((r) => ({ ...r }));
    for (const h of segments(Math.min(t0, t1), Math.max(t0, t1), cuts)) out = subtract(out, h.src0, h.src1);
    return out.filter((r) => r.e - r.s > EPS);
  }

  // Intervalles (en temps d'origine) visibles dans le montage, avec leurs positions dans le montage.
  function visibleRanges(ranges, cuts) {
    const out = [];
    for (const r of ranges) {
      const a = toTimeline(r.s, cuts);
      const b = toTimeline(r.e, cuts);
      if (b.t - a.t > EPS) out.push({ ...r, t0: a.t, t1: b.t });
    }
    return out;
  }

  // Écriture lisible d'une durée : « 1 h 02 min 03,4 s », « 4 min 05,2 s », « 3,25 s ».
  function say(sec, decimals = 1) {
    const neg = sec < 0;
    const f = Math.pow(10, decimals);
    let s = Math.round(Math.abs(sec) * f) / f;
    const h = Math.floor(s / 3600); s -= h * 3600;
    const m = Math.floor(s / 60 + EPS); s = Math.max(0, s - m * 60);
    const ss = s.toFixed(decimals).replace('.', ',');
    const parts = [];
    if (h) parts.push(h + ' h');
    if (h || m) parts.push((h ? String(m).padStart(2, '0') : m) + ' min');
    parts.push(((h || m) && s < 10 ? '0' : '') + ss + ' s');
    return (neg ? '-' : '') + parts.join(' ');
  }

  // Écriture compacte pour l'affichage : 01:02:03.4
  function clock(sec) {
    const s = Math.max(0, sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = (s % 60).toFixed(1).padStart(4, '0');
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${r}`;
  }

  return { normalize, duration, toSource, toTimeline, segments, joins, addCut, addRanges, removeRanges, visibleRanges, say, clock };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = { Timeline };
