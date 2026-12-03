// « Exporter le projet complet » : un dossier qui contient le montage et tous les fichiers dont
// il a besoin, à copier sur un autre ordinateur (Mac ou Windows) puis à ouvrir avec
// Post-production › Ouvrir un projet. Les fichiers de la séance gardent leur place (les chemins
// du projet restent valables) ; les fichiers venus d'ailleurs sont rangés dans « importés ».
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const P = require('./project');

const SKIP_DIRS = new Set(['.cache']);

function walkJson(value, fn) {
  if (typeof value === 'string') {
    const t = value.trim();
    if (t.startsWith('{') && t.length > 20) {
      try { const inner = JSON.parse(t); return JSON.stringify(walkJson(inner, fn)); } catch (e) { /* simple texte */ }
    }
    return fn(value);
  }
  if (Array.isArray(value)) return value.map((v) => walkJson(v, fn));
  if (value && typeof value === 'object') { const o = {}; for (const [k, v] of Object.entries(value)) o[k] = walkJson(v, fn); return o; }
  return value;
}

const looksLikePath = (s) => s.length > 2 && s.length < 1000 && /[\\/]|\.\w{2,5}$/.test(s) && !/^(https?|file|acc):/i.test(s) && !/\n/.test(s);
const inside = (dir, f) => { const r = path.relative(dir, f); return r && !r.startsWith('..') && !path.isAbsolute(r); };

function listFiles(dir, skip) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (!skip(e.name, f)) out.push(...listFiles(f, skip)); } else if (e.isFile()) out.push(f);
  }
  return out;
}

// Prépare la liste des copies et les projets réécrits, sans rien écrire.
function plan(projectFile, { includeExports = false } = {}) {
  const projDir = path.dirname(projectFile);
  const base = path.dirname(projDir); // dossier de la séance (ou dossier des fichiers importés)
  const jsonFiles = fs.readdirSync(projDir).filter((n) => /\.json$/i.test(n)).map((n) => path.join(projDir, n));
  const copies = new Map(); // source absolue → destination relative au dossier exporté
  const rewrites = new Map(); // ancienne valeur → nouvelle valeur (fichiers venus d'ailleurs)
  const usedNames = new Set();
  const external = (abs) => {
    if (copies.has(abs)) return copies.get(abs);
    let name = path.basename(abs);
    const ext = path.extname(name), stem = path.basename(name, ext);
    for (let i = 2; usedNames.has(name.toLowerCase()); i++) name = `${stem} (${i})${ext}`;
    usedNames.add(name.toLowerCase());
    const rel = `Post-production/importés/${name}`;
    copies.set(abs, rel);
    return rel;
  };
  const projects = {};
  const missing = [];
  for (const jf of jsonFiles) {
    let data;
    try { data = JSON.parse(fs.readFileSync(jf, 'utf8')); } catch (e) { continue; }
    projects[path.basename(jf)] = walkJson(data, (s) => {
      if (!looksLikePath(s)) return s;
      const abs = P.trackPath(projectFile, s);
      let st;
      try { st = fs.statSync(abs); } catch (e) { if (/\.(wav|mp3|m4a|aac|flac|ogg|opus|mkv|mp4|mov|webm|png|jpe?g|webp)$/i.test(s) && !missing.includes(s)) missing.push(s); return s; }
      if (!st.isFile()) return s;
      if (inside(projDir, abs)) return s; // déjà dans « Post-production »
      if (inside(base, abs)) { copies.set(abs, path.relative(base, abs).split(path.sep).join('/')); return s.replace(/\\/g, '/'); }
      const rel = external(abs);
      const newRef = rel.replace(/^Post-production\//, '');
      rewrites.set(s, newRef);
      return newRef;
    });
  }
  // Tout le dossier « Post-production » (sauf caches, et exports si non demandés).
  const ppName = path.basename(projDir);
  for (const f of listFiles(projDir, (name, full) => SKIP_DIRS.has(name) || (!includeExports && full === path.join(projDir, 'Exports')))) {
    if (/\.json$/i.test(f) && path.dirname(f) === projDir && projects[path.basename(f)]) continue; // réécrit
    copies.set(f, `Post-production/${path.relative(projDir, f).split(path.sep).join('/')}`);
  }
  let bytes = 0;
  for (const src of copies.keys()) { try { bytes += fs.statSync(src).size; } catch (e) { /* disparu */ } }
  return { projDir, base, ppName, copies, projects, rewrites, bytes, missing, files: copies.size + Object.keys(projects).length };
}

function uniqueDir(dir) {
  let d = dir;
  for (let i = 2; fs.existsSync(d); i++) d = `${dir} (${i})`;
  return d;
}

async function copyFile(src, dst, onBytes, job) {
  await fs.promises.mkdir(path.dirname(dst), { recursive: true });
  await new Promise((resolve, reject) => {
    const rs = fs.createReadStream(src, { highWaterMark: 4 << 20 });
    const ws = fs.createWriteStream(dst);
    rs.on('data', (b) => { if (job.canceled) { rs.destroy(new Error('arrêté')); return; } onBytes(b.length); });
    rs.on('error', (e) => { ws.destroy(); reject(e); });
    ws.on('error', reject);
    ws.on('finish', resolve);
    rs.pipe(ws);
  });
  const a = fs.statSync(src).size, b = fs.statSync(dst).size;
  if (a !== b) throw new Error(`Copie incomplète : ${path.basename(src)}`);
}

// Copie le projet complet dans destRoot. Renvoie { dir, files, bytes, missing }.
async function exportFull(projectFile, destRoot, { includeExports = false, onProgress = () => {}, job = {}, log = () => {} } = {}) {
  const p = plan(projectFile, { includeExports });
  let free = Infinity;
  try { const st = fs.statfsSync(destRoot); free = st.bavail * st.bsize; } catch (e) { /* inconnu */ }
  if (p.bytes > free - 200e6) throw new Error(`Pas assez de place : il faut ${(p.bytes / 1e9).toFixed(1)} Go, il reste ${(free / 1e9).toFixed(1)} Go.`);
  const name = `${path.basename(p.base)} (projet complet)`;
  const dir = uniqueDir(path.join(destRoot, name));
  fs.mkdirSync(dir, { recursive: true });
  log(`export du projet complet : ${dir} (${p.copies.size} fichiers, ${(p.bytes / 1e6).toFixed(0)} Mo)`);
  let done = 0, last = 0;
  try {
    for (const [src, rel] of p.copies) {
      if (job.canceled) throw new Error('arrêté');
      await copyFile(src, path.join(dir, ...rel.split('/')), (n) => { done += n; if (done - last > 8e6) { last = done; onProgress(p.bytes ? done / p.bytes : 1); } }, job);
    }
    const ppOut = path.join(dir, 'Post-production');
    fs.mkdirSync(ppOut, { recursive: true });
    for (const [n, data] of Object.entries(p.projects)) fs.writeFileSync(path.join(ppOut, n), JSON.stringify(data, null, n.includes('historique') ? 0 : 1));
    fs.writeFileSync(path.join(dir, 'LISEZ-MOI.txt'), [
      'Projet complet « À contre clichés Studio »',
      '',
      'Ce dossier contient le montage et tous les fichiers dont il a besoin.',
      'Pour le reprendre sur un autre ordinateur (Mac ou Windows) :',
      '1. Copiez tout ce dossier sur l\'ordinateur (clé USB, disque, partage…).',
      '2. Dans À contre clichés Studio : onglet Post-production › Ouvrir un projet,',
      '   puis choisissez « Post-production/projet.json » dans ce dossier.',
      'Les aperçus (formes d\'onde, vignettes) sont recréés automatiquement à l\'ouverture.',
      p.missing.length ? `\nFichiers introuvables au moment de l'export (non copiés) : ${p.missing.join(', ')}` : '',
    ].join('\n') + '\n');
    onProgress(1);
  } catch (e) {
    if (job.canceled) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (x) { /* rien */ } }
    throw e;
  }
  return { dir, files: p.files, bytes: p.bytes, missing: p.missing };
}

module.exports = { plan, exportFull, walkJson };
