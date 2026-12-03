// Tests de l'étape 4 : insertions (décalage de toutes les pistes), pistes ancrées et recalées,
// fondus enchaînés, intensité du filtre par zone, traitements, musique qui baisse, écoute
// « avant », synchronisation automatique, export vidéo avec passage inséré.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Timeline: T } = require('../../shared/timeline');
const { AutoSync } = require('../../shared/sync');
const { Engine } = require('../../app/lib/post/engine');
const { FxChain } = require('../../app/lib/post/fx');
const { WavWriter } = require('../../app/lib/wav');
const media = require('../../app/lib/post/media');
const { ExportQueue, ffmpegPath } = require('../../app/lib/post/export');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'step4-'));
function wav(file, seconds, fn) {
  const x = new Float32Array(Math.round(48000 * seconds));
  for (let i = 0; i < x.length; i++) x[i] = fn(i / 48000);
  const w = new WavWriter(file, 48000); w.write(0, x); w.close();
  return file;
}
const rms = (x, a = 0, b = x.length) => { a = Math.round(a); b = Math.round(b); let e = 0; for (let i = a; i < b; i++) e += x[i] * x[i]; return Math.sqrt(e / (b - a)); };

test('Insertion qui décale : la suite de toutes les pistes recule, le fichier inséré joue dans le passage', () => {
  const dir = tmp();
  const base = wav(path.join(dir, 'base.wav'), 10, (t) => t / 100); // valeur = temps / 100
  const clip = wav(path.join(dir, 'clip.wav'), 3, () => 0.5);
  const project = { cuts: [], gaps: [], markers: [{ src: 6 }], tracks: [{ id: 'b', path: base, silences: [{ s: 7, e: 8, kind: 'pure' }] }] };
  T.shiftProject(project, 4, 3);
  project.gaps.push({ s: 4, e: 7 });
  project.tracks.push({ id: 'c', path: clip, anchor: 4, silences: [] });
  assert.deepStrictEqual(project.markers, [{ src: 9 }]);
  assert.deepStrictEqual(project.tracks[0].silences, [{ s: 10, e: 11, kind: 'pure' }]);
  const e = new Engine();
  const at = (t) => e.render({ tracks: project.tracks, cuts: project.cuts, gaps: project.gaps, t0: t, frames: 1 })[0];
  assert.ok(Math.abs(at(2) - 0.02) < 1e-4, 'avant : inchangé');
  assert.ok(Math.abs(at(5) - 0.5) < 1e-4, 'pendant : le fichier inséré seul');
  assert.ok(Math.abs(at(8) - 0.05) < 1e-4, 'après : la suite décalée de 3 s');
  assert.ok(Math.abs(at(10.5)) < 1e-6, 'le silence a suivi le décalage');
  assert.strictEqual(T.trackEnd({}, project.gaps, 10), 13);
  e.closeAll();
});

test('Superposition, recalage, fondus enchaînés, musique qui baisse quand on parle', () => {
  const dir = tmp();
  const voice = wav(path.join(dir, 'voix.wav'), 6, (t) => (t >= 2 && t < 4 ? 0.3 * Math.sin(2 * Math.PI * 200 * t) : 0));
  const music = wav(path.join(dir, 'musique.wav'), 6, (t) => 0.2 * Math.sin(2 * Math.PI * 440 * t));
  const e = new Engine();
  const g = (tracks, gaps = []) => e.render({ tracks, cuts: [], gaps, t0: 0, frames: 48000 * 6, key: 'x' + Math.random() });
  // Musique superposée qui baisse pendant que la voix parle (−12 dB).
  const mixed = g([{ id: 'v', path: voice }, { id: 'm', path: music, anchor: 0, duck: { on: true, db: -12 } }]);
  const musicOnly = (a, b) => rms(mixed, a * 48000, b * 48000);
  assert.ok(musicOnly(0.5, 1.5) > 0.12, 'musique pleine avant la voix');
  const during = rms(mixed, 3 * 48000, 3.5 * 48000);
  const voiceAlone = rms(g([{ id: 'v', path: voice }]), 3 * 48000, 3.5 * 48000);
  assert.ok(during < voiceAlone * 1.15, `musique baissée pendant la voix (${during} / ${voiceAlone})`);
  // Recalage d'une piste de 1 s : la voix commence à 3 s.
  const shifted = g([{ id: 'v', path: voice, offset: 1 }]);
  assert.ok(rms(shifted, 2.2 * 48000, 2.8 * 48000) < 1e-4 && rms(shifted, 3.2 * 48000, 3.8 * 48000) > 0.1);
  // Fondus d'une piste ancrée et fondu avant/après un passage inséré.
  const faded = g([{ id: 'm', path: music, anchor: 1, fadeIn: 1, fadeOut: 1 }]);
  assert.ok(rms(faded, 1 * 48000, 1.1 * 48000) < rms(faded, 3 * 48000, 3.1 * 48000) / 5, 'fondu d\'entrée');
  const base = wav(path.join(dir, 'base.wav'), 6, () => 0.5);
  const gf = g([{ id: 'b', path: base }], [{ s: 3, e: 4, fadeOut: 1, fadeIn: 1 }]);
  assert.ok(gf[Math.round(2.9 * 48000)] < 0.05 && gf[Math.round(1.5 * 48000)] > 0.49, 'fondu avant le passage inséré');
  assert.strictEqual(gf[Math.round(3.5 * 48000)], 0, 'muette pendant le passage inséré');
  e.closeAll();
});

test('Intensité du filtre anti-bruit par zone, écoute « avant », traitements de voix', () => {
  const dir = tmp();
  const filtre = wav(path.join(dir, 'f.wav'), 4, () => 0.1);
  const brut = wav(path.join(dir, 'b.wav'), 4, () => 0.5);
  const tr = { id: 't', path: filtre, variant: 'filtre', variants: { filtre, brut }, denoise: [{ s: 1, e: 2, amount: 0.5 }], silences: [{ s: 3, e: 3.5 }] };
  const e = new Engine();
  const at = (t, bypass) => e.render({ tracks: [tr], cuts: [], t0: t, frames: 1, bypass })[0];
  assert.ok(Math.abs(at(0.5) - 0.1) < 1e-4, 'filtrée hors zone');
  assert.ok(Math.abs(at(1.5) - 0.3) < 1e-4, 'moitié filtrée dans la zone');
  assert.strictEqual(at(3.2), 0, 'silence');
  assert.ok(Math.abs(at(3.2, true) - 0.1) < 1e-4, 'écoute « avant » : sans le silence');
  // Ronflement 50 Hz supprimé, voix conservée.
  const hum = new Float32Array(48000 * 2);
  for (let i = 0; i < hum.length; i++) hum[i] = 0.3 * Math.sin(2 * Math.PI * 50 * i / 48000) + 0.1 * Math.sin(2 * Math.PI * 1000 * i / 48000);
  const c = new FxChain({ hum: '50' }, 48000);
  c.process(hum);
  assert.ok(rms(hum, 48000, 96000) < 0.08 && rms(hum, 48000, 96000) > 0.06, 'ronflement retiré, 1 kHz gardé ' + rms(hum, 48000, 96000));
  // Compresseur « voix radio » : les passages forts sont rapprochés des faibles.
  const v = new Float32Array(48000 * 2);
  for (let i = 0; i < v.length; i++) v[i] = (i < 48000 ? 0.5 : 0.05) * Math.sin(2 * Math.PI * 300 * i / 48000);
  new FxChain({ preset: 'radio' }, 48000).process(v);
  const ratio = rms(v, 24000, 48000) / rms(v, 72000, 96000);
  assert.ok(ratio < 7, `écart fort/faible réduit (${ratio.toFixed(1)} au lieu de 10)`);
  // Clic isolé supprimé.
  const k = new Float32Array(4800);
  for (let i = 0; i < k.length; i++) k[i] = 0.05 * Math.sin(2 * Math.PI * 200 * i / 48000);
  k[2400] = 0.9;
  new FxChain({ declick: true }, 48000).process(k);
  assert.ok(Math.abs(k[2400]) < 0.2, 'clic retiré');
  e.closeAll();
});

test('Synchronisation automatique : retrouve le décalage d\'un second enregistrement', () => {
  const rate = 200;
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  // Enveloppe de parole : bouffées irrégulières.
  const ref = new Float32Array(rate * 120);
  let on = false;
  for (let i = 0; i < ref.length; i++) { if (rnd() < 0.02) on = !on; ref[i] = on ? 0.2 + 0.3 * rnd() : 0.005 * rnd(); }
  const lag = 37.35;
  const sig = new Float32Array(rate * 40);
  for (let i = 0; i < sig.length; i++) sig[i] = ref[i + Math.round(lag * rate)] * 0.6 + 0.01 * rnd();
  const r = AutoSync.findOffset(ref, sig, rate);
  assert.ok(Math.abs(r.lag - lag) < 0.01, `décalage ${r.lag}`);
  assert.ok(r.confidence > 1.5, `confiance ${r.confidence}`);
});

test('Export vidéo avec passage inséré : couleur de fond, vidéo insérée, durée totale', async () => {
  const dir = tmp();
  const ff = (args) => { const r = spawnSync(ffmpegPath(), ['-hide_banner', '-y', ...args]); assert.strictEqual(r.status, 0, String(r.stderr).slice(-300)); };
  const main = path.join(dir, 'principale.mkv');
  ff(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=8', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', main]);
  const gen = path.join(dir, 'generique.mp4');
  ff(['-f', 'lavfi', '-i', 'color=c=red:s=1280x720:r=25:d=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', gen]);
  const sound = wav(path.join(dir, 'son.wav'), 8, (t) => 0.1 * Math.sin(2 * Math.PI * 300 * t));
  const q = new ExportQueue({ resolvePath: (f) => f, onStatus: () => {}, log: () => {} });
  // Générique vidéo de 3 s inséré au début, puis 2 s de fond bleu à 6 s (son inséré).
  const job = {
    label: 'v', baseName: 'E', dir: path.join(dir, 'Exports'),
    tracks: [{ id: 'v', name: 'P', file: sound, gainDb: 0, silences: [] }],
    cuts: [], gaps: [{ s: 0, e: 3 }, { s: 9, e: 11 }], t0: 0, t1: 13,
    settings: { channels: 'stereo', loudness: 'none' }, placements: {}, meta: { title: 'E' }, chapters: [],
    outputs: [{ kind: 'video', label: 'P', trackIds: [], fileBase: 'E - video' }],
    video: {
      path: main, trackId: 'v', mixIds: [], sound: 'original', container: 'mp4', codec: 'h264', resolution: '360', quality: 'light', hw: false, fps: 30, width: 640, height: 360, duration: 8,
      gapFills: [{ s: 0, kind: 'video', path: gen, anchor: 0, duration: 3 }, { s: 9, kind: 'color', color: '#0000ff' }],
    },
  };
  const j = await new Promise((resolve) => { const id = q.add(job); const t = setInterval(() => { const x = q.jobs.find((y) => y.id === id); if (['done', 'error'].includes(x.state)) { clearInterval(t); resolve(x); } }, 50); });
  assert.strictEqual(j.state, 'done', j.message);
  const info = media.probe(j.results[0].file);
  assert.ok(Math.abs(info.duration - 13) < 0.3, 'durée ' + info.duration);
  assert.deepStrictEqual([info.video.w, info.video.h], [640, 360]);
  // Couleur d'une image : rouge au début (générique), bleu à 10 s.
  const px = (t) => { const r = spawnSync(ffmpegPath(), ['-hide_banner', '-ss', String(t), '-i', j.results[0].file, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']); return [...r.stdout]; };
  const red = px(1), blue = px(10);
  assert.ok(red[0] > 180 && red[2] < 80, 'générique rouge ' + red);
  assert.ok(blue[2] > 180 && blue[0] < 80, 'fond bleu ' + blue);
});
