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
const { Timeline } = require('../../../shared/timeline');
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

const { ffmpegPath } = require('./ffmpeg');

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

// Chemins absolus d'une piste (fichier, versions brute et filtrée).
function resolveTrack(t, resolve) {
  const out = { ...t, path: resolve(t.file) };
  if (t.variants) out.variants = { filtre: t.variants.filtre ? resolve(t.variants.filtre) : null, brut: t.variants.brut ? resolve(t.variants.brut) : null };
  return out;
}

// Réglages de l'encodeur vidéo : la puce vidéo si elle est disponible et demandée, sinon logiciel.
function videoEncoderArgs(codec, q, hw, available, height, mbps) {
  if (codec === 'vp9') return { name: 'libvpx-vp9', args: ['-c:v', 'libvpx-vp9', '-crf', String([24, 32, 38][q]), '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4'] };
  const h265 = codec === 'h265';
  const pref = h265 ? ['hevc_videotoolbox', 'hevc_nvenc', 'hevc_qsv', 'hevc_amf'] : ['h264_videotoolbox', 'h264_nvenc', 'h264_qsv', 'h264_amf'];
  const tag = h265 ? ['-tag:v', 'hvc1'] : [];
  if (hw) {
    for (const e of pref) {
      if (!available.has(e)) continue;
      if (/videotoolbox/.test(e)) return { name: e, args: ['-c:v', e, '-b:v', `${mbps}M`, ...tag] };
      if (/nvenc/.test(e)) return { name: e, args: ['-c:v', e, '-preset', 'p5', '-rc', 'vbr', '-cq', String([19, 24, 29][q]), '-b:v', '0', ...tag] };
      if (/qsv/.test(e)) return { name: e, args: ['-c:v', e, '-global_quality', String([20, 25, 30][q]), ...tag] };
      return { name: e, args: ['-c:v', e, '-b:v', `${mbps}M`, ...tag] };
    }
  }
  if (h265) return { name: 'libx265', args: ['-c:v', 'libx265', '-preset', 'medium', '-crf', String([20, 26, 30][q]), ...tag] };
  return { name: 'libx264', args: ['-c:v', 'libx264', '-preset', 'medium', '-crf', String([18, 23, 28][q])] };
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
      if (j.video) await this.runVideo(j); else await this.run(j);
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
      .map((t) => resolveTrack(t, j.resolvePath || this.resolvePath));
    const mode = out.channels || s.channels;
    const placements = out.placements || j.placements;
    const channels = mode === 'mono' ? 1 : 2;
    const binaural = mode === 'binaural' ? tracks.map((t) => new BinauralSource((placements[t.id] || 0), RATE)) : null;
    const fadeIn = Number(s.fadeIn) || 0, fadeOut = Number(s.fadeOut) || 0;
    const total = j.t1 - j.t0;
    const render = (t, frames) => {
      const out2 = new Float32Array(frames * channels);
      if (mode === 'mono' || mode === 'stereo') {
        const mono = engine.render({ tracks, cuts: j.cuts, gaps: j.gaps, t0: t, frames, rate: RATE, key: 'export' });
        if (channels === 1) out2.set(mono);
        else for (let i = 0; i < frames; i++) { out2[2 * i] = mono[i]; out2[2 * i + 1] = mono[i]; }
      } else {
        tracks.forEach((tr, k) => {
          const mono = engine.render({ tracks: [tr], cuts: j.cuts, gaps: j.gaps, t0: t, frames, rate: RATE, key: 'export' });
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

  // ---------- Export vidéo ----------
  // La vidéo d'origine est découpée selon les coupes du montage (filtres « trim » + « concat »),
  // et le son vient du moteur du montage (son d'origine, piste fusionnée, mélange ou aucun).
  async runVideo(j) {
    const media = require('./media');
    const v = j.video;
    const s = j.settings;
    fs.mkdirSync(j.dir, { recursive: true });
    const total = j.t1 - j.t0;
    const ext = { mp4: 'mp4', mov: 'mov', webm: 'webm' }[v.container] || 'mp4';
    const out = j.outputs[0];
    const file = uniqueFile(j.dir, out.fileBase, ext);
    const outH = v.resolution === 'source' ? (v.height || 720) : Number(v.resolution);
    const q = { high: 0, medium: 1, light: 2 }[v.quality] ?? 1;
    const mbps = (outH >= 1000 ? [8, 5, 3] : outH >= 700 ? [5, 3, 1.8] : [2.5, 1.5, 0.9])[q];
    let free = Infinity;
    try { const st = fs.statfsSync(j.dir); free = st.bavail * st.bsize; } catch (e) { /* inconnu */ }
    const need = (mbps * 1.3 * 1e6 / 8 + 192000 / 8) * total + 5 * 1048576;
    if (free < need) throw new Error(`Espace disque insuffisant : il faut environ ${Math.ceil(need / 1048576)} Mo, il reste ${Math.floor(free / 1048576)} Mo.`);

    const segs = Timeline.segments(j.t0, j.t1, Timeline.normalize(j.cuts || []));
    if (!segs.length) throw new Error('La partie à exporter est vide.');
    const fps = Math.max(10, Math.min(60, Math.round(v.fps) || 30));
    // Taille de sortie (paire) : hauteur choisie, largeur selon la vidéo principale.
    const aspect = v.width && v.height ? v.width / v.height : 16 / 9;
    const H = Math.round(outH / 2) * 2;
    const W = Math.round((H * aspect) / 2) * 2;
    // Morceaux d'image : la vidéo principale, et pendant un passage inséré, la vidéo insérée,
    // une image ou une couleur (fond choisi pour un son inséré).
    const gaps = (j.gaps || []).slice().sort((a, b) => a.s - b.s);
    const base = { offset: v.offset || 0 };
    const pieces = [];
    for (const g of segs) {
      let s = g.src0;
      const cutPoints = [g.src0, g.src1];
      for (const gp of gaps) { if (gp.s > g.src0 && gp.s < g.src1) cutPoints.push(gp.s); if (gp.e > g.src0 && gp.e < g.src1) cutPoints.push(gp.e); }
      const pts = [...new Set(cutPoints)].sort((a, b) => a - b);
      for (let k = 0; k + 1 < pts.length; k++) {
        const a = pts[k], b = pts[k + 1];
        s = a;
        const gap = Timeline.inGap((a + b) / 2, gaps);
        if (!gap) {
          // Vidéo principale (noir si elle ne couvre pas ce passage).
          const ps = Timeline.trackPieces(base, a, b, gaps, v.duration || 1e9);
          let cur = a;
          for (const p of ps) {
            if (p.s0 > cur + 1e-3) pieces.push({ kind: 'color', color: 'black', len: p.s0 - cur });
            pieces.push({ kind: 'base', f0: p.f0, len: p.s1 - p.s0 });
            cur = p.s1;
          }
          if (b > cur + 1e-3) pieces.push({ kind: 'color', color: 'black', len: b - cur });
        } else {
          const fill = (v.gapFills || []).find((f) => Math.abs(f.s - gap.s) < 1e-3) || { kind: 'color', color: 'black' };
          if (fill.kind === 'video') {
            const f0 = a - fill.anchor;
            pieces.push({ kind: 'clip', path: fill.path, f0, len: b - a, fadeIn: fill.fadeIn && f0 < 1e-3 ? fill.fadeIn : 0, fadeOut: fill.fadeOut && Math.abs(f0 + (b - a) - fill.duration) < 0.05 ? fill.fadeOut : 0 });
          } else if (fill.kind === 'image' && fill.path) pieces.push({ kind: 'image', path: fill.path, len: b - a });
          else pieces.push({ kind: 'color', color: fill.color || 'black', len: b - a });
        }
      }
      void s;
    }
    const inputs = [v.path];
    const inputIndex = (pth) => { let i = inputs.indexOf(pth); if (i < 0) { inputs.push(pth); i = inputs.length - 1; } return i; };
    const norm = `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p`;
    const lines = [];
    pieces.forEach((pc, i) => {
      const len = pc.len.toFixed(4);
      if (pc.kind === 'base') lines.push(`[0:v]trim=start=${pc.f0.toFixed(4)}:duration=${len},setpts=PTS-STARTPTS,${norm}[p${i}]`);
      else if (pc.kind === 'clip') {
        const fx = [];
        if (pc.fadeIn) fx.push(`fade=t=in:st=0:d=${pc.fadeIn}`);
        if (pc.fadeOut) fx.push(`fade=t=out:st=${Math.max(0, pc.len - pc.fadeOut).toFixed(3)}:d=${pc.fadeOut}`);
        lines.push(`[${inputIndex(pc.path)}:v]trim=start=${pc.f0.toFixed(4)}:duration=${len},setpts=PTS-STARTPTS,${norm}${fx.length ? ',' + fx.join(',') : ''}[p${i}]`);
      } else if (pc.kind === 'image') lines.push(`[${inputIndex('IMG:' + pc.path)}:v]trim=duration=${len},setpts=PTS-STARTPTS,${norm}[p${i}]`);
      else lines.push(`color=c=${String(pc.color).replace(/[^#\w]/g, '')}:s=${W}x${H}:r=${fps}:d=${len},format=yuv420p,setsar=1[p${i}]`);
    });
    const graph = lines.join(';\n') + `;\n${pieces.map((_, i) => `[p${i}]`).join('')}concat=n=${pieces.length}:v=1:a=0[vout]`;
    const graphFile = path.join(os.tmpdir(), `acc-video-${process.pid}-${j.id}.txt`);
    fs.writeFileSync(graphFile, graph);

    const withAudio = v.sound !== 'none';
    const audioIds = v.sound === 'original' ? [v.trackId] : v.sound === 'mix' ? v.mixIds : v.sound === 'both' ? [v.trackId, ...v.mixIds] : [];
    const srcSpec = { trackIds: audioIds.filter(Boolean), channels: s.channels };
    const started = Date.now();
    const steps = withAudio && s.loudness !== 'none' ? 2 : 1;
    let step = 0;
    const progress = (phase, r) => {
      const ratio = (step + r) / steps;
      const el = (Date.now() - started) / 1000;
      const eta = ratio > 0.02 ? Math.max(0, el / ratio - el) : undefined;
      const now = Date.now();
      if (!j.lastReport || now - j.lastReport > 300 || r >= 1) { j.lastReport = now; this.status(j, { state: 'running', phase, ratio, eta, current: out.label }); }
    };
    let gain = 1, before = null;
    if (withAudio && s.loudness !== 'none') {
      const src = this.makeSource(j, srcSpec);
      before = await this.measure(src, src.channels, j, (r) => progress('mesure', r));
      src.close();
      gain = normalizationGain(before, Number(s.loudness));
      step++;
    }
    if (j.canceled) return;

    const meta = { title: j.meta.title, artist: j.meta.artist, album: j.meta.album, comment: j.meta.description, description: j.meta.description, date: j.meta.year, encoder: 'À contre clichés Studio' };
    let metaFile = null;
    if (j.chapters.length) {
      metaFile = path.join(os.tmpdir(), `acc-vmeta-${process.pid}-${j.id}.txt`);
      const list = j.chapters.slice().sort((a, b) => a.t - b.t);
      const lines = [';FFMETADATA1'];
      list.forEach((c, i) => {
        const end = i + 1 < list.length ? list[i + 1].t : total;
        lines.push('[CHAPTER]', 'TIMEBASE=1/1000', `START=${Math.round(c.t * 1000)}`, `END=${Math.round(end * 1000)}`, `title=${ffmetaEscape(c.title)}`);
      });
      fs.writeFileSync(metaFile, lines.join('\n') + '\n');
    }
    const available = media.detectEncoders();
    const attempt = async (useHw) => {
      const enc = videoEncoderArgs(v.codec, q, useHw, available, outH, mbps);
      j.encoder = enc.name;
      const channels = s.channels === 'mono' ? 1 : 2;
      const args = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats'];
      // Entrées vidéo (principale, vidéos insérées, images fixes en boucle).
      for (const inp of inputs) {
        if (inp.startsWith('IMG:')) args.push('-loop', '1', '-t', String(Math.ceil(total + 1)), '-i', inp.slice(4));
        else args.push('-i', inp);
      }
      const audioIndex = inputs.length;
      if (withAudio) args.push('-f', 'f32le', '-ar', String(RATE), '-ac', String(channels), '-i', 'pipe:0');
      const metaIndex = metaFile ? audioIndex + (withAudio ? 1 : 0) : -1;
      if (metaFile) args.push('-f', 'ffmetadata', '-i', metaFile);
      args.push('-filter_complex_script', graphFile, '-map', '[vout]');
      if (withAudio) args.push('-map', `${audioIndex}:a`);
      if (metaIndex >= 0) args.push('-map_chapters', String(metaIndex));
      args.push(...enc.args);
      if (withAudio) args.push(...(ext === 'webm' ? ['-c:a', 'libopus', '-b:a', '160k'] : ['-c:a', 'aac', '-b:a', '192k']), '-ar', '48000');
      if (ext !== 'webm') args.push('-movflags', '+faststart');
      for (const [k, val] of Object.entries(meta)) if (val) args.push('-metadata', `${k}=${val}`);
      args.push(file);
      const src = withAudio ? this.makeSource(j, srcSpec) : null;
      const limiter = withAudio ? new StreamLimiter(channels, RATE, CEILING, gain) : null;
      const after = withAudio ? Array.from({ length: channels }, () => new LoudnessMeter(RATE)) : [];
      await new Promise((resolve, reject) => {
        const proc = spawn(ffmpegPath(), args, { stdio: [withAudio ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
        j.proc = proc;
        let err = '', outBuf = '';
        proc.stdout.on('data', (d) => {
          outBuf = (outBuf + d).slice(-2000);
          const m = [...outBuf.matchAll(/out_time_us=(\d+)/g)].pop();
          if (m) progress('encodage', Math.min(1, +m[1] / 1e6 / total));
        });
        proc.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
        proc.on('error', reject);
        proc.on('close', (code) => {
          j.proc = null;
          if (src) src.close();
          if (j.canceled) { try { fs.unlinkSync(file); } catch (e) { /* rien */ } reject(new Error('annulé')); return; }
          if (code === 0) resolve(); else reject(new Error(`FFmpeg a échoué (code ${code}, ${enc.name}) : ${err.split('\n').filter(Boolean).slice(-3).join(' / ')}`));
        });
        if (!withAudio) return;
        proc.stdin.on('error', () => { /* FFmpeg arrêté */ });
        const totalFrames = Math.round(total * RATE);
        let done = 0;
        const write = (buf) => new Promise((ok) => {
          if (proc.stdin.destroyed) { ok(); return; }
          if (proc.stdin.write(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength))) ok(); else proc.stdin.once('drain', ok);
        });
        const feed = (x) => {
          const n = x.length / channels;
          for (let c = 0; c < channels; c++) { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = x[i * channels + c]; after[c].push(a); }
        };
        (async () => {
          while (done < totalFrames && !j.canceled && !proc.stdin.destroyed) {
            const n = Math.min(CHUNK, totalFrames - done);
            const x = limiter.process(src.render(j.t0 + done / RATE, n));
            feed(x);
            await write(x);
            done += n;
            await new Promise((ok) => setImmediate(ok));
          }
          if (!j.canceled && !proc.stdin.destroyed) { const tail = limiter.flush(); feed(tail); await write(tail); }
          proc.stdin.end();
        })().catch(reject);
      });
      return { limiter, after };
    };
    let res;
    try {
      res = await attempt(v.hw);
    } catch (e) {
      if (j.canceled || !v.hw) throw e;
      // La puce vidéo a refusé : on recommence avec l'encodeur logiciel (plus lent, toujours disponible).
      this.log(`encodage matériel impossible (${j.encoder}) : ${e.message} — reprise avec l'encodeur logiciel`);
      try { fs.unlinkSync(file); } catch (er) { /* rien */ }
      res = await attempt(false);
    } finally {
      try { fs.unlinkSync(graphFile); } catch (e) { /* rien */ }
    }
    if (metaFile) { try { fs.unlinkSync(metaFile); } catch (e) { /* rien */ } }
    step = steps;
    let dur = 0;
    try { dur = media.probe(file).duration; } catch (e) { /* vérification impossible */ }
    const r = {
      file, label: out.label, duration: dur, expected: total, encoder: j.encoder,
      lufs: withAudio ? combinedIntegrated(res.after) : -Infinity, measuredBefore: before,
      peakDb: withAudio ? 20 * Math.log10(res.limiter.peak || 1e-9) : -Infinity, size: fs.statSync(file).size,
      ok: Math.abs(dur - total) < 1,
    };
    j.results.push(r);
    this.log(`export vidéo : ${file} (${dur.toFixed(1)} s, ${j.encoder})`);
    const ytList = j.youtubeChapters || j.chapters;
    if (j.youtubeList && ytList.length) {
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

module.exports = { ExportQueue, youtubeChapters, ffmpegPath, FORMATS, uniqueFile, ffmpegArgs, estimateBytes, videoEncoderArgs };
