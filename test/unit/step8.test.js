// Tests de l'étape 8 : liste des modifications, ajout d'une séance « à la suite », icônes.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const Changes = require(path.join(root, 'shared/changes.js'));
const Append = require(path.join(root, 'app/lib/post/append.js'));
const media = require(path.join(root, 'app/lib/post/media.js'));
const { ffmpegPath } = require(path.join(root, 'app/lib/post/ffmpeg.js'));

test('Modifications : liste dans l’ordre du montage, navigation', () => {
  const p = { cuts: [{ s: 10, e: 12 }], gaps: [{ id: 'g1', s: 20, e: 25, clipId: 'x' }], markers: [], tracks: [
    { id: 'a', name: 'Justine', silences: [{ s: 40, e: 41, kind: 'tone' }] },
    { id: 'x', name: 'Jingle', anchor: 20, silences: [] },
    { id: 'o', name: 'Musique', anchor: 50, silences: [] },
  ] };
  const l = Changes.list(p, () => 5);
  assert.deepStrictEqual(l.map((x) => x.kind), ['cut', 'insert', 'silence', 'overlay']);
  assert.strictEqual(l[1].t0, 18);
  assert.match(l[2].label, /Ambiance sur Justine/);
  assert.strictEqual(Changes.next(l, 0, 1), 10);
  assert.strictEqual(Changes.next(l, 10, 1), 18);
  assert.strictEqual(Changes.next(l, 18, -1), 10);
  assert.strictEqual(Changes.next(l, 100, 1), undefined);
});

test('Modifications : retirer une insertion remet la suite en place, et elle seule', () => {
  const p = { cuts: [{ s: 2, e: 3 }, { s: 21, e: 22 }, { s: 30, e: 31 }], gaps: [{ id: 'g1', s: 20, e: 25, clipId: 'x' }], markers: [{ src: 28 }, { src: 5 }],
    tracks: [{ id: 'a', name: 'A', silences: [{ s: 26, e: 27 }] }, { id: 'x', name: 'Gén', anchor: 20, silences: [] }, { id: 'm', name: 'M', anchor: 27, silences: [] }] };
  assert.ok(Changes.revert(p, 'gap:g1'));
  assert.deepStrictEqual(p.cuts, [{ s: 2, e: 3 }, { s: 25, e: 26 }]);
  assert.deepStrictEqual(p.markers.map((m) => m.src), [23, 5]);
  assert.deepStrictEqual(p.tracks.map((t) => t.id), ['a', 'm']);
  assert.strictEqual(p.tracks[1].anchor, 22);
  assert.deepStrictEqual(p.tracks[0].silences, [{ s: 21, e: 22 }]);
  assert.ok(Changes.revert(p, 'cut:2.0000:3.0000'));
  assert.deepStrictEqual(p.cuts, [{ s: 25, e: 26 }]);
  assert.ok(Changes.revert(p, 'sil:a:21.0000'));
  assert.deepStrictEqual(p.tracks[0].silences, []);
  assert.strictEqual(Changes.revert(p, 'cut:99.0000:100.0000'), null);
});

test('Suite : rattachement des fichiers par prénom (brut, filtré, vidéo)', () => {
  const tracks = [
    { id: 'v1', kind: 'video', name: "Plan de l'orateur" },
    { id: 'v2', kind: 'video', name: 'Vidéo de Théo' },
    { id: 'j', kind: 'audio', name: 'Justine', variants: { filtre: 'a', brut: 'b' } },
    { id: 't', kind: 'audio', name: 'Théo' },
    { id: 'c', kind: 'audio', name: 'Générique', anchor: 0 },
  ];
  const d = '/s/2026-12-03_10h20_AContreCliches';
  const plan = Append.plan(tracks, [
    `${d}/2026-12-03_AContreCliches_Justine_filtre.wav`, `${d}/2026-12-03_AContreCliches_Justine_brut.wav`,
    `${d}/2026-12-03_AContreCliches_Theo_filtre.wav`, `${d}/2026-12-03_AContreCliches_orateur.mkv`,
    `${d}/2026-12-03_AContreCliches_Théo_video.webm`, `${d}/2026-12-03_AContreCliches_Inès_filtre.wav`, '/x/justine suite.mp3',
  ]);
  const by = Object.fromEntries(plan.map((e) => [e.name, e.target]));
  assert.strictEqual(by.Justine, 'j');
  assert.strictEqual(by.Theo, 't'); // sans accent dans le nom du fichier
  assert.strictEqual(by["Plan de l'orateur"], 'v1');
  assert.strictEqual(by['Vidéo de Théo'], 'v2');
  assert.strictEqual(by['Inès'], 'new');
  assert.strictEqual(by['justine suite'], 'j');
  const j = plan.find((e) => e.name === 'Justine');
  assert.ok(j.files.brut && j.files.filtre);
});

test('Suite : fichiers « suite » fabriqués par FFmpeg, tout reste synchronisé', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-suite-'));
  const sess = path.join(tmp, 'seance');
  const s2 = path.join(tmp, 'seance2');
  fs.mkdirSync(path.join(sess, 'Post-production'), { recursive: true });
  fs.mkdirSync(s2);
  const tone = (out, f, d) => assert.strictEqual(spawnSync(ffmpegPath(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', `sine=f=${f}:d=${d}:sample_rate=48000`, '-ac', '1', '-c:a', 'pcm_s24le', out]).status, 0);
  tone(path.join(sess, 'x_y_Justine_filtre.wav'), 300, 3);
  tone(path.join(sess, 'x_y_Justine_brut.wav'), 300, 3);
  tone(path.join(sess, 'x_y_Théo_filtre.wav'), 500, 2.5);
  tone(path.join(s2, 'x_y_Justine_filtre.wav'), 700, 1.5);
  assert.strictEqual(spawnSync(ffmpegPath(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=3', '-f', 'lavfi', '-i', 'sine=f=200:d=3:sample_rate=48000', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(sess, 'x_y_orateur.mkv')]).status, 0);
  const projectFile = path.join(sess, 'Post-production', 'projet.json');
  const project = { tracks: [
    { id: 'v', kind: 'video', name: "Plan de l'orateur", video: '../x_y_orateur.mkv', file: '.cache/son.wav' },
    { id: 'j', kind: 'audio', name: 'Justine', file: '../x_y_Justine_filtre.wav', variant: 'filtre', variants: { filtre: '../x_y_Justine_filtre.wav', brut: '../x_y_Justine_brut.wav' } },
    { id: 't', kind: 'audio', name: 'Théo', file: '../x_y_Théo_filtre.wav' },
  ], cuts: [], gaps: [] };
  const entries = Append.plan(project.tracks, [path.join(s2, 'x_y_Justine_filtre.wav')]);
  assert.strictEqual(entries[0].target, 'j');
  // Au milieu (1 s) : Justine reçoit la suite, Théo un silence, la vidéo une image noire.
  const r = await Append.apply({ projectFile, project, entries, X: 1 });
  assert.ok(Math.abs(r.L - 1.5) < 0.05);
  const abs = (rel) => path.resolve(path.dirname(projectFile), rel);
  const u = Object.fromEntries(r.updates.map((x) => [x.id, x]));
  assert.ok(Math.abs(media.probe(abs(u.j.variants.filtre)).duration - 4.5) < 0.05);
  assert.ok(Math.abs(media.probe(abs(u.j.variants.brut)).duration - 4.5) < 0.05);
  assert.strictEqual(u.j.file, u.j.variants.filtre);
  assert.ok(Math.abs(media.probe(abs(u.t.file)).duration - 4) < 0.05);
  const vi = media.probe(abs(u.v.video));
  assert.ok(Math.abs(vi.duration - 4.5) < 0.1 && vi.video.w === 320);
  // À la fin : seules les timelines rattachées changent.
  const r2 = await Append.apply({ projectFile, project, entries, X: 3 });
  assert.deepStrictEqual(r2.updates.map((x) => x.id), ['j']);
  assert.ok(Math.abs(media.probe(abs(r2.updates[0].file)).duration - 4.5) < 0.05);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('Icônes : toutes celles utilisées existent, boutons nommés', () => {
  const src = fs.readFileSync(path.join(root, 'app/renderer/icons.js'), 'utf8');
  const ICONS = new Function(src + ';return ICONS;')();
  const html = fs.readFileSync(path.join(root, 'app/renderer/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'app/renderer/post.js'), 'utf8');
  const used = new Set([...html.matchAll(/data-icon="([a-z0-9-]+)"/g), ...js.matchAll(/ibtn\('([a-z0-9-]+)'/g), ...js.matchAll(/'(audio-lines|audio-waveform|play|pause)'/g)].map((m) => m[1]));
  for (const n of used) assert.ok(ICONS[n], `icône manquante : ${n}`);
  for (const m of html.matchAll(/<button[^>]*class="ib[^"]*"[^>]*>/g)) assert.match(m[0], /aria-label="[^"]+"/, m[0]);
  assert.ok(fs.existsSync(path.join(root, 'app/renderer/LICENSE-lucide.txt')));
});

test('Raccourcis : noms des touches selon le système (manuel et listes)', async () => {
  const Keys = require(path.join(root, 'shared/keys.js'));
  assert.strictEqual(Keys.adapt('Cmd/Ctrl + Alt + E', true), 'Cmd + Option + E');
  assert.strictEqual(Keys.adapt('Cmd/Ctrl + Alt + E', false), 'Ctrl + Alt + E');
  assert.strictEqual(Keys.adapt('Revenir au début (Début)', true), 'Revenir au début (Fn + flèche gauche)');
  assert.strictEqual(Keys.adapt('Touche Menu ou Maj + F10', true), 'Ctrl-clic ou VO + Maj + M (VoiceOver)');
  assert.strictEqual(Keys.accel('CmdOrCtrl+Shift+Alt+K', true), 'Cmd + Maj + Option + K');
  assert.strictEqual(Keys.accel('CmdOrCtrl+Shift+Alt+K', false), 'Ctrl + Maj + Alt + K');
  const md = fs.readFileSync(path.join(root, 'docs/manuel.md'), 'utf8');
  const { text } = await import(path.join(root, 'scripts/build-manual.mjs'));
  const win = text(md, false), mac = text(md, true);
  assert.ok(!/\bCmd\b|\bOption \+|Fn \+/.test(win), 'aucune touche Mac dans le manuel Windows');
  assert.ok(!/\bAlt\b|Ctrl \+ Y|\bCtrl \+/.test(mac), 'aucune touche Windows dans le manuel Mac');
  assert.match(mac, /Cmd \+ Maj \+ Z : Rétablir/);
  assert.match(win, /Ctrl \+ Y : Rétablir/);
  assert.match(mac, /Fn \+ flèche gauche/);
});
