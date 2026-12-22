// Liaison entre la fenêtre (onglet Post-production) et le processus principal :
// projets, analyse des pistes, rendu du son pour l'écoute, menus contextuels, journal, diagnostic.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { ipcMain, dialog, Menu, clipboard } = require('electron');
const P = require('./project');
const { Engine } = require('./engine');
const { analyze, loadAnalysis } = require('./analyze');
const { WavWriter } = require('../wav');
const { ExportQueue } = require('./export');
const media = require('./media');
const Append = require('./append');
const { pathToFileURL } = require('node:url');

const AUDIO_EXT = ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'aif', 'aiff', 'caf', 'weba', 'wma', 'amr'];

function setup({ getWin, config, log, app, onUndoLabels, onTab }) {
  const engine = new Engine();
  const writers = new Map();
  let nextWriter = 1;
  let current = null; // fichier du projet ouvert
  const journalLines = [];

  function plog(message) {
    const line = `${new Date().toISOString()} ${message}`;
    journalLines.push(line);
    if (journalLines.length > 300) journalLines.shift();
    log('post-production : ' + message);
    if (current) {
      try { fs.appendFileSync(path.join(path.dirname(current), 'journal.txt'), line + '\n'); } catch (e) { /* facultatif */ }
    }
  }

  function remember(file) {
    const list = (config.get('recentProjects', []) || []).filter((f) => f !== file && fs.existsSync(f));
    list.unshift(file);
    config.set({ recentProjects: list.slice(0, 10) });
  }

  function opened(file, project, extra = {}) {
    if (current !== file) engine.closeAll();
    current = file;
    remember(file);
    plog(`projet ouvert : ${file} (${project.tracks.length} piste(s))`);
    return { ok: true, file, dir: path.dirname(file), project, history: P.loadHistory(file), ...extra };
  }

  function fail(e, what) {
    plog(`erreur (${what}) : ${e.message}`);
    return { ok: false, message: e.message };
  }

  const win = () => getWin();
  const prefs = () => config.get('post', {}) || {};

  ipcMain.handle('post:sessions', () => P.listSessions(config.publicView().recordingsDir));

  ipcMain.handle('post:recent', () => (config.get('recentProjects', []) || [])
    .filter((f) => fs.existsSync(f))
    .map((f) => ({ file: f, name: `${path.basename(path.dirname(f)) === P.PROJECT_DIR ? path.basename(path.dirname(path.dirname(f))) : path.basename(path.dirname(f))} — ${path.basename(f, '.json')}` })));

  ipcMain.handle('post:openSession', async (_e, dir) => {
    try {
      if (!dir) {
        const r = await dialog.showOpenDialog(win(), {
          title: 'Ouvrir une séance enregistrée',
          defaultPath: config.publicView().recordingsDir,
          properties: ['openDirectory'],
          buttonLabel: 'Ouvrir cette séance',
        });
        if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
        dir = r.filePaths[0];
        // Dossier « Post-production » choisi par erreur : on remonte à la séance.
        if (path.basename(dir) === P.PROJECT_DIR) dir = path.dirname(dir);
      }
      const { file, project, created } = P.forSession(dir, prefs());
      let added = 0;
      if (!created) { added = P.syncSessionVideos(file, project, prefs()); if (added) P.save(file, project); }
      return opened(file, project, { created, addedVideos: added });
    } catch (e) { return fail(e, 'ouverture de séance'); }
  });

  ipcMain.handle('post:openProject', async (_e, file) => {
    try {
      if (!file) {
        const r = await dialog.showOpenDialog(win(), {
          title: 'Ouvrir un projet de post-production',
          defaultPath: config.publicView().recordingsDir,
          properties: ['openFile'],
          filters: [{ name: 'Projet de post-production', extensions: ['json'] }],
        });
        if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
        file = r.filePaths[0];
      }
      const project = P.load(file);
      const added = P.syncSessionVideos(file, project, prefs());
      if (added) P.save(file, project);
      return opened(file, project, { addedVideos: added });
    } catch (e) { return fail(e, 'ouverture de projet'); }
  });

  async function pickAudio(title) {
    const r = await dialog.showOpenDialog(win(), {
      title,
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Fichiers audio et vidéo', extensions: [...AUDIO_EXT, ...media.VIDEO_EXT] },
        { name: 'Fichiers audio', extensions: AUDIO_EXT },
        { name: 'Fichiers vidéo', extensions: media.VIDEO_EXT },
        { name: 'Tous les fichiers', extensions: ['*'] },
      ],
    });
    return r.canceled ? [] : r.filePaths;
  }

  // Fichier lisible directement (WAV) ou à convertir par la fenêtre (MP3, AAC, FLAC…).
  function probe(file) {
    try {
      const { AudioFile } = require('./audio-file');
      const f = new AudioFile(file);
      const d = f.duration;
      f.close();
      return { direct: true, duration: d };
    } catch (e) { return { direct: false }; }
  }

  function importTracks(projectFile, files) {
    const dir = path.dirname(projectFile);
    const tracks = [];
    for (const f of files) {
      const name = path.basename(f).replace(/\.[^.]+$/, '');
      if (media.isVideoFile(f)) {
        // Vidéo importée : son utilisé dans la timeline générale (c'est souvent le seul son).
        tracks.push(P.videoTrack(projectFile, f, P.videoName(path.basename(f)), { view: prefs().view || 'wave', mixAudio: true }));
      } else if (probe(f).direct) {
        tracks.push(P.newTrack(path.relative(dir, f), name, { view: prefs().view || 'wave' }));
      } else {
        fs.mkdirSync(path.join(dir, 'imports'), { recursive: true });
        let target = path.join(dir, 'imports', `${name}.wav`);
        let i = 2;
        while (fs.existsSync(target)) target = path.join(dir, 'imports', `${name} ${i++}.wav`);
        tracks.push(P.newTrack(path.relative(dir, target), name, { view: prefs().view || 'wave', convertFrom: f }));
      }
    }
    return tracks;
  }

  ipcMain.handle('post:openFiles', async (_e, files) => {
    try {
      if (!files) files = await pickAudio('Ouvrir des fichiers audio ou vidéo');
      if (!files.length) return { ok: false, canceled: true };
      const { file, project } = P.forFiles([files[0]], prefs());
      project.tracks = importTracks(file, files);
      P.save(file, project);
      return opened(file, project, { created: true });
    } catch (e) { return fail(e, 'ouverture de fichiers'); }
  });

  ipcMain.handle('post:addFiles', async (_e, files) => {
    try {
      if (!current) return { ok: false, message: "Ouvrez d'abord un projet." };
      if (!files) files = await pickAudio('Ajouter des fichiers audio ou vidéo au projet');
      if (!files.length) return { ok: false, canceled: true };
      const tracks = importTracks(current, files);
      plog(`ajout de ${tracks.length} fichier(s)`);
      return { ok: true, tracks };
    } catch (e) { return fail(e, 'ajout de fichiers'); }
  });

  // ---------- Ajouter une séance ou des fichiers à la suite ----------
  ipcMain.handle('post:appendPick', async (_e, kind, given) => {
    try {
      if (!current) return { ok: false, message: "Ouvrez d'abord un projet." };
      let files = given;
      if (!files) {
        if (kind === 'session') {
          const r = await dialog.showOpenDialog(win(), { title: 'Choisir la séance à ajouter à la suite', defaultPath: config.publicView().recordingsDir, properties: ['openDirectory'], buttonLabel: 'Ajouter cette séance' });
          if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
          let dir = r.filePaths[0];
          if (path.basename(dir) === P.PROJECT_DIR) dir = path.dirname(dir);
          files = Append.sessionFiles(dir);
          if (!files.length) return { ok: false, message: "Ce dossier ne contient aucune piste d'enregistrement ni vidéo de séance." };
        } else {
          files = await pickAudio('Fichiers à ajouter à la suite');
          if (!files.length) return { ok: false, canceled: true };
        }
      }
      const project = P.load(current);
      const entries = Append.plan(project.tracks, files);
      for (const e of entries) {
        try { e.duration = Math.max(...Object.values(e.files).map((f) => media.probe(f).duration || 0)); } catch (err) { e.duration = 0; e.error = err.message; }
      }
      return { ok: true, entries };
    } catch (err) { return fail(err, 'ajout à la suite'); }
  });
  ipcMain.handle('post:appendApply', async (e, project, entries, X) => {
    try {
      if (!current) return { ok: false, message: 'Aucun projet ouvert.' };
      const send = (ratio, name) => { if (!e.sender.isDestroyed()) e.sender.send('post:progress', 'append', ratio, name || ''); };
      let encoders = null;
      try { encoders = media.detectEncoders(); } catch (err) { encoders = null; }
      const r = await Append.apply({ projectFile: current, project, entries, X, onProgress: send, encoders });
      plog(`suite ajoutée : ${entries.length} élément(s), ${Math.round(r.L)} s à ${Math.round(X)} s`);
      return { ok: true, ...r };
    } catch (err) { return fail(err, 'ajout à la suite'); }
  });

  // Conversion des formats compressés : la fenêtre décode, le processus principal écrit le WAV.
  ipcMain.handle('post:readBytes', (_e, file) => {
    const st = fs.statSync(file);
    if (st.size > 1024 * 1024 * 1024) throw new Error('Fichier trop volumineux pour être converti (plus de 1 Go).');
    const b = fs.readFileSync(file);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  });
  ipcMain.handle('post:wavOpen', (_e, rel, rate) => {
    const abs = P.trackPath(current, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const id = nextWriter++;
    writers.set(id, { w: new WavWriter(abs, rate), offset: 0 });
    return id;
  });
  ipcMain.handle('post:wavWrite', (_e, id, samples, offset) => {
    const x = writers.get(id);
    const data = samples instanceof Float32Array ? samples : new Float32Array(samples);
    const at = Number.isFinite(offset) ? offset : x.offset;
    x.w.write(at, data);
    x.offset = Math.max(x.offset, at + data.length);
  });
  ipcMain.handle('post:wavClose', (_e, id) => {
    const x = writers.get(id);
    writers.delete(id);
    if (x) x.w.close();
  });

  // Préparation d'une piste : vidéo (aperçu, vignettes, son) ou fichier audio à convertir.
  ipcMain.handle('post:prepare', async (e, track) => {
    if (!current) return { ok: false, message: 'Aucun projet ouvert.' };
    const projectFile = current;
    const send = (ratio) => { if (!e.sender.isDestroyed()) e.sender.send('post:progress', track.id, ratio, 'preparation'); };
    try {
      if (track.kind === 'video') {
        const m = await media.prepareVideo(P.trackPath(projectFile, track.video), path.join(path.dirname(projectFile), '.cache'), P.trackPath(projectFile, track.file), send);
        if (!m.cached) plog(`vidéo préparée : ${track.name} (${Math.round(m.duration)} s, ${m.w}x${m.h})`);
        return { ok: true, media: { ...m, proxyUrl: pathToFileURL(m.proxy).href } };
      }
      if (track.convertFrom) {
        await media.convertAudio(track.convertFrom, P.trackPath(projectFile, track.file), send);
        plog(`fichier converti : ${track.name}`);
        return { ok: true };
      }
      return { ok: true };
    } catch (err) { return fail(err, `préparation de ${track.name}`); }
  });

  // ---------- Insertion d'un fichier ----------
  // Le fichier est copié dans le dossier du projet (« insertions ») : le projet reste complet
  // même si l'original est déplacé, et peut être transféré d'un ordinateur à l'autre.
  ipcMain.handle('post:insertPrepare', async (_e, src) => {
    try {
      if (!current) return { ok: false, message: 'Aucun projet ouvert.' };
      if (!src) {
        const files = await pickAudio('Insérer un fichier audio ou vidéo');
        if (!files.length) return { ok: false, canceled: true };
        src = files[0];
      }
      const info = media.probe(src);
      if (!info.audio && !info.video) throw new Error('Ce fichier ne contient ni son ni image.');
      if (!(info.duration > 0.05)) throw new Error("la durée de ce fichier est introuvable (fichier incomplet ou encore en cours d'écriture ?) : rien n'a été inséré.");
      const dir = path.join(path.dirname(current), 'insertions');
      fs.mkdirSync(dir, { recursive: true });
      const ext = path.extname(src);
      const base = path.basename(src, ext);
      let dest = path.join(dir, base + ext);
      let i = 2;
      while (fs.existsSync(dest)) dest = path.join(dir, `${base} ${i++}${ext}`);
      fs.copyFileSync(src, dest);
      const [track] = importTracks(current, [dest]);
      plog(`fichier à insérer : ${path.basename(src)} (${Math.round(info.duration * 10) / 10} s${info.measured ? ', durée mesurée' : ''}, ${info.video ? 'vidéo' : 'audio'})`);
      return { ok: true, track: { ...track, name: base }, duration: info.duration, isVideo: !!info.video, source: src };
    } catch (err) { return fail(err, 'insertion'); }
  });

  // ---------- Bibliothèque de génériques ----------
  // Les fichiers sont copiés dans le dossier de l'app : ils restent disponibles pour tous les épisodes.
  const libDir = path.join(app.getPath('userData'), 'generiques');
  const libList = () => (config.get('generiques', []) || []).filter((g) => fs.existsSync(g.file));
  ipcMain.handle('post:libList', () => libList());
  ipcMain.handle('post:libAdd', async (_e, name, settings, given) => {
    try {
      let src = given;
      if (!src) {
        const files = await pickAudio('Ajouter un générique à la bibliothèque');
        if (!files.length) return { ok: false, canceled: true };
        src = files[0];
      }
      const info = media.probe(src);
      fs.mkdirSync(libDir, { recursive: true });
      const ext = path.extname(src);
      const base = path.basename(src, ext);
      let dest = path.join(libDir, base + ext);
      let i = 2;
      while (fs.existsSync(dest)) dest = path.join(libDir, `${base} ${i++}${ext}`);
      fs.copyFileSync(src, dest);
      const item = { id: 'g' + Date.now().toString(36), name: name || base, file: dest, isVideo: !!info.video, duration: info.duration, settings: settings || {} };
      config.set({ generiques: [...libList(), item] });
      plog(`générique ajouté à la bibliothèque : ${item.name}`);
      return { ok: true, item, list: libList() };
    } catch (err) { return fail(err, 'bibliothèque'); }
  });
  ipcMain.handle('post:libUpdate', (_e, id, patch) => {
    config.set({ generiques: libList().map((g) => (g.id === id ? { ...g, ...patch, id: g.id, file: g.file } : g)) });
    return libList();
  });
  ipcMain.handle('post:libRemove', (_e, id) => {
    const item = libList().find((g) => g.id === id);
    config.set({ generiques: libList().filter((g) => g.id !== id) });
    if (item) { try { fs.unlinkSync(item.file); } catch (e) { /* déjà supprimé */ } plog(`générique retiré : ${item.name}`); }
    return libList();
  });

  // ---------- Publication sur YouTube ----------
  const YT = require('../youtube').create({
    store: {
      get: () => ({ clientId: config.get('ytClientId', ''), clientSecret: config.get('ytClientSecret', ''), refreshToken: config.get('ytRefresh', ''), channel: config.get('ytChannel', '') }),
      set: (patch) => {
        const m = { clientId: 'ytClientId', clientSecret: 'ytClientSecret', refreshToken: 'ytRefresh', channel: 'ytChannel' };
        config.set(Object.fromEntries(Object.entries(patch).map(([k, v]) => [m[k], v])));
      },
    },
    fetch: (...a) => require('electron').net.fetch(...a),
    openExternal: (u) => require('electron').shell.openExternal(u),
    log: plog,
  });
  let ytJob = null;
  ipcMain.handle('post:ytStatus', () => ({ ...YT.status(), clientId: config.get('ytClientId', '') }));
  ipcMain.handle('post:ytSetup', (_e, clientId, clientSecret) => {
    const id = String(clientId || '').replace(/\s+/g, ''), sec = String(clientSecret || '').replace(/\s+/g, '');
    if (!id) return { ok: false, message: "L'ID client est vide : copiez-le depuis Google (étape 4)." };
    if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(id)) return { ok: false, message: "Cet ID client ne ressemble pas à celui de Google : il commence par des chiffres et se termine par « .apps.googleusercontent.com ». Recopiez-le en entier (étape 4)." };
    if (sec && sec.length < 20) return { ok: false, message: 'Le code secret semble incomplet (il commence en général par « GOCSPX- ») : recopiez-le en entier.' };
    if (!sec && !config.get('ytClientSecret', '')) return { ok: false, message: 'Le code secret du client est vide.' };
    config.set({ ytClientId: id, ...(sec ? { ytClientSecret: sec } : {}) });
    plog('youtube : projet Google Cloud renseigné');
    return { ok: true, ...YT.status() };
  });
  ipcMain.handle('post:ytConnect', async () => {
    try { const r = await YT.connect(); return { ok: true, ...r, ...YT.status() }; } catch (err) { return fail(err, 'connexion à YouTube'); }
  });
  // ---------- Studios de miniature et de générique ----------
  // Personne détourée (fond retiré) sur une image : même IA locale que le flou d'arrière-plan.
  ipcMain.handle('post:cutout', async (e, file) => {
    try {
      if (!current) throw new Error('Aucun projet ouvert.');
      const src = path.isAbsolute(file) ? file : P.trackPath(current, file);
      const dir = path.join(path.dirname(current), '.cache', 'detourage', String(Date.now().toString(36)));
      fs.mkdirSync(dir, { recursive: true });
      const vid = path.join(dir, 'image.mkv');
      const ffp = require('./ffmpeg').ffmpegPath();
      const cp = require('node:child_process');
      let r = cp.spawnSync(ffp, ['-hide_banner', '-nostdin', '-y', '-loop', '1', '-i', src, '-t', '0.5', '-r', '25', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', vid], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error('image illisible.');
      const info = media.probe(vid);
      const m = await require('./segmenter').createMask(vid, dir, { w: info.video.w, h: info.video.h, duration: 0.5 }, () => {});
      const out = path.join(path.dirname(current), 'graphismes', `detoure-${Date.now().toString(36)}.png`);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      // Le masque est affiné sur l'image (filtre guidé), puis sert de transparence.
      r = cp.spawnSync(ffp, ['-hide_banner', '-nostdin', '-y', '-i', src, '-i', m.file, '-filter_complex',
        `[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2,format=rgb24,split[c][g0];[g0]format=gray[g];[1:v]trim=start=0.2,setpts=PTS-STARTPTS,scale=trunc(${info.video.w}/2)*2:trunc(${info.video.h}/2)*2:flags=bicubic,format=gray,lut=y='clip((val-128)*1.6+128\\,0\\,255)'[m0];[g][m0]guided=radius=6:eps=0.001:guidance=on,gblur=sigma=1[m];[c][m]alphamerge,format=rgba`,
        '-frames:v', '1', out], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error('détourage impossible.');
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (err) { /* cache */ }
      return { ok: true, rel: P.relTo(current, out), url: pathToFileURL(out).href };
    } catch (err) { return fail(err, 'détourage'); }
  });
  // Image finale d'un studio (JPG ou PNG) dans « Exports », sous une taille maximale.
  ipcMain.handle('post:saveExport', (_e, name, ext, bytes) => {
    if (!current) return { ok: false, message: 'Aucun projet ouvert.' };
    const dir = path.join(path.dirname(current), 'Exports');
    fs.mkdirSync(dir, { recursive: true });
    const { uniqueFile } = require('./export');
    const out = uniqueFile(dir, String(name || 'image').replace(/[\\/:*?"<>|]/g, '-').slice(0, 90), ext === 'png' ? 'png' : 'jpg');
    fs.writeFileSync(out, Buffer.from(bytes));
    plog(`image enregistrée : ${path.basename(out)}`);
    return { ok: true, file: out, url: pathToFileURL(out).href };
  });
  // Générique animé : la vidéo dessinée dans la fenêtre (WebM) + musique et bruitages placés.
  ipcMain.handle('post:creditsRender', async (_e, o) => {
    try {
      const ffp = require('./ffmpeg').ffmpegPath();
      const dir = path.join(app.getPath('userData'), 'generiques');
      fs.mkdirSync(dir, { recursive: true });
      const tmp = path.join(app.getPath('temp'), `acc-generique-${Date.now().toString(36)}.webm`);
      fs.writeFileSync(tmp, Buffer.from(o.webm));
      const safe = String(o.name || 'Générique').replace(/[\\/:*?"<>|]/g, '-').slice(0, 60);
      let out = path.join(dir, `${safe}.mp4`);
      for (let i = 2; fs.existsSync(out); i++) out = path.join(dir, `${safe} ${i}.mp4`);
      const D = Math.max(0.5, +o.dur || 5);
      const args = ['-hide_banner', '-nostdin', '-y', '-i', tmp];
      const parts = [];
      let n = 1;
      const abs = (f) => (path.isAbsolute(f) ? f : current ? P.trackPath(current, f) : f);
      if (o.music && o.music.file) {
        args.push('-i', abs(o.music.file));
        const fi = +o.music.fadeIn || 0, fo = +o.music.fadeOut || 0;
        parts.push(`[${n}:a]atrim=duration=${D.toFixed(3)},volume=${Math.pow(10, (+o.music.gainDb || 0) / 20).toFixed(3)}${fi ? `,afade=t=in:d=${fi}` : ''}${fo ? `,afade=t=out:st=${Math.max(0, D - fo).toFixed(3)}:d=${fo}` : ''},aresample=48000,aformat=channel_layouts=stereo[a${n}]`);
        n++;
      }
      for (const s of o.sounds || []) {
        if (!s.file) continue;
        args.push('-i', abs(s.file));
        const ms = Math.max(0, Math.round((+s.at || 0) * 1000));
        parts.push(`[${n}:a]volume=${Math.pow(10, (+s.gainDb || 0) / 20).toFixed(3)},aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms}${+s.fadeOut ? `,afade=t=out:st=${Math.max(0, (+s.dur || 2) - s.fadeOut + ms / 1000).toFixed(3)}:d=${s.fadeOut}` : ''}[a${n}]`);
        n++;
      }
      args.push('-f', 'lavfi', '-t', D.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo');
      parts.push(`[${n}:a]anull[a${n}]`);
      const labels = Array.from({ length: n }, (_, i) => `[a${i + 1}]`).join('');
      parts.push(`${labels}amix=inputs=${n}:normalize=0:duration=longest,atrim=duration=${D.toFixed(3)}[aout]`);
      parts.push(`[0:v]fps=30,scale=${o.w || 1920}:${o.h || 1080},format=yuv420p,tpad=stop_mode=clone:stop_duration=1,trim=duration=${D.toFixed(3)}[vout]`);
      args.push('-filter_complex', parts.join(';'), '-map', '[vout]', '-map', '[aout]', '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out);
      const r = require('node:child_process').spawnSync(ffp, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
      try { fs.unlinkSync(tmp); } catch (err) { /* rien */ }
      if (r.status !== 0) throw new Error('FFmpeg : ' + String(r.stderr).split('\n').filter(Boolean).slice(-2).join(' / '));
      // Le projet du studio est gardé à côté, pour rouvrir et modifier le générique.
      fs.writeFileSync(out.replace(/\.mp4$/, '.studio.json'), JSON.stringify(o.doc || {}, null, 1));
      const info = media.probe(out);
      const list = (config.get('generiques', []) || []).filter((g) => fs.existsSync(g.file) && g.id !== o.replaceId);
      const item = { id: o.replaceId || 'g' + Date.now().toString(36), name: o.name || 'Générique', file: out, isVideo: true, duration: info.duration, settings: { mode: 'insert', fadeIn: '0', fadeOut: '0', xfade: '0' }, studio: out.replace(/\.mp4$/, '.studio.json') };
      config.set({ generiques: [...list, item] });
      plog(`générique créé dans le studio : ${item.name} (${info.duration.toFixed(1)} s)`);
      return { ok: true, item, file: out };
    } catch (err) { return fail(err, 'générique'); }
  });
  ipcMain.handle('post:readJsonFile', (_e, f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (err) { return null; } });

  // ---------- Bibliothèque de bruitages (sons CC0 livrés, téléchargés ou importés) ----------
  const SFX = require('../sfx');
  const sfx = SFX.create({
    userDir: app.getPath('userData'),
    bundledDir: app.isPackaged ? path.join(process.resourcesPath, 'bruitages') : path.join(__dirname, '..', '..', '..', 'vendor', 'bruitages'),
    log: plog,
  });
  const sfxOut = (x) => ({ id: x.id, name: x.name, cat: x.cat, catName: x.catName, file: x.file, url: pathToFileURL(x.file).href, bundled: x.bundled, source: x.source || 'BigSoundBank' });
  ipcMain.handle('post:sfxCategories', () => {
    const all = sfx.list();
    return [...SFX.CATEGORIES, ['MINE', 'Mes sons']].map(([code, name]) => ({ code, name, count: all.filter((x) => x.cat === code).length }));
  });
  ipcMain.handle('post:sfxSearch', (_e, q, cat) => sfx.search(q, cat).slice(0, 400).map(sfxOut));
  ipcMain.handle('post:sfxDownload', async (e, cat) => {
    try {
      const r = await sfx.downloadCategory(cat, { max: 60, onProgress: (x) => { if (!e.sender.isDestroyed()) e.sender.send('post:progress', 'sfx', x, ''); } });
      return { ok: true, ...r };
    } catch (err) { return fail(err, 'téléchargement de bruitages'); }
  });
  ipcMain.handle('post:sfxImport', async () => {
    const files = await pickAudio('Importer mes sons (libres de droits)');
    if (!files.length) return { ok: false, canceled: true };
    return { ok: true, added: sfx.importFiles(files) };
  });
  // Prépare le son pour le montage : tel quel, ou ajusté à une durée (répété s'il est plus court,
  // raccourci avec un petit fondu s'il est plus long). Copie dans « insertions » du projet.
  ipcMain.handle('post:sfxPrepare', async (_e, o) => {
    try {
      if (!current) throw new Error('Aucun projet ouvert.');
      const dir = path.join(path.dirname(current), 'insertions');
      fs.mkdirSync(dir, { recursive: true });
      const base = String(o.name || 'Bruitage').replace(/[\\/:*?"<>|#]/g, '-').slice(0, 50);
      const out = path.join(dir, `Bruitage - ${base} - ${Date.now().toString(36)}.wav`);
      const args = ['-hide_banner', '-nostdin', '-y'];
      if (o.fill && +o.dur > 0) {
        const d = Math.max(0.1, +o.dur);
        args.push('-stream_loop', '-1', '-i', o.file, '-t', d.toFixed(3), '-af', `afade=t=out:st=${Math.max(0, d - Math.min(0.3, d / 4)).toFixed(3)}:d=${Math.min(0.3, d / 4).toFixed(3)}`);
      } else args.push('-i', o.file);
      args.push('-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', out);
      const r = require('node:child_process').spawnSync(require('./ffmpeg').ffmpegPath(), args, { encoding: 'utf8' });
      if (r.status !== 0) throw new Error('son illisible.');
      return { ok: true, file: out };
    } catch (err) { return fail(err, 'bruitage'); }
  });

  // ---------- Bibliothèque de transitions ----------
  // Transitions reconnues par le FFmpeg de cet ordinateur (les plus récentes peuvent manquer).
  let xfadeNames = null;
  ipcMain.handle('post:xfadeList', () => {
    if (!xfadeNames) {
      const r = require('node:child_process').spawnSync(require('./ffmpeg').ffmpegPath(), ['-hide_banner', '-h', 'filter=xfade'], { encoding: 'utf8' });
      const txt = String(r.stdout || '') + String(r.stderr || '');
      xfadeNames = [...txt.matchAll(/^\s{5,}([a-z]+)\s+-?\d+\s/gm)].map((m) => m[1]);
      // Transitions 3D : faites avec le filtre « perspective », présent partout.
      if (fxFilters().includes('perspective')) xfadeNames.push(...require('../../../shared/effects').EffectsLib.T3D.map((x) => x[0]));
    }
    return xfadeNames;
  });
  // Petit aperçu animé d'une transition (2,5 s, deux images de test), gardé en cache.
  ipcMain.handle('post:trPreview', async (_e, name, d) => {
    try {
      if (!/^[a-z0-9]+$/.test(name)) throw new Error('Transition inconnue.');
      const dur = Math.max(0.25, Math.min(2, +d || 0.75));
      const dir = path.join(app.getPath('userData'), 'transitions-apercu');
      fs.mkdirSync(dir, { recursive: true });
      const out = path.join(dir, `${name}-${dur}.mp4`);
      if (!fs.existsSync(out)) {
        const tot = 1 + dur + 1;
        const a = `smptebars=s=480x270:r=25:d=${tot},drawbox=x=40:y=95:w=400:h=80:c=black@0.55:t=fill,drawtext=text='A':fontsize=64:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`;
        const b = `testsrc2=s=480x270:r=25:d=${tot},drawbox=x=40:y=95:w=400:h=80:c=black@0.55:t=fill,drawtext=text='B':fontsize=64:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`;
        const E3 = require('../../../shared/effects').EffectsLib;
        if (E3.is3dTransition(name)) {
          // Transition 3D : même principe que dans le montage (fin de A et début de B qui tournent).
          let n = 0;
          const uq = () => 'q' + n++;
          const g = (sa, sb) => `[0]split[a1][a2];[a1]trim=end=1,setpts=PTS-STARTPTS[ah];[a2]trim=start=1:duration=${dur},setpts=PTS-STARTPTS[at];[1]split[b1][b2];[b1]trim=end=${dur},setpts=PTS-STARTPTS[bh];[b2]trim=start=${dur}:duration=1,setpts=PTS-STARTPTS[bt];${E3.transition3d(name, 'at', 'bh', 'mx', 480, 270, 25, dur, uq)};[mx]trim=duration=${dur},setpts=PTS-STARTPTS[mx2];[ah][mx2][bt]concat=n=3:v=1:a=0,format=yuv420p`;
          const run = (sa, sb) => require('node:child_process').spawnSync(require('./ffmpeg').ffmpegPath(), ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', sa, '-f', 'lavfi', '-i', sb, '-filter_complex', g(sa, sb), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-movflags', '+faststart', out], { encoding: 'utf8' });
          let r3 = run(a, b);
          if (r3.status !== 0) r3 = run(a.split(',drawbox')[0], b.split(',drawbox')[0]);
          if (r3.status !== 0) throw new Error('aperçu impossible pour cette transition.');
          return { ok: true, url: pathToFileURL(out).href };
        }
        let r = require('node:child_process').spawnSync(require('./ffmpeg').ffmpegPath(), ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', a, '-f', 'lavfi', '-i', b,
          '-filter_complex', `[0][1]xfade=transition=${name}:duration=${dur}:offset=1,format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-movflags', '+faststart', out], { encoding: 'utf8' });
        if (r.status !== 0) {
          // FFmpeg sans police (drawtext) : même aperçu, sans les lettres A et B.
          const a2 = a.split(',drawbox')[0], b2 = b.split(',drawbox')[0];
          r = require('node:child_process').spawnSync(require('./ffmpeg').ffmpegPath(), ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', a2, '-f', 'lavfi', '-i', b2,
            '-filter_complex', `[0][1]xfade=transition=${name}:duration=${dur}:offset=1,format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-movflags', '+faststart', out], { encoding: 'utf8' });
        }
        if (r.status !== 0) throw new Error('aperçu impossible pour cette transition.');
      }
      return { ok: true, url: pathToFileURL(out).href };
    } catch (err) { return fail(err, 'aperçu de transition'); }
  });

  ipcMain.handle('post:ytConnectCancel', () => { YT.cancelConnect(); return true; });
  ipcMain.handle('post:ytDisconnect', () => { YT.disconnect(); plog('youtube : déconnecté'); return YT.status(); });
  ipcMain.handle('post:ytPickVideo', async () => {
    const r = await dialog.showOpenDialog(win(), { title: 'Vidéo à publier sur YouTube', defaultPath: current ? path.join(path.dirname(current), 'Exports') : undefined, properties: ['openFile'], filters: [{ name: 'Vidéos', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v'] }] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('post:ytPickImage', async () => {
    const r = await dialog.showOpenDialog(win(), { title: 'Miniature (JPG ou PNG, 1280 × 720, moins de 2 Mo)', defaultPath: current ? path.join(path.dirname(current), 'Exports') : undefined, properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('post:ytUpload', async (e, opts) => {
    if (ytJob) return { ok: false, message: 'Un envoi est déjà en cours.' };
    ytJob = { canceled: false };
    try {
      if (!opts.file || !fs.existsSync(opts.file)) throw new Error('Vidéo introuvable.');
      const r = await YT.upload(opts, (ratio) => { if (!e.sender.isDestroyed()) e.sender.send('post:progress', 'youtube', ratio, ''); }, ytJob);
      return { ok: true, ...r };
    } catch (err) { return fail(err, 'publication sur YouTube'); } finally { ytJob = null; }
  });
  ipcMain.handle('post:ytCancel', () => { if (ytJob) ytJob.canceled = true; return true; });
  ipcMain.handle('post:openUrl', (_e, url) => { if (/^https:\/\/(youtu\.be|www\.youtube\.com|studio\.youtube\.com|console\.cloud\.google\.com)\//.test(url)) require('electron').shell.openExternal(url); return true; });

  // ---------- Modèles d'épisode ----------
  // Un modèle garde l'habillage habituel (génériques de début et de fin, logo, transitions,
  // fondus, réglages d'export). Ses fichiers sont copiés dans le dossier de l'app.
  const tplDir = path.join(app.getPath('userData'), 'modeles-episode');
  const tplList = () => (config.get('episodeTemplates', []) || []).filter((t) => t && t.id);
  ipcMain.handle('post:tplList', () => ({ list: tplList(), auto: config.get('episodeTemplateAuto', '') || '' }));
  ipcMain.handle('post:tplSave', (_e, tpl) => {
    try {
      if (!current) return { ok: false, message: 'Aucun projet ouvert.' };
      const id = tpl.id || 't' + Date.now().toString(36);
      const dir = path.join(tplDir, id);
      fs.mkdirSync(dir, { recursive: true });
      const keep = (rel) => {
        if (!rel) return rel;
        const src = P.trackPath(current, rel);
        if (!fs.existsSync(src)) return null;
        let dest = path.join(dir, path.basename(src));
        for (let i = 2; fs.existsSync(dest) && fs.statSync(dest).size !== fs.statSync(src).size; i++) dest = path.join(dir, `${i}-${path.basename(src)}`);
        if (!fs.existsSync(dest)) fs.copyFileSync(src, dest);
        return dest;
      };
      const item = {
        ...tpl, id,
        clips: (tpl.clips || []).map((c) => ({ ...c, file: keep(c.file) })).filter((c) => c.file),
        dress: tpl.dress ? { ...tpl.dress, logo: tpl.dress.logo ? { ...tpl.dress.logo, image: keep(tpl.dress.logo.image) } : undefined } : undefined,
      };
      config.set({ episodeTemplates: [...tplList().filter((t) => t.id !== id), item] });
      plog(`modèle d'épisode enregistré : ${item.name} (${item.clips.length} fichier(s))`);
      return { ok: true, item, list: tplList() };
    } catch (err) { return fail(err, "modèle d'épisode"); }
  });
  ipcMain.handle('post:tplRemove', (_e, id) => {
    config.set({ episodeTemplates: tplList().filter((t) => t.id !== id) });
    if (config.get('episodeTemplateAuto', '') === id) config.set({ episodeTemplateAuto: '' });
    try { fs.rmSync(path.join(tplDir, id), { recursive: true, force: true }); } catch (e) { /* déjà supprimé */ }
    return { list: tplList(), auto: config.get('episodeTemplateAuto', '') || '' };
  });
  ipcMain.handle('post:tplAuto', (_e, id) => { config.set({ episodeTemplateAuto: id || '' }); return id || ''; });
  // Image d'un modèle copiée dans le projet ouvert (comme une image choisie à la main).
  ipcMain.handle('post:tplImage', (_e, abs) => {
    if (!current || !abs || !fs.existsSync(abs)) return null;
    const dir = path.join(path.dirname(current), 'images');
    fs.mkdirSync(dir, { recursive: true });
    let dest = path.join(dir, path.basename(abs));
    for (let i = 2; fs.existsSync(dest) && fs.statSync(dest).size !== fs.statSync(abs).size; i++) dest = path.join(dir, `${i}-${path.basename(abs)}`);
    if (!fs.existsSync(dest)) fs.copyFileSync(abs, dest);
    return P.relTo(current, dest);
  });

  // Voix off : version filtrée (anti-bruit, volume) créée comme pour les pistes de séance.
  ipcMain.handle('post:denoiseVoice', async (e, rel) => {
    try {
      const { denoiseFiles } = require('../session');
      const abs = P.trackPath(current, rel);
      const [out] = await denoiseFiles([abs], (m) => { if (!e.sender.isDestroyed() && m.files) e.sender.send('post:progress', 'voix-off', Math.min(1, (m.file + (m.ratio || 0)) / m.files), 'filtre'); });
      return { ok: true, filtre: path.relative(path.dirname(current), out) };
    } catch (err) { return fail(err, 'filtre de la voix off'); }
  });

  ipcMain.handle('post:thumbs', (_e, dir, indexes) => indexes.map((i) => media.readThumb(dir, i)));

  ipcMain.handle('post:encoders', () => [...media.detectEncoders()]);

  ipcMain.handle('post:save', (_e, project, history) => {
    if (!current) return { ok: false };
    try {
      P.save(current, project);
      if (history) P.saveHistory(current, history);
      return { ok: true, file: current };
    } catch (e) { return fail(e, 'sauvegarde'); }
  });

  // « Exporter le projet complet » (pour un autre ordinateur).
  let pkgJob = null;
  ipcMain.handle('post:packageInfo', (_e, includeExports) => {
    if (!current) return null;
    const p = require('./package').plan(current, { includeExports });
    return { files: p.files, bytes: p.bytes, missing: p.missing };
  });
  ipcMain.handle('post:packageStart', async (e, dest, includeExports) => {
    if (!current) return { ok: false, message: 'Aucun projet ouvert.' };
    if (pkgJob) return { ok: false, message: 'Un export du projet est déjà en cours.' };
    pkgJob = {};
    try {
      const r = await require('./package').exportFull(current, dest, {
        includeExports, job: pkgJob, log: plog,
        onProgress: (x) => { if (!e.sender.isDestroyed()) e.sender.send('post:progress', '__package', x, 'projet'); },
      });
      plog(`projet complet exporté : ${r.dir}`);
      return { ok: true, ...r };
    } catch (err) { return pkgJob.canceled ? { ok: false, canceled: true, message: 'Export du projet arrêté.' } : fail(err, 'export du projet complet'); } finally { pkgJob = null; }
  });
  ipcMain.handle('post:packageCancel', () => { if (pkgJob) pkgJob.canceled = true; return true; });

  ipcMain.handle('post:saveVersion', (_e, project, history) => {
    if (!current) return { ok: false };
    try {
      const file = P.versionFile(current);
      P.save(file, project);
      if (history) P.saveHistory(file, history);
      current = file;
      remember(file);
      plog(`nouvelle version : ${file}`);
      return { ok: true, file };
    } catch (e) { return fail(e, 'nouvelle version'); }
  });

  ipcMain.handle('post:close', () => { plog('projet fermé'); engine.closeAll(); current = null; });

  // Analyse (forme d'onde, spectrogramme) dans un fil séparé, avec progression.
  ipcMain.handle('post:analyze', (e, trackId, rel) => new Promise((resolve) => {
    const file = P.trackPath(current, rel);
    const cacheDir = path.join(path.dirname(current), '.cache');
    const workerPath = path.join(__dirname, 'analyze.js').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
    let worker;
    try {
      worker = new Worker(workerPath, { workerData: { task: 'analyze', file, cacheDir } });
    } catch (err) {
      // Repli : analyse dans ce processus (plus lent pour l'interface, mais fonctionne).
      try { const meta = analyze(file, cacheDir); resolve({ ok: true, meta, ...loadAnalysis(meta.base) }); } catch (er) { resolve(fail(er, 'analyse')); }
      return;
    }
    worker.on('message', (m) => {
      if (m.type === 'progress') { if (!e.sender.isDestroyed()) e.sender.send('post:progress', trackId, m.ratio); }
      else if (m.type === 'done') { resolve({ ok: true, meta: m.meta, ...loadAnalysis(m.meta.base) }); worker.terminate(); }
      else if (m.type === 'error') { resolve(fail(new Error(m.message), 'analyse')); worker.terminate(); }
    });
    worker.on('error', (err) => resolve(fail(err, 'analyse')));
  }));

  // Son du montage pour l'écoute.
  ipcMain.handle('post:render', (_e, req) => {
    const res = (f) => P.trackPath(current, f);
    const tracks = req.tracks.map((t) => ({
      ...t, path: res(t.file),
      variants: t.variants ? { filtre: t.variants.filtre ? res(t.variants.filtre) : null, brut: t.variants.brut ? res(t.variants.brut) : null } : undefined,
    }));
    const out = engine.render({ ...req, tracks });
    return out.buffer;
  });

  // Menu contextuel natif (clic droit, touche Menu, Maj + F10).
  ipcMain.handle('post:context', (_e, items) => new Promise((resolve) => {
    let chosen = null;
    const build = (list) => list.map((it) => {
      if (it.type === 'separator') return { type: 'separator' };
      if (it.submenu) return { label: it.label, enabled: it.enabled !== false, submenu: build(it.submenu) };
      return {
        label: it.label,
        enabled: it.enabled !== false,
        type: it.checked === undefined ? 'normal' : 'checkbox',
        checked: !!it.checked,
        click: () => { chosen = it.id; },
      };
    });
    const menu = Menu.buildFromTemplate(build(items));
    // Menu ouvert sur la fenêtre active (un panneau détaché peut être sur un autre écran).
    const { BrowserWindow: BW } = require('electron');
    const focused = BW.getFocusedWindow();
    menu.popup({ window: focused && !focused.isDestroyed() ? focused : win(), callback: () => setTimeout(() => resolve(chosen), 0) });
  }));

  ipcMain.on('post:log', (_e, message) => plog(String(message).slice(0, 500)));
  ipcMain.on('post:undoLabels', (_e, labels) => onUndoLabels(labels));
  ipcMain.on('post:tab', (_e, tab) => onTab(tab));

  ipcMain.handle('post:diagnostic', (_e, summary) => {
    const lines = [
      `À contre clichés Studio ${app.getVersion()} — rapport de diagnostic de la post-production`,
      `Date : ${new Date().toISOString()}`,
      `Système : ${process.platform} ${os.release()} (${os.arch()}), ${os.cpus().length} cœurs, mémoire ${Math.round(os.totalmem() / 1048576)} Mo dont ${Math.round(os.freemem() / 1048576)} Mo libres`,
      `Projet : ${current || 'aucun'}`,
      '',
      String(summary || ''),
      '',
      'Mémoire de l\'app :',
      ...app.getAppMetrics().map((m) => `  ${m.type} : ${Math.round(((m.memory && m.memory.workingSetSize) || 0) / 1024)} Mo`),
      '',
      'Dernières lignes du journal :',
      ...journalLines.slice(-60),
    ];
    return lines.join('\n');
  });

  ipcMain.handle('post:saveReport', async (_e, text) => {
    const r = await dialog.showSaveDialog(win(), {
      title: 'Enregistrer le rapport de diagnostic',
      defaultPath: path.join(current ? path.dirname(current) : app.getPath('documents'), `rapport-diagnostic-${new Date().toISOString().slice(0, 10)}.txt`),
    });
    if (r.canceled || !r.filePath) return { ok: false };
    fs.writeFileSync(r.filePath, text);
    return { ok: true, file: r.filePath };
  });

  ipcMain.handle('post:copy', (_e, text) => { clipboard.writeText(String(text)); return true; });

  // ---------- Export ----------
  const queue = new ExportQueue({
    resolvePath: (f) => P.trackPath(current, f),
    onStatus: (st) => { const w = win(); if (w && !w.isDestroyed()) w.webContents.send('post:exportStatus', st); },
    log: plog,
  });

  // ---------- Étape 5 : traitement de l'image ----------
  const crypto = require('node:crypto');
  const VG = require('./video-graph');
  const { spawn } = require('node:child_process');
  const { ffmpegPath } = require('./ffmpeg');
  const maskDir = (projectFile, abs) => {
    let key = abs;
    try { const st = fs.statSync(abs); key += ':' + st.size + ':' + st.mtimeMs; } catch (e) { /* fichier absent */ }
    return path.join(path.dirname(projectFile), '.cache', 'masques', crypto.createHash('sha1').update(key).digest('hex').slice(0, 16));
  };
  const maskInfo = (projectFile, abs) => {
    const d = maskDir(projectFile, abs);
    try {
      const j = JSON.parse(fs.readFileSync(path.join(d, 'masque.json'), 'utf8'));
      if (fs.existsSync(path.join(d, 'masque.mkv'))) return { file: path.join(d, 'masque.mkv'), cx: j.cx };
    } catch (e) { /* pas encore détecté */ }
    return null;
  };
  const resolveRel = (projectFile, rel) => (rel ? P.trackPath(projectFile, rel) : null);
  // Chemins absolus et masques pour une description d'image venue de la fenêtre.
  function resolveVideo(projectFile, v) {
    if (v.videoRel) v.path = P.trackPath(projectFile, v.videoRel);
    for (const f of v.gapFills || []) { if (f.rel) f.path = P.trackPath(projectFile, f.rel); if (f.imageRel) f.path = P.trackPath(projectFile, f.imageRel); }
    for (const c of Object.values(v.cams || {})) {
      c.path = P.trackPath(projectFile, c.videoRel);
      const mi = maskInfo(projectFile, c.path);
      if (mi) { c.mask = mi.file; c.cx = mi.cx; }
      if (c.bg && c.bg.imageRel) c.bg.path = P.trackPath(projectFile, c.bg.imageRel);
    }
    for (const o of v.overlays || []) if (o.rel) o.path = P.trackPath(projectFile, o.rel);
    for (const z of v.effects || []) if (z.params && z.params.file) z.filePath = P.trackPath(projectFile, z.params.file);
    for (const a of v.anims || []) { a.path = a.rel ? P.trackPath(projectFile, a.rel) : null; if (a.path && !fs.existsSync(a.path)) a.path = null; }
    if (v.logo) v.logo.path = resolveRel(projectFile, v.logo.rel);
    if (v.audiogram && v.audiogram.imageRel) v.audiogram.image = P.trackPath(projectFile, v.audiogram.imageRel);
    return v;
  }

  // Détection de la silhouette (flou, fond de remplacement, recadrage vertical sur la personne).
  ipcMain.handle('post:maskStatus', (_e, rels) => {
    if (!current) return {};
    const out = {};
    for (const rel of rels || []) out[rel] = !!maskInfo(current, P.trackPath(current, rel));
    return out;
  });
  ipcMain.handle('post:mask', async (e, trackId, rel) => {
    if (!current) return { ok: false, message: 'Aucun projet ouvert.' };
    const projectFile = current;
    try {
      const abs = P.trackPath(projectFile, rel);
      const info = media.probe(abs);
      if (!info.video) throw new Error("Ce fichier n'a pas d'image.");
      const t0 = Date.now();
      const r = await require('./segmenter').createMask(abs, maskDir(projectFile, abs), { w: info.video.w, h: info.video.h, duration: info.duration }, (ratio) => {
        if (!e.sender.isDestroyed()) e.sender.send('post:progress', trackId, ratio, 'masque');
      });
      if (!r.cached) plog(`silhouette détectée : ${path.basename(abs)} (${Math.round((Date.now() - t0) / 1000)} s)`);
      return { ok: true };
    } catch (err) { return fail(err, 'détection de la silhouette'); }
  });

  // Images et graphismes du projet (copiés dans le dossier du projet : il reste complet).
  ipcMain.handle('post:pickImage', async (_e, title) => {
    if (!current) return null;
    const r = await dialog.showOpenDialog(win(), { title: title || 'Choisir une image', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }] });
    if (r.canceled) return null;
    const src = r.filePaths[0];
    const dir = path.join(path.dirname(current), 'images');
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(src), base = path.basename(src, ext);
    let dest = path.join(dir, base + ext);
    for (let i = 2; fs.existsSync(dest) && fs.statSync(dest).size !== fs.statSync(src).size; i++) dest = path.join(dir, `${base} ${i}${ext}`);
    if (!fs.existsSync(dest)) fs.copyFileSync(src, dest);
    return { rel: P.relTo(current, dest), name: path.basename(src), url: pathToFileURL(dest).href };
  });
  // Plusieurs photos d'un coup (diaporama) : copiées dans « images » du projet.
  ipcMain.handle('post:pickImages', async () => {
    if (!current) return [];
    const r = await dialog.showOpenDialog(win(), { title: 'Choisir des photos', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'heic'] }] });
    if (r.canceled) return [];
    const dir = path.join(path.dirname(current), 'images');
    fs.mkdirSync(dir, { recursive: true });
    return r.filePaths.map((src) => {
      const ext = path.extname(src), base = path.basename(src, ext);
      let dest = path.join(dir, base + ext);
      for (let i = 2; fs.existsSync(dest) && fs.statSync(dest).size !== fs.statSync(src).size; i++) dest = path.join(dir, `${base} ${i}${ext}`);
      if (!fs.existsSync(dest)) fs.copyFileSync(src, dest);
      return { rel: P.relTo(current, dest), name: base, url: pathToFileURL(dest).href };
    });
  });
  // Diaporama : images déjà composées (1920 × 1080), durée par photo, mouvement, transition entre
  // les photos, musique facultative (sinon silence). Fichier MP4 rangé dans « insertions ».
  ipcMain.handle('post:slideshow', async (e, o) => {
    try {
      if (!current) throw new Error('Aucun projet ouvert.');
      const imgs = (o.images || []).map((r) => P.trackPath(current, r));
      if (!imgs.length) throw new Error('Aucune photo.');
      const D = Math.max(1, Math.min(60, +o.dur || 4));
      const fps = 30;
      const tr = /^[a-z]+$/.test(o.transition || '') && o.transition !== 'none' ? o.transition : null;
      const td = tr ? Math.min(1, D / 3) : 0;
      const args = ['-hide_banner', '-nostdin', '-y'];
      for (const f of imgs) args.push('-loop', '1', '-framerate', String(fps), '-t', String(D + td), '-i', f);
      const total = imgs.length * D; // chaque photo dure D (la transition empiète sur la suivante)
      const lines = [];
      imgs.forEach((_, i) => {
        const frames = Math.round((D + td) * fps);
        const mv = o.movement || 'none';
        const zin = `zoompan=z='1+0.12*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1920x1080:fps=${fps}`;
        const zout = `zoompan=z='1.12-0.12*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1920x1080:fps=${fps}`;
        const pan = `zoompan=z='1.1':x='(iw-iw/zoom)*on/${frames}':y='ih/2-(ih/zoom/2)':d=1:s=1920x1080:fps=${fps}`;
        const move = mv === 'in' ? zin : mv === 'out' ? zout : mv === 'pan' ? pan : (i % 2 ? zout : zin);
        const chain = mv === 'none' ? `scale=1920:1080,setsar=1,fps=${fps}` : `scale=3840:2160,${move},setsar=1`;
        lines.push(`[${i}:v]${chain},format=yuv420p,trim=duration=${D + td},setpts=PTS-STARTPTS,settb=AVTB,fps=${fps}[p${i}]`);
      });
      let cur = 'p0', R = D + td;
      for (let i = 1; i < imgs.length; i++) {
        if (tr) { lines.push(`[${cur}][p${i}]xfade=transition=${tr}:duration=${td}:offset=${(R - td).toFixed(3)}[x${i}]`); R = R + D; }
        else { lines.push(`[${cur}][p${i}]concat=n=2:v=1:a=0[x${i}]`); R = R + D + td; }
        cur = `x${i}`;
      }
      lines.push(`[${cur}]trim=duration=${total.toFixed(3)},format=yuv420p[vout]`);
      let ai = imgs.length;
      if (o.music) { args.push('-i', path.isAbsolute(o.music) ? o.music : P.trackPath(current, o.music)); lines.push(`[${ai}:a]atrim=duration=${total.toFixed(3)},afade=t=out:st=${Math.max(0, total - 1.5).toFixed(3)}:d=1.5,aresample=48000[aout]`); }
      else { args.push('-f', 'lavfi', '-t', total.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo'); lines.push(`[${ai}:a]anull[aout]`); }
      const dir = path.join(path.dirname(current), 'insertions');
      fs.mkdirSync(dir, { recursive: true });
      const safe = String(o.name || 'Photos').replace(/[\\/:*?"<>|]/g, '-').slice(0, 60);
      const out = path.join(dir, `${safe} - ${Date.now().toString(36)}.mp4`);
      args.push('-filter_complex', lines.join(';'), '-map', '[vout]', '-map', '[aout]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', out);
      await new Promise((resolve, reject) => {
        const p = require('node:child_process').spawn(require('./ffmpeg').ffmpegPath(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        p.stderr.on('data', (d) => { err = (err + d).slice(-3000); const m = /time=(\d+):(\d+):([\d.]+)/.exec(String(d)); if (m && !e.sender.isDestroyed()) e.sender.send('post:progress', 'photos', Math.min(1, (+m[1] * 3600 + +m[2] * 60 + +m[3]) / total), ''); });
        p.on('close', (code) => (code === 0 ? resolve() : reject(new Error('FFmpeg : ' + err.split('\n').filter(Boolean).slice(-2).join(' / ')))));
        p.on('error', reject);
      });
      plog(`diaporama créé : ${path.basename(out)} (${imgs.length} photo(s), ${total.toFixed(1)} s)`);
      return { ok: true, file: out };
    } catch (err) { return fail(err, 'diaporama'); }
  });
  ipcMain.handle('post:saveGraphic', (_e, name, bytes) => {
    if (!current) return null;
    const dir = path.join(path.dirname(current), 'graphismes');
    fs.mkdirSync(dir, { recursive: true });
    const safe = String(name || 'graphisme').replace(/[\\/:*?"<>|]/g, '-').slice(0, 60);
    const f = path.join(dir, `${safe}-${Date.now().toString(36)}.png`);
    fs.writeFileSync(f, Buffer.from(bytes));
    return { rel: P.relTo(current, f), url: pathToFileURL(f).href };
  });
  ipcMain.handle('post:fileUrl', (_e, rel) => (current && rel ? pathToFileURL(P.trackPath(current, rel)).href : null));

  // FFmpeg sur un graphe d'image, sans son (aperçu de quelques secondes, miniature).
  function runGraph(built, extra, out, audio) {
    return new Promise((resolve, reject) => {
      const tmpGraph = path.join(os.tmpdir(), `acc-apercu-${process.pid}-${Date.now().toString(36)}.txt`);
      const args = ['-hide_banner', '-nostdin', '-y', ...VG.inputArgs(built.inputs, built.total)];
      let audioIndex = -1;
      if (audio) { audioIndex = built.inputs.length; args.push('-ss', String(audio.at), '-t', String(built.total), '-i', audio.file); }
      fs.writeFileSync(tmpGraph, built.graph.replace(/\{AUDIO\}/g, String(audioIndex)));
      for (const c of built.cmdFiles) fs.writeFileSync(path.join(os.tmpdir(), c.name), c.text);
      args.push('-filter_complex_script', tmpGraph, '-map', '[vout]');
      if (built.audioFromGraph) args.push('-map', '[aout]');
      args.push(...extra, out);
      const proc = spawn(ffmpegPath(), args, { stdio: ['ignore', 'ignore', 'pipe'], cwd: os.tmpdir() });
      let err = '';
      proc.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      proc.on('error', reject);
      proc.on('close', (code) => {
        try { fs.unlinkSync(tmpGraph); } catch (e) { /* rien */ }
        for (const c of built.cmdFiles) { try { fs.unlinkSync(path.join(os.tmpdir(), c.name)); } catch (e) { /* rien */ } }
        if (code === 0) resolve(out); else { plog('FFmpeg (aperçu) : ' + err.slice(-1500)); reject(new Error('Image impossible à préparer : ' + err.split('\n').filter((l) => l && !/^\s*frame=/.test(l)).slice(-2).join(' / '))); }
      });
    });
  }
  // ---------- Bibliothèques d'effets vidéo et audio ----------
  // Filtres que le FFmpeg de cet ordinateur connaît (un effet n'est proposé que s'il est possible).
  let fxFilterNames = null;
  function fxFilters() {
    if (!fxFilterNames) {
      const r = require('node:child_process').spawnSync(require('./ffmpeg').ffmpegPath(), ['-hide_banner', '-filters'], { encoding: 'utf8' });
      fxFilterNames = [...String(r.stdout || '').matchAll(/^\s[.TSC|]{2,3}\s+(\w+)\s/gm)].map((m) => m[1]);
    }
    return fxFilterNames;
  }
  ipcMain.handle('post:fxFilterList', () => fxFilters());
  // Police d'un titre 3D (fichier .ttf livré avec l'app).
  ipcMain.handle('post:fontBytes', (_e, name) => {
    if (!/^[\w-]+$/.test(String(name))) return null;
    try { const b = fs.readFileSync(path.join(__dirname, '..', '..', 'renderer', 'fonts', `${name}.ttf`)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } catch (e) { return null; }
  });
  // Fichier LUT (.cube) copié dans le dossier « effets » du projet.
  ipcMain.handle('post:pickLut', async () => {
    if (!current) return null;
    const r = await dialog.showOpenDialog(win(), { title: 'Choisir un fichier LUT (.cube)', properties: ['openFile'], filters: [{ name: 'LUT', extensions: ['cube', '3dl'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const dir = path.join(path.dirname(current), 'effets');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, path.basename(r.filePaths[0]));
    if (!fs.existsSync(dest)) fs.copyFileSync(r.filePaths[0], dest);
    return { rel: P.relTo(current, dest), name: path.basename(dest) };
  });
  // Éléments animés et titres 3D : les images dessinées dans la fenêtre (PNG transparents) sont
  // assemblées en une vidéo transparente sans perte (FFV1), rangée dans « effets » du projet.
  const animJobs = new Map();
  ipcMain.handle('post:animBegin', (_e, o) => {
    if (!current) return { ok: false, message: 'Aucun projet ouvert.' };
    // Aperçu : fichier provisoire, les précédents sont effacés.
    const dir = o.temp ? path.join(path.dirname(current), '.cache', 'effets-apercu') : path.join(path.dirname(current), 'effets');
    fs.mkdirSync(dir, { recursive: true });
    if (o.temp) for (const f of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* utilisé */ } }
    const safe = String(o.name || 'effet').replace(/[^\w-]+/g, '-').slice(0, 40);
    const file = path.join(dir, `${safe}-${Date.now().toString(36)}.mkv`);
    const fps = Math.max(10, Math.min(60, Math.round(+o.fps || 30)));
    const proc = require('node:child_process').spawn(require('./ffmpeg').ffmpegPath(), ['-hide_banner', '-nostdin', '-y', '-f', 'image2pipe', '-c:v', 'png', '-framerate', String(fps), '-i', '-', '-c:v', 'ffv1', '-level', '3', '-pix_fmt', 'yuva420p', '-g', '1', file], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    proc.stderr.on('data', (d) => { err = (err + d).slice(-3000); });
    const id = 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const job = { proc, file, done: new Promise((resolve) => proc.on('close', (code) => resolve(code))), err: () => err, frames: 0 };
    proc.stdin.on('error', () => { /* FFmpeg arrêté */ });
    animJobs.set(id, job);
    return { ok: true, id };
  });
  ipcMain.handle('post:animFrame', async (_e, id, bytes) => {
    const job = animJobs.get(id);
    if (!job) return false;
    const ok = job.proc.stdin.write(Buffer.from(bytes));
    job.frames++;
    if (!ok) await new Promise((r) => job.proc.stdin.once('drain', r));
    return true;
  });
  ipcMain.handle('post:animEnd', async (_e, id, cancel) => {
    const job = animJobs.get(id);
    if (!job) return { ok: false, message: 'Rendu introuvable.' };
    animJobs.delete(id);
    if (cancel) { try { job.proc.kill(); } catch (e) { /* rien */ } await job.done; try { fs.unlinkSync(job.file); } catch (e) { /* rien */ } return { ok: false, canceled: true }; }
    job.proc.stdin.end();
    const code = await job.done;
    if (code !== 0) { plog('FFmpeg (élément animé) : ' + job.err()); return { ok: false, message: 'Vidéo de l’effet impossible à fabriquer.' }; }
    plog(`élément animé rendu : ${path.basename(job.file)} (${job.frames} images)`);
    return { ok: true, file: job.file, rel: P.relTo(current, job.file), url: pathToFileURL(job.file).href };
  });

  ipcMain.handle('post:videoPreview', async (_e, req) => {
    if (!current) return { ok: false, message: 'Aucun projet ouvert.' };
    try {
      const v = resolveVideo(current, req.video);
      const built = VG.buildGraph(v, { t0: req.t0, t1: req.t1, cuts: req.cuts, gaps: req.gaps }, { outH: req.height || 360 });
      const dir = path.join(path.dirname(current), '.cache', 'apercus');
      fs.mkdirSync(dir, { recursive: true });
      for (const f of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* utilisé */ } }
      const out = path.join(dir, `apercu-${Date.now().toString(36)}.mp4`);
      const audio = v.audiogram && req.audioRel ? { file: P.trackPath(current, req.audioRel), at: req.audioAt || 0 } : null;
      await runGraph(built, ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-pix_fmt', 'yuv420p', ...(audio ? ['-c:a', 'aac', '-b:a', '96k'] : ['-an']), '-movflags', '+faststart'], out, audio);
      plog(`aperçu de l'image : ${Math.round((req.t1 - req.t0) * 10) / 10} s`);
      return { ok: true, url: pathToFileURL(out).href, w: built.FW, h: built.FH };
    } catch (err) { return fail(err, "aperçu de l'image"); }
  });
  ipcMain.handle('post:thumbnail', async (_e, req) => {
    if (!current) return { ok: false, message: 'Aucun projet ouvert.' };
    try {
      const v = resolveVideo(current, req.video);
      const built = VG.buildGraph({ ...v, fade: null, transition: null }, { t0: req.t0, t1: req.t0 + 0.5, cuts: req.cuts, gaps: req.gaps }, { outH: req.outH || 720, noTransitions: true });
      const dir = req.dir || path.join(path.dirname(current), 'Exports');
      fs.mkdirSync(dir, { recursive: true });
      const { uniqueFile } = require('./export');
      const out = uniqueFile(dir, req.name || 'Miniature YouTube', 'jpg');
      // YouTube refuse les miniatures de plus de 2 Mo : on baisse la qualité si besoin.
      for (const q of [2, 4, 7, 12]) {
        await runGraph(built, ['-frames:v', '1', '-q:v', String(q), '-update', '1'], out);
        if (fs.statSync(out).size < 2 * 1024 * 1024) break;
      }
      plog(`miniature : ${out}`);
      return { ok: true, file: out, url: pathToFileURL(out).href + '?' + Date.now(), size: fs.statSync(out).size, w: built.FW, h: built.FH };
    } catch (err) { return fail(err, 'miniature'); }
  });

  ipcMain.handle('post:exportStart', (_e, req) => {
    if (!current) return { ok: false, message: "Aucun projet ouvert." };
    const projectFile = current;
    const dir = req.dir || path.join(path.dirname(projectFile), 'Exports');
    if (req.video) resolveVideo(projectFile, req.video);
    const id = queue.add({ ...req, dir, resolvePath: (f) => P.trackPath(projectFile, f) });
    plog(`export demandé : ${req.label} → ${dir}`);
    return { ok: true, id, dir };
  });
  ipcMain.handle('post:exportCancel', (_e, id) => { queue.cancel(id); plog(`export annulé (${id})`); });
  // ---------- Étape 6 : transcription (Whisper en local) et sous-titres ----------
  const W = require('./whisper');
  const { net } = require('electron');
  const modelsDir = () => path.join(app.getPath('userData'), 'whisper');
  const transcriptFile = (projectFile, id) => path.join(path.dirname(projectFile), 'transcriptions', `${String(id).replace(/[^\w-]/g, '_')}.json`);
  let dlJob = null;
  let trQueue = Promise.resolve();
  const trJobs = new Set();
  ipcMain.handle('post:whisperStatus', async (_e, force) => ({ ...W.modelsStatus(modelsDir()), devices: await W.listDevices({ force }), platform: process.platform }));
  ipcMain.handle('post:whisperDownload', async (e, key) => {
    if (dlJob) return { ok: false, message: 'Un téléchargement est déjà en cours.' };
    dlJob = {};
    try {
      plog(`téléchargement du modèle de transcription : ${key}`);
      await W.downloadModel(modelsDir(), key, {
        fetchImpl: (u) => net.fetch(u), job: dlJob,
        onProgress: (r, got, total) => { if (!e.sender.isDestroyed()) e.sender.send('post:progress', '__whisper', r, 'modele', { got, total }); },
      });
      plog(`modèle téléchargé : ${key}`);
      return { ok: true };
    } catch (err) { return dlJob.canceled ? { ok: false, canceled: true, message: 'Téléchargement arrêté.' } : fail(err, 'téléchargement du modèle'); } finally { dlJob = null; }
  });
  ipcMain.handle('post:whisperCancel', () => {
    if (dlJob) dlJob.canceled = true;
    for (const j of trJobs) { j.canceled = true; for (const p of j.procs || []) { try { p.kill(); } catch (er) { /* fini */ } } }
    return true;
  });
  // Suppression d'un modèle : seulement à la demande (bouton « Supprimer ce modèle »).
  ipcMain.handle('post:whisperDelete', (_e, key) => {
    const f = W.modelPath(modelsDir(), key);
    try { if (f && fs.existsSync(f)) fs.unlinkSync(f); plog(`modèle supprimé : ${key}`); return { ok: true }; } catch (err) { return fail(err, 'suppression du modèle'); }
  });
  ipcMain.handle('post:transcribe', (e, req) => {
    if (!current) return { ok: false, message: 'Aucun projet ouvert.' };
    const projectFile = current;
    const job = {};
    trJobs.add(job);
    const run = trQueue.then(async () => {
      if (job.canceled) throw new Error('arrêté');
      const file = P.trackPath(projectFile, req.rel);
      const res = await W.transcribe(file, {
        modelFile: W.modelPath(modelsDir(), req.model), lang: req.lang || 'fr', prompt: req.prompt, job, log: plog, device: req.device || 'auto',
        onProgress: (r) => { if (!e.sender.isDestroyed()) e.sender.send('post:progress', req.trackId, r, 'transcription'); },
      });
      const data = { trackId: req.trackId, file: req.rel, model: req.model, language: res.language, date: new Date().toISOString(), seconds: res.seconds, device: res.device, segments: res.segments };
      const out = transcriptFile(projectFile, req.trackId);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(data));
      plog(`transcription terminée : ${path.basename(file)} (${res.segments.length} segments, ${res.seconds} s, ${res.device})`);
      return { ok: true, data };
    });
    trQueue = run.catch(() => {});
    return run.catch((err) => (job.canceled ? { ok: false, canceled: true, message: 'Transcription arrêtée.' } : fail(err, 'transcription'))).finally(() => trJobs.delete(job));
  });
  ipcMain.handle('post:transcriptLoad', (_e, ids) => {
    if (!current) return {};
    const out = {};
    for (const id of ids || []) { try { out[id] = JSON.parse(fs.readFileSync(transcriptFile(current, id), 'utf8')); } catch (err) { /* pas de transcription */ } }
    return out;
  });
  ipcMain.handle('post:transcriptSave', (_e, id, data) => {
    if (!current) return false;
    const f = transcriptFile(current, id);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, f);
    return true;
  });
  // Texte exporté (sous-titres, texte de l'épisode) dans le dossier d'export.
  ipcMain.handle('post:writeText', (_e, dir, base, ext, text) => {
    if (!current) return { ok: false, message: 'Aucun projet ouvert.' };
    try {
      const d = dir || path.join(path.dirname(current), 'Exports');
      fs.mkdirSync(d, { recursive: true });
      const f = require('./export').uniqueFile(d, base, ext);
      fs.writeFileSync(f, (ext === 'srt' || ext === 'txt' ? '﻿' : '') + text);
      plog(`texte exporté : ${f}`);
      return { ok: true, file: f };
    } catch (err) { return fail(err, 'export du texte'); }
  });
  // Images des sous-titres incrustés (dessinées par la fenêtre) + liste de lecture pour FFmpeg.
  ipcMain.handle('post:subtitleImages', (_e, images, plan) => {
    if (!current) return { ok: false };
    const dir = path.join(path.dirname(current), '.cache', `sous-titres-${Date.now().toString(36)}`);
    fs.mkdirSync(dir, { recursive: true });
    images.forEach((b, i) => fs.writeFileSync(path.join(dir, `${i}.png`), Buffer.from(b)));
    const lines = ['ffconcat version 1.0'];
    for (const p of plan) { lines.push(`file '${p.i}.png'`, `duration ${p.d.toFixed(3)}`); }
    if (plan.length) lines.push(`file '${plan[plan.length - 1].i}.png'`);
    const list = path.join(dir, 'liste.txt');
    fs.writeFileSync(list, lines.join('\n') + '\n');
    return { ok: true, list, dir };
  });

  ipcMain.handle('post:exportDefaultDir', () => (current ? path.join(path.dirname(current), 'Exports') : ''));
  ipcMain.handle('post:pickExportDir', async (_e, cur) => {
    const r = await dialog.showOpenDialog(win(), { title: "Dossier d'export", defaultPath: cur || undefined, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('post:pickCover', async () => {
    const r = await dialog.showOpenDialog(win(), { title: 'Image de couverture', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }] });
    return r.canceled ? null : r.filePaths[0];
  });

  return {
    currentProject: () => current,
    exportBusy: () => queue.jobs.some((j) => ['queued', 'running'].includes(j.state) && !j.canceled),
    cancelAllExports: () => { for (const j of queue.jobs) queue.cancel(j.id); },
  };
}

module.exports = { setup };
