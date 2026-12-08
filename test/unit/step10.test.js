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
