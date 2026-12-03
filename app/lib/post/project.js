// Projets de post-production : création depuis une séance enregistrée ou des fichiers,
// ouverture, sauvegarde sûre (écriture atomique, forcée sur le disque), versions.
// Les fichiers d'origine ne sont jamais modifiés : le projet ne garde que les opérations.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_DIR = 'Post-production';
const PROJECT_FILE = 'projet.json';
const FORMAT = 1;

function writeAtomic(file, text) {
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, text);
    try { fs.fsyncSync(fd); } catch (e) { /* disque réseau */ }
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

// Pistes d'une séance : une par participant, avec sa version filtrée et sa version brute.
function scanSession(dir) {
  const files = fs.readdirSync(dir);
  const people = new Map();
  for (const f of files) {
    const m = f.match(/^(.*)_(brut|filtre)\.wav$/i);
    if (!m) continue;
    const key = m[1];
    const p = people.get(key) || { key };
    p[m[2].toLowerCase()] = f;
    people.set(key, p);
  }
  const videos = files.filter((f) => /\.(mkv|webm|mp4)$/i.test(f));
  return { people: [...people.values()].sort((a, b) => a.key.localeCompare(b.key)), videos };
}

// Prénom lisible à partir de « 2026-12-02_AContreCliches_Théo ».
function personName(key) {
  const parts = key.split('_');
  return parts.length >= 3 ? parts.slice(2).join(' ') : key;
}

let nextId = 1;
function newId(prefix) { return `${prefix}${Date.now().toString(36)}${(nextId++).toString(36)}`; }

function newTrack(file, name, extra) {
  return {
    id: newId('p'),
    kind: 'audio',
    name,
    file,
    included: true,
    view: 'wave',
    gainDb: 0,
    silences: [],
    ...(extra || {}),
  };
}

// Nom lisible d'une vidéo de séance.
function videoName(fileName) {
  const base = fileName.replace(/\.[^.]+$/, '');
  if (/_mosaique(-\d+)?$/i.test(base)) return 'Mosaïque';
  if (/_orateur(-\d+)?$/i.test(base)) return "Plan de l'orateur";
  const m = base.match(/^\d{4}-\d{2}-\d{2}_[^_]+_(.+)_video(-\d+)?$/i);
  return m ? `Vidéo de ${m[1].replace(/_/g, ' ')}${m[2] ? ' (' + m[2].slice(1) + ')' : ''}` : base;
}

function videoTrack(projectFile, videoAbs, name, extra) {
  const dir = path.dirname(projectFile);
  const safe = path.basename(videoAbs).replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_');
  return newTrack(path.join('.cache', 'son-des-videos', `${safe}.wav`), name, {
    kind: 'video', video: path.relative(dir, videoAbs), mixAudio: false, ...(extra || {}),
  });
}

// Ajoute au projet d'une séance les vidéos qui n'y sont pas encore (projets créés avant l'étape 3,
// ou vidéos réparées après un arrêt brutal). Renvoie le nombre de vidéos ajoutées.
function syncSessionVideos(projectFile, project, prefs = {}) {
  if (project.source !== 'session') return 0;
  const sessionDir = path.dirname(path.dirname(projectFile));
  let videos = [];
  try { videos = scanSession(sessionDir).videos; } catch (e) { return 0; }
  const known = new Set(project.tracks.filter((t) => t.kind === 'video').map((t) => path.resolve(path.dirname(projectFile), t.video)));
  // Ordre : plan de l'orateur, mosaïque, puis les vidéos de chaque personne.
  const rank = (f) => (/_orateur/i.test(f) ? 0 : /_mosaique/i.test(f) ? 1 : 2);
  const add = videos
    .map((f) => path.join(sessionDir, f))
    .filter((f) => !known.has(path.resolve(f)))
    .sort((a, b) => rank(path.basename(a)) - rank(path.basename(b)) || a.localeCompare(b))
    .map((f) => videoTrack(projectFile, f, videoName(path.basename(f)), { view: prefs.view || 'wave' }));
  // Les vidéos se placent avant les pistes audio.
  const firstAudio = project.tracks.findIndex((t) => t.kind !== 'video');
  if (add.length) project.tracks.splice(firstAudio < 0 ? project.tracks.length : firstAudio, 0, ...add);
  return add.length;
}

function isSessionDir(dir) {
  try { return scanSession(dir).people.length > 0; } catch (e) { return false; }
}

// Crée (ou retrouve) le projet d'une séance.
function forSession(sessionDir, prefs = {}) {
  const dir = path.join(sessionDir, PROJECT_DIR);
  const file = path.join(dir, PROJECT_FILE);
  if (fs.existsSync(file)) return { file, project: load(file), created: false };
  const { people } = scanSession(sessionDir);
  if (!people.length) throw new Error("Ce dossier ne contient aucune piste d'enregistrement (fichiers _brut.wav ou _filtre.wav).");
  const wantRaw = prefs.variant === 'brut';
  const tracks = people.map((p) => {
    const variant = (wantRaw && p.brut) || !p.filtre ? 'brut' : 'filtre';
    return newTrack(path.join('..', p[variant]), personName(p.key), {
      variants: { filtre: p.filtre ? path.join('..', p.filtre) : null, brut: p.brut ? path.join('..', p.brut) : null },
      variant,
    });
  });
  const project = {
    format: FORMAT,
    name: path.basename(sessionDir),
    created: new Date().toISOString(),
    source: 'session',
    tracks: tracks.map((t) => ({ ...t, view: prefs.view || 'wave' })),
    cuts: [],
    markers: [],
  };
  fs.mkdirSync(dir, { recursive: true });
  syncSessionVideos(file, project, prefs);
  save(file, project);
  return { file, project, created: true };
}

// Crée un projet pour un ou plusieurs fichiers audio (hors séance).
function forFiles(files, prefs = {}) {
  const first = files[0];
  const base = path.basename(first).replace(/\.[^.]+$/, '');
  let dir = path.join(path.dirname(first), `${base} - ${PROJECT_DIR}`);
  let i = 2;
  while (fs.existsSync(path.join(dir, PROJECT_FILE))) dir = path.join(path.dirname(first), `${base} - ${PROJECT_DIR} ${i++}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, PROJECT_FILE);
  const project = {
    format: FORMAT,
    name: base,
    created: new Date().toISOString(),
    source: 'files',
    tracks: files.map((f) => newTrack(path.relative(dir, f), path.basename(f).replace(/\.[^.]+$/, ''), { view: prefs.view || 'wave' })),
    cuts: [],
    markers: [],
  };
  save(file, project);
  return { file, project, created: true };
}

function load(file) {
  const project = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!project || !Array.isArray(project.tracks)) throw new Error("Ce fichier n'est pas un projet de post-production.");
  project.cuts = project.cuts || [];
  project.markers = project.markers || [];
  for (const t of project.tracks) { t.silences = t.silences || []; t.gainDb = t.gainDb || 0; }
  return project;
}

function save(file, project) {
  writeAtomic(file, JSON.stringify({ ...project, saved: new Date().toISOString() }, null, 1));
}

// Chemin absolu d'une piste (les chemins sont relatifs au dossier du projet, pour qu'un
// dossier de séance copié ailleurs, ou sur l'autre ordinateur, reste utilisable).
// Chemins relatifs écrits avec « / » : le projet s'ouvre aussi bien sur Mac que sur Windows.
function trackPath(projectFile, rel) {
  if (path.isAbsolute(rel) || /^[a-zA-Z]:[\\/]/.test(rel)) return rel;
  return path.resolve(path.dirname(projectFile), String(rel).replace(/[\\/]/g, path.sep));
}

function relTo(projectFile, abs) {
  return path.relative(path.dirname(projectFile), abs).split(path.sep).join('/');
}

// « Enregistrer une nouvelle version » : projet.json → projet - version 2.json, etc.
function versionFile(projectFile) {
  const dir = path.dirname(projectFile);
  const base = path.basename(projectFile, '.json').replace(/ - version \d+$/, '');
  let n = 2;
  while (fs.existsSync(path.join(dir, `${base} - version ${n}.json`))) n++;
  return path.join(dir, `${base} - version ${n}.json`);
}

// Historique (annuler / rétablir) gardé à côté du projet, pour qu'il survive à un plantage.
function historyFile(projectFile) { return projectFile.replace(/\.json$/, '.historique.json'); }

function saveHistory(projectFile, history) {
  writeAtomic(historyFile(projectFile), JSON.stringify(history));
}

function loadHistory(projectFile) {
  try { return JSON.parse(fs.readFileSync(historyFile(projectFile), 'utf8')); } catch (e) { return null; }
}

// Séances présentes dans le dossier des enregistrements, les plus récentes d'abord.
function listSessions(recordingsDir, max = 8) {
  let dirs = [];
  try { dirs = fs.readdirSync(recordingsDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (e) { return []; }
  return dirs
    .map((d) => path.join(recordingsDir, d.name))
    .filter(isSessionDir)
    .map((p) => ({ path: p, name: path.basename(p), mtime: fs.statSync(p).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, max);
}

module.exports = {
  PROJECT_DIR, PROJECT_FILE, scanSession, personName, forSession, forFiles, load, save, trackPath, relTo,
  versionFile, saveHistory, loadHistory, listSessions, isSessionDir, newTrack, writeAtomic, syncSessionVideos, videoTrack, videoName,
};
