// Bibliothèques d'effets (22/12/2026) : effets vidéo (vrai FFmpeg), transitions 3D, effets sur la
// personne ou le fond, éléments animés, effets audio (moteur de son), décalage avec les insertions.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { EffectsLib: E } = require('../../shared/effects');
const { TransitionLib } = require('../../shared/transitions');
const { Timeline: T } = require('../../shared/timeline');
const VG = require('../../app/lib/post/video-graph');
const AFX = require('../../app/lib/post/afx');
const { Engine } = require('../../app/lib/post/engine');
const { WavWriter } = require('../../app/lib/wav');
const ff = require('../../app/lib/post/ffmpeg').ffmpegPath();

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-fx-'));
const run = (args) => cp.spawnSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
const src = path.join(dir, 'src.mp4');
run(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', src]);

test('catalogue : noms, descriptions et réglages pour chaque effet, trois bibliothèques séparées', () => {
  assert.ok(E.all.length >= 60, 'au moins 60 effets vidéo et animés');
  assert.ok(E.audioAll.length >= 20, 'au moins 20 effets audio');
  for (const it of [...E.all, ...E.audioAll]) {
    assert.ok(it.name && it.desc && it.family, `nom, description et famille : ${it.id}`);
    for (const p of it.params) assert.ok(p.label && p.k, `réglage étiqueté : ${it.id}.${p.k}`);
  }
  const ids = [...E.all, ...E.audioAll].map((x) => x.id);
  assert.strictEqual(new Set(E.all.map((x) => x.id)).size, E.all.length, 'identifiants vidéo uniques');
  assert.ok(ids.includes('fire') && ids.includes('title3d') && ids.includes('phone'));
  const t3 = TransitionLib.families.find((f) => f.family === '3D');
  assert.deepStrictEqual(t3.items.map((x) => x.id), E.T3D.map((x) => x[0]), 'transitions 3D identiques dans les deux bibliothèques');
});

test('chaque effet vidéo passe dans le vrai FFmpeg (fenêtre, intensité, fondus)', () => {
  const failed = [];
  for (const it of E.all.filter((x) => x.build)) {
    const G = { lines: [], n: 0, input: () => 0, label(p = 'v') { return p + this.n++; }, add(s) { this.lines.push(s); } };
    G.add('[0:v]format=yuv420p[b]');
    const o = VG.fxWindow(G, 'b', { fx: it.id, amount: 70, fadeIn: 0.2, fadeOut: 0.2, params: {} }, 0.5, 1.5, { W: 320, H: 180, fps: 25 });
    const gf = path.join(dir, 'g.txt');
    fs.writeFileSync(gf, G.lines.join(';\n') + `;\n[${o}]null[vout]`);
    const r = run(['-t', '2', '-i', src, '-filter_complex_script', gf, '-map', '[vout]', '-f', 'null', '-']);
    if (r.status !== 0) failed.push(`${it.id} : ${String(r.stderr).split('\n').slice(-2).join(' ')}`);
  }
  assert.deepStrictEqual(failed, []);
});

const cam = { path: src, offset: 0, duration: 6, w: 320, h: 180 };
const base = { path: src, trackId: 'a', cams: { a: cam }, width: 320, height: 180, fps: 25, duration: 6 };
function exportFrames(v, range, name) {
  const built = VG.buildGraph(v, range, { outH: 180 });
  const gf = path.join(dir, name + '.txt');
  fs.writeFileSync(gf, built.graph);
  const out = path.join(dir, name + '.mp4');
  const r = run([...VG.inputArgs(built.inputs, built.total), '-filter_complex_script', gf, '-map', '[vout]', '-c:v', 'libx264', '-preset', 'ultrafast', out]);
  assert.strictEqual(r.status, 0, String(r.stderr).slice(-800));
  const p = cp.spawnSync(ff, ['-i', out, '-f', 'null', '-'], { encoding: 'utf8' });
  return { out, built, time: (String(p.stderr).match(/time=(\d+):(\d+):([\d.]+)/g) || []).pop() };
}

test('transitions 3D dans le montage (cube, carte, porte, page) : durée correcte', () => {
  for (const name of E.T3D.map((x) => x[0])) {
    const v = { ...base, joinTr: { '3.50': { name, d: 0.8 } } };
    assert.ok(VG.joinSpec(v, { sa: 3.5, join: 'cut' }, true), `transition reconnue : ${name}`);
    const { time } = exportFrames(v, { t0: 0, t1: 5, cuts: [{ s: 3, e: 3.5 }], gaps: [] }, 't3-' + name);
    assert.ok(/00:00:0[45]/.test(time), `${name} : ${time}`);
  }
});

test('effet sur le fond, effet sur la personne, élément animé derrière la personne (masque)', () => {
  const mask = path.join(dir, 'masque.mkv');
  run(['-f', 'lavfi', '-i', "color=c=black:s=384x216:r=25:d=6,format=gray,geq=lum='255*lt(hypot(X-192\\,Y-108)\\,60)'", '-c:v', 'ffv1', mask]);
  const anim = path.join(dir, 'anim.mkv');
  run(['-f', 'lavfi', '-i', 'color=c=black@0:s=320x180:r=25:d=3,format=yuva420p,drawbox=x=0:y=0:w=320:h=40:c=yellow@1:t=fill:replace=1', '-c:v', 'ffv1', '-pix_fmt', 'yuva420p', anim]);
  const v = { ...base, cams: { a: { ...cam, mask } },
    effects: [{ id: 'e1', fx: 'bw', s: 1, e: 4, target: 'background' }, { id: 'e2', fx: 'negative', s: 2, e: 3, target: 'person' }],
    anims: [{ id: 'n1', fx: 'snow', path: anim, s: 1, e: 4, behind: true }] };
  const pieces = VG.buildPieces(v, { t0: 0, t1: 6, cuts: [], gaps: [] });
  assert.ok(pieces.some((p) => Math.abs(p.sa - 2) < 1e-6) && pieces.some((p) => Math.abs(p.sa - 3) < 1e-6), 'morceaux découpés aux bords des effets');
  const { out, built } = exportFrames(v, { t0: 0, t1: 6, cuts: [], gaps: [] }, 'masque');
  assert.ok(/maskedmerge/.test(built.graph));
  // À 2,5 s : le haut de l'image (fond, hors du cercle) est jaune (élément animé derrière la personne).
  const px = cp.spawnSync(ff, ['-v', 'error', '-ss', '2.5', '-i', out, '-frames:v', '1', '-vf', 'crop=2:2:160:10,format=rgb24', '-f', 'rawvideo', '-'], { encoding: 'buffer' }).stdout;
  assert.ok(px[0] > 180 && px[1] > 180 && px[2] < 90, `jaune derrière la personne : ${[...px]}`);
  // Sans masque, l'effet « fond » s'applique à toute l'image (rien n'est perdu).
  const v2 = { ...base, effects: [{ id: 'e1', fx: 'bw', s: 0, e: 6, target: 'background' }] };
  const r2 = exportFrames(v2, { t0: 0, t1: 6, cuts: [], gaps: [] }, 'sans-masque');
  const sat = cp.spawnSync(ff, ['-v', 'info', '-ss', '1', '-i', r2.out, '-frames:v', '1', '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.SATAVG', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  assert.ok(+((sat.match(/SATAVG=([\d.]+)/) || [])[1]) < 2, 'noir et blanc partout sans masque');
});

test('effets ignorés s’ils sont désactivés ou sans dates valides', () => {
  const v = { ...base, effects: [{ id: 'x', fx: 'bw', s: NaN, e: 3 }, { id: 'y', fx: 'bw', s: 0, e: 3, on: false }] };
  const built = VG.buildGraph(v, { t0: 0, t1: 6, cuts: [], gaps: [] }, { outH: 180 });
  assert.ok(!/hue=s=0/.test(built.graph));
});

test('insertion d’un passage : les effets vidéo, éléments animés et effets audio sont décalés', () => {
  const p = { cuts: [], gaps: [], markers: [], tracks: [{ id: 't', afx: [{ id: 'z', fx: 'echo', s: 10, e: 12 }] }], vfx: { effects: [{ id: 'a', fx: 'bw', s: 10, e: 20 }], anims: [{ id: 'b', fx: 'snow', s: 15, e: 16 }] } };
  T.shiftProject(p, 5, 3);
  assert.deepStrictEqual([p.vfx.effects[0].s, p.vfx.effects[0].e, p.vfx.anims[0].s, p.tracks[0].afx[0].s, p.tracks[0].afx[0].e], [13, 23, 18, 13, 15]);
});

test('effets audio : niveau conservé, traîne des échos, hauteur de la voix', () => {
  const rate = 48000, n = rate;
  // Une « voix » : fondamentale à 200 Hz et ses harmoniques (jusqu'à 4 kHz).
  const sig = () => { const x = new Float32Array(n); for (let i = 0; i < n; i++) { let v = 0; for (let h = 1; h <= 20; h++) v += Math.sin(2 * Math.PI * 200 * h * i / rate) / h; x[i] = i < n / 2 ? 0.15 * v : 0; } return x; };
  const rms = (a, s, e) => { let q = 0; for (let i = s; i < e; i++) q += a[i] * a[i]; return Math.sqrt(q / (e - s)); };
  for (const it of E.audioAll.filter((x) => x.id !== 'reverse')) {
    const x = sig();
    AFX.applyZones({ units: new Map() }, [{ id: 'z', fx: it.id, s: 0, e: 0.5 }], x, (i) => i / rate, rate);
    assert.ok(x.every(Number.isFinite), `pas de valeur invalide : ${it.id}`);
    const r = rms(x, 4800, 19200);
    assert.ok(r > 0.04 && r < 0.4, `volume raisonnable : ${it.id} (${r.toFixed(3)})`);
  }
  const e = sig();
  AFX.applyZones({ units: new Map() }, [{ id: 'z', fx: 'cathedral', s: 0, e: 0.5 }], e, (i) => i / rate, rate);
  assert.ok(rms(e, 26400, 36000) > 0.01, 'la réverbération continue après la zone');
  const p = new AFX.Pitch(rate, 12);
  let zc = 0, prev = 0;
  for (let i = 0; i < rate; i++) { const y = p.process(Math.sin(2 * Math.PI * 300 * i / rate)); if (i > rate / 2 && prev < 0 && y >= 0) zc++; prev = y; }
  assert.ok(Math.abs(zc * 2 - 600) < 30, `une octave plus haut : ${zc * 2} Hz`);
});

test('moteur de son : effet audio entendu sur la zone, son à l’envers, rien ailleurs', () => {
  const rate = 48000;
  const wav = path.join(dir, 'voix.wav');
  const x = new Float32Array(rate * 4);
  for (let i = 0; i < x.length; i++) x[i] = 0.2 * Math.sin(2 * Math.PI * 220 * i / rate) * (i / x.length);
  const w = new WavWriter(wav, rate); w.write(0, x); w.close();
  const eng = new Engine();
  const tr = (afx) => ({ id: 't', path: wav, gainDb: 0, silences: [], afx });
  const r = (afx, t0, key) => eng.render({ tracks: [tr(afx)], cuts: [], gaps: [], t0, frames: 4800, rate, key });
  const dry = r([], 1.5, 'a'), wet = r([{ id: 'z', fx: 'robot', s: 1, e: 2 }], 1.5, 'b');
  let d = 0; for (let i = 0; i < dry.length; i++) d += Math.abs(dry[i] - wet[i]);
  assert.ok(d / dry.length > 0.01, 'le robot transforme la zone');
  const out = r([{ id: 'z', fx: 'robot', s: 1, e: 2 }], 3, 'c'), ref = r([], 3, 'd');
  assert.deepStrictEqual([...out], [...ref], 'rien ne change hors de la zone');
  const rev = r([{ id: 'z', fx: 'reverse', s: 1, e: 3 }], 1.2, 'e');
  const fwd = r([], 2.7, 'f');
  // À 1,2 s on entend ce qui était à 2,8 s (lu à l'envers) : même niveau que vers 2,8 s.
  const lvl = (a) => Math.sqrt(a.reduce((q, v) => q + v * v, 0) / a.length);
  assert.ok(Math.abs(lvl(rev) - lvl(fwd)) < 0.02, `son à l'envers (${lvl(rev).toFixed(3)} / ${lvl(fwd).toFixed(3)})`);
  eng.closeAll();
});
