// Liste des modifications du montage (coupes, insertions, superpositions, silences) et retrait
// d'une modification précise sans toucher aux autres. Partagé entre la fenêtre et les tests.
/* global Timeline */
/* exported Changes */

const Changes = (() => {
  const TL = typeof Timeline !== 'undefined' ? Timeline : require('./timeline.js').Timeline;
  const anchored = (t) => t.anchor !== undefined && t.anchor !== null;

  // [{ id, kind, s, e, t0, t1, label }] triés dans l'ordre du montage (t0, t1 : temps du montage).
  function list(project, fileDur) {
    const cuts = project.cuts || [];
    const out = [];
    const joins = TL.joins(cuts);
    cuts.forEach((c, i) => out.push({ id: `cut:${c.s.toFixed(4)}:${c.e.toFixed(4)}`, kind: 'cut', s: c.s, e: c.e, t0: joins[i], t1: joins[i], len: c.e - c.s, label: `Coupe de ${TL.say(c.e - c.s)}` }));
    for (const g of project.gaps || []) {
      const t = project.tracks.find((x) => x.id === g.clipId);
      const a = TL.toTimeline(g.s, cuts), b = TL.toTimeline(g.e, cuts);
      out.push({ id: `gap:${g.id}`, kind: 'insert', s: g.s, e: g.e, t0: a.t, t1: b.t, len: g.e - g.s, label: `Insertion de « ${t ? t.name : 'fichier'} » (${TL.say(g.e - g.s)}, la suite est décalée)` });
    }
    for (const t of project.tracks) {
      if (anchored(t) && !(project.gaps || []).some((g) => g.clipId === t.id)) {
        const d = (fileDur && fileDur(t)) || 0;
        const a = TL.toTimeline(t.anchor, cuts), b = TL.toTimeline(t.anchor + d, cuts);
        out.push({ id: `clip:${t.id}`, kind: 'overlay', s: t.anchor, e: t.anchor + d, t0: a.t, t1: Math.max(a.t, b.t), len: d, label: `${t.voiceover ? 'Voix off' : 'Superposition'} « ${t.name} »${d ? ` (${TL.say(d)})` : ''}` });
      }
      for (const r of t.silences || []) {
        const a = TL.toTimeline(r.s, cuts), b = TL.toTimeline(r.e, cuts);
        if (b.t - a.t < 1e-6) continue;
        out.push({ id: `sil:${t.id}:${r.s.toFixed(4)}`, kind: 'silence', s: r.s, e: r.e, t0: a.t, t1: b.t, len: r.e - r.s, track: t.id, label: `${r.kind === 'tone' ? 'Ambiance' : 'Silence'} sur ${t.name} (${TL.say(r.e - r.s)})` });
      }
    }
    return out.sort((x, y) => x.t0 - y.t0 || x.t1 - y.t1);
  }

  // Retire une modification (le projet est modifié sur place). Renvoie un libellé ou null.
  function revert(project, id) {
    const [kind, ...rest] = id.split(':');
    if (kind === 'cut') {
      const [s, e] = rest.map(Number);
      const before = project.cuts.length;
      project.cuts = project.cuts.filter((c) => !(Math.abs(c.s - s) < 1e-3 && Math.abs(c.e - e) < 1e-3));
      return project.cuts.length < before ? 'Coupe retirée : le passage est rétabli' : null;
    }
    if (kind === 'gap') {
      const g = (project.gaps || []).find((x) => x.id === rest.join(':'));
      if (!g) return null;
      const t = project.tracks.find((x) => x.id === g.clipId);
      const len = g.e - g.s;
      project.gaps = project.gaps.filter((x) => x !== g);
      project.tracks = project.tracks.filter((x) => x.id !== g.clipId);
      // Ce qui était coupé dans l'insertion disparaît avec elle ; la suite revient en place.
      project.cuts = TL.subtract(project.cuts || [], g.s, g.e);
      TL.shiftProject(project, g.e, -len);
      project.cuts = TL.normalize(project.cuts);
      return `Insertion de « ${t ? t.name : 'fichier'} » retirée`;
    }
    if (kind === 'clip') {
      const t = project.tracks.find((x) => x.id === rest.join(':'));
      if (!t) return null;
      project.tracks = project.tracks.filter((x) => x !== t);
      return `« ${t.name} » retiré`;
    }
    if (kind === 'sil') {
      const s = Number(rest.pop());
      const t = project.tracks.find((x) => x.id === rest.join(':'));
      if (!t) return null;
      const before = (t.silences || []).length;
      t.silences = (t.silences || []).filter((r) => Math.abs(r.s - s) >= 1e-3);
      return t.silences.length < before ? `Son rétabli sur ${t.name}` : null;
    }
    return null;
  }

  // Modification suivante / précédente à partir de t (temps du montage).
  function next(items, t, dir) {
    const pts = [...new Set(items.flatMap((x) => (x.t1 > x.t0 + 1e-6 ? [x.t0, x.t1] : [x.t0])).map((v) => Math.round(v * 1000) / 1000))].sort((a, b) => a - b);
    if (dir > 0) return pts.find((p) => p > t + 0.01);
    return pts.reverse().find((p) => p < t - 0.01);
  }

  return { list, revert, next };
})();

if (typeof module !== 'undefined') module.exports = Changes;
