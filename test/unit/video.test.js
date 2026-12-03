// Tests de la vidéo : analyse, préparation (aperçu, vignettes, son), conversion audio,
// export vidéo avec coupes et son au choix.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const media = require('../../app/lib/post/media');
const { ExportQueue, ffmpegPath } = require('../../app/lib/post/export');
const { AudioFile } = require('../../app/lib/post/audio-file');
const { WavWriter } = require('../../app/lib/wav');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'video-'));
const ff = (args) => { const r = spawnSync(ffmpegPath(), ['-hide_banner', '-y', ...args]); assert.strictEqual(r.status, 0, String(r.stderr).slice(-500)); };

// Vidéo comme celles de l'app : MKV, H.264 + Opus, 12 s.
function makeVideo(dir, name = 'Théo_video.mkv', audio = true) {
  const f = path.join(dir, name);
  const args = ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=12'];
  if (audio) args.push('-f', 'lavfi', '-i', 'sine=f=440:d=12:sample_rate=48000');
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
  if (audio) args.push('-c:a', 'libopus', '-b:a', '96k');
  args.push(f);
  ff(args);
  return f;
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

test('Analyse et préparation d\'une vidéo (aperçu allégé, vignettes, son extrait, cache)', async () => {
  const dir = tmp();
  const v = makeVideo(dir);
  const info = media.probe(v);
  assert.ok(Math.abs(info.duration - 12) < 0.2);
  assert.deepStrictEqual([info.video.w, info.video.h], [1280, 720]);
  assert.ok(info.audio && info.audio.rate === 48000);
  assert.ok(media.isVideoFile(v));
  const audioOut = path.join(dir, '.cache', 'son.wav');
  let last = 0;
  const m = await media.prepareVideo(v, path.join(dir, '.cache'), audioOut, (r) => { last = r; });
  assert.strictEqual(last, 1);
  assert.ok(fs.existsSync(m.proxy));
  assert.strictEqual(m.proxyH, 360);
  assert.strictEqual(m.thumbs, 6);
  assert.ok(media.readThumb(m.dir, 0).byteLength > 500);
  const a = new AudioFile(audioOut);
  assert.ok(Math.abs(a.duration - 12) < 0.1 && a.rate === 48000);
  a.close();
  const again = await media.prepareVideo(v, path.join(dir, '.cache'), audioOut);
  assert.strictEqual(again.cached, true);
  // Vidéo sans son : une piste de silence est créée.
  const mute = makeVideo(dir, 'muette.mp4', false);
  const out2 = path.join(dir, '.cache', 'muette.wav');
  const m2 = await media.prepareVideo(mute, path.join(dir, '.cache'), out2);
  assert.strictEqual(m2.hasAudio, false);
  assert.ok(fs.existsSync(out2));
});

test('Conversion audio de n\'importe quel format (MP3) en WAV 48 kHz', async () => {
  const dir = tmp();
  const mp3 = path.join(dir, 'musique.mp3');
  ff(['-f', 'lavfi', '-i', 'sine=f=300:d=3:sample_rate=44100', '-ac', '2', '-c:a', 'libmp3lame', mp3]);
  const out = path.join(dir, 'imports', 'musique.wav');
  await media.convertAudio(mp3, out);
  const a = new AudioFile(out);
  assert.strictEqual(a.rate, 48000);
  assert.strictEqual(a.channels, 2);
  assert.ok(Math.abs(a.duration - 3) < 0.1);
  a.close();
});

test('Export vidéo : coupes appliquées à l\'image et au son, son d\'origine ou piste fusionnée, résolution', async () => {
  const dir = tmp();
  const v = makeVideo(dir);
  const audioOut = path.join(dir, '.cache', 'son.wav');
  const m = await media.prepareVideo(v, path.join(dir, '.cache'), audioOut);
  // Une piste « podcast » à part (silence + bip au milieu).
  const voice = path.join(dir, 'voix.wav');
  const x = new Float32Array(48000 * 12);
  for (let i = 0; i < x.length; i++) x[i] = 0.1 * Math.sin(2 * Math.PI * 220 * i / 48000);
  const w = new WavWriter(voice, 48000); w.write(0, x); w.close();
  const q = new ExportQueue({ resolvePath: (f) => f, onStatus: () => {}, log: () => {} });
  const base = {
    label: 'vidéo', baseName: 'Episode', dir: path.join(dir, 'Exports'),
    tracks: [
      { id: 'v', name: 'Théo', file: audioOut, gainDb: 0, silences: [] },
      { id: 'a', name: 'Justine', file: voice, gainDb: 0, silences: [] },
    ],
    cuts: [{ s: 3, e: 5 }], t0: 0, t1: 10,
    settings: { channels: 'stereo', loudness: '-14', fadeIn: 0, fadeOut: 0 },
    placements: {}, meta: { title: 'Épisode vidéo' }, chapters: [{ t: 0, title: 'A' }, { t: 5, title: 'B' }],
    outputs: [{ kind: 'video', label: 'Théo', trackIds: [], fileBase: 'Episode - video' }],
  };
  let j = await runJob(q, { ...base, video: { path: v, trackId: 'v', mixIds: ['a'], sound: 'original', container: 'mp4', codec: 'h264', resolution: '480', quality: 'light', hw: false, fps: 30, height: 720 } });
  assert.strictEqual(j.state, 'done', j.message);
  let r = j.results[0];
  assert.ok(r.ok, `durée ${r.duration} pour ${r.expected}`);
  assert.ok(Math.abs(r.lufs + 14) < 1, `volume ${r.lufs}`);
  let info = media.probe(r.file);
  assert.strictEqual(info.video.h, 480);
  assert.ok(info.audio && info.audio.channels === 2);
  const chap = spawnSync(ffmpegPath(), ['-hide_banner', '-i', r.file, '-f', 'ffmetadata', '-'], { encoding: 'utf8' });
  assert.match(chap.stdout, /\[CHAPTER\][\s\S]*title=B/);
  // Sans son, en WebM VP9, résolution d'origine, puce vidéo demandée (repli logiciel si absente).
  j = await runJob(q, { ...base, chapters: [], video: { path: v, trackId: 'v', mixIds: [], sound: 'none', container: 'webm', codec: 'vp9', resolution: 'source', quality: 'light', hw: true, fps: 30, height: 720 } });
  assert.strictEqual(j.state, 'done', j.message);
  r = j.results[0];
  info = media.probe(r.file);
  assert.strictEqual(info.audio, null);
  assert.strictEqual(info.video.h, 720);
  assert.ok(r.ok);
  // Piste fusionnée à la place du son d'origine, H.265.
  j = await runJob(q, { ...base, video: { path: v, trackId: 'v', mixIds: ['a'], sound: 'mix', container: 'mov', codec: 'h265', resolution: '480', quality: 'light', hw: true, fps: 30, height: 720 } });
  assert.strictEqual(j.state, 'done', j.message);
  assert.match(fs.readFileSync(j.results[0].file).slice(0, 64).toString('latin1'), /ftypqt/);
});
