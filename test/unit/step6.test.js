// Tests de l'étape 6 : transcription (doublure de whisper-cli), sous-titres, texte, incrustation.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const W = require('../../app/lib/post/whisper');
const { Subtitles } = require('../../shared/subtitles');
const { ExportQueue, ffmpegPath } = require('../../app/lib/post/export');
const media = require('../../app/lib/post/media');
const { WavWriter } = require('../../app/lib/wav');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'step6-'));
function wav(dir, sec = 5) {
  const f = path.join(dir, 'voix.wav');
  const x = new Float32Array(48000 * sec);
  for (let i = 0; i < x.length; i++) x[i] = 0.1 * Math.sin(2 * Math.PI * 200 * i / 48000);
  const w = new WavWriter(f, 48000); w.write(0, x); w.close();
  return f;
}

test('Transcription : options de whisper-cli, mots, ponctuation, progression', async () => {
  const dir = tmp();
  process.env.ACC_WHISPER_BIN = path.join(__dirname, '..', 'fixtures', 'fake-whisper.js');
  const model = path.join(dir, 'ggml-test.bin');
  fs.writeFileSync(model, 'x');
  const prog = [];
  const r = await W.transcribe(wav(dir), { modelFile: model, lang: 'fr', prompt: 'Euh, hum.', onProgress: (p) => prog.push(p) });
  assert.strictEqual(r.language, 'fr');
  assert.strictEqual(r.segments.length, 2);
  const s0 = r.segments[0];
  assert.deepStrictEqual(s0.words.map((w) => w.w), ['Bonjour,', 'euh,', 'bienvenue', 'dans', 'le', 'podcast.']);
  assert.deepStrictEqual([s0.words[2].s, s0.words[2].e], [1.5, 1.9]);
  assert.ok(W.isFiller('euh,') && W.isFiller('Hum…') && !W.isFiller('bien'));
  assert.ok(W.HALLU.test(r.segments[1].text));
  assert.deepStrictEqual(prog, [0.1, 0.5, 1]);
  await assert.rejects(W.transcribe(wav(dir), { modelFile: path.join(dir, 'absent.bin') }), /pas encore téléchargé/);
  delete process.env.ACC_WHISPER_BIN;
});

test('Modèle : téléchargement vérifié, incomplet refusé', async () => {
  const dir = tmp();
  const body = Buffer.alloc(3e6, 7);
  const sha = require('crypto').createHash('sha256').update(body).digest('hex');
  const fake = (len, hash) => async () => ({ ok: true, status: 200, headers: new Map([['content-length', String(len)], ['x-linked-etag', `"${hash}"`]]), body: new Blob([body]).stream() });
  const steps = [];
  await W.downloadModel(dir, 'rapide', { fetchImpl: fake(body.length, sha), onProgress: (r) => steps.push(r) });
  assert.ok(W.modelsStatus(dir).models.rapide.present && steps.pop() === 1);
  await assert.rejects(W.downloadModel(dir, 'recommande', { fetchImpl: fake(body.length * 2, sha) }), /incomplet/);
  await assert.rejects(W.downloadModel(dir, 'precis', { fetchImpl: fake(body.length, 'a'.repeat(64)) }), /abîmé/);
  assert.ok(!W.modelsStatus(dir).models.precis.present && !fs.existsSync(path.join(dir, W.MODELS.precis.file + '.part')));
});

test('Sous-titres : placés sur le montage (coupes, passages insérés), lisibles, SRT et texte', () => {
  const segs = [{ s: 0.5, e: 2.6, text: 'Bonjour bienvenue', words: [{ w: 'Bonjour', s: 0.5, e: 1 }, { w: 'bienvenue', s: 1.5, e: 1.9 }] },
    { s: 10, e: 12, text: 'phrase corrigée ici', edited: true, words: [] }];
  const project = { cuts: [{ s: 1.2, e: 1.4 }], gaps: [{ s: 5, e: 8 }], tracks: [{ id: 'a', name: 'Justine', offset: 0 }, { id: 'b', name: 'Marc', offset: 0 }] };
  const ws = Subtitles.words(project, { a: { segments: segs }, b: { segments: [{ s: 2, e: 3, text: 'Salut', words: [{ w: 'Salut', s: 2, e: 2.5 }] }] } });
  // Le passage inséré (3 s) décale les mots après 5 s ; la coupe (0,2 s) avance ce qui suit.
  const corr = ws.find((w) => w.w === 'phrase');
  assert.ok(Math.abs(corr.t - (10 + 3 - 0.2)) < 0.01, corr.t);
  assert.ok(Math.abs(ws.find((w) => w.w === 'bienvenue').t - 1.3) < 0.01);
  const cues = Subtitles.cues(ws, { names: true });
  assert.deepStrictEqual(cues.map((c) => c.who), ['Justine', 'Marc', 'Justine']);
  assert.ok(cues[0].text.startsWith('Justine : '));
  const srt = Subtitles.srt(cues);
  assert.match(srt, /^1\n00:00:00,500 --> 00:00:0\d,\d{3}\nJustine : Bonjour bienvenue\n/);
  assert.match(Subtitles.vtt(cues), /^WEBVTT\n\n00:00:00\.500 --> /);
  assert.match(Subtitles.text(ws, { title: 'Épisode' }), /\[00:00\] Justine :\nBonjour bienvenue\n\n\[00:01\] Marc :\nSalut/);
  // Longue phrase : coupée en sous-titres de 2 lignes de 42 caractères au plus.
  const long = Array.from({ length: 60 }, (_, i) => ({ t: i * 0.3, e: i * 0.3 + 0.25, w: 'mot' + i, who: 'J' }));
  for (const c of Subtitles.cues(long)) { assert.ok(c.lines.length <= 2 && c.lines.every((l) => l.length <= 42) && c.e - c.s <= 6.01, JSON.stringify(c)); }
});

test('Export vidéo : sous-titres .srt à côté, piste activable, incrustés', async () => {
  const dir = tmp();
  const vid = path.join(dir, 'v.mp4');
  spawnSync(ffmpegPath(), ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', vid]);
  const a = wav(dir, 4);
  const cue = path.join(dir, '0.png'), blank = path.join(dir, '1.png');
  spawnSync(ffmpegPath(), ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=yellow@1:s=1920x200', '-frames:v', '1', '-pix_fmt', 'rgba', cue]);
  spawnSync(ffmpegPath(), ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black@0:s=1920x200', '-frames:v', '1', '-pix_fmt', 'rgba', blank]);
  const list = path.join(dir, 'liste.txt');
  fs.writeFileSync(list, "ffconcat version 1.0\nfile '1.png'\nduration 1\nfile '0.png'\nduration 2\nfile '1.png'\nduration 1\nfile '1.png'\n");
  const srt = '1\n00:00:01,000 --> 00:00:03,000\nBonjour\n';
  const q = new ExportQueue({ resolvePath: (f) => f, onStatus: () => {}, log: () => {} });
  const id = q.add({
    label: 'v', baseName: 'E', dir, tracks: [{ id: 'a', name: 'J', file: a, gainDb: 0, silences: [] }], cuts: [], gaps: [], t0: 0, t1: 4,
    settings: { channels: 'stereo', loudness: 'none' }, placements: {}, meta: {}, chapters: [],
    outputs: [{ kind: 'video', label: 'x', trackIds: [], fileBase: 'video' }],
    video: { path: vid, trackId: 'v', width: 640, height: 360, duration: 4, fps: 25, sound: 'mix', mixIds: ['a'], container: 'mp4', codec: 'h264', resolution: '360', quality: 'light', hw: false,
      subtitles: { srt, sidecar: true, embed: true, burn: { list } } },
  });
  await new Promise((ok) => { const t = setInterval(() => { const j = q.jobs.find((x) => x.id === id); if (['done', 'error'].includes(j.state)) { clearInterval(t); ok(); } }, 50); });
  const j = q.jobs.find((x) => x.id === id);
  assert.strictEqual(j.state, 'done', j.message);
  const f = j.results[0].file;
  assert.ok(fs.readFileSync(f.replace(/\.mp4$/, '.srt'), 'utf8').includes('Bonjour'), '.srt à côté');
  const pr = spawnSync(ffmpegPath(), ['-hide_banner', '-i', f]);
  assert.match(String(pr.stderr), /Subtitle: mov_text/);
  const px = (t) => { const r = spawnSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-ss', String(t), '-i', f, '-frames:v', '1', '-vf', 'crop=4:4:318:350', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']); return [...r.stdout.subarray(0, 3)]; };
  const during = px(2), before = px(0.3);
  assert.ok(during[0] > 200 && during[1] > 200 && during[2] < 80, `jaune pendant : ${during}`);
  assert.ok(!(before[0] > 200 && before[1] > 200 && before[2] < 80), `pas avant : ${before}`);
  assert.ok(j.results[0].ok && media.probe(f).duration > 3.9);
});

test('Sous-titres : les hésitations sont retirées (mais restent repérables)', () => {
  const project = { cuts: [], gaps: [], tracks: [{ id: 'a', name: 'J', offset: 0 }] };
  const tr = { a: { segments: [{ s: 0, e: 2, text: 'Bonjour euh, ça va', words: [{ w: 'Bonjour', s: 0, e: 0.5 }, { w: 'euh,', s: 0.6, e: 0.9 }, { w: 'ça', s: 1, e: 1.2 }, { w: 'va', s: 1.2, e: 1.5 }] }] } };
  assert.strictEqual(Subtitles.cues(Subtitles.words(project, tr, { dropFillers: true }))[0].text, 'Bonjour ça va');
  assert.strictEqual(Subtitles.words(project, tr).length, 4);
});

test('Carte graphique : la plus puissante choisie, processeur en secours', async () => {
  const devs = [
    { name: 'CPU', description: 'AMD Ryzen', kind: 'cpu', gpu: -1, total: 0 },
    { name: 'Vulkan0', description: 'NVIDIA GeForce RTX 3060', kind: 'gpu', gpu: 0, total: 12e9, backend: 'Vulkan' },
    { name: 'Vulkan1', description: 'NVIDIA GeForce RTX 5060 Ti', kind: 'gpu', gpu: 1, total: 16e9, backend: 'Vulkan' },
    { name: 'Vulkan2', description: 'Intel UHD', kind: 'igpu', gpu: 2, total: 20e9, backend: 'Vulkan' },
  ];
  assert.strictEqual(W.bestGpu(devs).description, 'NVIDIA GeForce RTX 5060 Ti');
  assert.deepStrictEqual(W.deviceArgs(devs, 'auto').args, ['-dev', '1']);
  assert.deepStrictEqual(W.deviceArgs(devs, 0).args, ['-dev', '0']);
  assert.deepStrictEqual(W.deviceArgs(devs, 'cpu').args, ['-ng']);
  assert.deepStrictEqual(W.deviceArgs([devs[0]], 'auto').args, ['-ng']);
  // La carte échoue : reprise automatique sur le processeur.
  const dir = tmp();
  process.env.ACC_WHISPER_BIN = path.join(__dirname, '..', 'fixtures', 'fake-whisper.js');
  process.env.ACC_WHISPER_DEVICES = JSON.stringify(devs);
  process.env.ACC_FAKE_ARGS = path.join(dir, 'args.txt');
  process.env.ACC_FAKE_GPU_FAIL = '1';
  const model = path.join(dir, 'm.bin');
  fs.writeFileSync(model, 'x');
  const logs = [];
  const r = await W.transcribe(wav(dir), { modelFile: model, log: (m) => logs.push(m) });
  const calls = fs.readFileSync(process.env.ACC_FAKE_ARGS, 'utf8').trim().split('\n');
  assert.ok(calls[0].includes('-dev 1') && calls[1].includes('-ng'), calls.join(' | '));
  assert.match(r.device, /processeur/);
  assert.ok(logs.some((l) => /RTX 5060 Ti/.test(l)) && logs.some((l) => /reprise sur le processeur/.test(l)));
  for (const k of ['ACC_WHISPER_BIN', 'ACC_WHISPER_DEVICES', 'ACC_FAKE_ARGS', 'ACC_FAKE_GPU_FAIL']) delete process.env[k];
});
