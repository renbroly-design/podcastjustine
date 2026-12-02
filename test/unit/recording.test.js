'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WavWriter, readWavInfo, BYTES } = require('../../app/lib/wav');
const { safeName, uniqueName, fileBase } = require('../../app/lib/naming');
const { RecordingSession, denoiseFiles } = require('../../app/lib/session');
const { tuneOpusSdp } = require('../../shared/sdp');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'acc-'));

function readSamples(file) {
  const fd = fs.openSync(file, 'r');
  const info = readWavInfo(fd);
  const buf = Buffer.alloc(info.dataBytes);
  fs.readSync(fd, buf, 0, info.dataBytes, info.dataOffset);
  fs.closeSync(fd);
  const out = new Float32Array(info.dataBytes / BYTES);
  for (let i = 0; i < out.length; i++) out[i] = buf.readIntLE(i * BYTES, BYTES) / 8388607;
  return { info, samples: out };
}

test('WAV 24 bits : en-tête, silence ajouté dans les trous, chevauchement ignoré', () => {
  const file = path.join(tmp(), 'a.wav');
  const w = new WavWriter(file, 48000);
  w.write(0, new Float32Array([0.5, -0.5]));
  w.write(5, new Float32Array([1, 1])); // trou de 3 échantillons
  w.write(6, new Float32Array([0.25, 0.25])); // chevauche 1 échantillon
  w.padTo(10);
  w.close();
  const { info, samples } = readSamples(file);
  assert.deepStrictEqual([info.format, info.channels, info.sampleRate, info.bits], [1, 1, 48000, 24]);
  assert.strictEqual(samples.length, 10);
  const r = Array.from(samples, (v) => Math.round(v * 100) / 100);
  assert.deepStrictEqual(r, [0.5, -0.5, 0, 0, 0, 1, 1, 0.25, 0, 0]);
});

test('WAV : valeurs hors limites et NaN écrêtées sans erreur', () => {
  const file = path.join(tmp(), 'b.wav');
  const w = new WavWriter(file);
  w.write(0, new Float32Array([2, -3, NaN]));
  w.close();
  const { samples } = readSamples(file);
  assert.ok(Math.abs(samples[0] - 1) < 1e-6);
  assert.ok(samples[1] < -0.9999);
  assert.strictEqual(samples[2], 0);
});

test('Noms de fichiers sûrs et uniques', () => {
  assert.strictEqual(safeName('  Marie Ève '), 'Marie-Ève');
  assert.strictEqual(safeName('a/b:c*?'), 'abc');
  assert.strictEqual(safeName('...'), 'Invite');
  const used = new Set();
  assert.strictEqual(uniqueName('Marc', used), 'Marc');
  assert.strictEqual(uniqueName('marc', used), 'marc-2');
  assert.match(fileBase(new Date(2026, 10, 29), 'Justine'), /^2026-11-29_AContreCliches_Justine$/);
});

test('Séance : pistes alignées, reconnexion sur la même piste, vidéos numérotées', () => {
  const s = new RecordingSession(tmp());
  assert.deepStrictEqual(s.openAudio('animatrice', 'Justine'), { key: 'animatrice', name: 'Justine' });
  s.openAudio('invite:marc', 'Marc');
  s.writeAudio('animatrice', 0, new Float32Array(100).fill(0.1));
  s.writeAudio('invite:marc', 40, new Float32Array(10).fill(0.2));
  // Marc se reconnecte : même clé, même fichier
  assert.strictEqual(s.openAudio('invite:marc', 'Marc').name, 'Marc');
  const v1 = s.openFile('video', 'mp4', 'Marc');
  const v2 = s.openFile('video', 'mp4', 'Marc');
  const m = s.openFile('mosaique', 'mp4', '');
  s.appendFile(v1, new Uint8Array([1, 2, 3]).buffer);
  const raw = s.finish(200);
  assert.strictEqual(raw.length, 2);
  for (const f of raw) assert.strictEqual(readSamples(f).samples.length, 200);
  const names = fs.readdirSync(s.dir).sort();
  assert.ok(names.some((n) => /_Justine_brut\.wav$/.test(n)));
  assert.ok(names.some((n) => /_Marc_brut\.wav$/.test(n)));
  assert.ok(names.some((n) => /_Marc_video\.mp4$/.test(n)));
  assert.ok(names.some((n) => /_Marc_video-2\.mp4$/.test(n)));
  assert.ok(names.some((n) => /_AContreCliches_mosaique\.mp4$/.test(n)));
  assert.ok(v1 !== v2 && m);
});

test('Filtre RNNoise : même durée que la piste brute, bruit réduit, voix alignée', async () => {
  const s = new RecordingSession(tmp());
  s.openAudio('x', 'Test');
  const N = 48000 * 4;
  const x = new Float32Array(N);
  let ph = 0;
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  for (let i = 0; i < N; i++) {
    const t = i / 48000;
    const f0 = 110 + 70 * Math.sin(2 * Math.PI * 0.37 * t) + 30 * Math.sin(2 * Math.PI * 1.9 * t);
    ph += (2 * Math.PI * f0) / 48000;
    const env = Math.max(0, Math.sin(2 * Math.PI * 2.1 * t + 1));
    let v = 0;
    for (let h = 1; h < 20; h++) v += Math.sin(h * ph + h * h) / h;
    x[i] = 0.5 * env * v + 0.03 * rnd(); // voix + souffle permanent
  }
  s.writeAudio('x', 0, x);
  const [raw] = s.finish(N);
  const [filtered] = await denoiseFiles([raw]);
  assert.match(filtered, /_Test_filtre\.wav$/);
  const a = readSamples(raw).samples;
  const b = readSamples(filtered).samples;
  assert.strictEqual(b.length, a.length);
  // Le souffle seul (passages sans voix) doit être nettement atténué.
  let noiseIn = 0; let noiseOut = 0;
  for (let i = 0; i < N; i++) {
    const t = i / 48000;
    if (Math.sin(2 * Math.PI * 2.1 * t + 1) < -0.5) { noiseIn += a[i] * a[i]; noiseOut += b[i] * b[i]; }
  }
  assert.ok(noiseOut < noiseIn * 0.5, `bruit ${noiseOut} vs ${noiseIn}`);
  // Alignement : la corrélation maximale doit être à moins de 1 ms (48 échantillons).
  let best = -Infinity; let bestD = 0;
  for (let d = -600; d <= 600; d += 2) {
    let sum = 0;
    for (let i = 48000; i < N - 48000; i += 3) sum += a[i] * b[i + d];
    if (sum > best) { best = sum; bestD = d; }
  }
  assert.ok(Math.abs(bestD) <= 48, 'décalage ' + bestD);
});

test('SDP : réglages Opus haute qualité ajoutés ou fusionnés', () => {
  const sdp = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1;usedtx=1\r\n';
  const out = tuneOpusSdp(sdp);
  assert.match(out, /a=fmtp:111 [^\r]*usedtx=0/);
  assert.match(out, /maxaveragebitrate=256000/);
  assert.strictEqual(out.match(/a=fmtp:111/g).length, 1);
  const noFmtp = tuneOpusSdp('m=audio 9 X 109\r\na=rtpmap:109 opus/48000/2\r\n');
  assert.match(noFmtp, /a=rtpmap:109 opus\/48000\/2\r\na=fmtp:109 /);
});

test('Mises à jour : comparaison des versions', () => {
  const { isNewer } = require('../../app/lib/updater');
  assert.ok(isNewer('v0.1.12', '0.1.9'));
  assert.ok(isNewer('0.2.0', '0.1.99'));
  assert.ok(!isNewer('v0.1.3', '0.1.3'));
  assert.ok(!isNewer('0.1.2', '0.1.10'));
});

test('Relais ExpressTURN : adresses construites depuis le serveur', () => {
  const { staticTurnUrls } = require('../../app/lib/cloudflare');
  assert.deepStrictEqual(staticTurnUrls('free.expressturn.com:3478'), ['turn:free.expressturn.com:3478?transport=udp', 'turn:free.expressturn.com:3478?transport=tcp']);
  assert.deepStrictEqual(staticTurnUrls('turn:relay1.expressturn.com'), ['turn:relay1.expressturn.com:3478?transport=udp', 'turn:relay1.expressturn.com:3478?transport=tcp']);
  assert.strictEqual(staticTurnUrls('pas un serveur'), null);
});

// Voix de synthèse (eSpeak, 22 050 Hz) rééchantillonnée à 48 kHz.
function loadVoice(name) {
  const buf = fs.readFileSync(path.join(__dirname, '..', 'fixtures', name));
  let pos = 12; let rate = 22050; let data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4); const len = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') rate = buf.readUInt32LE(pos + 12);
    if (id === 'data') { data = buf.subarray(pos + 8, pos + 8 + len); break; }
    pos += 8 + len + (len % 2);
  }
  const src = new Float32Array(data.length / 2);
  for (let i = 0; i < src.length; i++) src[i] = data.readInt16LE(i * 2) / 32768;
  const out = new Float32Array(Math.floor((src.length * 48000) / rate));
  for (let i = 0; i < out.length; i++) {
    const x = (i * rate) / 48000; const k = Math.floor(x); const f = x - k;
    out[i] = (src[k] || 0) * (1 - f) + (src[k + 1] || 0) * f;
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < out.length; i++) out[i] *= 0.5 / (peak || 1); // niveau d'une voix normale
  return out;
}

test("Filtre : l'écho d'un participant dans le micro d'un autre est atténué, sa propre voix conservée", async () => {
  const sr = 48000;
  const N = sr * 16;
  const anna = loadVoice('voix-a.wav'); // Anna parle de 0,5 s à ~7,8 s
  const bob = loadVoice('voix-b.wav'); // Bob parle de 9 s à ~15 s
  const A0 = sr * 0.5; const B0 = sr * 9;
  const d = Math.round(0.15 * sr); // l'écho arrive 150 ms plus tard (réseau + pièce)
  let seed = 11;
  const noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 0.006; };
  const a = new Float32Array(N); const b = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const va = i >= A0 && i - A0 < anna.length ? anna[i - A0] : 0;
    const vb = i >= B0 && i - B0 < bob.length ? bob[i - B0] : 0;
    const ea = i - d >= A0 && i - d - A0 < anna.length ? anna[i - d - A0] : 0;
    const eb = i - d >= B0 && i - d - B0 < bob.length ? bob[i - d - B0] : 0;
    a[i] = va + 0.12 * eb + noise(); // micro d'Anna : sa voix + écho de Bob (-18 dB)
    b[i] = vb + 0.12 * ea + noise(); // micro de Bob : sa voix + écho d'Anna (-18 dB)
  }
  const s = new RecordingSession(tmp());
  s.openAudio('a', 'Anna');
  s.openAudio('b', 'Bob');
  s.writeAudio('a', 0, a);
  s.writeAudio('b', 0, b);
  const raws = s.finish(N);
  const outs = await denoiseFiles(raws);
  const fb = readSamples(outs.find((p) => /_Bob_filtre/.test(p))).samples;
  const rb = readSamples(raws.find((p) => /_Bob_brut/.test(p))).samples;
  const energy = (x, from, to) => { let e = 0; for (let i = Math.round(from * sr); i < Math.round(to * sr); i++) e += x[i] * x[i]; return e; };
  const echoDb = 10 * Math.log10(energy(fb, 1, 7.5) / energy(rb, 1, 7.5));
  const ownDb = 10 * Math.log10(energy(fb, 9.2, 14.8) / energy(rb, 9.2, 14.8));
  // La piste filtrée est aussi normalisée : on compare l'écho à la voix de Bob sur la même piste.
  const rel = echoDb - ownDb;
  console.log(`    écho d'Anna sur la piste de Bob : ${rel.toFixed(1)} dB par rapport à la voix de Bob (gain de normalisation ${ownDb.toFixed(1)} dB)`);
  assert.ok(rel < -12, `écho atténué de ${rel.toFixed(1)} dB seulement`);
});

test('Sonie : mesure conforme à BS.1770 (sinus 1 kHz à -20 dBFS = -23 LUFS)', () => {
  const { LoudnessMeter } = require('../../app/lib/loudness');
  const sr = 48000;
  const m = new LoudnessMeter(sr);
  const x = new Float32Array(sr * 5);
  for (let i = 0; i < x.length; i++) x[i] = 0.1 * Math.sin((2 * Math.PI * 1000 * i) / sr);
  m.push(x);
  const l = m.integrated();
  assert.ok(Math.abs(l - -23.01) < 0.1, 'mesuré ' + l);
  assert.strictEqual(new LoudnessMeter(sr).integrated(), -Infinity);
});

test('Volume : voix faible normalisée à -16 LUFS, aucun pic au-dessus de -1 dBFS', async () => {
  const { LoudnessMeter, CEILING } = require('../../app/lib/loudness');
  const sr = 48000;
  const va = loadVoice('voix-a.wav');
  const vb = loadVoice('voix-b.wav');
  const N = va.length + vb.length + sr * 2;
  const B0 = va.length + sr; // chacun parle à son tour, comme dans une vraie conversation
  const quiet = new Float32Array(N);
  for (let i = 0; i < va.length; i++) quiet[i + sr / 2] = va[i] * 0.08; // micro très faible (-22 dB)
  const loud = new Float32Array(N);
  for (let i = 0; i < vb.length; i++) loud[i + B0] = Math.max(-1, Math.min(1, vb[i] * 1.9)); // micro trop fort
  const s = new RecordingSession(tmp());
  s.openAudio('q', 'Faible');
  s.openAudio('l', 'Fort');
  s.writeAudio('q', 0, quiet);
  s.writeAudio('l', 0, loud);
  const raws = s.finish(N);
  const outs = await denoiseFiles(raws);
  for (const out of outs) {
    const y = readSamples(out).samples;
    const m = new LoudnessMeter(sr);
    m.push(y);
    const l = m.integrated();
    let peak = 0;
    for (const v of y) peak = Math.max(peak, Math.abs(v));
    console.log(`    ${path.basename(out)} : ${l.toFixed(1)} LUFS, crête ${(20 * Math.log10(peak)).toFixed(2)} dBFS`);
    assert.ok(Math.abs(l - -16) < 1, 'sonie ' + l);
    assert.ok(peak <= CEILING + 1e-6, 'crête ' + peak);
  }
});

test("Arrêt brutal (ordinateur redémarré de force) : séance retrouvée et réparée au démarrage", () => {
  const { repairInterrupted, MARKER } = require('../../app/lib/session');
  const base = tmp();
  const s = new RecordingSession(base);
  s.openAudio('a', 'Justine');
  s.openAudio('b', 'Théo');
  const block = new Float32Array(48000).fill(0.25);
  for (let i = 0; i < 7; i++) s.writeAudio('a', i * 48000, block); // 7 s
  for (let i = 0; i < 4; i++) s.writeAudio('b', i * 48000, block); // 4 s, puis plus rien
  // L'app est tuée : pas de finish(), les en-têtes datent de la dernière mise à jour (toutes les 5 s).
  assert.ok(fs.existsSync(path.join(s.dir, MARKER)));
  const fixed = repairInterrupted(base);
  assert.strictEqual(fixed.length, 1);
  assert.strictEqual(fs.existsSync(path.join(s.dir, MARKER)), false);
  for (const p of fixed[0].raw) {
    const { samples } = readSamples(p);
    assert.strictEqual(samples.length, 7 * 48000, path.basename(p));
  }
  assert.strictEqual(repairInterrupted(base).length, 0); // une seule fois
});
