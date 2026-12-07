// Fenêtre principale de « À contre clichés Studio ».
/* global Assistant, PodcastMesh, EchoDucker, VoiceLeveler, ChatUI, PostUI, Help, studio */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const isMac = studio.platform === 'darwin';
  const SAMPLE_RATE = 48000;

  let config = null;
  let creds = null;
  let mesh = null;
  let ctx = null;
  let masterGain = null;
  let mixDest = null;
  let localStream = null;
  let local = null; // capture du micro de l'animatrice
  let camStream = null; // caméra de l'animatrice (facultative)
  let camVideoEl = null;
  let serviceState = 'connecting';
  let reconfiguring = false;
  const participants = new Map(); // id du pair -> participant
  let joinOrder = 0;

  let denoiseReady = false;
  let ducker = null;
  let leveler = null;
  let chat = null;
  const rec = {
    active: false,
    paused: false,
    pauseFrame: 0,
    pauses: [], // passages en pause : [début, fin] en échantillons
    pauseStartedAt: 0,
    pausedMs: 0,
    busy: false,
    startFrame: 0,
    startedAt: 0,
    dir: '',
    timer: null,
    mosaic: null,
    usedKeys: new Set(),
  };

  // ======================= Annonces =======================
  function announce(message, urgent) {
    const el = urgent ? $('alerter') : $('announcer');
    el.textContent = '';
    setTimeout(() => { el.textContent = message; }, 60);
  }

  function setPill(text, kind) {
    const el = $('service-state');
    el.textContent = text;
    el.className = 'pill' + (kind ? ' ' + kind : '');
  }

  function plural(n, one, many) { return n + ' ' + (n > 1 ? many : one); }

  function formatDuration(ms, spoken) {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (spoken) {
      const parts = [];
      if (h) parts.push(plural(h, 'heure', 'heures'));
      if (m || h) parts.push(plural(m, 'minute', 'minutes'));
      parts.push(plural(sec, 'seconde', 'secondes'));
      return parts.join(' ');
    }
    const p = (n) => String(n).padStart(2, '0');
    return `${p(h)}:${p(m)}:${p(sec)}`;
  }

  function guests() {
    return [...participants.values()].filter((p) => p.info.role === 'guest');
  }

  // ======================= Retirer un invité, verrouiller le canal =======================
  let roomLocked = false;
  let kickTarget = null;
  function setLocked(locked, say) {
    roomLocked = !!locked;
    $('lock-btn').textContent = roomLocked ? 'Déverrouiller le canal' : 'Verrouiller le canal';
    $('lock-btn').setAttribute('aria-pressed', String(roomLocked));
    $('lock-status').textContent = roomLocked ? "Canal verrouillé : personne d'autre ne peut entrer ; les invités présents peuvent se reconnecter s'ils sont coupés." : 'Canal ouvert : toute personne qui a le lien peut entrer.';
    if (say) announce(roomLocked ? 'Canal verrouillé : plus personne ne peut entrer.' : 'Canal déverrouillé : le lien fonctionne de nouveau pour tout le monde.');
  }
  function toggleLock() {
    if (!mesh || serviceState !== 'connected') { announce("Le service n'est pas connecté.", true); return; }
    mesh.lock(!roomLocked);
    studio.log(roomLocked ? 'canal déverrouillé' : 'canal verrouillé');
  }
  function askKick(p) {
    kickTarget = p;
    $('kick-title').textContent = `Retirer ${p.info.name}`;
    $('kick-help').textContent = `${p.info.name} quittera le canal tout de suite${rec.active ? ' ; sa piste enregistrée jusqu\'ici est conservée' : ''}. « L'empêcher de revenir » bloque ce lien pour son navigateur ; pour être sûr que personne d'autre n'entre, verrouillez aussi le canal ou générez un nouveau lien.`;
    $('kick-dialog').showModal();
  }

  function stateSummary() {
    const parts = [];
    parts.push(serviceState === 'connected' ? 'Service connecté.' : 'Service non connecté.');
    const g = guests();
    if (!g.length) parts.push('Aucun invité.');
    else parts.push(plural(g.length, 'invité', 'invités') + ' : ' + g.map((p) => p.info.name + (p.state === 'connected' ? '' : ', connexion en cours') + (p.info.muted ? ', micro coupé' : '')).join(' ; ') + '.');
    if (roomLocked) parts.push('Canal verrouillé.');
    if (rec.active) parts.push((rec.paused ? 'Enregistrement en pause, ' : 'Enregistrement en cours, ') + formatDuration(recordedMs(), true) + ' enregistrées.');
    else parts.push("Pas d'enregistrement en cours.");
    const t = localStream && localStream.getAudioTracks()[0];
    if (t && !t.enabled) parts.push('Votre micro est coupé.');
    return parts.join(' ');
  }

  // ======================= Assistant d'installation =======================
  function showSetup(isReconfigure) {
    reconfiguring = !!isReconfigure;
    $('studio').hidden = true;
    $('setup').hidden = false;
    $('setup-host').value = (config && config.hostName) || 'Justine';
    $('setup-account').value = (config && config.accountId) || '';
    $('setup-turn-id').value = (config && config.turnKeyId) || '';
    $('setup-token').value = '';
    $('setup-turn-token').value = '';
    $('setup-static-server').value = (config && config.staticServer) || '';
    $('setup-static-user').value = (config && config.staticUser) || '';
    $('setup-static-pass').value = '';
    $('setup-remove-static').checked = false;
    $('setup-remove-static-wrap').hidden = !(isReconfigure && config && config.hasStatic);
    $('setup-keep-help').hidden = !(isReconfigure && config && config.hasTokens);
    $('setup-cancel').hidden = !isReconfigure;
    $('setup-submit').textContent = isReconfigure ? 'Réinstaller le service' : 'Installer le service';
    $('setup-error').hidden = true;
    $('setup-steps').textContent = '';
    setPill(isReconfigure ? 'Réglages du service' : 'Installation nécessaire', 'warn');
    $('setup-title').focus();
  }

  async function submitSetup(e) {
    e.preventDefault();
    const err = $('setup-error');
    err.hidden = true;
    const keep = reconfiguring && config && config.hasTokens;
    const form = {
      hostName: $('setup-host').value.trim() || 'Justine',
      accountId: $('setup-account').value.trim(),
      apiToken: $('setup-token').value.trim(),
      turnKeyId: $('setup-turn-id').value.trim(),
      turnApiToken: $('setup-turn-token').value.trim(),
      staticServer: $('setup-static-server').value.trim(),
      staticUser: $('setup-static-user').value.trim(),
      staticPass: $('setup-static-pass').value.trim(),
      removeStatic: $('setup-remove-static').checked,
    };
    if (!form.removeStatic && (form.staticServer || form.staticUser || form.staticPass)) {
      const hasStoredPass = keep && config.hasStatic;
      const parts = [];
      if (!form.staticServer) parts.push(['setup-static-server', 'le serveur ExpressTURN']);
      if (!form.staticUser) parts.push(['setup-static-user', "le nom d'utilisateur ExpressTURN"]);
      if (!form.staticPass && !hasStoredPass) parts.push(['setup-static-pass', 'le mot de passe ExpressTURN']);
      if (parts.length) {
        for (const [id] of parts) $(id).setAttribute('aria-invalid', 'true');
        err.textContent = 'Pour le relais ExpressTURN, il manque : ' + parts.map((m) => m[1]).join(', ') + '.';
        err.hidden = false;
        $(parts[0][0]).focus();
        return;
      }
    }
    const missing = [];
    if (!form.accountId) missing.push(['setup-account', "l'identifiant du compte"]);
    if (!form.apiToken && !keep) missing.push(['setup-token', "le jeton d'installation"]);
    const keepTurn = keep && config.hasTurn;
    if (form.turnApiToken && !form.turnKeyId) missing.push(['setup-turn-id', "l'identifiant TURN (ou videz aussi le jeton TURN)"]);
    if (form.turnKeyId && !form.turnApiToken && !keepTurn) missing.push(['setup-turn-token', "le jeton TURN (ou videz aussi l'identifiant TURN)"]);
    for (const id of ['setup-account', 'setup-token', 'setup-turn-id', 'setup-turn-token', 'setup-static-server', 'setup-static-user', 'setup-static-pass']) $(id).removeAttribute('aria-invalid');
    if (missing.length) {
      for (const [id] of missing) $(id).setAttribute('aria-invalid', 'true');
      err.textContent = 'Il manque : ' + missing.map((m) => m[1]).join(', ') + '.';
      err.hidden = false;
      $(missing[0][0]).focus();
      return;
    }
    $('setup-submit').disabled = true;
    $('setup-steps').textContent = '';
    const res = await studio.deploy(form);
    $('setup-submit').disabled = false;
    if (!res.ok) {
      err.textContent = res.message;
      err.hidden = false;
      $('setup-submit').focus();
      return;
    }
    config = await studio.getConfig();
    announce(res.ready
      ? 'Le service est installé et fonctionne.'
      : 'Le service est installé. Il peut mettre encore quelques minutes à répondre.');
    if (mesh) { mesh.stop(); mesh = null; }
    await startStudio();
  }

  // ======================= Audio =======================
  async function setupAudio() {
    if (ctx) return;
    ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule('capture-worklet.js');
    try {
      await ctx.audioWorklet.addModule('../../shared/worklets/shim.js');
      await ctx.audioWorklet.addModule('../../shared/worklets/denoise.js');
      denoiseReady = true;
    } catch (e) {
      denoiseReady = false; // on entend alors le son sans filtre
    }
    window.__denoise = denoiseReady ? 'ready' : 'off';
    masterGain = ctx.createGain();
    masterGain.gain.value = config.volume / 100;
    masterGain.connect(ctx.destination);
    mixDest = ctx.createMediaStreamDestination();
    ducker = new EchoDucker(ctx);
    leveler = new VoiceLeveler(ctx);
    if (config.outputId && ctx.setSinkId) {
      try { await ctx.setSinkId(config.outputId); } catch (e) { /* périphérique absent */ }
    }
    if (ctx.state === 'suspended') await ctx.resume();
  }

  async function openMic(deviceId) {
    const audio = {
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
      sampleRate: SAMPLE_RATE,
    };
    if (deviceId) audio.deviceId = { exact: deviceId };
    try {
      return await navigator.mediaDevices.getUserMedia({ audio, video: false });
    } catch (e) {
      if (deviceId) return navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: undefined }, video: false });
      throw e;
    }
  }

  // Crée la chaîne : son -> (lecture) -> capture sans perte -> mixage pour la mosaïque.
  function createCapture(track, { playback, id }) {
    const stream = new MediaStream([track]);
    // Chromium ne transmet le son distant à l'audio web que s'il est aussi lu par un élément.
    const el = document.createElement('audio');
    el.muted = true;
    el.srcObject = stream;
    $('audio-sink').appendChild(el);
    el.play().catch(() => {});
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    const sink = ctx.createGain();
    sink.gain.value = 0;
    source.connect(node);
    node.connect(sink);
    sink.connect(ctx.destination);
    // Écoute et mosaïque : son filtré (anti-bruit) ; l'enregistrement WAV, lui, reste brut.
    let filtered = source;
    let dn = null;
    if (denoiseReady) {
      try {
        dn = new AudioWorkletNode(ctx, 'denoise', { outputChannelCount: [1] });
        source.connect(dn);
        filtered = dn;
      } catch (e) { dn = null; }
    }
    // Égaliseur de volume + limiteur : toutes les voix au même niveau, sans saturation.
    if (leveler) filtered = leveler.add(id, filtered);
    // Anti-écho à l'écoute : le son d'un participant est baissé quand il ne renvoie que l'écho d'un autre.
    let duck = null;
    if (playback) {
      duck = ctx.createGain();
      filtered.connect(duck);
      duck.connect(masterGain);
      duck.connect(mixDest);
    } else {
      filtered.connect(mixDest);
    }
    if (ducker) ducker.add(id, source, duck);
    // Son filtré (anti-bruit, porte de voix, anti-écho) pour les fichiers vidéo.
    const filteredDest = ctx.createMediaStreamDestination();
    (duck || filtered).connect(filteredDest);
    const cap = { track, el, source, node, sink, dn, duck, id, filteredDest, key: null, pending: [] };
    node.port.onmessage = (e) => {
      if (!rec.active) return;
      if (cap.key) sendAudio(cap.key, e.data.frame, e.data.data);
      else cap.pending.push([e.data.frame, e.data.data]);
    };
    return cap;
  }

  function destroyCapture(cap) {
    if (!cap) return;
    if (ducker) ducker.remove(cap.id);
    if (leveler) leveler.remove(cap.id);
    try { cap.node.port.postMessage('flush'); } catch (e) { /* ignore */ }
    setTimeout(() => {
      try { cap.source.disconnect(); } catch (e) { /* ignore */ }
      try { cap.node.disconnect(); } catch (e) { /* ignore */ }
      try { cap.sink.disconnect(); } catch (e) { /* ignore */ }
      if (cap.dn) { try { cap.dn.disconnect(); } catch (e) { /* ignore */ } }
      if (cap.duck) { try { cap.duck.disconnect(); } catch (e) { /* ignore */ } }
      try { cap.filteredDest.disconnect(); } catch (e) { /* ignore */ }
    }, 200);
    cap.el.srcObject = null;
    cap.el.remove();
  }

  // Associe une capture à son fichier WAV (une piste par prénom).
  async function attachTrackFile(cap, key, name) {
    cap.key = null;
    const res = await studio.rec.openAudio(key, name);
    if (!res || !rec.active) return null;
    cap.key = key;
    for (const [frame, data] of cap.pending.splice(0)) sendAudio(key, frame, data);
    return res.name;
  }

  // Écrit un bloc de son en retirant les passages en pause, pour que toutes les pistes restent alignées.
  function sendAudio(key, frame, data) {
    const cuts = rec.paused ? rec.pauses.concat([[rec.pauseFrame, Infinity]]) : rec.pauses;
    const end = frame + data.length;
    let pos = Math.max(frame, rec.startFrame);
    while (pos < end) {
      const inside = cuts.find((c) => pos >= c[0] && pos < c[1]);
      if (inside) { pos = Math.min(end, inside[1]); continue; }
      let segEnd = end;
      for (const c of cuts) if (c[0] > pos && c[0] < segEnd) segEnd = c[0];
      let removed = 0;
      for (const c of cuts) if (c[1] <= pos) removed += c[1] - c[0];
      studio.rec.audio(key, pos - rec.startFrame - removed, data.slice(pos - frame, segEnd - frame));
      pos = segEnd;
    }
  }

  function nowFrame() {
    return Math.round(ctx.currentTime * ctx.sampleRate);
  }

  function pausedTotalFrames(upTo) {
    let t = 0;
    for (const c of rec.pauses) t += c[1] - c[0];
    if (rec.paused) t += upTo - rec.pauseFrame;
    return t;
  }

  function guestKey(p) {
    const base = 'invite:' + p.info.name.toLowerCase();
    for (const other of participants.values()) {
      if (other !== p && other.trackKey === base) return base + '#' + p.info.id;
    }
    return base;
  }

  // ======================= Vidéo =======================
  // Format Matroska/WebM : c'est le seul que le navigateur écrit vraiment au fil de l'eau.
  // (En MP4, toute la vidéo restait en mémoire jusqu'à l'arrêt : après une longue séance, la
  // mémoire saturait, l'app se figeait et rien n'était écrit.) H.264 en priorité : encodé par
  // la puce vidéo de l'ordinateur, donc peu gourmand ; accepté tel quel par YouTube.
  function pickMime(withAudio) {
    const list = withAudio
      ? ['video/x-matroska;codecs=avc1,opus', 'video/webm;codecs=h264,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm']
      : ['video/x-matroska;codecs=avc1', 'video/webm;codecs=h264', 'video/webm;codecs=vp8', 'video/webm'];
    for (const m of list) if (MediaRecorder.isTypeSupported(m)) return m;
    return '';
  }

  // Enregistre un flux vidéo dans un fichier, au fil de l'eau.
  async function startFileRecorder(stream, suffix, name, bitrate) {
    const mimeType = pickMime(stream.getAudioTracks().length > 0);
    const ext = mimeType.startsWith('video/x-matroska') ? 'mkv' : mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
    const fileId = await studio.rec.openFile(suffix, ext, name);
    if (fileId === null || fileId === undefined) return null;
    const recorder = new MediaRecorder(stream, {
      mimeType: mimeType || undefined,
      videoBitsPerSecond: bitrate,
      audioBitsPerSecond: 192000,
    });
    let chain = Promise.resolve();
    const handle = { recorder, fileId, done: null };
    handle.done = new Promise((resolve) => {
      recorder.ondataavailable = (e) => {
        if (!e.data || !e.data.size) return;
        chain = chain.then(() => e.data.arrayBuffer()).then((buf) => studio.rec.file(fileId, buf));
      };
      recorder.onstop = () => { chain.then(() => studio.rec.closeFile(fileId)).then(resolve, resolve); };
      recorder.onerror = () => { try { recorder.stop(); } catch (e) { resolve(); } };
    });
    recorder.start(1000);
    if (rec.paused) { try { recorder.pause(); } catch (e) { /* ignore */ } }
    return handle;
  }

  // Met en pause ou reprend toutes les vidéos en cours d'enregistrement.
  function allVideoHandles() {
    const list = [];
    for (const p of guests()) if (p.videoRec && p.videoRec !== 'starting') list.push(p.videoRec);
    if (rec.hostVideo && rec.hostVideo !== 'starting') list.push(rec.hostVideo);
    if (rec.mosaic && rec.mosaic.handle) list.push(rec.mosaic.handle);
    if (rec.mosaic && rec.mosaic.speakerHandle) list.push(rec.mosaic.speakerHandle);
    return list;
  }

  async function stopFileRecorder(handle) {
    if (!handle) return;
    try {
      if (handle.recorder.state !== 'inactive') handle.recorder.stop();
    } catch (e) { /* ignore */ }
    await Promise.race([handle.done, new Promise((r) => setTimeout(r, 5000))]);
  }

  async function startGuestVideo(p) {
    if (!rec.active || p.videoRec || !p.videoTrack || p.videoTrack.readyState !== 'live') return;
    const tracks = [p.videoTrack];
    const fa = p.cap && p.cap.filteredDest.stream.getAudioTracks()[0];
    if (fa) tracks.push(fa);
    else if (p.audioTrack && p.audioTrack.readyState === 'live') tracks.push(p.audioTrack);
    p.videoRec = 'starting';
    const handle = await startFileRecorder(new MediaStream(tracks), 'video', p.trackName || p.info.name, 6000000);
    if (p.videoRec === 'starting') p.videoRec = handle;
    else await stopFileRecorder(handle);
  }

  // Vidéo de l'animatrice (si une caméra est choisie), avec son micro pour la synchronisation.
  async function startHostVideo() {
    const vt = camStream && camStream.getVideoTracks()[0];
    if (!rec.active || rec.hostVideo || !vt || vt.readyState !== 'live') return;
    const tracks = [vt];
    const at = (local && local.filteredDest.stream.getAudioTracks()[0]) || (localStream && localStream.getAudioTracks()[0]);
    if (at) tracks.push(at);
    rec.hostVideo = 'starting';
    const handle = await startFileRecorder(new MediaStream(tracks), 'video', config.hostName, 6000000);
    if (rec.hostVideo === 'starting') rec.hostVideo = handle;
    else await stopFileRecorder(handle);
  }

  // ---------- Mosaïque et plan de l'orateur ----------
  // Participants présents : l'animatrice d'abord, puis les invités dans leur ordre d'arrivée.
  function tiles() {
    const list = [{ id: 'local', name: config.hostName, video: camVideoEl && camVideoEl.videoWidth > 0 ? camVideoEl : null }];
    for (const p of guests().sort((a, b) => a.order - b.order)) {
      list.push({ id: p.info.id, name: p.info.name, video: p.videoEl && p.videoEl.videoWidth > 0 ? p.videoEl : null });
    }
    return list.slice(0, 4);
  }

  // Emplacements uniquement pour les participants présents (pas de case vide).
  function mosaicLayout(n, W, H) {
    if (n <= 1) return [[0, 0, W, H]];
    if (n === 2) return [[0, H / 4, W / 2, H / 2], [W / 2, H / 4, W / 2, H / 2]];
    if (n === 3) return [[0, 0, W / 2, H / 2], [W / 2, 0, W / 2, H / 2], [W / 4, H / 2, W / 2, H / 2]];
    return [[0, 0, W / 2, H / 2], [W / 2, 0, W / 2, H / 2], [0, H / 2, W / 2, H / 2], [W / 2, H / 2, W / 2, H / 2]];
  }

  function drawTile(c2d, t, x, y, w, h, big) {
    if (t.video) {
      const vw = t.video.videoWidth; const vh = t.video.videoHeight;
      const scale = Math.min(w / vw, h / vh);
      const dw = vw * scale; const dh = vh * scale;
      c2d.drawImage(t.video, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    } else {
      // Participant sans caméra : une vignette avec son prénom.
      const m = Math.max(2, w / 160);
      c2d.fillStyle = '#211f1d';
      c2d.fillRect(x + m, y + m, w - 2 * m, h - 2 * m);
      c2d.fillStyle = '#ffb59b';
      c2d.font = `bold ${Math.round((big ? 0.09 : 0.075) * Math.min(w * 1.6, h * 2.8))}px system-ui, sans-serif`;
      c2d.textAlign = 'center';
      c2d.textBaseline = 'middle';
      c2d.fillText(t.name, x + w / 2, y + h / 2);
    }
  }

  function drawMosaic(c2d, W = 1280, H = 720) {
    c2d.fillStyle = '#000';
    c2d.fillRect(0, 0, W, H);
    const list = tiles();
    const cells = mosaicLayout(list.length, W, H);
    list.forEach((t, i) => { const [x, y, w, h] = cells[i]; drawTile(c2d, t, x, y, w, h, list.length === 1); });
  }

  // Plan de l'orateur : la personne qui parle en plein cadre.
  const speaker = { id: 'local', since: 0, candidate: null, candSince: 0 };

  function updateSpeaker() {
    if (!ducker) return;
    const now = Date.now();
    let best = null;
    let bestScore = -Infinity;
    for (const [id, src] of ducker.sources) {
      if (src.echo) continue; // simple écho de quelqu'un d'autre : pas une prise de parole
      if (id !== 'local' && !participants.has(id)) continue;
      const recent = src.history.slice(-6); // 120 ms
      if (!recent.length) continue;
      const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
      if (avg < -15) continue; // ne parle pas
      if (avg > bestScore) { bestScore = avg; best = id; }
    }
    if (speaker.id !== 'local' && !participants.has(speaker.id)) { speaker.id = 'local'; speaker.since = now; }
    if (!best || best === speaker.id) { speaker.candidate = null; return; }
    if (speaker.candidate !== best) { speaker.candidate = best; speaker.candSince = now; return; }
    // On change de plan si la personne parle depuis 0,25 s, et pas plus d'une fois par seconde.
    if (now - speaker.candSince >= 250 && now - speaker.since >= 1000) {
      speaker.id = best;
      speaker.since = now;
      speaker.candidate = null;
    }
  }

  function drawSpeaker(c2d, W = 1280, H = 720) {
    c2d.fillStyle = '#000';
    c2d.fillRect(0, 0, W, H);
    const list = tiles();
    const t = list.find((x) => x.id === speaker.id) || list[0];
    drawTile(c2d, t, 0, 0, W, H, true);
  }

  function canvasRecorder(draw, fps) {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const c2d = canvas.getContext('2d');
    draw(c2d);
    const timer = setInterval(() => draw(c2d), 1000 / fps);
    const stream = canvas.captureStream(fps);
    for (const t of mixDest.stream.getAudioTracks()) stream.addTrack(t.clone());
    return { canvas, timer, stream };
  }

  async function startMosaic() {
    const mos = canvasRecorder((c) => drawMosaic(c), 30);
    const spk = canvasRecorder((c) => drawSpeaker(c), 30);
    const [mHandle, sHandle] = await Promise.all([
      startFileRecorder(mos.stream, 'mosaique', '', 6000000),
      startFileRecorder(spk.stream, 'orateur', '', 6000000),
    ]);
    rec.mosaic = { timer: mos.timer, handle: mHandle, canvas: mos.canvas, speakerTimer: spk.timer, speakerHandle: sHandle };
  }

  async function stopMosaic() {
    if (!rec.mosaic) return;
    const m = rec.mosaic;
    rec.mosaic = null;
    await Promise.all([stopFileRecorder(m.handle), stopFileRecorder(m.speakerHandle)]);
    clearInterval(m.timer);
    clearInterval(m.speakerTimer);
  }

  // Mosaïque renvoyée aux invités pendant la séance (640×360, 15 images/s, qualité réduite).
  let returnMosaic = null;
  function startReturnMosaic() {
    if (returnMosaic) return returnMosaic.track;
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    const c2d = canvas.getContext('2d');
    drawMosaic(c2d, 640, 360);
    const timer = setInterval(() => { drawMosaic(c2d, 640, 360); updateSpeaker(); }, 1000 / 15);
    const track = canvas.captureStream(15).getVideoTracks()[0];
    try { track.contentHint = 'motion'; } catch (e) { /* ignore */ }
    returnMosaic = { canvas, timer, track };
    return track;
  }

  // ======================= Caméra de l'animatrice =======================
  // camId : '' = caméra par défaut, 'none' = pas de caméra, sinon l'identifiant choisi.
  async function openCamera(camId) {
    if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
    if (camId === 'none') { showHostTile(); return; }
    const video = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };
    if (camId) video.deviceId = { exact: camId };
    try {
      camStream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch (e) {
      if (camId) {
        try { camStream = await navigator.mediaDevices.getUserMedia({ video: { ...video, deviceId: undefined }, audio: false }); } catch (e2) { camStream = null; }
      }
    }
    showHostTile();
  }

  function showHostTile() {
    let fig = $('host-figure');
    if (!camStream) {
      if (fig) fig.remove();
      camVideoEl = null;
      updateVideosEmpty();
      return;
    }
    if (!fig) {
      fig = document.createElement('figure');
      fig.id = 'host-figure';
      const video = document.createElement('video');
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      video.className = 'mirror';
      const cap = document.createElement('figcaption');
      const name = document.createElement('span');
      name.id = 'host-figure-name';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Plein écran';
      btn.setAttribute('aria-label', 'Afficher votre vidéo en plein écran');
      btn.addEventListener('click', () => video.requestFullscreen().catch(() => announce('Plein écran impossible.', true)));
      cap.append(name, btn);
      fig.append(video, cap);
      $('videos').prepend(fig);
      camVideoEl = video;
    }
    $('host-figure-name').textContent = (config ? config.hostName : 'Vous') + ' (vous)';
    camVideoEl.setAttribute('aria-label', 'Votre vidéo');
    camVideoEl.srcObject = camStream;
    camVideoEl.play().catch(() => {});
    updateVideosEmpty();
  }

  function updateVideosEmpty() {
    $('videos-empty').hidden = !!$('videos').querySelector('figure');
  }

  async function changeCam() {
    const id = $('cam-select').value;
    const hadVideo = rec.hostVideo && rec.hostVideo !== 'starting' ? rec.hostVideo : null;
    if (hadVideo) { rec.hostVideo = null; await stopFileRecorder(hadVideo); }
    await openCamera(id);
    await studio.setConfig({ camId: id });
    config.camId = id;
    if (rec.active) startHostVideo();
    announce(id === 'none' ? 'Caméra désactivée : votre prénom apparaîtra dans la mosaïque.' : (camStream ? 'Caméra activée.' : 'Impossible d\'utiliser cette caméra.'), !camStream && id !== 'none');
  }

  // ======================= Participants =======================
  function participantFor(info) {
    let p = participants.get(info.id);
    if (!p) {
      p = { info, state: 'new', order: joinOrder++, cap: null, audioTrack: null, videoTrack: null, videoEl: null, figure: null, videoRec: null, trackKey: null, trackName: null };
      participants.set(info.id, p);
    }
    return p;
  }

  async function onTrack(peer, track) {
    const p = participantFor(peer);
    if (track.kind === 'audio') {
      if (p.cap) destroyCapture(p.cap);
      p.audioTrack = track;
      p.cap = createCapture(track, { playback: true, id: peer.id });
      if (rec.active && peer.role === 'guest') {
        p.trackKey = p.trackKey || guestKey(p);
        p.trackName = await attachTrackFile(p.cap, p.trackKey, peer.name);
      }
    } else if (track.kind === 'video' && peer.role === 'guest') {
      p.videoTrack = track;
      showVideo(p, track);
      if (rec.active) startGuestVideo(p);
    }
    renderPeople();
  }

  function showVideo(p, track) {
    if (!p.figure) {
      const fig = document.createElement('figure');
      const video = document.createElement('video');
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      video.setAttribute('aria-label', 'Vidéo de ' + p.info.name);
      const cap = document.createElement('figcaption');
      const name = document.createElement('span');
      name.textContent = p.info.name;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Plein écran';
      btn.setAttribute('aria-label', 'Afficher la vidéo de ' + p.info.name + ' en plein écran');
      btn.addEventListener('click', () => {
        video.requestFullscreen().catch(() => announce('Plein écran impossible.', true));
      });
      cap.append(name, btn);
      fig.append(video, cap);
      $('videos').appendChild(fig);
      p.figure = fig;
      p.videoEl = video;
    }
    p.videoEl.srcObject = new MediaStream([track]);
    p.videoEl.play().catch(() => {});
    updateVideosEmpty();
  }

  async function removeParticipant(info) {
    const p = participants.get(info.id);
    if (!p) return;
    participants.delete(info.id);
    destroyCapture(p.cap);
    const vr = p.videoRec;
    p.videoRec = null;
    if (vr && vr !== 'starting') stopFileRecorder(vr);
    if (p.figure) p.figure.remove();
    updateVideosEmpty();
    renderPeople();
  }

  function renderPeople() {
    const ul = $('people');
    // Garder le focus sur le même bouton après la mise à jour de la liste (lecteurs d'écran).
    const active = document.activeElement;
    const keep = active && ul.contains(active) ? active.dataset.focusKey : null;
    ul.textContent = '';
    const me = document.createElement('li');
    const muted = localStream && localStream.getAudioTracks()[0] && !localStream.getAudioTracks()[0].enabled;
    me.textContent = (config ? config.hostName : 'Vous') + ' (vous)' + (muted ? ' : micro coupé' : ' : micro activé');
    ul.appendChild(me);
    for (const p of [...participants.values()].sort((a, b) => a.order - b.order)) {
      const li = document.createElement('li');
      const st = p.state === 'connected' ? 'connecté(e)' : p.state === 'stuck' ? 'connexion bloquée' : p.state === 'relay-attempt' ? 'essai par le relais de secours' : (p.state === 'failed' || p.state === 'disconnected') ? 'connexion difficile' : 'connexion en cours';
      const extra = p.info.role === 'guest' && !p.videoTrack && p.state === 'connected' ? ', sans vidéo' : '';
      const mic = p.info.muted ? ', micro coupé' : ', micro activé';
      const label = document.createElement('span');
      label.textContent = `${p.info.name} : ${st}${mic}${extra}`;
      li.appendChild(label);
      if (p.info.role === 'guest') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'small';
        btn.dataset.focusKey = 'mic-' + p.info.id;
        btn.textContent = p.info.muted ? `Demander à ${p.info.name} de réactiver son micro` : `Couper le micro de ${p.info.name}`;
        btn.addEventListener('click', () => {
          if (!mesh) return;
          if (p.info.muted) {
            mesh.hostMic(p.info.id, false);
            announce(`Demande envoyée : ${p.info.name} peut réactiver son micro.`);
          } else {
            mesh.hostMic(p.info.id, true);
            announce(`Micro de ${p.info.name} coupé.`);
          }
        });
        li.appendChild(btn);
        const kb = document.createElement('button');
        kb.type = 'button';
        kb.className = 'small';
        kb.dataset.focusKey = 'kick-' + p.info.id;
        kb.textContent = `Retirer ${p.info.name} du canal…`;
        kb.addEventListener('click', () => askKick(p));
        li.appendChild(kb);
      }
      ul.appendChild(li);
    }
    if (keep) {
      const again = ul.querySelector(`[data-focus-key="${keep}"]`);
      if (again) again.focus();
    }
    if (!participants.size) {
      const li = document.createElement('li');
      li.className = 'help';
      li.textContent = "En attente d'invités. Envoyez-leur le lien d'invitation.";
      ul.appendChild(li);
    }
  }

  // ======================= Connexion =======================
  function inviteLink() {
    return creds.workerUrl.replace(/\/+$/, '') + '/r/' + creds.roomId;
  }

  function startMesh() {
    $('invite-link').value = inviteLink();
    mesh = new PodcastMesh({
      baseUrl: creds.workerUrl,
      roomId: creds.roomId,
      role: 'host',
      name: config.hostName,
      key: creds.hostKey,
      localStream,
      outVideo: startReturnMosaic(),
    });
    mesh.addEventListener('status', (e) => {
      const { state } = e.detail;
      const before = serviceState;
      serviceState = state;
      if (state === 'connected') {
        setLocked(!!e.detail.locked, false);
        setPill('Service connecté', 'ok');
        if (before !== 'connected') announce('Service connecté : les invités peuvent rejoindre avec le lien.');
        if (rec.active) mesh.setRecording(true, rec.paused);
      } else if (state === 'reconnecting') {
        setPill('Reconnexion au service…', 'warn');
        if (before === 'connected') announce('Connexion au service perdue, reconnexion en cours…', true);
      } else if (state === 'connecting') {
        setPill('Connexion au service…', '');
      }
    });
    mesh.addEventListener('lock', (e) => { setLocked(e.detail.locked, true); });
    mesh.addEventListener('peer-joined', (e) => {
      announce(e.detail.peer.name + ' a rejoint le canal.');
    });
    mesh.addEventListener('peer-added', (e) => { participantFor(e.detail.peer); renderPeople(); });
    mesh.addEventListener('peer-left', (e) => {
      if (!mesh || mesh.leaving) { removeParticipant(e.detail.peer); return; }
      announce(e.detail.peer.name + ' a quitté le canal.');
      removeParticipant(e.detail.peer);
    });
    mesh.addEventListener('peer-state', (e) => {
      const p = participants.get(e.detail.peer.id);
      if (!p) return;
      const prev = p.state;
      p.state = e.detail.state;
      if (p.state === 'connected' && prev !== 'connected') announce('Connexion établie avec ' + p.info.name + '.');
      if (p.state === 'failed' && prev !== 'failed') announce('Connexion difficile avec ' + p.info.name + '.', true);
      if (p.state === 'relay-attempt') announce(`Connexion directe impossible avec ${p.info.name} : passage par le relais de secours…`);
      if (p.state === 'stuck') announce(`La connexion avec ${p.info.name} n'arrive pas à s'établir. Utilisez « Copier le diagnostic de connexion » pour en savoir plus.`, true);
      renderPeople();
    });
    mesh.addEventListener('track', (e) => onTrack(e.detail.peer, e.detail.track));
    mesh.addEventListener('chat-history', (e) => {
      chat.clear();
      for (const m of e.detail.messages) chat.add(m, { mine: m.id === mesh.id, quiet: true });
    });
    mesh.addEventListener('chat', (e) => chat.add(e.detail.message, { mine: e.detail.mine }));
    mesh.addEventListener('mic', (e) => {
      const p = participants.get(e.detail.id);
      if (!p) return;
      p.info.muted = e.detail.muted;
      announce(`${p.info.name} a ${e.detail.muted ? 'coupé' : 'réactivé'} son micro.`);
      renderPeople();
    });
    mesh.addEventListener('error', (e) => {
      const msgs = {
        unauthorized: "Le service a refusé la clé de l'app. Reconfigurez le service Cloudflare dans les réglages.",
        replaced: "L'app a été ouverte sur un autre ordinateur avec ce même lien. Celle-ci est déconnectée.",
      };
      const msg = msgs[e.detail.code];
      if (msg) {
        setPill('Service déconnecté', 'warn');
        announce(msg, true);
      }
    });
    mesh.start();
  }

  async function startStudio() {
    $('setup').hidden = true;
    $('studio').hidden = false;
    config = await studio.getConfig();
    creds = await studio.credentials();
    if (!creds.roomId) creds.roomId = await studio.newRoom();
    $('host-name').value = config.hostName;
    $('rec-dir').value = config.recordingsDir;
    setVolume(config.volume, false);
    renderPeople();
    try {
      await setupAudio();
      if (!localStream) {
        localStream = await openMic(config.micId);
        local = createCapture(localStream.getAudioTracks()[0], { playback: false, id: 'local' });
      }
    } catch (e) {
      announce("Impossible d'accéder à votre micro. Autorisez le micro pour cette app dans les réglages du système, puis relancez-la.", true);
    }
    if (!camStream && config.camId !== 'none') await openCamera(config.camId || '');
    await refreshDevices();
    startMesh();
    // Mise à jour silencieuse du service si l'app en contient une version plus récente.
    studio.checkService().then((r) => {
      if (r && r.updated) announce('Le service de mise en relation a été mis à jour.');
    });
  }

  async function newLink() {
    if (rec.active) {
      announce("Arrêtez d'abord l'enregistrement pour générer un nouveau lien.", true);
      return;
    }
    if (guests().length && !window.confirm('Les invités connectés seront déconnectés et l\'ancien lien ne fonctionnera plus. Continuer ?')) return;
    if (mesh) {
      mesh.closeRoom();
      await new Promise((r) => setTimeout(r, 300));
      mesh.stop();
      mesh = null;
    }
    for (const p of [...participants.values()]) await removeParticipant(p.info);
    creds.roomId = await studio.newRoom();
    startMesh();
    announce("Nouveau lien d'invitation créé. L'ancien lien ne fonctionne plus.");
    $('invite-link').focus();
  }

  async function copyLink() {
    await studio.copy(inviteLink());
    announce("Lien d'invitation copié. Collez-le dans un message pour vos invités.");
  }

  // ======================= Enregistrement =======================
  function recordedMs() {
    if (!rec.active) return 0;
    const pausedNow = rec.paused ? Date.now() - rec.pauseStartedAt : 0;
    return Date.now() - rec.startedAt - rec.pausedMs - pausedNow;
  }

  function updateRecUi() {
    const btn = $('rec-btn');
    btn.dataset.active = String(rec.active);
    btn.textContent = rec.active ? "Arrêter l'enregistrement" : "Démarrer l'enregistrement";
    btn.disabled = rec.busy;
    const pb = $('pause-btn');
    pb.disabled = !rec.active || rec.busy;
    pb.textContent = rec.paused ? "Reprendre l'enregistrement" : "Mettre en pause l'enregistrement";
    pb.setAttribute('aria-pressed', String(rec.paused));
    $('timer').classList.toggle('live', rec.active && !rec.paused);
    $('timer').classList.toggle('paused', rec.active && rec.paused);
  }

  function tick() {
    $('timer').textContent = 'Durée : ' + formatDuration(recordedMs()) + (rec.paused ? ' (en pause)' : '');
  }

  async function startRecording() {
    if (rec.active || rec.busy || !ctx) return;
    rec.busy = true;
    updateRecUi();
    try {
      if (ctx.state === 'suspended') await ctx.resume();
      const res = await studio.rec.start({ sampleRate: ctx.sampleRate });
      rec.dir = res.dir;
      rec.startFrame = nowFrame();
      rec.startedAt = Date.now();
      rec.paused = false;
      rec.pauses = [];
      rec.pausedMs = 0;
      rec.active = true;
      if (local) await attachTrackFile(local, 'animatrice', config.hostName);
      for (const p of guests()) {
        if (p.cap) {
          p.trackKey = guestKey(p);
          p.trackName = await attachTrackFile(p.cap, p.trackKey, p.info.name);
        }
        startGuestVideo(p);
      }
      startHostVideo();
      await startMosaic();
      if (mesh) mesh.setRecording(true, false);
      if (mesh && config.autoLock && !roomLocked) { mesh.lock(true); studio.log('canal verrouillé automatiquement (début de l\'enregistrement)'); }
      rec.timer = setInterval(tick, 1000);
      tick();
      $('rec-status').textContent = 'Enregistrement dans : ' + rec.dir;
      $('denoise-wrap').hidden = true;
      announce("L'enregistrement a commencé.");
    } catch (e) {
      rec.active = false;
      announce("Impossible de démarrer l'enregistrement : " + (e.message || e), true);
    }
    rec.busy = false;
    updateRecUi();
  }

  // Pause : le son et les vidéos ne sont plus enregistrés ; à la reprise, l'enregistrement
  // continue dans les mêmes fichiers, sans trou (toutes les pistes restent alignées).
  function pauseRecording() {
    if (!rec.active || rec.busy || rec.paused) return;
    rec.paused = true;
    rec.pauseFrame = nowFrame();
    rec.pauseStartedAt = Date.now();
    for (const h of allVideoHandles()) { try { if (h.recorder.state === 'recording') h.recorder.pause(); } catch (e) { /* ignore */ } }
    if (mesh) mesh.setRecording(true, true);
    updateRecUi();
    tick();
    announce("Enregistrement en pause.");
  }

  function resumeRecording() {
    if (!rec.active || rec.busy || !rec.paused) return;
    rec.pauses.push([rec.pauseFrame, nowFrame()]);
    rec.pausedMs += Date.now() - rec.pauseStartedAt;
    rec.paused = false;
    for (const h of allVideoHandles()) { try { if (h.recorder.state === 'paused') h.recorder.resume(); } catch (e) { /* ignore */ } }
    if (mesh) mesh.setRecording(true, false);
    updateRecUi();
    tick();
    announce("L'enregistrement reprend.");
  }

  function togglePause() {
    if (!rec.active) { announce("Aucun enregistrement en cours.", true); return; }
    if (rec.paused) resumeRecording();
    else pauseRecording();
  }

  async function stopRecording() {
    if (!rec.active || rec.busy) return;
    rec.busy = true;
    const endFrame = nowFrame();
    const totalFrames = endFrame - rec.startFrame - pausedTotalFrames(endFrame);
    const duration = recordedMs();
    // Vide les derniers échantillons en attente dans chaque capture.
    for (const cap of [local, ...guests().map((p) => p.cap)]) if (cap) cap.node.port.postMessage('flush');
    await new Promise((r) => setTimeout(r, 150));
    rec.active = false;
    rec.paused = false;
    clearInterval(rec.timer);
    updateRecUi();
    if (mesh) mesh.setRecording(false, false);
    announce('Enregistrement arrêté. Finalisation des fichiers…');
    const videoStops = [];
    for (const p of guests()) {
      const vr = p.videoRec;
      p.videoRec = null;
      if (vr && vr !== 'starting') videoStops.push(stopFileRecorder(vr));
    }
    const hv = rec.hostVideo;
    rec.hostVideo = null;
    if (hv && hv !== 'starting') videoStops.push(stopFileRecorder(hv));
    videoStops.push(stopMosaic());
    await Promise.all(videoStops);
    for (const cap of [local, ...guests().map((p) => p.cap)]) if (cap) { cap.key = null; cap.pending = []; }
    for (const p of guests()) { p.trackKey = null; p.trackName = null; }
    const res = await studio.rec.stop(totalFrames);
    $('timer').textContent = 'Durée : ' + formatDuration(duration);

    if (res && res.raw && res.raw.length) {
      $('denoise-wrap').hidden = false;
      $('denoise-progress').value = 0;
      $('rec-status').textContent = 'Création des versions filtrées en cours…';
      announce('Création des versions filtrées en cours. Vous pouvez continuer à utiliser l\'app.');
      const dn = await studio.rec.denoise(res.raw);
      $('denoise-progress').value = 100;
      if (dn.ok) {
        $('rec-status').textContent = `Enregistrement terminé (${formatDuration(duration, true)}). Fichiers dans : ${res.dir}`;
        announce(`Enregistrement terminé : ${plural(res.raw.length, 'piste', 'pistes')}, en versions brute et filtrée. Utilisez « Ouvrir le dossier des enregistrements » pour y accéder.`);
      } else {
        $('rec-status').textContent = 'Pistes brutes enregistrées dans : ' + res.dir + '. Le filtre a échoué : ' + dn.message;
        announce('Les pistes brutes sont enregistrées, mais la création des versions filtrées a échoué : ' + dn.message, true);
      }
    }
    rec.lastDir = res && res.dir;
    rec.busy = false;
    updateRecUi();
  }

  function toggleRecording() {
    if (rec.active) stopRecording();
    else startRecording();
  }

  // ======================= Son =======================
  function setVolume(v, save) {
    const value = Math.max(0, Math.min(100, Number(v)));
    $('volume').value = String(value);
    $('volume').setAttribute('aria-valuetext', value + ' %');
    $('volume-out').textContent = value + ' %';
    if (masterGain) masterGain.gain.setTargetAtTime(value / 100, ctx.currentTime, 0.02);
    if (save) studio.setConfig({ volume: value });
  }

  function toggleMute() {
    const t = localStream && localStream.getAudioTracks()[0];
    if (!t) return;
    t.enabled = !t.enabled;
    const muted = !t.enabled;
    if (mesh) mesh.setMic(muted);
    $('mute-btn').setAttribute('aria-pressed', String(muted));
    $('mute-btn').textContent = muted ? 'Réactiver mon micro' : 'Couper mon micro';
    announce(muted ? 'Votre micro est coupé.' : 'Votre micro est réactivé.');
    renderPeople();
  }

  async function refreshDevices() {
    let devices = [];
    try { devices = await navigator.mediaDevices.enumerateDevices(); } catch (e) { return; }
    const fill = (select, kind, current) => {
      select.textContent = '';
      const def = document.createElement('option');
      def.value = '';
      def.textContent = 'Par défaut du système';
      select.appendChild(def);
      devices.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default').forEach((d, i) => {
        const o = document.createElement('option');
        o.value = d.deviceId;
        o.textContent = d.label || `${kind === 'audioinput' ? 'Micro' : 'Sortie'} ${i + 1}`;
        select.appendChild(o);
      });
      select.value = [...select.options].some((o) => o.value === current) ? current : '';
    };
    fill($('mic-select'), 'audioinput', config.micId);
    fill($('out-select'), 'audiooutput', config.outputId);
    const cams = devices.filter((d) => d.kind === 'videoinput' && d.deviceId);
    const cs = $('cam-select');
    cs.textContent = '';
    const none = document.createElement('option');
    none.value = 'none';
    none.textContent = 'Aucune caméra (prénom affiché dans la mosaïque)';
    cs.appendChild(none);
    if (cams.length) {
      const def = document.createElement('option');
      def.value = '';
      def.textContent = 'Caméra par défaut du système';
      cs.appendChild(def);
    }
    cams.forEach((d, i) => {
      const o = document.createElement('option');
      o.value = d.deviceId;
      o.textContent = d.label || `Caméra ${i + 1}`;
      cs.appendChild(o);
    });
    const wanted = config.camId === undefined ? '' : config.camId;
    cs.value = [...cs.options].some((o) => o.value === wanted) ? wanted : (cams.length ? '' : 'none');
  }

  async function changeMic() {
    const id = $('mic-select').value;
    try {
      const stream = await openMic(id);
      const track = stream.getAudioTracks()[0];
      const old = localStream && localStream.getAudioTracks()[0];
      if (old) track.enabled = old.enabled;
      if (mesh) {
        for (const entry of mesh.peers.values()) {
          for (const s of entry.pc.getSenders()) if (s.track && s.track.kind === 'audio') await s.replaceTrack(track);
        }
      }
      const key = local && local.key;
      destroyCapture(local);
      if (old) { localStream.removeTrack(old); old.stop(); }
      if (!localStream) localStream = new MediaStream();
      localStream.addTrack(track);
      local = createCapture(track, { playback: false, id: 'local' });
      if (rec.active && key) await attachTrackFile(local, key, config.hostName);
      await studio.setConfig({ micId: id });
      config.micId = id;
      announce('Micro changé.');
    } catch (e) {
      announce('Impossible d\'utiliser ce micro.', true);
    }
  }

  async function changeOutput() {
    const id = $('out-select').value;
    try {
      if (ctx && ctx.setSinkId) await ctx.setSinkId(id);
      await studio.setConfig({ outputId: id });
      config.outputId = id;
      PostUI.setOutput(id);
      announce('Sortie audio changée.');
    } catch (e) {
      announce('Impossible d\'utiliser cette sortie audio.', true);
    }
  }

  // ======================= Raccourcis =======================
  const mod = isMac ? 'Cmd' : 'Ctrl';
  const SHORTCUTS = [
    [`${mod} + Maj + R`, "Démarrer ou arrêter l'enregistrement"],
    [`${mod} + Maj + P`, "Mettre en pause ou reprendre l'enregistrement"],
    [`${mod} + Maj + M`, 'Couper ou réactiver mon micro'],
    [`${mod} + Maj + C`, "Copier le lien d'invitation"],
    [`${mod} + Maj + L`, "Générer un nouveau lien d'invitation"],
    [`${mod} + Maj + E`, "Annoncer l'état : service, invités, enregistrement"],
    [`${mod} + Maj + T`, 'Aller au champ de message'],
    [`${mod} + Maj + O`, 'Ouvrir le dossier des enregistrements'],
    [`${mod} + ,`, 'Réglages du service Cloudflare'],
  ];

  // Liste à jour (raccourcis personnalisés compris), d'après les menus de l'app.
  async function showShortcuts() {
    await Help.shortcutsHtml($('shortcuts-list'));
    $('shortcuts-dialog').showModal();
  }
  void SHORTCUTS;

  // Annuler / Rétablir : dans un champ de texte, la saisie ; dans la post-production, le montage.
  function isTextField(e) {
    return e && (e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && /^(text|password|search|email|url|)$/i.test(e.type)) || e.isContentEditable);
  }
  function undoRedo(kind) {
    if (isTextField(document.activeElement)) { document.execCommand(kind); return; }
    if (PostUI.isActive()) { if (kind === 'undo') PostUI.undo(); else PostUI.redo(); }
  }

  function onMenu(action) {
    if (action.startsWith('post:')) { PostUI.menu(action.slice(5)); return; }
    if (['new-link', 'copy-link', 'toggle-record', 'toggle-pause', 'toggle-mute', 'toggle-lock', 'chat', 'open-folder', 'settings'].includes(action) && PostUI.isActive()) PostUI.showTab('production');
    switch (action) {
      case 'undo': case 'redo': undoRedo(action); break;
      case 'tab:production': PostUI.showTab('production'); break;
      case 'tab:post': PostUI.showTab('post'); break;
      case 'new-link': if (creds) newLink(); break;
      case 'copy-link': if (creds) copyLink(); break;
      case 'toggle-record': toggleRecording(); break;
      case 'toggle-pause': togglePause(); break;
      case 'toggle-mute': toggleMute(); break;
      case 'toggle-lock': toggleLock(); break;
      case 'announce-state': announce(stateSummary()); break;
      case 'open-folder': studio.openPath(rec.lastDir || null); break;
      case 'settings': showSetup(true); break;
      case 'shortcuts': showShortcuts(); break;
      case 'shortcuts-edit': Help.openKeys(); break;
      case 'manual': Help.openManual(); break;
      case 'help-context': Help.openManual(Help.contextSection()); break;
      case 'command-search': Help.openCommands(); break;
      case 'assistant': Assistant.open(); break;
      case 'notes': Help.openNotes(); break;
      case 'chat': $('chat-input').focus(); break;
      case 'theme:system': case 'theme:light': case 'theme:dark': {
        const v = action.split(':')[1];
        $('theme-select').value = v;
        announce('Thème ' + { system: 'automatique', light: 'clair', dark: 'sombre' }[v] + '.');
        break;
      }
      case 'stop-and-quit':
        (async () => { await stopRecording(); await studio.quit(); })();
        break;
      default: break;
    }
  }

  // ======================= Initialisation =======================
  async function init() {
    config = await studio.getConfig();
    studio.onMenu(onMenu);
    Help.init({ runAction: onMenu, announce: (m) => announce(m) });
    Assistant.init({ announce: (m) => announce(m) });
    window.AppMenu = onMenu; // utilisé par les tests automatiques
    PostUI.init(config).catch((e) => studio.log('post-production : ' + e.message));
    Help.maybeShowNotes(config);
    studio.onDeployStep((step) => {
      const li = document.createElement('li');
      li.textContent = step;
      $('setup-steps').appendChild(li);
      announce(step);
    });
    studio.onUpdateStatus((u) => {
      if (u.kind === 'available') {
        $('update-text').textContent = `Une nouvelle version (${u.version}) est disponible.`;
        $('update-banner').hidden = false;
        $('update-btn').hidden = false;
        announce(`Une nouvelle version ${u.version} est disponible. Pour l'installer : bouton « Installer la mise à jour », ou menu Aide, Rechercher les mises à jour.`);
      } else if (u.kind === 'downloading') {
        $('update-text').textContent = 'Téléchargement de la mise à jour…';
        $('update-banner').hidden = false;
        $('update-btn').hidden = true;
        announce('Téléchargement de la mise à jour…');
      } else if (u.kind === 'progress') {
        $('update-text').textContent = `Téléchargement de la mise à jour : ${u.percent} %`;
        announce(`Téléchargement : ${u.percent} %`);
      } else if (u.kind === 'installing') {
        $('update-text').textContent = "Installation de la mise à jour. L'app va se fermer et se rouvrir.";
        announce("Installation de la mise à jour. L'app va se fermer et se rouvrir toute seule.", true);
      }
    });
    $('update-btn').addEventListener('click', () => studio.checkUpdates());
    studio.onDenoiseProgress((p) => {
      const pct = Math.round(((p.file + p.ratio) / p.files) * 100);
      $('denoise-progress').value = pct;
    });

    $('setup-form').addEventListener('submit', submitSetup);
    $('setup-show').addEventListener('change', () => {
      const type = $('setup-show').checked ? 'text' : 'password';
      $('setup-token').type = type;
      $('setup-turn-token').type = type;
      $('setup-static-pass').type = type;
    });
    $('setup-cancel').addEventListener('click', () => {
      $('setup').hidden = true;
      $('studio').hidden = false;
      setPill(serviceState === 'connected' ? 'Service connecté' : 'Connexion au service…', serviceState === 'connected' ? 'ok' : '');
      $('reconfigure').focus();
    });
    $('copy-link').addEventListener('click', copyLink);
    $('new-link').addEventListener('click', newLink);
    $('rec-btn').addEventListener('click', toggleRecording);
    $('pause-btn').addEventListener('click', togglePause);
    $('cam-select').addEventListener('change', changeCam);
    $('open-folder').addEventListener('click', () => studio.openPath(rec.lastDir || null));
    $('volume').addEventListener('input', () => setVolume($('volume').value, false));
    $('volume').addEventListener('change', () => setVolume($('volume').value, true));
    $('mute-btn').addEventListener('click', toggleMute);
    $('mic-select').addEventListener('change', changeMic);
    $('out-select').addEventListener('change', changeOutput);
    $('lock-btn').addEventListener('click', toggleLock);
    $('auto-lock').checked = !!config.autoLock;
    $('auto-lock').addEventListener('change', async () => {
      config = await studio.setConfig({ autoLock: $('auto-lock').checked });
      announce($('auto-lock').checked ? "Le canal sera verrouillé automatiquement au début de l'enregistrement." : 'Verrouillage automatique désactivé.');
    });
    // Traité à l'envoi du formulaire (immédiat), pas à la fermeture de la fenêtre.
    $('kick-dialog').querySelector('form').addEventListener('submit', (ev) => {
      const v = ev.submitter ? ev.submitter.value : 'cancel';
      const p = kickTarget;
      kickTarget = null;
      if (!p || !mesh || (v !== 'kick' && v !== 'ban')) { $('lock-btn').focus(); return; }
      mesh.kick(p.info.id, v === 'ban');
      studio.log(`invité retiré : ${p.info.name}${v === 'ban' ? ' (empêché de revenir)' : ''}`);
      announce(`${p.info.name} a été retiré${v === 'ban' ? " et ne pourra plus revenir avec ce lien depuis ce navigateur" : ''}.`);
      $('lock-btn').focus();
    });
    $('host-name').addEventListener('change', async () => {
      const name = $('host-name').value.trim() || 'Justine';
      $('host-name').value = name;
      config = await studio.setConfig({ hostName: name });
      renderPeople();
      announce('Prénom enregistré. Il sera utilisé pour le prochain enregistrement.');
    });
    $('choose-dir').addEventListener('click', async () => {
      const dir = await studio.chooseDir(config.recordingsDir);
      if (!dir) return;
      config = await studio.setConfig({ recordingsDir: dir });
      $('rec-dir').value = dir;
      announce('Dossier des enregistrements changé.');
    });
    $('reconfigure').addEventListener('click', () => showSetup(true));
    $('show-shortcuts').addEventListener('click', showShortcuts);
    $('theme-select').value = config.theme || 'system';
    $('theme-select').addEventListener('change', async () => {
      const r = await studio.setTheme($('theme-select').value);
      announce('Thème ' + r.name + '.');
    });
    const diagnosticText = async () => {
      const version = await studio.version();
      return `À contre clichés Studio ${version} (${studio.platform})\n` + (mesh ? await mesh.diagnostics() : 'Service non démarré.');
    };
    chat = new ChatUI({
      list: $('chat-list'), input: $('chat-input'), sendBtn: $('chat-send'), diagBtn: $('chat-diag'), empty: $('chat-empty'),
      announce, getMesh: () => mesh, getDiagnostic: diagnosticText,
    });
    $('diag-btn').addEventListener('click', async () => {
      const text = await diagnosticText();
      await studio.copy(text);
      announce('Diagnostic copié. Collez-le dans un message pour le transmettre.');
    });
    navigator.mediaDevices.addEventListener('devicechange', () => { if (config && config.configured) refreshDevices(); });
    updateRecUi();

    if (!config.configured) showSetup(false);
    else await startStudio();
    await finishRecovered();
  }

  // Après un plantage de la fenêtre pendant un enregistrement : l'app s'est relancée seule,
  // les pistes ont été terminées jusqu'au moment du problème ; on crée leurs versions filtrées.
  async function finishRecovered() {
    const list = await studio.rec.recovered();
    for (const r of list || []) {
      if (!r.raw || !r.raw.length) continue;
      rec.lastDir = r.dir;
      const what = r.kind === 'computer'
        ? "Un enregistrement interrompu brutalement (app bloquée ou ordinateur redémarré) a été retrouvé et réparé"
        : "L'app a redémarré toute seule après un problème. L'enregistrement est sauvegardé jusqu'au moment du problème";
      $('rec-status').textContent = what + ', dans : ' + r.dir;
      announce('Attention : ' + what + '. Les versions filtrées sont en cours de création. Bouton « Ouvrir le dossier des enregistrements » pour y accéder.' + (r.kind === 'computer' ? '' : " Relancez l'enregistrement pour continuer : il sera créé dans un nouveau dossier."), true);
      $('denoise-wrap').hidden = false;
      $('denoise-progress').value = 0;
      const dn = await studio.rec.denoise(r.raw);
      $('denoise-progress').value = 100;
      if (!dn.ok) announce('La création des versions filtrées a échoué : ' + dn.message, true);
      else announce('Versions filtrées de l\'enregistrement retrouvé créées.');
    }
  }

  // Les erreurs de la fenêtre vont dans le journal (menu Aide › Afficher le journal de l'app).
  window.addEventListener('error', (e) => studio.log('erreur : ' + (e.message || e.error)));
  window.addEventListener('unhandledrejection', (e) => studio.log('promesse rejetée : ' + ((e.reason && e.reason.message) || e.reason)));

  init();
})();
