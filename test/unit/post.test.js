// Tests du moteur de post-production (temps du montage, lecture WAV, analyse, rendu, projets).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Timeline: T } = require('../../shared/timeline');
const { AudioFile } = require('../../app/lib/post/audio-file');
const { Engine } = require('../../app/lib/post/engine');
const { analyze, loadAnalysis } = require('../../app/lib/post/analyze');
const P = require('../../app/lib/post/project');
const { WavWriter } = require('../../app/lib/wav');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'post-'));

// WAV quelconque (16/24/32 bits, flottant, plusieurs canaux).
function writeWav(file, { rate = 48000, channels = 1, bits = 16, float = false }, fn, seconds) {
  const frames = Math.round(rate * seconds);
  const bytes = bits / 8;
  const data = Buffer.alloc(frames * channels * bytes);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const v = Math.max(-1, Math.min(1, fn(i / rate, c)));
      const p = (i * channels + c) * bytes;
      if (float) data.writeFloatLE(v, p);
      else if (bits === 16) data.writeInt16LE(Math.round(v * 32767), p);
      else if (bits === 24) data.writeIntLE(Math.round(v * 8388607), p, 3);
      else data.writeInt32LE(Math.round(v * 2147483647), p);
    }
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(float ? 3 : 1, 20); h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * channels * bytes, 28); h.writeUInt16LE(channels * bytes, 32);
  h.writeUInt16LE(bits, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
  return file;
}

test('Montage : coupes communes, correspondance des temps, silences', () => {
  let cuts = T.addCut([], 10, 20);
  assert.deepStrictEqual(cuts, [{ s: 10, e: 20 }]);
  assert.strictEqual(T.duration(60, cuts), 50);
  assert.strictEqual(T.toSource(10, cuts), 20); // la jonction renvoie à ce qui suit la coupe
  assert.strictEqual(T.toSource(15, cuts), 25);
  assert.deepStrictEqual(T.toTimeline(25, cuts), { t: 15, inCut: false });
  assert.deepStrictEqual(T.toTimeline(15, cuts), { t: 10, inCut: true });
  // Deuxième coupe à cheval sur la première (en temps du montage 5 → 15 = origine 5 → 10 puis 20 → 25).
  cuts = T.addCut(cuts, 5, 15);
  assert.deepStrictEqual(cuts, [{ s: 5, e: 25 }]);
  assert.deepStrictEqual(T.joins(cuts), [5]);
  // Silence posé en temps du montage, enregistré en temps d'origine (aucun décalage).
  let sil = T.addRanges([], 4, 7, cuts, { kind: 'pure' });
  assert.deepStrictEqual(sil, [{ s: 4, e: 5, kind: 'pure' }, { s: 25, e: 27, kind: 'pure' }]);
  sil = T.addRanges(sil, 6, 8, cuts, { kind: 'tone' }); // le plus récent remplace le chevauchement
  assert.deepStrictEqual(sil, [{ s: 4, e: 5, kind: 'pure' }, { s: 25, e: 26, kind: 'pure' }, { s: 26, e: 28, kind: 'tone' }]);
  sil = T.removeRanges(sil, 6.5, 7.5, cuts);
  assert.deepStrictEqual(sil.map((r) => [r.s, r.e]), [[4, 5], [25, 26], [26, 26.5], [27.5, 28]]);
  assert.strictEqual(T.say(3723.45), '1 h 02 min 03,5 s');
  assert.strictEqual(T.say(65.04), '1 min 05,0 s');
  assert.strictEqual(T.say(3.25, 2), '3,25 s');
});

test('Lecture WAV : 16 bits stéréo, 24 bits mono, flottant 32 bits, taille inscrite fausse', () => {
  const dir = tmp();
  const a = new AudioFile(writeWav(path.join(dir, 'a.wav'), { channels: 2, bits: 16 }, (t, c) => (c ? 0.5 : -0.5) + 0.25, 1));
  assert.strictEqual(a.frames, 48000);
  assert.ok(Math.abs(a.read(100, 1)[0] - 0.25) < 1e-3); // mono = moyenne des canaux
  a.close();
  const b = new AudioFile(writeWav(path.join(dir, 'b.wav'), { bits: 24, rate: 44100 }, () => 0.5, 0.5));
  assert.strictEqual(b.rate, 44100);
  assert.ok(Math.abs(b.read(0, 3)[2] - 0.5) < 1e-5);
  const out = b.read(b.frames - 2, 4); // au-delà de la fin : silence
  assert.ok(out[1] > 0.49 && out[2] === 0 && out[3] === 0);
  b.close();
  const f = path.join(dir, 'c.wav');
  writeWav(f, { bits: 32, float: true }, () => -0.75, 0.2);
  const buf = fs.readFileSync(f);
  buf.writeUInt32LE(0, 40); // taille de données nulle (enregistrement interrompu)
  fs.writeFileSync(f, buf);
  const c = new AudioFile(f);
  assert.strictEqual(c.frames, 9600);
  assert.ok(Math.abs(c.read(10, 1)[0] + 0.75) < 1e-6);
  c.close();
});

test('Analyse : forme d\'onde, spectrogramme, ambiance de la pièce, cache', () => {
  const dir = tmp();
  // 1 s de bruit faible, puis une sinusoïde 1 kHz forte.
  let seed = 1;
  const noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 0.004; };
  const f = writeWav(path.join(dir, 'v.wav'), { bits: 24 }, (t) => (t < 1 ? noise() : 0.8 * Math.sin(2 * Math.PI * 1000 * t)), 3);
  const meta = analyze(f, path.join(dir, '.cache'));
  assert.strictEqual(meta.cached, false);
  assert.strictEqual(meta.nPeaks, 600);
  const { peaks, spec } = loadAnalysis(meta.base);
  const pk = new Int16Array(peaks);
  assert.ok(pk[2 * 400 + 1] > 0.79 * 32767, 'crête de la sinusoïde');
  assert.ok(pk[2 * 50 + 1] < 0.01 * 32767, 'bruit faible');
  const sp = new Uint8Array(spec);
  // La bande qui contient 1 kHz est bien plus forte que la bande à 8 kHz.
  const bandOf = (hz) => Math.floor((Math.log(hz / 50) / Math.log(16000 / 50)) * meta.bands);
  const frame = 100; // 2 s
  assert.ok(sp[frame * meta.bands + bandOf(1000)] > sp[frame * meta.bands + bandOf(8000)] + 60);
  assert.ok(meta.roomTone && meta.roomTone.s + meta.roomTone.len <= 1.01, 'ambiance prise dans le passage calme');
  assert.strictEqual(analyze(f, path.join(dir, '.cache')).cached, true);
});

test('Rendu : coupes avec fondus, silences purs et ambiance, niveau, rééchantillonnage', () => {
  const dir = tmp();
  const ramp = writeWav(path.join(dir, 'r.wav'), { bits: 24 }, (t) => t / 10, 10); // valeur = temps / 10
  const eng = new Engine();
  const track = { path: ramp, gainDb: 0, silences: [] };
  // Coupe de 2 s à 4 s : à 3 s du montage, on entend l'instant 5 s d'origine.
  let x = eng.render({ tracks: [track], cuts: [{ s: 2, e: 4 }], t0: 3, frames: 1 });
  assert.ok(Math.abs(x[0] - 0.5) < 1e-4);
  // Fondu autour de la jonction (2 s du montage) : quasi nul pile à la jonction.
  x = eng.render({ tracks: [track], cuts: [{ s: 2, e: 4 }], t0: 1.99, frames: 960 });
  assert.ok(Math.abs(x[480]) < 0.01 && Math.abs(x[0] - 0.199) < 1e-3);
  // Silence pur de 6 à 7 s : nul au milieu, intact une demi-seconde avant.
  const sil = { ...track, silences: [{ s: 6, e: 7, kind: 'pure' }] };
  x = eng.render({ tracks: [sil], cuts: [], t0: 5.5, frames: 48000 });
  assert.ok(Math.abs(x[0] - 0.55) < 1e-3);
  assert.strictEqual(x[24000 + 4800], 0);
  // Niveau +6 dB.
  x = eng.render({ tracks: [{ ...track, gainDb: 6.0206 }], cuts: [], t0: 2, frames: 1 });
  assert.ok(Math.abs(x[0] - 0.4) < 1e-3);
  // Ambiance de la pièce : le silence est rempli avec le passage choisi.
  const tone = writeWav(path.join(dir, 't.wav'), { bits: 24 }, (t) => (t < 1 ? 0.01 : 0.5), 4);
  x = eng.render({ tracks: [{ path: tone, silences: [{ s: 2, e: 3, kind: 'tone' }], roomTone: { s: 0.2, len: 0.5 } }], cuts: [], t0: 2.5, frames: 10 });
  assert.ok(Math.abs(x[5] - 0.01) < 1e-3, 'ambiance ' + x[5]);
  // Fichier à 44,1 kHz lu à 48 kHz.
  const r44 = writeWav(path.join(dir, 'r44.wav'), { rate: 44100, bits: 24 }, (t) => t / 10, 2);
  x = eng.render({ tracks: [{ path: r44 }], cuts: [], t0: 1, frames: 2 });
  assert.ok(Math.abs(x[0] - 0.1) < 1e-3);
  // Deux pistes mixées.
  x = eng.render({ tracks: [track, track], cuts: [], t0: 5, frames: 1 });
  assert.ok(Math.abs(x[0] - 1.0) < 1e-3);
  eng.closeAll();
});

test('Projets : séance, fichiers, sauvegarde sûre, versions, historique', () => {
  const base = tmp();
  const session = path.join(base, '2026-12-02_10h00_AContreCliches');
  fs.mkdirSync(session);
  for (const n of ['Justine', 'Théo']) {
    for (const v of ['brut', 'filtre']) {
      const w = new WavWriter(path.join(session, `2026-12-02_AContreCliches_${n}_${v}.wav`), 48000);
      w.write(0, new Float32Array(4800).fill(0.1));
      w.close();
    }
  }
  fs.writeFileSync(path.join(session, '2026-12-02_AContreCliches_Théo_video.mkv'), 'x');
  const { file, project, created } = P.forSession(session);
  assert.ok(created);
  const audio = project.tracks.filter((t) => t.kind !== 'video');
  assert.deepStrictEqual(audio.map((t) => [t.name, t.variant]), [['Justine', 'filtre'], ['Théo', 'filtre']]);
  assert.deepStrictEqual(project.tracks.filter((t) => t.kind === 'video').map((t) => t.name), ['Vidéo de Théo']);
  assert.ok(fs.existsSync(P.trackPath(file, audio[1].file)));
  assert.ok(!path.isAbsolute(audio[0].file), 'chemins relatifs, dossier déplaçable');
  // Ouvrir de nouveau retrouve le projet existant.
  project.cuts = [{ s: 0.1, e: 0.2 }];
  P.save(file, project);
  const again = P.forSession(session);
  assert.strictEqual(again.created, false);
  assert.deepStrictEqual(again.project.cuts, [{ s: 0.1, e: 0.2 }]);
  // Version brute au choix.
  const raw = P.forSession(fs.mkdtempSync(path.join(base, 'x')) && session, { variant: 'brut' });
  assert.strictEqual(raw.created, false);
  // Nouvelle version et historique.
  const v2 = P.versionFile(file);
  assert.ok(v2.endsWith('projet - version 2.json'));
  P.save(v2, project);
  assert.ok(P.versionFile(v2).endsWith('projet - version 3.json'));
  P.saveHistory(file, { stack: [{ label: 'Coupe' }], index: 0 });
  assert.strictEqual(P.loadHistory(file).stack[0].label, 'Coupe');
  assert.strictEqual(P.listSessions(base)[0].name, path.basename(session));
  // Fichiers isolés : le projet est créé à côté, sans toucher l'original.
  const song = writeWav(path.join(base, 'teaser.wav'), {}, () => 0, 0.1);
  const before = fs.readFileSync(song);
  const fp = P.forFiles([song]);
  assert.ok(fp.file.includes('teaser - Post-production'));
  assert.ok(fs.readFileSync(song).equals(before));
});

test('Vidéos de séance : noms lisibles et ajout aux projets existants', () => {
  assert.strictEqual(P.videoName('2026-12-02_AContreCliches_Théo_video.mkv'), 'Vidéo de Théo');
  assert.strictEqual(P.videoName('2026-12-02_AContreCliches_Théo_video-2.mkv'), 'Vidéo de Théo (2)');
  assert.strictEqual(P.videoName('2026-12-02_AContreCliches_mosaique.mkv'), 'Mosaïque');
  assert.strictEqual(P.videoName('2026-12-02_AContreCliches_orateur.mkv'), "Plan de l'orateur");
  const base = tmp();
  const session = path.join(base, '2026-12-02_10h00_AContreCliches');
  fs.mkdirSync(session);
  const w = new WavWriter(path.join(session, '2026-12-02_AContreCliches_Justine_filtre.wav'), 48000);
  w.write(0, new Float32Array(480)); w.close();
  const { file, project } = P.forSession(session);
  assert.strictEqual(project.tracks.length, 1);
  for (const f of ['2026-12-02_AContreCliches_mosaique.mkv', '2026-12-02_AContreCliches_Justine_video.mkv', '2026-12-02_AContreCliches_orateur.mkv']) fs.writeFileSync(path.join(session, f), 'x');
  assert.strictEqual(P.syncSessionVideos(file, project), 3);
  assert.deepStrictEqual(project.tracks.map((t) => t.name), ["Plan de l'orateur", 'Mosaïque', 'Vidéo de Justine', 'Justine']);
  assert.ok(project.tracks.slice(0, 3).every((t) => t.kind === 'video' && t.mixAudio === false && /son-des-videos/.test(t.file)));
  assert.strictEqual(P.syncSessionVideos(file, project), 0, 'déjà ajoutées');
});
