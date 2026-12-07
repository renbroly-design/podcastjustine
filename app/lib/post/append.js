// « Ajouter une séance ou des fichiers à la suite » : après un arrêt (plantage, coupure),
// la suite de l'enregistrement est ajoutée au bout de chaque timeline (ou à la tête de lecture,
// ou au début). Chaque fichier est rattaché à sa timeline d'après le prénom dans son nom
// (versions brute et filtrée, vidéo). Pour que tout reste synchronisé, chaque piste reçoit un
// nouveau fichier « suite » : l'original, puis la suite (ou un silence / une image noire de même
// durée), puis le reste. Les fichiers d'origine ne sont jamais modifiés ; annuler rétablit tout.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const P = require('./project');
const media = require('./media');

const EPS = 1e-6;

function norm(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
const words = (s) => norm(s).split(' ').filter(Boolean);

// Ce que représente un fichier : piste de séance (prénom + version), vidéo de séance, ou autre.
function describe(file) {
  const base = path.basename(file);
  const m = base.match(/^(.*)_(brut|filtre)\.wav$/i);
  if (m) return { file, kind: 'audio', variant: m[2].toLowerCase(), person: P.personName(m[1]), key: 'a:' + norm(P.personName(m[1])) };
  if (media.VIDEO_EXT.includes(path.extname(base).slice(1).toLowerCase())) {
    const name = P.videoName(base);
    return { file, kind: 'video', person: name.replace(/^Vidéo de /, ''), name, key: 'v:' + norm(name) };
  }
  const stem = base.replace(/\.[^.]+$/, '');
  return { file, kind: 'audio', person: stem, key: 'f:' + norm(stem) };
}

// Fichiers d'un dossier de séance (pistes brutes/filtrées et vidéos).
function sessionFiles(dir) {
  const { people, videos } = P.scanSession(dir);
  const out = [];
  for (const p of people) for (const v of ['filtre', 'brut']) if (p[v]) out.push(path.join(dir, p[v]));
  for (const v of videos) out.push(path.join(dir, v));
  return out;
}

// Timeline correspondant à un nom : même nom, sinon le prénom de la timeline présent dans le nom du fichier.
function findTarget(tracks, d) {
  const cands = tracks.filter((t) => !(t.anchor !== undefined && t.anchor !== null) && (d.kind === 'video' ? t.kind === 'video' : t.kind !== 'video'));
  const want = d.kind === 'video' ? norm(d.name) : norm(d.person);
  let hit = cands.find((t) => norm(t.name) === want);
  if (hit) return hit;
  const fw = new Set(words(d.kind === 'video' ? d.person : d.person));
  const stemWords = new Set(words(path.basename(d.file).replace(/\.[^.]+$/, '')));
  const special = (n) => /mosaique|orateur/.test(norm(n));
  hit = cands.find((t) => {
    if (d.kind === 'video' && (special(t.name) || special(d.name))) return norm(t.name) === want;
    const first = words(t.name.replace(/^Vidéo de /, ''))[0];
    return first && first.length > 1 && (fw.has(first) || stemWords.has(first));
  });
  return hit || null;
}

// Regroupe les fichiers (brut + filtré d'une même personne) et propose une timeline pour chacun.
function plan(tracks, files) {
  const groups = new Map();
  for (const f of files) {
    const d = describe(f);
    const g = groups.get(d.key) || { key: d.key, kind: d.kind, person: d.person, name: d.name || d.person, files: {} };
    if (d.variant) g.files[d.variant] = f; else g.files.main = f;
    groups.set(d.key, g);
  }
  return [...groups.values()].map((g) => {
    const t = findTarget(tracks, { ...g, file: g.files.filtre || g.files.brut || g.files.main });
    return { ...g, target: t ? t.id : 'new', targetName: t ? t.name : null };
  });
}

// ---------- Construction des fichiers « suite » ----------
// Morceaux d'un fichier audio : [0, xf), puis la suite (ou un silence) de durée L, puis [xf, fin).
function audioArgs(orig, origDur, xf, L, next, out, channels) {
  const lay = channels === 1 ? 'mono' : 'stereo';
  const fmt = `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=${lay}`;
  const args = ['-i', orig];
  let f = `[0:a]${fmt},atrim=0:${xf.toFixed(6)},asetpts=N/SR/TB,apad=whole_dur=${xf.toFixed(6)}[a0];`;
  if (next) { args.push('-i', next); f += `[1:a]${fmt},atrim=0:${L.toFixed(6)},asetpts=N/SR/TB,apad=whole_dur=${L.toFixed(6)}[a1];`; } else f += `anullsrc=r=48000:cl=${lay},atrim=0:${L.toFixed(6)}[a1];`;
  let n = 2;
  if (origDur > xf + 0.01) { f += `[0:a]${fmt},atrim=start=${xf.toFixed(6)},asetpts=N/SR/TB[a2];`; n = 3; }
  f += `${n === 3 ? '[a0][a1][a2]' : '[a0][a1]'}concat=n=${n}:v=0:a=1[out]`;
  return [...args, '-filter_complex', f, '-map', '[out]', '-c:a', 'pcm_s24le', out];
}

function videoArgs(orig, info, xf, L, next, nextInfo, out, enc) {
  const W = info.video.w || 1280, H = info.video.h || 720, F = info.video.fps > 1 && info.video.fps < 121 ? Math.round(info.video.fps * 100) / 100 : 25;
  const vfmt = `fps=${F},scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p`;
  const afmt = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
  const args = ['-i', orig];
  const hasA0 = !!info.audio;
  let f = `[0:v]trim=0:${xf.toFixed(6)},setpts=PTS-STARTPTS,${vfmt}[v0];`;
  f += hasA0 ? `[0:a]${afmt},atrim=0:${xf.toFixed(6)},asetpts=N/SR/TB,apad=whole_dur=${xf.toFixed(6)}[a0];` : `anullsrc=r=48000:cl=stereo,atrim=0:${xf.toFixed(6)}[a0];`;
  if (next) {
    args.push('-i', next);
    f += nextInfo.video
      ? `[1:v]${vfmt},trim=0:${L.toFixed(6)},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${L.toFixed(3)},trim=0:${L.toFixed(6)}[v1];`
      : `color=c=black:s=${W}x${H}:r=${F}:d=${L.toFixed(6)},format=yuv420p,setsar=1[v1];`;
    f += nextInfo.audio ? `[1:a]${afmt},atrim=0:${L.toFixed(6)},asetpts=N/SR/TB,apad=whole_dur=${L.toFixed(6)}[a1];` : `anullsrc=r=48000:cl=stereo,atrim=0:${L.toFixed(6)}[a1];`;
  } else {
    f += `color=c=black:s=${W}x${H}:r=${F}:d=${L.toFixed(6)},format=yuv420p,setsar=1[v1];anullsrc=r=48000:cl=stereo,atrim=0:${L.toFixed(6)}[a1];`;
  }
  let n = 2;
  if (info.duration > xf + 0.05) {
    f += `[0:v]trim=start=${xf.toFixed(6)},setpts=PTS-STARTPTS,${vfmt}[v2];`;
    f += hasA0 ? `[0:a]${afmt},atrim=start=${xf.toFixed(6)},asetpts=N/SR/TB[a2];` : `anullsrc=r=48000:cl=stereo,atrim=0:${(info.duration - xf).toFixed(6)}[a2];`;
    n = 3;
  }
  f += `${n === 3 ? '[v0][a0][v1][a1][v2][a2]' : '[v0][a0][v1][a1]'}concat=n=${n}:v=1:a=1[vo][ao]`;
  const venc = enc === 'h264_nvenc' ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-cq', '19'] : enc === 'h264_videotoolbox' ? ['-c:v', 'h264_videotoolbox', '-q:v', '70'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18'];
  return [...args, '-filter_complex', f, '-map', '[vo]', '-map', '[ao]', ...venc, '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s24le', out];
}

function unique(dir, stem, ext) {
  fs.mkdirSync(dir, { recursive: true });
  let p = path.join(dir, stem + ext);
  let i = 2;
  while (fs.existsSync(p)) p = path.join(dir, `${stem} ${i++}${ext}`);
  return p;
}
const safe = (s) => String(s).replace(/[^\w.-]+/g, '_').slice(0, 60);

// Applique le plan. X : position (temps du projet). Renvoie les changements à faire dans le projet.
async function apply({ projectFile, project, entries, X, onProgress, encoders }) {
  const gaps = project.gaps || [];
  const gapsBefore = (s) => { let d = 0; for (const g of gaps) { if (g.e <= s + EPS) d += g.e - g.s; else break; } return d; };
  const dir = path.join(path.dirname(projectFile), 'suite');
  const abs = (rel) => P.trackPath(projectFile, rel);
  const rel = (a) => P.relTo(projectFile, a);
  const used = entries.filter((e) => e.target !== 'skip');
  if (!used.length) throw new Error('Aucun fichier à ajouter.');
  // Durée de la suite : la plus longue des pistes ajoutées.
  const infos = new Map();
  for (const e of used) for (const f of Object.values(e.files)) infos.set(f, media.probe(f));
  const durOf = (e) => Math.max(...Object.values(e.files).map((f) => infos.get(f).duration || 0));
  const L = Math.max(...used.map(durOf));
  if (!(L > 0.05)) throw new Error('Les fichiers ajoutés sont vides.');

  const byTarget = new Map(used.filter((e) => e.target !== 'new').map((e) => [e.target, e]));
  const recTracks = project.tracks.filter((t) => !(t.anchor !== undefined && t.anchor !== null));
  const enc = encoders && encoders.has('h264_nvenc') ? 'h264_nvenc' : encoders && encoders.has('h264_videotoolbox') ? 'h264_videotoolbox' : 'libx264';
  const jobs = [];
  const updates = [];
  for (const t of recTracks) {
    const e = byTarget.get(t.id);
    const xf = Math.max(0, X - gapsBefore(X) - (t.offset || 0));
    if (t.kind === 'video') {
      const vid = abs(t.video);
      const info = media.probe(vid);
      if (!e && xf >= info.duration - 0.05) continue; // à la fin : rien à décaler
      const next = e ? e.files.main : null;
      const out = unique(dir, safe(path.basename(vid).replace(/\.[^.]+$/, '')) + '_suite', '.mkv');
      jobs.push({ dur: xf + L + Math.max(0, info.duration - xf), args: videoArgs(vid, info, xf, L, next, next ? infos.get(next) : null, out, enc), name: t.name });
      const vt = P.videoTrack(projectFile, out, t.name);
      updates.push({ id: t.id, video: rel(out), file: vt.file });
      continue;
    }
    const variants = t.variants && (t.variants.filtre || t.variants.brut) ? t.variants : null;
    const keys = variants ? ['filtre', 'brut'].filter((k) => variants[k]) : ['main'];
    const upd = { id: t.id };
    let changed = false;
    for (const k of keys) {
      const src = abs(variants ? variants[k] : t.file);
      let info;
      try { info = media.probe(src); } catch (err) { continue; }
      if (!e && xf >= info.duration - 0.01) continue;
      const next = e ? (e.files[k] || e.files.filtre || e.files.brut || e.files.main) : null;
      const out = unique(dir, safe(path.basename(src).replace(/\.[^.]+$/, '')) + '_suite', '.wav');
      jobs.push({ dur: xf + L + Math.max(0, info.duration - xf), args: audioArgs(src, info.duration, xf, L, next, out, info.audio && info.audio.channels === 1 ? 1 : 2), name: t.name });
      if (variants) { upd.variants = { ...(upd.variants || variants), [k]: rel(out) }; } else upd.file = rel(out);
      changed = true;
    }
    if (changed) {
      if (upd.variants) upd.file = upd.variants[t.variant] || upd.variants.filtre || upd.variants.brut;
      updates.push(upd);
    }
  }
  // Fichiers sans timeline : nouvelle timeline qui commence à la position choisie.
  const newTracks = [];
  for (const e of used.filter((x) => x.target === 'new')) {
    const offset = X - gapsBefore(X);
    if (e.kind === 'video') newTracks.push(P.videoTrack(projectFile, e.files.main, e.name, { offset, mixAudio: false }));
    else if (e.files.filtre || e.files.brut) {
      const v = e.files.filtre ? 'filtre' : 'brut';
      newTracks.push(P.newTrack(rel(e.files[v]), e.person, { offset, variant: v, variants: { filtre: e.files.filtre ? rel(e.files.filtre) : null, brut: e.files.brut ? rel(e.files.brut) : null } }));
    } else {
      const f = e.files.main;
      if (/\.wav$/i.test(f)) newTracks.push(P.newTrack(rel(f), e.name, { offset }));
      else newTracks.push(P.newTrack(rel(unique(path.join(path.dirname(projectFile), 'imports'), safe(e.name), '.wav')), e.name, { offset, convertFrom: f }));
    }
  }
  const total = jobs.reduce((a, j) => a + j.dur, 0) || 1;
  let done = 0;
  for (const j of jobs) {
    await media.runFfmpeg(j.args, j.dur, (r) => onProgress && onProgress((done + r * j.dur) / total, j.name));
    done += j.dur;
  }
  if (onProgress) onProgress(1, '');
  return { L, X, updates, newTracks };
}

module.exports = { describe, plan, apply, sessionFiles, findTarget, audioArgs, videoArgs, norm };
