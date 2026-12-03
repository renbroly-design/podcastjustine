// « Exporter le projet complet » : tous les fichiers suivent, les chemins restent valables.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const P = require('../../app/lib/post/project');
const { exportFull, plan } = require('../../app/lib/post/package');

test('Projet complet : séance, fichiers importés, historique, sans les caches', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-'));
  const session = path.join(root, 'enregistrements', '2026-12-03_10h00_AContreCliches');
  const pp = path.join(session, 'Post-production');
  fs.mkdirSync(path.join(pp, 'insertions'), { recursive: true });
  fs.mkdirSync(path.join(pp, '.cache'), { recursive: true });
  fs.mkdirSync(path.join(pp, 'Exports'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Téléchargements'), { recursive: true });
  fs.writeFileSync(path.join(session, 'x_Justine_filtre.wav'), Buffer.alloc(5000, 1));
  fs.writeFileSync(path.join(session, 'x_Justine_brut.wav'), Buffer.alloc(4000, 2));
  fs.writeFileSync(path.join(session, 'journal.txt'), 'non utilisé');
  fs.writeFileSync(path.join(root, 'Téléchargements', 'musique.mp3'), Buffer.alloc(3000, 3));
  fs.writeFileSync(path.join(pp, 'insertions', 'générique.wav'), Buffer.alloc(2000, 4));
  fs.writeFileSync(path.join(pp, '.cache', 'gros.bin'), Buffer.alloc(9000, 5));
  fs.writeFileSync(path.join(pp, 'Exports', 'episode.mp3'), Buffer.alloc(1000, 6));
  const projectFile = path.join(pp, 'projet.json');
  const project = {
    name: 'Épisode', tracks: [
      { id: 'a', name: 'Justine', file: '..\\x_Justine_filtre.wav', variants: { filtre: '../x_Justine_filtre.wav', brut: '../x_Justine_brut.wav' } },
      { id: 'b', name: 'Musique', file: '../../../Téléchargements/musique.mp3', anchor: 2 },
      { id: 'c', name: 'Générique', file: 'insertions/générique.wav', anchor: 0 },
      { id: 'd', name: 'Absent', file: '../absent.wav' },
    ],
  };
  fs.writeFileSync(projectFile, JSON.stringify(project));
  fs.writeFileSync(path.join(pp, 'projet.historique.json'), JSON.stringify({ index: 0, stack: [{ label: 'Ouverture', state: JSON.stringify(project) }] }));
  const p = plan(projectFile);
  assert.deepStrictEqual(p.missing, ['../absent.wav']);
  const dest = path.join(root, 'clé USB');
  fs.mkdirSync(dest);
  const steps = [];
  const r = await exportFull(projectFile, dest, { onProgress: (x) => steps.push(x) });
  assert.strictEqual(path.basename(r.dir), '2026-12-03_10h00_AContreCliches (projet complet)');
  const out = (...a) => path.join(r.dir, ...a);
  assert.ok(fs.existsSync(out('x_Justine_filtre.wav')) && fs.existsSync(out('x_Justine_brut.wav')));
  assert.ok(!fs.existsSync(out('journal.txt')), 'fichier non utilisé non copié');
  assert.ok(fs.existsSync(out('Post-production', 'insertions', 'générique.wav')));
  assert.ok(fs.existsSync(out('Post-production', 'importés', 'musique.mp3')));
  assert.ok(!fs.existsSync(out('Post-production', '.cache')) && !fs.existsSync(out('Post-production', 'Exports')));
  assert.ok(fs.existsSync(out('LISEZ-MOI.txt')) && steps.pop() === 1);
  // Tous les chemins du projet exporté mènent à un fichier présent.
  const newProj = path.join(r.dir, 'Post-production', 'projet.json');
  const np = JSON.parse(fs.readFileSync(newProj, 'utf8'));
  for (const t of np.tracks.filter((x) => x.id !== 'd')) assert.ok(fs.existsSync(P.trackPath(newProj, t.file)), t.file);
  assert.strictEqual(np.tracks[0].file, '../x_Justine_filtre.wav', 'chemin Windows rendu portable');
  assert.strictEqual(np.tracks[1].file, 'importés/musique.mp3');
  const hist = JSON.parse(fs.readFileSync(path.join(r.dir, 'Post-production', 'projet.historique.json'), 'utf8'));
  assert.strictEqual(JSON.parse(hist.stack[0].state).tracks[1].file, 'importés/musique.mp3', 'historique réécrit aussi');
  // Deuxième export : nouveau dossier, rien d'écrasé ; avec les exports cette fois.
  const r2 = await exportFull(projectFile, dest, { includeExports: true });
  assert.ok(r2.dir.endsWith('(projet complet) (2)') && fs.existsSync(path.join(r2.dir, 'Post-production', 'Exports', 'episode.mp3')));
});
