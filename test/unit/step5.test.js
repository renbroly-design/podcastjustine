// Tests de l'étape 5 (traitement de l'image) : fond remplacé ou flouté, retouches, multicaméra,
// grille, ralenti, transitions, image fixe avec zoom, bandeau, logo, image dans l'image,
// format vertical recadré sur la personne, format carré, audiogramme.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const media = require('../../app/lib/post/media');
const { ExportQueue, ffmpegPath } = require('../../app/lib/post/export');
const VG = require('../../app/lib/post/video-graph');
const { WavWriter } = require('../../app/lib/wav');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'step5-'));
const ff = (args) => { const r = spawnSync(ffmpegPath(), ['-hide_banner', '-y', '-loglevel', 'error', ...args]); assert.strictEqual(r.status, 0, String(r.stderr).slice(-800)); };
const ASTRO = path.join(__dirname, '..', 'fixtures', 'astronaut.png');

// Une personne (photo) devant un fond vert uni, 640×360, 8 s.
function personVideo(dir) {
  const f = path.join(dir, 'Justine_video.mkv');
  ff(['-f', 'lavfi', '-i', 'color=c=0x00ff00:s=640x360:r=25:d=8', '-loop', '1', '-i', ASTRO, '-filter_complex', '[1]scale=200:200[a];[0][a]overlay=x=220:y=160:shortest=1,format=yuv420p', '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', f]);
  return f;
}
function patternVideo(dir, name = 'Theo_video.mkv') {
  const f = path.join(dir, name);
  ff(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=8', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', f]);
  return f;
}
// Masque : la personne au centre (comme le produirait la détection).
function fakeMask(dir) {
  const f = path.join(dir, 'masque.mkv');
  ff(['-f', 'lavfi', '-i', 'color=c=black:s=256x144:r=15:d=8', '-vf', 'drawbox=x=88:y=64:w=80:h=80:color=white:t=fill,format=gray', '-c:v', 'ffv1', f]);
  return f;
}
function png(dir, name, color, w = 400, h = 100) {
  const f = path.join(dir, name);
  ff(['-f', 'lavfi', '-i', `color=c=${color}@0.9:s=${w}x${h}`, '-frames:v', '1', '-pix_fmt', 'rgba', f]);
  return f;
}
// Couleur d'un point (x, y en fraction) de l'image à l'instant t.
function pixel(file, t, x, y) {
  const info = media.probe(file);
  const r = spawnSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBuffer: 64 * 1024 * 1024 });
  const W = info.video.w, H = info.video.h;
  const i = (Math.floor(y * H) * W + Math.floor(x * W)) * 3;
  return [r.stdout[i], r.stdout[i + 1], r.stdout[i + 2]];
}
function runJob(queue, job) {
  return new Promise((resolve) => {
    const id = queue.add(job);
    const t = setInterval(() => {
      const j = queue.jobs.find((x) => x.id === id);
      if (['done', 'error', 'canceled'].includes(j.state)) { clearInterval(t); resolve(j); }
    }, 50);
  });
}
function voice(dir) {
  const f = path.join(dir, 'voix.wav');
  const x = new Float32Array(48000 * 8);
  for (let i = 0; i < x.length; i++) x[i] = 0.1 * Math.sin(2 * Math.PI * 220 * i / 48000) * (i % 24000 < 12000 ? 1 : 0.2);
  const w = new WavWriter(f, 48000); w.write(0, x); w.close();
  return f;
}
const baseJob = (dir, a) => ({
  label: 'vidéo', baseName: 'Episode', dir: path.join(dir, 'Exports'),
  tracks: [{ id: 'a', name: 'Justine', file: a, gainDb: 0, silences: [] }],
  cuts: [], gaps: [], t0: 0, t1: 6,
  settings: { channels: 'stereo', loudness: 'none', fadeIn: 0, fadeOut: 0 },
  placements: {}, meta: { title: 'Essai' }, chapters: [],
  outputs: [{ kind: 'video', label: 'Justine', trackIds: [], fileBase: 'Episode - video' }],
});
const vbase = { trackId: 'j', mixIds: ['a'], sound: 'mix', container: 'mp4', codec: 'h264', resolution: '360', quality: 'light', hw: false, fps: 25 };

test('Fond remplacé par une couleur (personne gardée), flou, et recadrage vertical sur la personne', async () => {
  const dir = tmp();
  const pv = personVideo(dir);
  const mask = fakeMask(dir);
  const a = voice(dir);
  const q = new ExportQueue({ resolvePath: (f) => f, onStatus: () => {}, log: (m) => { if (process.env.LOGV) console.error(m); } });
  const cam = { path: pv, offset: 0, duration: 8, w: 640, h: 360, mask, cx: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5] };
  // Fond rouge sur tout le passage.
  let j = await runJob(q, { ...baseJob(dir, a), video: { ...vbase, path: pv, width: 640, height: 360, duration: 8, cams: { j: { ...cam, bg: { mode: 'color', color: '#ff0000' } } } } });
  assert.strictEqual(j.state, 'done', j.message);
  let r = j.results[0];
  assert.ok(r.ok, `durée ${r.duration}`);
  const corner = pixel(r.file, 2, 0.05, 0.1);
  assert.ok(corner[0] > 200 && corner[1] < 60, `coin ${corner}`);
  const centre = pixel(r.file, 2, 0.5, 0.75);
  assert.ok(!(centre[0] > 200 && centre[1] < 60), `centre ${centre}`);
  // Fond seulement sur une zone (de 3 à 6 s) : avant, le vert d'origine reste.
  j = await runJob(q, { ...baseJob(dir, a), video: { ...vbase, path: pv, width: 640, height: 360, duration: 8, cams: { j: { ...cam, bg: { mode: 'color', color: '#ff0000', zones: [{ s: 3, e: 6 }] } } } } });
  r = j.results[0];
  assert.ok(pixel(r.file, 1, 0.05, 0.1)[1] > 200, 'vert avant la zone');
  assert.ok(pixel(r.file, 4, 0.05, 0.1)[0] > 200, 'rouge dans la zone');
  // Flou d'arrière-plan.
  j = await runJob(q, { ...baseJob(dir, a), video: { ...vbase, path: pv, width: 640, height: 360, duration: 8, cams: { j: { ...cam, bg: { mode: 'blur', strength: 80 } } } } });
  assert.strictEqual(j.state, 'done', j.message);
  assert.ok(j.results[0].ok);
  // Vertical 9:16 recadré sur la personne placée à gauche.
  j = await runJob(q, { ...baseJob(dir, a), video: { ...vbase, path: pv, width: 640, height: 360, duration: 8, aspect: '9:16', reframe: 'face', cams: { j: { ...cam, cx: Array(8).fill(0.15) } } } });
  assert.strictEqual(j.state, 'done', j.message);
  r = j.results[0];
  const info = media.probe(r.file);
  assert.deepStrictEqual([info.video.w, info.video.h], [360, 640]);
  assert.ok(r.ok);
  // Carré.
  j = await runJob(q, { ...baseJob(dir, a), video: { ...vbase, path: pv, width: 640, height: 360, duration: 8, aspect: '1:1', reframe: 'center', cams: { j: cam } } });
  assert.deepStrictEqual([media.probe(j.results[0].file).video.w, media.probe(j.results[0].file).video.h], [360, 360]);
});

test('Recadrage vertical : suit la personne sans trembler', () => {
  const pieces = [{ kind: 'cam', cam: 'j', sa: 0, f0: 0, len: 10, k: 1, out0: 0 }];
  const v = { cams: { j: { w: 1280, h: 720, cx: [0.2, 0.2, 0.21, 0.2, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8] } }, reframe: 'face' };
  const cmds = VG.reframeCommands(v, pieces, 10, 1280, 720, 404);
  assert.ok(cmds.length >= 2 && cmds.length < 10, `${cmds.length} commandes`);
  assert.ok(cmds[0].x < 100 && cmds[cmds.length - 1].x > 700);
});

test('Multicaméra, grille, retouches, ralenti, transitions, image fixe avec zoom, habillage, fondus', async () => {
  const dir = tmp();
  const pv = personVideo(dir);
  const tv = patternVideo(dir);
  const a = voice(dir);
  const img = png(dir, 'fond.png', 'blue', 320, 180);
  const banner = png(dir, 'bandeau.png', 'white', 600, 120);
  const logo = png(dir, 'logo.png', 'yellow', 100, 100);
  const q = new ExportQueue({ resolvePath: (f) => f, onStatus: () => {}, log: (m) => { if (process.env.LOGV) console.error(m); } });
  const cams = {
    j: { path: pv, offset: 0, duration: 8, w: 640, h: 360, adj: { stabilize: true, color: { mode: 'manual', brightness: 10, contrast: 10, saturation: -20, temperature: 30 } } },
    t: { path: tv, offset: 0.5, duration: 8, w: 640, h: 360, adj: { rotate: 180, flip: true, crop: { l: 10, r: 10, t: 5, b: 5 }, color: { mode: 'auto' } } },
  };
  // Un passage inséré (image fixe zoomée) de 2 s à 3 s du projet, une coupe de 5 à 5,5 s.
  const gaps = [{ id: 'g1', s: 2, e: 3, clipId: 'c1' }];
  const job = {
    ...baseJob(dir, a), cuts: [{ s: 5, e: 5.5 }], gaps, t0: 0, t1: 7,
    video: {
      ...vbase, path: pv, width: 640, height: 360, duration: 8, cams,
      shots: [{ s: 0, cam: 'j' }, { s: 1.2, cam: 't' }, { s: 3.5, cam: 'grid' }, { s: 4.5, cam: 'j' }],
      grid: ['j', 't'],
      speed: [{ s: 6, e: 7, k: 0.5 }],
      transition: { kind: 'crossfade', dur: 0.4, at: 'cuts' },
      gapFills: [{ s: 2, kind: 'image', path: img, zoom: 'in' }],
      overlays: [
        { id: 'b1', kind: 'png', s: 0.5, e: 3.5, path: banner, pos: 'bl', size: 40, fadeIn: 0.3, fadeOut: 0.3 },
        { id: 'p1', kind: 'pip', s: 4, e: 6.5, cam: 't', pos: 'tr', size: 25, border: true },
      ],
      logo: { path: logo, pos: 'tr', size: 8, opacity: 70 },
      fade: { start: 0.5, end: 0.5 },
    },
  };
  let j = await runJob(q, job);
  assert.strictEqual(j.state, 'done', j.message);
  let r = j.results[0];
  assert.ok(r.ok, `durée ${r.duration} pour ${r.expected}`);
  // Le passage inséré montre l'image bleue (2,5 s du montage = dans le passage inséré).
  const p = pixel(r.file, 2.5, 0.5, 0.5);
  assert.ok(p[2] > 150 && p[0] < 100, `image insérée ${p}`);
  // Fondu au noir au tout début.
  const start = pixel(r.file, 0, 0.5, 0.5);
  assert.ok(start[0] + start[1] + start[2] < 60, `début ${start}`);
  // Fondu au noir entre les passages, sans changement de durée.
  j = await runJob(q, { ...job, video: { ...job.video, transition: { kind: 'black', dur: 0.6, at: 'all' }, overlays: [], logo: null, fade: null } });
  assert.strictEqual(j.state, 'done', j.message);
  assert.ok(j.results[0].ok, `durée ${j.results[0].duration}`);
  // Coupes adoucies : fondu très court à la coupe seulement (pas autour du passage inséré), durée inchangée.
  const sm = { ...job.video, transition: { kind: 'smooth', at: 'cuts', dur: 0.25 }, overlays: [], logo: null, fade: null };
  const gSm = VG.buildGraph(sm, { t0: 0, t1: 7, cuts: job.cuts, gaps });
  const fg = JSON.stringify(gSm);
  assert.strictEqual((fg.match(/xfade=transition=fade:duration=0\.25/g) || []).length, 1, 'une seule transition, à la coupe');
  j = await runJob(q, { ...job, video: sm });
  assert.strictEqual(j.state, 'done', j.message);
  assert.ok(j.results[0].ok, `durée ${j.results[0].duration}`);
  // Bibliothèque de transitions : une transition propre à chaque jonction (balayage à la coupe,
  // cercle à l'entrée du passage inséré), durée inchangée.
  const cutEnd = job.cuts[0].e;
  const own = { ...job.video, transition: null, overlays: [], logo: null, fade: null, joinTr: { [(+cutEnd).toFixed(2)]: { name: 'wipeleft', d: 0.4 }, [(+gaps[0].s).toFixed(2)]: { name: 'circleopen', d: 0.5 } } };
  const gOwn = JSON.stringify(VG.buildGraph(own, { t0: 0, t1: 7, cuts: job.cuts, gaps }));
  assert.ok(/xfade=transition=wipeleft/.test(gOwn) && /xfade=transition=circleopen/.test(gOwn), 'les deux transitions sont dans le graphe');
  j = await runJob(q, { ...job, video: own });
  assert.strictEqual(j.state, 'done', j.message);
  assert.ok(j.results[0].ok, `durée ${j.results[0].duration}`);
  // Les morceaux suivent bien la caméra choisie à chaque instant.
  const pieces = VG.buildPieces(job.video, { t0: 0, t1: 7, cuts: job.cuts, gaps });
  const kinds = pieces.map((x) => x.kind + (x.cam ? ':' + x.cam : ''));
  assert.deepStrictEqual(kinds.slice(0, 5), ['cam:j', 'cam:t', 'image', 'cam:t', 'grid']);
  assert.strictEqual(pieces.find((x) => x.k === 0.5).cam, 'j');
});

test('Audiogramme : fond, forme d\'onde ou barres, titre, format carré', async () => {
  const dir = tmp();
  const a = voice(dir);
  const title = png(dir, 'titre.png', 'white', 600, 150);
  const q = new ExportQueue({ resolvePath: (f) => f, onStatus: () => {}, log: (m) => { if (process.env.LOGV) console.error(m); } });
  for (const wave of ['line', 'bars']) {
    const j = await runJob(q, {
      ...baseJob(dir, a), settings: { channels: 'stereo', loudness: '-16', fadeIn: 0, fadeOut: 0 },
      video: { ...vbase, path: null, trackId: null, aspect: '1:1', resolution: '720', audiogram: { bg: 'color', color: '#8a2c0f', wave, waveColor: '#ffffff' }, overlays: [{ kind: 'png', s: 0, e: 6, path: title, pos: 'tc', size: 80 }] },
    });
    assert.strictEqual(j.state, 'done', j.message);
    const r = j.results[0];
    const info = media.probe(r.file);
    assert.deepStrictEqual([info.video.w, info.video.h], [720, 720]);
    assert.ok(info.audio, 'son présent');
    assert.ok(r.ok, `durée ${r.duration}`);
    assert.ok(Math.abs(r.lufs + 16) < 1.5, `volume ${r.lufs}`);
  }
});
