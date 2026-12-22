// Mise à jour de décembre 2026 (2) : durée des vidéos écrites en direct, messages YouTube.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const media = require('../../app/lib/post/media');
const { ffmpegPath } = require('../../app/lib/post/ffmpeg');
const YT = require('../../app/lib/youtube');

test('un MKV écrit en direct (sans durée dans son en-tête) a sa vraie durée', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-dur-'));
  const f = path.join(dir, 'direct.mkv');
  const r = spawnSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=7', '-f', 'lavfi', '-i', 'sine=d=7', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'libopus', '-f', 'matroska', '-'], { maxBuffer: 1 << 28 });
  fs.writeFileSync(f, r.stdout);
  const info = media.probe(f);
  assert.ok(info.measured, 'durée absente de l’en-tête');
  assert.ok(Math.abs(info.duration - 7) < 0.2, `durée mesurée : ${info.duration}`);
  assert.strictEqual(media.fixDuration(f), true);
  const again = media.probe(f);
  assert.ok(!again.measured && Math.abs(again.duration - 7) < 0.2, 'durée inscrite dans le fichier');
});

test('les erreurs de Google sont expliquées avec l’étape à refaire', () => {
  const yt = YT.create({ store: { get: () => ({}), set() {} }, openExternal() {}, log() {} });
  assert.match(yt.explain('access_denied'), /Utilisateurs test/);
  assert.match(yt.explain('invalid_client'), /ID client/);
  assert.match(yt.explain('redirect_uri_mismatch'), /Application de bureau/);
  assert.match(yt.explain('accessNotConfigured'), /YouTube Data API v3/);
});

test('transitions : une par jonction (réglage propre) ou par défaut, coupes adoucies inchangées', () => {
  const VG = require('../../app/lib/post/video-graph');
  const cut = { join: 'cut', sa: 12.5, len: 3 }, ins = { join: 'insert', sa: 4, len: 3 };
  assert.deepStrictEqual(VG.joinSpec({ joinTr: { '12.50': { name: 'wipeleft', d: 1 } } }, cut, true), { name: 'wipeleft', d: 1 });
  assert.strictEqual(VG.joinSpec({ joinTr: { '12.50': { name: 'none' } }, transition: { kind: 'crossfade', at: 'all' } }, cut, true), null);
  assert.deepStrictEqual(VG.joinSpec({ transition: { kind: 'xfade', name: 'circleopen', at: 'all', dur: 0.75 } }, ins, true), { name: 'circleopen', d: 0.75 });
  assert.strictEqual(VG.joinSpec({ transition: { kind: 'xfade', name: 'circleopen', at: 'onlycuts' } }, ins, true), null);
  assert.deepStrictEqual(VG.joinSpec({ transition: { kind: 'crossfade', at: 'cuts', dur: 0.5 } }, cut, true), { name: 'fade', d: 0.5 }); // ancien réglage : partout
  assert.deepStrictEqual(VG.joinSpec({ transition: { kind: 'smooth' } }, cut, true), { name: 'fade', d: 0.25 });
  assert.strictEqual(VG.joinSpec({ transition: { kind: 'smooth' } }, ins, true), null);
  const { TransitionLib } = require('../../shared/transitions');
  const { EffectsLib } = require('../../shared/effects');
  for (const t of TransitionLib.all) assert.ok(VG.XFADE.has(t.id) || EffectsLib.is3dTransition(t.id), `transition inconnue du moteur : ${t.id}`);
});

test('petit fondu du son sur une coupe marquée (af)', () => {
  const { Engine } = require('../../app/lib/post/engine');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-af-'));
  const f = path.join(dir, 'v.wav');
  const { WavWriter } = require('../../app/lib/wav');
  const x = new Float32Array(48000 * 4).fill(0.5);
  const w = new WavWriter(f, 48000); w.write(0, x); w.close();
  const e = new Engine({ resolvePath: (p) => p });
  const tr = { id: 'a', path: f, file: f, gainDb: 0, silences: [] };
  const raw = (cuts) => e.renderTrackRaw(tr, cuts, [], 0.9, 9600, 48000, true);
  const plain = raw([{ s: 1, e: 2 }]);
  const faded = raw([{ s: 1, e: 2, af: 0.06 }]);
  // Juste avant la coupe (t = 0,995) puis juste après (t = 1,005 dans le montage) : le son est atténué.
  assert.ok(Math.abs(plain[Math.round(0.095 * 48000)] - 0.5) < 0.01);
  assert.ok(faded[Math.round(0.095 * 48000)] < 0.2, `avant la coupe : ${faded[Math.round(0.095 * 48000)]}`);
  assert.ok(faded[Math.round(0.105 * 48000)] < 0.2, `après la coupe : ${faded[Math.round(0.105 * 48000)]}`);
  assert.ok(Math.abs(faded[Math.round(0.03 * 48000)] - 0.5) < 0.01, 'loin de la coupe : inchangé');
});

test('bruitages : catalogue BigSoundBank lu dans la page, recherche en français, import', () => {
  const SFX = require('../../app/lib/sfx');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-sfx-'));
  const lib = SFX.create({ userDir: dir, bundledDir: path.join(dir, 'aucun') });
  const html = '<li><a href="https://bigsoundbank.com/whoosh-4-s1796.html" class="x">Whoosh #4</a></li><a href=\'/applause-s0012.html\'><span>img</span></a><a href="/whoosh-4-s1796.html">doublon</a>';
  const found = lib.parseSearch(html);
  assert.deepStrictEqual(found.map((x) => x.id), ['1796', '0012']);
  assert.strictEqual(found[0].name, 'Whoosh #4');
  assert.strictEqual(found[1].name, 'Applause');
  const f = path.join(dir, 'Clap.wav');
  fs.writeFileSync(f, Buffer.alloc(100));
  assert.strictEqual(lib.importFiles([f]), 1);
  fs.mkdirSync(path.join(dir, 'bruitages', 'CRWD'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bruitages', 'CRWD', '0012.mp3'), Buffer.alloc(100));
  const cat = JSON.parse(fs.readFileSync(path.join(dir, 'bruitages', 'catalogue.json'), 'utf8'));
  cat.sounds.push({ id: '0012', name: 'Applause in a room', cat: 'CRWD', file: path.join('CRWD', '0012.mp3') });
  fs.writeFileSync(path.join(dir, 'bruitages', 'catalogue.json'), JSON.stringify(cat));
  assert.strictEqual(lib.search('applaudissements')[0].id, '0012');
  assert.strictEqual(lib.search('clap', 'MINE')[0].name, 'Clap');
});

test('envoi YouTube : aucun en-tête interdit par Chromium (net::ERR_INVALID_ARGUMENT), envoi par morceaux complet', async () => {
  const FORBIDDEN = ['content-length', 'host', 'connection', 'transfer-encoding', 'keep-alive', 'expect', 'te', 'upgrade', 'trailer'];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-ytup-'));
  const f = path.join(dir, 'episode.mp4');
  fs.writeFileSync(f, Buffer.alloc(9 * 1024 * 1024 + 123, 7)); // plus d'un morceau de 8 Mo
  const calls = [];
  let got = 0;
  const fakeFetch = async (url, opts = {}) => {
    const h = Object.keys(opts.headers || {}).map((k) => k.toLowerCase());
    const bad = h.filter((k) => FORBIDDEN.includes(k));
    if (bad.length) throw new Error('net::ERR_INVALID_ARGUMENT (' + bad.join(', ') + ')');
    calls.push([opts.method || 'GET', url]);
    const res = (status, json, headers = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => json, text: async () => JSON.stringify(json), headers: { get: (k) => headers[k.toLowerCase()] || null } });
    if (/oauth2|token/.test(url)) return res(200, { access_token: 'jeton', expires_in: 3600 });
    if (opts.method === 'POST' && /uploadType=resumable/.test(url)) return res(200, {}, { location: 'https://upload.example/session' });
    if (opts.method === 'PUT') {
      got += opts.body.length;
      const size = fs.statSync(f).size;
      return got < size ? res(308, {}, { range: `bytes=0-${got - 1}` }) : res(200, { id: 'abc123' });
    }
    return res(200, {});
  };
  const yt = YT.create({ store: { get: () => ({ clientId: '1-x.apps.googleusercontent.com', clientSecret: 'GOCSPX-xxxxxxxxxxxxxxxxxxxx', refreshToken: 'r' }), set() {} }, fetch: fakeFetch, openExternal() {}, log() {} });
  const r = await yt.upload({ file: f, title: 'Essai', privacy: 'private' });
  assert.strictEqual(r.id, 'abc123');
  assert.strictEqual(got, fs.statSync(f).size);
  assert.ok(calls.filter(([m]) => m === 'PUT').length >= 2, 'envoyé en plusieurs morceaux');
});
