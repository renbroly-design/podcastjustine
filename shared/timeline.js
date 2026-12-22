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

  // ---------- Insertions et pistes ancrées ----------
  // Une insertion ajoute un passage [s, e) au temps du projet (même axe que les coupes) :
  // toutes les pistes d'enregistrement y sont muettes et tout ce qui suit est décalé d'autant.
  // Une piste « ancrée » (fichier inséré, superposé, voix off) commence à `anchor` (temps du
  // projet) ; une piste d'enregistrement peut être recalée de `offset` secondes.

  function gapsBefore(s, gaps) {
    let d = 0;
    for (const g of gaps || []) {
      if (g.e <= s + EPS) d += g.e - g.s;
      else break;
    }
    return d;
  }

  function inGap(s, gaps) {
    return (gaps || []).find((g) => s >= g.s - EPS && s < g.e - EPS) || null;
  }

  const isAnchored = (track) => track.anchor !== undefined && track.anchor !== null;

  // Morceaux du fichier d'une piste qui couvrent [s0, s1) du temps du projet :
  // [{ s0, s1, f0 }] où f0 est le temps dans le fichier au début du morceau. Ailleurs : silence.
  function trackPieces(track, s0, s1, gaps, fileDur) {
    const out = [];
    const push = (a, b, f0) => {
      let x0 = a, y0 = f0;
      if (y0 < 0) { x0 -= y0; y0 = 0; }
      const x1 = Math.min(b, x0 + (fileDur - y0));
      if (x1 - x0 > EPS) out.push({ s0: x0, s1: x1, f0: y0 });
    };
    if (isAnchored(track)) {
      const a = Math.max(s0, track.anchor), b = Math.min(s1, track.anchor + fileDur);
      if (b - a > EPS) out.push({ s0: a, s1: b, f0: a - track.anchor });
      return out;
    }
    const off = track.offset || 0;
    let s = s0;
    for (const g of gaps || []) {
      if (g.e <= s + EPS) continue;
      if (g.s >= s1 - EPS) break;
      if (g.s > s + EPS) push(s, g.s, s - gapsBefore(s, gaps) - off);
      s = Math.max(s, g.e);
    }
    if (s < s1 - EPS) push(s, s1, s - gapsBefore(s, gaps) - off);
    return out;
  }

  // Fin de la piste dans le temps du projet.
  function trackEnd(track, gaps, fileDur) {
    if (isAnchored(track)) return track.anchor + fileDur;
    let s = fileDur + (track.offset || 0);
    for (const g of gaps || []) if (g.s <= s + EPS) s += g.e - g.s;
    return s;
  }

  // Temps dans le fichier d'une piste à l'instant s du projet (null si la piste est muette).
  function fileTime(track, s, gaps, fileDur) {
    const p = trackPieces(track, s, s + 1e-6, gaps, fileDur + 1e-6)[0];
    return p ? p.f0 : null;
  }

  // Décale de d secondes tout ce qui est à partir de x (insertion « qui décale la suite »).
  function shiftProject(project, x, d) {
    const sh = (v) => (v >= x - EPS ? v + d : v);
    const shiftRange = (r) => (r.s >= x - EPS ? { ...r, s: r.s + d, e: r.e + d } : r.e > x + EPS ? { ...r, e: r.e + d } : r);
    project.cuts = (project.cuts || []).map((c) => (c.s >= x - EPS ? { ...c, s: c.s + d, e: c.e + d } : c));
    project.gaps = (project.gaps || []).map((g) => (g.s >= x - EPS ? { ...g, s: g.s + d, e: g.e + d } : g));
    project.markers = (project.markers || []).map((m) => ({ ...m, src: sh(m.src) }));
    for (const t of project.tracks) {
      t.silences = (t.silences || []).map(shiftRange);
      if (t.denoise) t.denoise = t.denoise.map(shiftRange);
      if (isAnchored(t) && t.anchor >= x - EPS) t.anchor += d;
      if (t.afx) t.afx = t.afx.map(shiftRange);
    }
    // Traitement de l'image : changements de plan, habillage, ralentis, zones de fond.
    const vfx = project.vfx;
    if (vfx) {
      if (vfx.multicam && vfx.multicam.shots) vfx.multicam.shots = vfx.multicam.shots.map((s) => ({ ...s, s: s.s > EPS ? sh(s.s) : s.s }));
      if (vfx.overlays) vfx.overlays = vfx.overlays.map(shiftRange);
      if (vfx.speed) vfx.speed = vfx.speed.map(shiftRange);
      if (vfx.effects) vfx.effects = vfx.effects.map(shiftRange);
      if (vfx.anims) vfx.anims = vfx.anims.map(shiftRange);
      for (const c of Object.values(vfx.cams || {})) if (c.bg && c.bg.zones) c.bg.zones = c.bg.zones.map(shiftRange);
    }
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

  return {
    normalize, duration, toSource, toTimeline, segments, joins, addCut, addRanges, removeRanges, visibleRanges, say, clock,
    gapsBefore, inGap, isAnchored, trackPieces, trackEnd, fileTime, shiftProject, subtract,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = { Timeline };
