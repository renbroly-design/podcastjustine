// Tests de l'export (FFmpeg intégré) : formats, volume, placement des voix, binaural,
// informations du fichier, chapitres, couverture, liste YouTube, annulation.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ExportQueue, youtubeChapters, ffmpegPath } = require('../../app/lib/post/export');
const { WavWriter } = require('../../app/lib/wav');
const { parseWav } = require('../../app/lib/post/audio-file');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'export-'));

// Deux « voix » (sinusoïdes) qui parlent chacune à leur tour, 30 s.
function fixture(dir) {
  const files = {};
  for (const [name, f0, from, to] of [['Justine', 220, 0, 15], ['Théo', 330, 15, 30]]) {
    const x = new Float32Array(48000 * 30);
    for (let i = 0; i < x.length; i++) { const t = i / 48000; if (t >= from && t < to) x[i] = 0.05 * Math.sin(2 * Math.PI * f0 * t); }
    files[name] = path.join(dir, `${name}.wav`);
    const w = new WavWriter(files[name], 48000);
    w.write(0, x);
    w.close();
  }
  return files;
}

function probe(file) {
  const r = spawnSync(ffmpegPath(), ['-hide_banner', '-i', file, '-f', 'ffmetadata', '-'], { encoding: 'utf8' });
  return { info: r.stderr, meta: r.stdout };
}

function runJob(queue, job) {
  return new Promise((resolve) => {
    const id = queue.add(job);
    const check = setInterval(() => {
      const j = queue.jobs.find((x) => x.id === id);
      if (['done', 'error', 'canceled'].includes(j.state)) { clearInterval(check); resolve(j); }
    }, 50);
  });
}

function baseJob(dir, files, settings, extra = {}) {
  return {
    label: 'test', baseName: 'Episode', dir: path.join(dir, 'Exports'),
    tracks: [
      { id: 'a', name: 'Justine', file: files.Justine, gainDb: 0, silences: [] },
      { id: 'b', name: 'Théo', file: files['Théo'], gainDb: 0, silences: [] },
    ],
    cuts: [{ s: 5, e: 10 }], t0: 0, t1: 25,
    settings: { format: 'mp3', quality: '320', rate: '48000', channels: 'mono', loudness: '-16', fadeIn: 0, fadeOut: 0, ...settings },
    placements: { a: -40, b: 40 },
    meta: { title: 'Épisode 1', artist: 'À contre clichés', album: 'À contre clichés', episode: '1', year: '2026', description: 'Test' },
    chapters: [{ t: 0, title: 'Introduction' }, { t: 12, title: 'Théo' }],
    outputs: [{ kind: 'mix', label: 'podcast', trackIds: ['a', 'b'], fileBase: 'Episode - podcast' }],
    youtubeList: true,
    ...extra,
  };
}

test('Liste YouTube : 00:00 ajouté, règles vérifiées', () => {
  const yt = youtubeChapters([{ t: 5, title: 'Intro' }, { t: 65, title: 'Suite' }], 3700);
  assert.strictEqual(yt.text, '00:00 Début\n00:05 Intro\n01:05 Suite');
  assert.ok(yt.warnings.some((w) => /00:00/.test(w)));
  assert.ok(yt.warnings.some((w) => /10 secondes/.test(w)));
  assert.strictEqual(youtubeChapters([{ t: 0, title: 'A' }, { t: 3600, title: 'B' }, { t: 3700, title: 'C' }], 4000).text, '0:00:00 A\n1:00:00 B\n1:01:40 C'.replace('0:00:00', '00:00'));
});

test('Export MP3 mono fusionné : volume -16 LUFS, durée avec la coupe, informations, chapitres, liste YouTube', async () => {
  const dir = tmp();
  const files = fixture(dir);
  const q = new ExportQueue({ resolvePath: (f) => f, onStatus: () => {}, log: () => {} });
  const j = await runJob(q, baseJob(dir, files, {}));
  assert.strictEqual(j.state, 'done', j.message);
  const r = j.results[0];
  assert.ok(r.ok, `durée ${r.duration} / ${r.expected}`);
  assert.ok(Math.abs(r.expected - 25) < 1e-6, 'montage de 25 s (30 s moins la coupe de 5 s)');
  assert.ok(Math.abs(r.lufs + 16) < 1, `sonie ${r.lufs}`);
  assert.ok(r.peakDb <= -0.99, `crête ${r.peakDb}`);
  const p = probe(r.file);
  assert.match(p.meta, /title=Épisode 1/);
  assert.match(p.meta, /artist=À contre clichés/);
  assert.match(p.meta, /\[CHAPTER\][\s\S]*title=Introduction[\s\S]*title=Théo/);
  assert.match(p.info, /mp3.*48000 Hz, mono.*320 kb\/s/);
  assert.ok(j.youtube && fs.existsSync(j.youtube.file));
  assert.ok(j.youtube.warnings.some((w) => /au moins 3/.test(w)));
});

test('Pistes séparées, stéréo avec placement, binaural, WAV/FLAC/AAC/Opus, couverture', async () => {
  const dir = tmp();
  const files = fixture(dir);
  const cover = path.join(dir, 'cover.png');
  spawnSync(ffmpegPath(), ['-hide_banner', '-f', 'lavfi', '-i', 'color=red:s=64x64', '-frames:v', '1', cover]);
  const q = new ExportQueue({ resolvePath: (f) => f, onStatus: () => {}, log: () => {} });
  // Placement stéréo : Justine à gauche → canal gauche bien plus fort pendant qu'elle parle.
  let j = await runJob(q, baseJob(dir, files, { format: 'wav', quality: '24', channels: 'placement', loudness: 'none' }, { cuts: [], t0: 0, t1: 10 }));
  assert.strictEqual(j.state, 'done', j.message);
  const wav = fs.readFileSync(j.results[0].file);
  const fd = fs.openSync(j.results[0].file, 'r');
  const info = parseWav(fd, wav.length);
  fs.closeSync(fd);
  assert.strictEqual(info.channels, 2);
  let l = 0, rr = 0;
  for (let k = 48000; k < 96000; k++) { const i = info.dataOffset + k * 6; l += Math.abs(wav.readIntLE(i, 3)); rr += Math.abs(wav.readIntLE(i + 3, 3)); }
  assert.ok(l > rr * 1.6, `gauche ${l} / droite ${rr}`);
  // Binaural, AAC avec couverture.
  j = await runJob(q, baseJob(dir, files, { format: 'm4a', quality: '192', channels: 'binaural' }, { meta: { title: 'B', cover } }));
  assert.strictEqual(j.state, 'done', j.message);
  assert.match(probe(j.results[0].file).info, /aac.*stereo[\s\S]*Video: png.*attached pic/);
  // Pistes séparées en FLAC 24 bits, 44,1 kHz, avec fondus.
  j = await runJob(q, baseJob(dir, files, { format: 'flac', quality: '24', rate: '44100', fadeIn: 2, fadeOut: 2 }, {
    outputs: [{ kind: 'track', label: 'Justine', trackIds: ['a'], fileBase: 'Episode - Justine' }, { kind: 'track', label: 'Théo', trackIds: ['b'], fileBase: 'Episode - Théo' }],
  }));
  assert.strictEqual(j.state, 'done', j.message);
  assert.strictEqual(j.results.length, 2);
  assert.match(probe(j.results[1].file).info, /flac, 44100 Hz, mono, s32 \(24 bit\)/);
  // Opus.
  j = await runJob(q, baseJob(dir, files, { format: 'opus', quality: '96' }));
  assert.strictEqual(j.state, 'done', j.message);
  assert.match(probe(j.results[0].file).info, /opus, 48000 Hz, mono/);
  // Aucun fichier écrasé : le même export donne un nouveau nom.
  const again = await runJob(q, baseJob(dir, files, { format: 'opus', quality: '96' }));
  assert.notStrictEqual(again.results[0].file, j.results[0].file);
});

test('Annulation : le fichier partiel est supprimé', async () => {
  const dir = tmp();
  const files = fixture(dir);
  const q = new ExportQueue({ resolvePath: (f) => f, onStatus: () => {}, log: () => {} });
  const job = baseJob(dir, files, { format: 'wav', quality: '24', loudness: 'none' });
  const id = q.add(job);
  q.cancel(id);
  const j = await new Promise((ok) => { const t = setInterval(() => { const x = q.jobs[0]; if (['done', 'error', 'canceled'].includes(x.state)) { clearInterval(t); ok(x); } }, 30); });
  assert.strictEqual(j.state, 'canceled');
  const left = fs.existsSync(job.dir) ? fs.readdirSync(job.dir).filter((f) => f.endsWith('.wav')) : [];
  assert.deepStrictEqual(left, []);
});
