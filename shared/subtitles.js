// Sous-titres et texte de l'épisode à partir des transcriptions : les mots (temps des fichiers)
// sont placés sur le montage (coupes, passages insérés), regroupés en sous-titres lisibles
// (2 lignes de 42 caractères au plus, 6 s au plus, nouvelle personne = nouveau sous-titre),
// puis écrits en SRT, WebVTT ou texte. Partagé entre la fenêtre et le processus principal.
/* global Timeline */
/* exported Subtitles */

const Subtitles = (() => {
  const TL = typeof Timeline !== 'undefined' ? Timeline : require('./timeline').Timeline;
  const EPS = 1e-6;
  const FILLER = /^(euh+|heu+|hum+|hmm+|mmh+|euhm+|ehm+)$/i;
  const isFiller = (w) => FILLER.test(String(w).toLowerCase().replace(/[.,!?;:…«»"]/g, ''));

  // Temps du projet correspondant à un instant du fichier d'une piste.
  function sourceTime(track, f, gaps) {
    if (TL.isAnchored(track)) return f + (track.anchor || 0);
    let S = f + (track.offset || 0);
    for (const g of (gaps || []).slice().sort((a, b) => a.s - b.s)) if (g.s <= S + EPS) S += g.e - g.s;
    return S;
  }

  // Mots d'un segment : ceux de Whisper, ou répartis sur sa durée s'il a été corrigé.
  function segWords(seg) {
    if (!seg.edited && seg.words && seg.words.length) return seg.words;
    const toks = String(seg.text || '').split(/\s+/).filter(Boolean);
    const total = toks.reduce((n, w) => n + w.length + 1, 0) || 1;
    const span = Math.max(0.2, seg.e - seg.s);
    let t = seg.s;
    return toks.map((w) => { const d = span * (w.length + 1) / total; const o = { w, s: t, e: t + d, p: 1 }; t += d; return o; });
  }

  // Tous les mots sur le montage : [{ t, e, w, who, trackId, seg }] triés.
  function words(project, transcripts, opts = {}) {
    const cuts = TL.normalize(project.cuts || []);
    const out = [];
    for (const tr of project.tracks || []) {
      const data = transcripts[tr.id];
      if (!data || (opts.trackIds && !opts.trackIds.includes(tr.id))) continue;
      const who = data.speaker || tr.name;
      (data.segments || []).forEach((seg, si) => {
        if (seg.hidden) return;
        for (const w of segWords(seg)) {
          if (opts.dropFillers && isFiller(w.w)) continue;
          const S = sourceTime(tr, w.s, project.gaps);
          const S2 = sourceTime(tr, w.e, project.gaps);
          // Un mot dont le milieu est coupé disparaît avec la coupe.
          if (TL.toTimeline((S + S2) / 2, cuts).inCut) continue;
          const a = TL.toTimeline(S, cuts), b = TL.toTimeline(S2, cuts);
          out.push({ t: a.t, e: Math.max(a.t + 0.05, b.t), w: w.w, p: w.p, who, trackId: tr.id, seg: si });
        }
      });
    }
    out.sort((x, y) => x.t - y.t);
    return out;
  }

  function wrap(text, maxChars) {
    if (text.length <= maxChars) return [text];
    // Coupure en deux lignes équilibrées, à un espace.
    const mid = text.length / 2;
    let best = -1;
    for (let i = 0; i < text.length; i++) if (text[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
    return best < 0 ? [text] : [text.slice(0, best), text.slice(best + 1)];
  }

  // Regroupe les mots en sous-titres.
  function cues(list, opts = {}) {
    const maxChars = opts.maxChars || 42, maxLines = opts.maxLines || 2, maxDur = opts.maxDur || 6, pause = opts.pause || 0.8;
    const limit = maxChars * maxLines;
    const out = [];
    let cur = null;
    const flush = () => { if (cur && cur.words.length) out.push(cur); cur = null; };
    for (const w of list) {
      const text = cur ? cur.text + ' ' + w.w : w.w;
      const split = !cur || w.who !== cur.who || w.t - cur.e > pause || text.length > limit || w.e - cur.s > maxDur
        || (cur.text.length > maxChars * 0.6 && /[.!?…]$/.test(cur.text));
      if (split) { flush(); cur = { s: w.t, e: w.e, text: w.w, who: w.who, words: [w] }; } else { cur.text = text; cur.e = Math.max(cur.e, w.e); cur.words.push(w); }
    }
    flush();
    // Un sous-titre reste au moins 1 s à l'écran (sans chevaucher le suivant).
    for (let i = 0; i < out.length; i++) {
      const next = out[i + 1];
      const want = Math.max(out[i].e, out[i].s + 1);
      out[i].e = next ? Math.min(want, next.s - 0.04) : want;
      if (out[i].e <= out[i].s) out[i].e = out[i].s + 0.3;
    }
    let prevWho = null;
    return out.map((c) => {
      let txt = c.text;
      if (opts.names && c.who !== prevWho) txt = `${c.who} : ${txt}`;
      prevWho = c.who;
      return { s: c.s, e: c.e, who: c.who, lines: wrap(txt, maxChars).slice(0, Math.max(maxLines, 2)), text: txt };
    });
  }

  const pad = (n, l = 2) => String(n).padStart(l, '0');
  function stamp(t, sep) {
    const ms = Math.max(0, Math.round(t * 1000));
    return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${sep}${pad(ms % 1000, 3)}`;
  }
  function srt(list, t0 = 0) {
    return list.filter((c) => c.e > t0).map((c, i) => `${i + 1}\n${stamp(c.s - t0, ',')} --> ${stamp(c.e - t0, ',')}\n${c.lines.join('\n')}\n`).join('\n');
  }
  function vtt(list, t0 = 0) {
    return 'WEBVTT\n\n' + list.filter((c) => c.e > t0).map((c) => `${stamp(c.s - t0, '.')} --> ${stamp(c.e - t0, '.')}\n${c.lines.join('\n')}\n`).join('\n');
  }
  // Texte de l'épisode : un paragraphe par prise de parole, avec l'heure.
  function text(list, opts = {}) {
    const paras = [];
    let cur = null;
    for (const w of list) {
      if (!cur || w.who !== cur.who || w.t - cur.e > 4) { cur = { who: w.who, t: w.t, e: w.e, words: [] }; paras.push(cur); }
      cur.words.push(w.w); cur.e = w.e;
    }
    const clock = (t) => { const s = Math.floor(t); return `${Math.floor(s / 3600) ? Math.floor(s / 3600) + ':' : ''}${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; };
    const head = opts.title ? `${opts.title}\n${'='.repeat(Math.min(70, opts.title.length))}\n\n` : '';
    return head + paras.map((p) => `[${clock(p.t)}] ${p.who} :\n${p.words.join(' ')}`).join('\n\n') + '\n';
  }

  return { sourceTime, segWords, words, cues, srt, vtt, text, stamp };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = { Subtitles };
