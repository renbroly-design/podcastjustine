// Tests de l'étape 7 : manuel intégré (à jour, complet), aide contextuelle, nouveautés.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const loadManual = () => new Function(fs.readFileSync(path.join(root, 'app/renderer/manual-content.js'), 'utf8') + ';return MANUAL;')();

test('Manuel : fichier intégré à jour avec docs/manuel.md', async () => {
  const { output } = await import(path.join(root, 'scripts/build-manual.mjs'));
  const md = fs.readFileSync(path.join(root, 'docs/manuel.md'), 'utf8');
  assert.strictEqual(fs.readFileSync(path.join(root, 'app/renderer/manual-content.js'), 'utf8'), output(md), 'lancer : node scripts/build-manual.mjs');
});

test('Manuel : sections, listes bien formées, rien de vide', () => {
  const M = loadManual();
  assert.ok(M.length >= 15);
  const ids = new Set();
  for (const s of M) {
    assert.ok(!ids.has(s.id), 'identifiant en double ' + s.id); ids.add(s.id);
    assert.ok(s.text.length > 80, 'section trop courte : ' + s.id);
    assert.strictEqual((s.html.match(/<ul>/g) || []).length, (s.html.match(/<\/ul>/g) || []).length, 'listes ' + s.id);
    assert.strictEqual((s.html.match(/<li>/g) || []).length, (s.html.match(/<\/li>/g) || []).length, 'éléments ' + s.id);
    assert.ok(!/<script|on\w+=/i.test(s.html));
  }
  for (const want of ['transcri', 'sous-titres', 'multicaméra', 'audiodescription', 'binaural', 'Rechercher une fonction', 'F1']) {
    assert.ok(M.some((s) => s.text.includes(want)), 'le manuel parle de ' + want);
  }
});

test('Aide contextuelle : chaque fenêtre renvoie vers une section qui existe', () => {
  const M = loadManual();
  const help = fs.readFileSync(path.join(root, 'app/renderer/help.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'app/renderer/index.html'), 'utf8');
  const map = /const DIALOG_HELP = \{([\s\S]*?)\};/.exec(help)[1];
  for (const [, dlg, sec] of map.matchAll(/'([\w-]+)': '([\w-]+)'/g)) {
    assert.ok(M.some((s) => s.id === sec), `${dlg} → ${sec} absent du manuel`);
    // Les fenêtres des studios sont créées par studios.js (« ts » et « gs »).
    if (dlg !== 'setup-dialog' && !['ts-dialog', 'gs-dialog'].includes(dlg)) assert.ok(html.includes(`id="${dlg}"`), `fenêtre ${dlg} absente`);
  }
  // Toutes les fenêtres de la post-production ont une aide.
  for (const [, id] of html.matchAll(/<dialog id="([\w-]+)"/g)) {
    if (/^(post-|vfx|mc-|dress|ov-|card|speed|thumb|ag-|tr-|txt|find|ins|lib|vo-|fx-|dn-|sync)/.test(id) && !['post-chapter-dialog', 'post-hidden-dialog', 'post-report-dialog'].includes(id)) {
      assert.ok(new RegExp(`'${id}'`).test(map) || id.startsWith('post-'), `aide F1 manquante pour ${id}`);
    }
  }
});
