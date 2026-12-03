// Export du montage : pistes séparées et/ou piste fusionnée (podcast), dans le format choisi
// (WAV, FLAC, MP3, AAC, Opus), en mono, stéréo, stéréo avec placement des voix ou binaural 3D,
// avec normalisation du volume (LUFS) et limiteur, fondus, informations du fichier, couverture,
// chapitres et liste des chapitres pour YouTube. Encodage par FFmpeg (intégré à l'app).
// Les exports passent dans une file d'attente : on peut continuer à travailler pendant ce temps.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Engine } = require('./engine');
const { addPanned, BinauralSource } = require('./spatial');
const { LoudnessMeter, combinedIntegrated, normalizationGain, StreamLimiter, CEILING } = require('../loudness');

const RATE = 48000;
const CHUNK = RATE * 5;

const FORMATS = {
  mp3: { ext: 'mp3', label: 'MP3', chapters: true, cover: true },
  m4a: { ext: 'm4a', label: 'AAC (M4A)', chapters: true, cover: true },
  wav: { ext: 'wav', label: 'WAV', chapters: false, cover: false },
  flac: { ext: 'flac', label: 'FLAC', chapters: true, cover: true },
  opus: { ext: 'opus', label: 'Opus', chapters: true, cover: false },
};

// Taille estimée d'un fichier (octets), large, pour vérifier l'espace disque.
function estimateBytes(s, seconds, channels) {
  const rate = Number(s.rate) || RATE;
  const q = String(s.quality);
  let bps;
  if (s.format === 'wav') bps = rate * channels * (({ 16: 2, 24: 3, 32: 4 })[q] || 3);
  else if (s.format === 'flac') bps = rate * channels * (q === '16' ? 2 : 3) * 0.7;
  else if (q.startsWith('V')) bps = 320000 / 8;
  else bps = (Number(q) || 320) * 1000 / 8;
  return bps * seconds * 1.15 + 2 * 1048576;
}

// Chemin de FFmpeg (dans l'app installée, il est hors de l'archive asar).
function ffmpegPath() {
  let p = process.env.FFMPEG_BIN || require('ffmpeg-static');
  if (p) p = p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
  return p;
}

function uniqueFile(dir, base, ext) {
  const clean = base.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'export';
  let f = path.join(dir, `${clean}.${ext}`);
  let i = 2;
  while (fs.existsSync(f)) f = path.join(dir, `${clean} (${i++}).${ext}`);
  return f;
}

function ffmetaEscape(s) { return String(s).replace(/([=;#\\\n])/g, '\\$1'); }

function clockYouTube(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

// Liste « 00:00 Titre » pour la description YouTube, avec les règles de YouTube vérifiées.
function youtubeChapters(chapters, total) {
  const list = chapters.slice().sort((a, b) => a.t - b.t);
  const warnings = [];
  if (list.length && list[0].t > 0.5) { list.unshift({ t: 0, title: 'Début' }); warnings.push('Un chapitre « Début » à 00:00 a été ajouté : YouTube exige que la liste commence à 00:00.'); }
  if (list.length) list[0].t = 0;
  if (list.length < 3) warnings.push(`YouTube demande au moins 3 chapitres (il y en a ${list.length}) : sinon ils ne s'afficheront pas.`);
  for (let i = 0; i < list.length; i++) {
    const end = i + 1 < list.length ? list[i + 1].t : total;
    if (end - list[i].t < 10) warnings.push(`Le chapitre « ${list[i].title} » dure moins de 10 secondes : YouTube l'exige d'au moins 10 secondes.`);
  }
  return { text: list.map((c) => `${clockYouTube(c.t)} ${c.title}`).join('\n'), warnings };
}

function ffmpegArgs(s, file, meta, metaFile, cover, channels) {
  const args = ['-hide_banner', '-nostdin', '-y', '-f', 'f32le', '-ar', String(RATE), '-ac', String(channels), '-i', 'pipe:0'];
  let next = 1;
  let metaIndex = -1, coverIndex = -1;
  if (metaFile) { args.push('-f', 'ffmetadata', '-i', metaFile); metaIndex = next++; }
  if (cover) { args.push('-i', cover); coverIndex = next++; }
  args.push('-map', '0:a');
  if (coverIndex >= 0) args.push('-map', `${coverIndex}:v`, '-c:v', /\.png$/i.test(cover) ? 'png' : 'mjpeg', '-disposition:v', 'attached_pic', '-metadata:s:v', 'title=Couverture', '-metadata:s:v', 'comment=Cover (front)');
  if (metaIndex >= 0) args.push('-map_metadata', String(metaIndex), '-map_chapters', String(metaIndex));
  const rate = s.format === 'opus' ? 48000 : Number(s.rate) || RATE;
  if (rate !== RATE) args.push('-af', 'aresample=resampler=soxr:precision=28');
  args.push('-ar', String(rate));
  switch (s.format) {
    case 'mp3':
      if (String(s.quality).startsWith('V')) args.push('-c:a', 'libmp3lame', '-q:a', String(s.quality).slice(1));
      else args.push('-c:a', 'libmp3lame', '-b:a', `${s.quality}k`);
      args.push('-id3v2_version', '3', '-write_xing', '1');
      break;
    case 'm4a': args.push('-c:a', 'aac', '-b:a', `${s.quality}k`, '-movflags', '+faststart'); break;
    case 'flac': args.push('-c:a', 'flac', '-compression_level', '5', '-sample_fmt', String(s.quality) === '16' ? 's16' : 's32'); if (String(s.quality) === '24') args.push('-bits_per_raw_sample', '24'); break;
    case 'opus': args.push('-c:a', 'libopus', '-b:a', `${s.quality}k`, '-f', 'ogg'); break;
    default: args.push('-c:a', { 16: 'pcm_s16le', 24: 'pcm_s24le', 32: 'pcm_f32le' }[s.quality] || 'pcm_s24le');
  }
  // Informations du fichier passées aussi en direct (WAV et formats sans fichier de métadonnées).
  for (const [k, v] of Object.entries(meta)) if (v) args.push('-metadata', `${k}=${v}`);
  args.push(file);
  return args;
}

class ExportQueue {
  constructor({ resolvePath, onStatus, log }) {
    this.resolvePath = resolvePath;
    this.onStatus = onStatus;
    this.log = log;
    this.jobs = [];
    this.running = null;
    this.nextId = 1;
  }

  add(job) {
    const j = { ...job, id: this.nextId++, state: 'queued', results: [] };
    this.jobs.push(j);
    this.status(j, { state: 'queued' });
    this.pump();
    return j.id;
  }

  cancel(id) {
    const j = this.jobs.find((x) => x.id === id);
    if (!j) return;
    j.canceled = true;
    if (j.proc) { try { j.proc.kill('SIGKILL'); } catch (e) { /* déjà fini */ } }
    if (j.state === 'queued') this.status(j, { state: 'canceled' });
  }

  status(j, extra) {
    Object.assign(j, extra);
    this.onStatus({
      id: j.id, label: j.label, state: j.state, phase: j.phase, ratio: j.ratio || 0, eta: j.eta,
      current: j.current, results: j.results, message: j.message, youtube: j.youtube, dir: j.dir,
    });
  }

  async pump() {
    if (this.running) return;
    const j = this.jobs.find((x) => x.state === 'queued' && !x.canceled);
    if (!j) return;
    this.running = j;
    try {
      await this.run(j);
      if (j.canceled) this.status(j, { state: 'canceled', message: 'Export annulé.' });
      else this.status(j, { state: 'done', ratio: 1 });
    } catch (e) {
      if (j.canceled) this.status(j, { state: 'canceled', message: 'Export annulé.' });
      else { this.log(`export en erreur : ${e.message}`); this.status(j, { state: 'error', message: e.message }); }
    } finally {
      this.running = null;
      setImmediate(() => this.pump());
    }
  }

  // ---------- Rendu d'une sortie ----------
  // Renvoie une fonction qui rend [t, t + frames/RATE) du montage, entrelacé sur `channels` canaux.
  makeSource(j, out) {
    const engine = new Engine();
    const s = j.settings;
    const tracks = out.trackIds.map((id) => j.tracks.find((t) => t.id === id)).filter(Boolean)
      .map((t) => ({ ...t, path: (j.resolvePath || this.resolvePath)(t.file) }));
    const mode = out.channels || s.channels;
    const placements = out.placements || j.placements;
    const channels = mode === 'mono' ? 1 : 2;
    const binaural = mode === 'binaural' ? tracks.map((t) => new BinauralSource((placements[t.id] || 0), RATE)) : null;
    const fadeIn = Number(s.fadeIn) || 0, fadeOut = Number(s.fadeOut) || 0;
    const total = j.t1 - j.t0;
    const render = (t, frames) => {
      const out2 = new Float32Array(frames * channels);
      if (mode === 'mono' || mode === 'stereo') {
        const mono = engine.render({ tracks, cuts: j.cuts, t0: t, frames, rate: RATE });
        if (channels === 1) out2.set(mono);
        else for (let i = 0; i < frames; i++) { out2[2 * i] = mono[i]; out2[2 * i + 1] = mono[i]; }
      } else {
        tracks.forEach((tr, k) => {
          const mono = engine.render({ tracks: [tr], cuts: j.cuts, t0: t, frames, rate: RATE });
          if (binaural) binaural[k].addTo(out2, mono);
          else addPanned(out2, mono, (placements[tr.id] || 0) / 100);
        });
      }
      // Fondus d'entrée et de sortie.
      if (fadeIn || fadeOut) {
        for (let i = 0; i < frames; i++) {
          const pos = t - j.t0 + i / RATE;
          let g = 1;
          if (fadeIn && pos < fadeIn) g = Math.min(g, pos / fadeIn);
          if (fadeOut && pos > total - fadeOut) g = Math.min(g, Math.max(0, (total - pos) / fadeOut));
          if (g < 1) for (let c = 0; c < channels; c++) out2[i * channels + c] *= g * g;
        }
      }
      return out2;
    };
    return { render, channels, close: () => engine.closeAll() };
  }

  async measure(src, channels, j, onProgress) {
    const meters = Array.from({ length: channels }, () => new LoudnessMeter(RATE));
    const total = Math.round((j.t1 - j.t0) * RATE);
    const ch = new Float32Array(CHUNK);
    for (let done = 0; done < total && !j.canceled; done += CHUNK) {
      const n = Math.min(CHUNK, total - done);
      const x = src.render(j.t0 + done / RATE, n);
      for (let c = 0; c < channels; c++) {
        for (let i = 0; i < n; i++) ch[i] = x[i * channels + c];
        meters[c].push(n === CHUNK ? ch : ch.subarray(0, n));
      }
      onProgress(Math.min(1, (done + n) / total));
      await new Promise((ok) => setImmediate(ok)); // laisse respirer l'app pendant le calcul
    }
    return combinedIntegrated(meters);
  }

  async run(j) {
    const s = j.settings;
    const fmt = FORMATS[s.format] || FORMATS.mp3;
    fs.mkdirSync(j.dir, { recursive: true });
    const total = j.t1 - j.t0;
    // Espace disque : estimation large d'après le débit.
    let free = Infinity;
    try { const st = fs.statfsSync(j.dir); free = st.bavail * st.bsize; } catch (e) { /* inconnu */ }
    const need = j.outputs.reduce((sum, o) => sum + estimateBytes(s, total, (o.channels || s.channels) === 'mono' ? 1 : 2), 0);
    if (free < need) throw new Error(`Espace disque insuffisant : il faut environ ${Math.ceil(need / 1048576)} Mo, il reste ${Math.floor(free / 1048576)} Mo.`);

    const metaTmp = path.join(os.tmpdir(), `acc-export-${process.pid}-${j.id}.txt`);
    const started = Date.now();
    const steps = j.outputs.length * (s.loudness === 'none' ? 2 : 3);
    let step = 0;
    const progress = (phase, r, current) => {
      const ratio = (step + r) / steps;
      const elapsed = (Date.now() - started) / 1000;
      const eta = ratio > 0.03 ? Math.max(0, elapsed / ratio - elapsed) : undefined;
      const now = Date.now();
      if (!j.lastReport || now - j.lastReport > 250 || r >= 1) { j.lastReport = now; this.status(j, { state: 'running', phase, ratio, eta, current }); }
    };

    for (const out of j.outputs) {
      if (j.canceled) break;
      const file = uniqueFile(j.dir, out.fileBase, fmt.ext);
      const src = this.makeSource(j, out);
      try {
        // 1. Mesure du volume (sonie).
        let gain = 1, before = null;
        if (s.loudness !== 'none') {
          before = await this.measure(src, src.channels, j, (r) => progress('mesure', r, out.label));
          gain = normalizationGain(before, Number(s.loudness));
          step++;
        }
        if (j.canceled) break;
        // Reprendre le rendu depuis le début (états du binaural remis à zéro).
        src.close();
        const src2 = this.makeSource(j, out);
        // 2. Encodage.
        const meta = {
          title: out.kind === 'mix' ? j.meta.title : `${j.meta.title} - ${out.label}`,
          artist: j.meta.artist, album_artist: j.meta.artist, album: j.meta.album, track: j.meta.episode,
          date: j.meta.year, comment: j.meta.description, description: j.meta.description, genre: 'Podcast', encoder: 'À contre clichés Studio',
        };
        let metaFile = null;
        const chapters = fmt.chapters ? j.chapters : [];
        if (chapters.length || Object.values(meta).some(Boolean)) {
          const lines = [';FFMETADATA1'];
          for (const [k, v] of Object.entries(meta)) if (v) lines.push(`${k}=${ffmetaEscape(v)}`);
          const list = chapters.slice().sort((a, b) => a.t - b.t);
          list.forEach((c, i) => {
            const end = i + 1 < list.length ? list[i + 1].t : total;
            lines.push('[CHAPTER]', 'TIMEBASE=1/1000', `START=${Math.round(c.t * 1000)}`, `END=${Math.round(end * 1000)}`, `title=${ffmetaEscape(c.title)}`);
          });
          fs.writeFileSync(metaTmp, lines.join('\n') + '\n');
          metaFile = metaTmp;
        }
        const cover = fmt.cover && j.meta.cover && fs.existsSync(j.meta.cover) ? j.meta.cover : null;
        const args = ffmpegArgs(s, file, meta, metaFile, cover, src2.channels);
        const limiter = new StreamLimiter(src2.channels, RATE, CEILING, gain);
        const after = Array.from({ length: src2.channels }, () => new LoudnessMeter(RATE));
        const feedMeter = (x) => {
          const n = x.length / src2.channels;
          for (let c = 0; c < src2.channels; c++) {
            const a = new Float32Array(n);
            for (let i = 0; i < n; i++) a[i] = x[i * src2.channels + c];
            after[c].push(a);
          }
        };
        await new Promise((resolve, reject) => {
          const proc = spawn(ffmpegPath(), args, { stdio: ['pipe', 'ignore', 'pipe'] });
          j.proc = proc;
          let err = '';
          proc.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
          proc.on('error', reject);
          proc.on('close', (code) => {
            j.proc = null;
            if (j.canceled) { try { fs.unlinkSync(file); } catch (e) { /* rien à effacer */ } reject(new Error('annulé')); return; }
            if (code === 0) resolve(); else reject(new Error(`FFmpeg a échoué (code ${code}) : ${err.split('\n').filter(Boolean).slice(-3).join(' / ')}`));
          });
          proc.stdin.on('error', () => { /* FFmpeg arrêté : l'erreur est donnée par « close » */ });
          const totalFrames = Math.round(total * RATE);
          let done = 0;
          const write = (buf) => new Promise((ok) => {
            if (proc.stdin.destroyed) { ok(); return; }
            const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
            if (proc.stdin.write(b)) ok(); else proc.stdin.once('drain', ok);
          });
          (async () => {
            while (done < totalFrames && !j.canceled) {
              const n = Math.min(CHUNK, totalFrames - done);
              const x = limiter.process(src2.render(j.t0 + done / RATE, n));
              feedMeter(x);
              await write(x);
              done += n;
              progress('encodage', done / totalFrames, out.label);
              await new Promise((ok) => setImmediate(ok));
            }
            if (!j.canceled) { const tail = limiter.flush(); feedMeter(tail); await write(tail); }
            proc.stdin.end();
          })().catch(reject);
        });
        step++;
        src2.close();
        // 3. Vérification : relire le fichier produit et contrôler sa durée.
        const dur = await this.verify(file, j, (r) => progress('vérification', r, out.label), total);
        step++;
        const res = {
          file, label: out.label, duration: dur, expected: total,
          lufs: combinedIntegrated(after), measuredBefore: before, peakDb: 20 * Math.log10(limiter.peak || 1e-9),
          size: fs.statSync(file).size, ok: Math.abs(dur - total) < 0.6,
        };
        j.results.push(res);
        this.log(`export : ${file} (${res.duration.toFixed(1)} s, ${Number.isFinite(res.lufs) ? res.lufs.toFixed(1) : '-'} LUFS, crête ${res.peakDb.toFixed(1)} dB)`);
        this.status(j, {});
      } finally {
        try { src.close(); } catch (e) { /* déjà fermé */ }
      }
    }
    try { fs.unlinkSync(metaTmp); } catch (e) { /* pas de fichier */ }
    const ytList = j.youtubeChapters || j.chapters;
    if (j.youtubeList && ytList.length && !j.canceled) {
      const yt = youtubeChapters(ytList, total);
      const f = uniqueFile(j.dir, `${j.baseName} - chapitres YouTube`, 'txt');
      fs.writeFileSync(f, yt.text + '\n');
      j.youtube = { ...yt, file: f };
    }
  }

  verify(file, j, onProgress, expected) {
    return new Promise((resolve) => {
      const proc = spawn(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', file, '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
      j.proc = proc;
      let last = 0, buf = '';
      proc.stderr.on('data', (d) => {
        buf = (buf + d).slice(-2000);
        const m = [...buf.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)].pop();
        if (m) { last = +m[1] * 3600 + +m[2] * 60 + +m[3]; onProgress(Math.min(1, last / Math.max(1, expected))); }
      });
      proc.on('close', () => { j.proc = null; onProgress(1); resolve(last); });
      proc.on('error', () => resolve(0));
    });
  }
}

module.exports = { ExportQueue, youtubeChapters, ffmpegPath, FORMATS, uniqueFile, ffmpegArgs, estimateBytes };
