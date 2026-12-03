// Page des invités du podcast « À contre clichés ».
/* global PodcastMesh, EchoDucker, VoiceLeveler, ChatUI */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const roomId = location.pathname.split('/').filter(Boolean)[1];
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

  let mesh = null;
  let localStream = null;
  let wakeLock = null;
  let recording = false;
  let hostPresent = false;
  let lastState = '';
  const people = new Map(); // id -> { name, role, state }
  const audioEls = new Map();

  // ---------- Annonces pour les lecteurs d'écran ----------
  function announce(message, urgent) {
    const el = urgent ? $('alerter') : $('announcer');
    el.textContent = '';
    setTimeout(() => { el.textContent = message; }, 60);
  }

  function show(step) {
    for (const id of ['step-form', 'step-live', 'step-end']) $(id).hidden = id !== step;
  }

  function setState(text, kind, speak) {
    const el = $('state');
    el.textContent = text;
    el.className = 'state' + (kind ? ' ' + kind : '');
    if (speak !== false && text !== lastState) announce(text);
    lastState = text;
  }

  function renderPeople() {
    const ul = $('people');
    ul.textContent = '';
    const me = document.createElement('li');
    const myTrack = localStream && localStream.getAudioTracks()[0];
    me.textContent = ($('name').value.trim() || 'Vous') + ' (vous)' + (myTrack && !myTrack.enabled ? ' : micro coupé' : ' : micro activé');
    ul.appendChild(me);
    for (const p of people.values()) {
      const li = document.createElement('li');
      const role = p.role === 'host' ? ' (animatrice)' : '';
      const st = p.state === 'connected' ? 'connecté(e)' : p.state === 'stuck' ? 'connexion bloquée' : p.state === 'relay-attempt' ? 'essai par le relais' : p.state === 'failed' ? 'connexion difficile' : 'connexion en cours';
      li.textContent = p.name + role + ' : ' + st + (p.muted ? ', micro coupé' : '');
      ul.appendChild(li);
    }
  }

  function refreshMainState() {
    const host = [...people.values()].find((p) => p.role === 'host');
    // Conseil VPN : seulement quand la connexion avec l'animatrice a du mal à s'établir.
    const hard = !!host && ['relay-attempt', 'stuck', 'failed', 'disconnected'].includes(host.state);
    const hint = $('vpn-hint');
    if (hard && hint.hidden) announce(hint.textContent);
    hint.hidden = !hard;
    if (!host) {
      setState("En attente de l'animatrice…", 'warn');
    } else if (host.state === 'connected') {
      setState('Connexion active : vous êtes en ligne avec le podcast À contre clichés.', 'ok');
    } else if (host.state === 'relay-attempt') {
      setState('Connexion directe impossible : passage par le relais de secours…', '');
    } else if (host.state === 'stuck') {
      setState("La connexion avec l'animatrice n'arrive pas à s'établir. Votre réseau la bloque peut-être : essayez un autre réseau (par exemple le partage de connexion de votre téléphone).", 'warn');
    } else if (host.state === 'failed' || host.state === 'disconnected') {
      setState('Connexion difficile avec l\'animatrice, nouvelle tentative en cours…', 'warn');
    } else {
      setState('Connexion en cours…', '');
    }
  }

  let paused = false;
  function setRecording(active, speak, isPaused) {
    const wasPaused = paused;
    const wasRecording = recording;
    recording = active;
    paused = active && !!isPaused;
    $('recording-state').hidden = !active;
    $('recording-state').textContent = paused ? 'Enregistrement en pause' : 'Enregistrement en cours';
    $('recording-state').classList.toggle('paused', paused);
    if (!speak) return;
    if (active && paused && !wasPaused) announce("L'enregistrement est en pause.");
    else if (active && !paused && wasPaused && wasRecording) announce("L'enregistrement reprend.");
    else if (active && !wasRecording) announce(paused ? "L'enregistrement est en pause." : "L'enregistrement a commencé.");
    else if (!active && wasRecording) announce("L'enregistrement est arrêté.");
  }

  // ---------- Micro et caméra ----------
  async function getMedia() {
    const audio = {
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
      sampleRate: 48000,
    };
    const video = {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 30 },
      facingMode: 'user',
    };
    try {
      return { stream: await navigator.mediaDevices.getUserMedia({ audio, video }), videoOk: true };
    } catch (err) {
      // Pas de caméra ou caméra refusée : on tente l'audio seul.
      const stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
      return { stream, videoOk: false };
    }
  }

  async function keepAwake() {
    try {
      if ('wakeLock' in navigator && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch (e) { /* non pris en charge */ }
  }

  // ---------- Son des autres participants (avec filtre anti-bruit à l'écoute) ----------
  let audioCtx = null;
  let denoiseReady = false;
  let ducker = null;
  let leveler = null;
  const denoiseNodes = new Map();

  // Firefox ne mélange pas correctement les sons WebRTC dans l'audio web quand les fréquences
  // d'échantillonnage diffèrent : on y garde la lecture directe (sans filtre d'écoute), plus sûre.
  const isFirefox = /firefox/i.test(navigator.userAgent);

  function createAudioContext() {
    if (isFirefox) { audioCtx = null; return; }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      try {
        audioCtx = new AC({ latencyHint: 'interactive', sampleRate: 48000 });
      } catch (e) {
        audioCtx = new AC({ latencyHint: 'interactive' });
      }
      audioCtx.resume().catch(() => {});
    } catch (e) { audioCtx = null; }
  }

  async function loadDenoise() {
    if (!audioCtx || !audioCtx.audioWorklet) { window.__denoise = 'off'; return; }
    try {
      await audioCtx.audioWorklet.addModule('/w/shim.js');
      await audioCtx.audioWorklet.addModule('/w/denoise.js');
      denoiseReady = true;
    } catch (e) {
      denoiseReady = false; // le son reste audible, simplement sans filtre
    }
    window.__denoise = denoiseReady ? 'ready' : 'off';
  }

  function playStream(peer, stream) {
    let el = audioEls.get(peer.id);
    if (!el) {
      el = document.createElement('audio');
      el.autoplay = true;
      el.setAttribute('playsinline', '');
      $('audio-sink').appendChild(el);
      audioEls.set(peer.id, el);
    }
    if (el.srcObject !== stream) el.srcObject = stream;
    if (denoiseReady && audioCtx && !denoiseNodes.has(peer.id)) {
      try {
        const src = audioCtx.createMediaStreamSource(stream);
        const node = new AudioWorkletNode(audioCtx, 'denoise', { outputChannelCount: [1] });
        const duck = audioCtx.createGain();
        src.connect(node);
        // Égaliseur de volume + limiteur : chaque voix au même niveau, sans saturation.
        (leveler ? leveler.add(peer.id, node) : node).connect(duck);
        duck.connect(audioCtx.destination);
        if (ducker) ducker.add(peer.id, src, duck);
        denoiseNodes.set(peer.id, { src, node, duck });
        el.muted = true; // l'élément reste lu (nécessaire au navigateur), le son passe par le filtre
      } catch (e) { el.muted = false; }
    }
    el.play().catch(() => {
      $('sound-btn').hidden = false;
      announce('Le son est bloqué par votre navigateur. Activez le bouton « Activer le son ».', true);
    });
  }

  // Mosaïque de tous les participants, renvoyée par l'animatrice.
  function showMosaic(track) {
    const v = $('mosaic');
    v.srcObject = new MediaStream([track]);
    v.play().catch(() => {});
    $('mosaic-wrap').hidden = false;
    track.addEventListener('ended', () => { $('mosaic-wrap').hidden = true; });
  }

  function stopAudio(id) {
    const dn = denoiseNodes.get(id);
    if (dn) {
      if (ducker) ducker.remove(id);
      if (leveler) leveler.remove(id);
      try { dn.src.disconnect(); dn.node.disconnect(); dn.duck.disconnect(); } catch (e) { /* ignore */ }
      denoiseNodes.delete(id);
    }
    const el = audioEls.get(id);
    if (el) { el.srcObject = null; el.remove(); audioEls.delete(id); }
  }

  // ---------- Connexion ----------
  async function join(event) {
    event.preventDefault();
    const name = $('name').value.trim();
    const err = $('name-error');
    if (!name) {
      err.textContent = 'Veuillez indiquer votre prénom.';
      err.hidden = false;
      $('name').setAttribute('aria-invalid', 'true');
      $('name').focus();
      return;
    }
    err.hidden = true;
    $('name').removeAttribute('aria-invalid');
    $('join-btn').disabled = true;
    $('join-btn').textContent = 'Connexion…';
    if (!audioCtx) createAudioContext(); // pendant le clic : nécessaire sur iPhone
    const denoiseLoading = loadDenoise();
    announce('Demande d\'accès au micro et à la caméra…');

    let videoOk = false;
    try {
      const media = await getMedia();
      localStream = media.stream;
      videoOk = media.videoOk;
    } catch (e) {
      $('join-btn').disabled = false;
      $('join-btn').textContent = 'Rejoindre';
      err.textContent = "Impossible d'accéder à votre micro. Autorisez le micro pour ce site dans les réglages de votre navigateur, puis réessayez.";
      err.hidden = false;
      announce(err.textContent, true);
      return;
    }

    try { localStorage.setItem('acc-name', name); } catch (e) { /* ignore */ }
    show('step-live');
    $('live-title').focus();
    if (videoOk) {
      $('preview').srcObject = localStream;
      $('preview-wrap').hidden = false;
    } else {
      announce('Caméra indisponible : vous participez en audio seulement.', true);
    }
    keepAwake();
    people.clear();
    renderPeople();
    setState('Connexion en cours…', '');

    await denoiseLoading;
    // Anti-écho à l'écoute : on compare la voix des autres à celle de votre propre micro.
    if (audioCtx && denoiseReady) {
      try {
        ducker = new EchoDucker(audioCtx);
        ducker.add('local', audioCtx.createMediaStreamSource(localStream), null);
      } catch (e) { ducker = null; }
      try { leveler = new VoiceLeveler(audioCtx); } catch (e) { leveler = null; }
    }
    // Identifiant propre à ce navigateur : permet de revenir dans un canal verrouillé après une coupure.
    let client = '';
    try {
      client = localStorage.getItem('acc-client') || '';
      if (!client) { client = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()); localStorage.setItem('acc-client', client); }
    } catch (e) { client = 'sans-stockage-' + String(Math.random()).slice(2); }
    mesh = new PodcastMesh({ baseUrl: location.origin, roomId, role: 'guest', name, localStream, client });
    mesh.addEventListener('status', (e) => {
      const { state } = e.detail;
      if (state === 'connected') {
        people.clear();
        for (const p of e.detail.peers) people.set(p.id, { ...p, state: 'new' });
        setRecording(!!e.detail.recording, !!e.detail.recording, !!e.detail.paused);
        renderPeople();
        refreshMainState();
      } else if (state === 'reconnecting') {
        people.clear();
        renderPeople();
        setState('Connexion perdue, reconnexion en cours…', 'warn');
      }
    });
    mesh.addEventListener('peer-added', (e) => {
      const p = e.detail.peer;
      if (!people.has(p.id)) people.set(p.id, { ...p, state: 'new' });
      renderPeople();
      refreshMainState();
    });
    mesh.addEventListener('peer-joined', (e) => {
      const p = e.detail.peer;
      announce(p.role === 'host' ? "L'animatrice a rejoint le canal." : p.name + ' a rejoint le canal.');
    });
    mesh.addEventListener('peer-left', (e) => {
      const p = e.detail.peer;
      people.delete(p.id);
      stopAudio(p.id);
      renderPeople();
      if (!mesh.leaving) {
        announce(p.role === 'host' ? "L'animatrice s'est déconnectée." : p.name + ' a quitté le canal.');
        refreshMainState();
      }
    });
    mesh.addEventListener('peer-state', (e) => {
      const p = people.get(e.detail.peer.id);
      if (!p) return;
      p.state = e.detail.state;
      renderPeople();
      refreshMainState();
    });
    mesh.addEventListener('track', (e) => {
      if (e.detail.track.kind === 'audio') playStream(e.detail.peer, e.detail.stream);
      if (e.detail.track.kind === 'video' && e.detail.peer.role === 'host') showMosaic(e.detail.track);
    });
    mesh.addEventListener('recording', (e) => setRecording(e.detail.active, true, e.detail.paused));
    mesh.addEventListener('chat-history', (e) => {
      chat.clear();
      for (const m of e.detail.messages) chat.add(m, { mine: m.id === mesh.id, quiet: true });
    });
    mesh.addEventListener('chat', (e) => chat.add(e.detail.message, { mine: e.detail.mine }));
    mesh.addEventListener('host-mic', (e) => {
      const track = localStream && localStream.getAudioTracks()[0];
      if (!track) return;
      if (e.detail.muted) {
        if (track.enabled) toggleMute(true);
        announce("L'animatrice a coupé votre micro. Vous pouvez le réactiver avec le bouton « Réactiver le micro ».", true);
      } else if (!track.enabled) {
        announce("L'animatrice vous invite à réactiver votre micro : bouton « Réactiver le micro ».", true);
      }
    });
    mesh.addEventListener('mic', (e) => {
      const p = people.get(e.detail.id);
      if (!p) return;
      p.muted = e.detail.muted;
      renderPeople();
    });
    mesh.addEventListener('error', (e) => {
      const messages = {
        full: 'Le canal est complet : 4 participants au maximum.',
        'invalid-room': "Ce lien n'est plus valide. Demandez un nouveau lien à l'animatrice.",
        'room-closed': "L'animatrice a fermé ce canal. Merci pour votre participation !",
        kicked: "L'animatrice vous a retiré(e) du canal. Vous pouvez la contacter si c'est une erreur.",
        'kicked-banned': "L'animatrice vous a retiré(e) du canal et ce lien ne fonctionnera plus pour vous.",
        banned: "Ce lien ne fonctionne plus pour vous. Contactez l'animatrice si c'est une erreur.",
        locked: "Le canal est verrouillé : plus personne ne peut entrer pour le moment. Contactez l'animatrice.",
      };
      const msg = messages[e.detail.code];
      if (msg) end(msg);
    });
    mesh.start();
  }

  function cleanup() {
    if (mesh) { mesh.stop(); mesh = null; }
    for (const id of [...audioEls.keys()]) stopAudio(id);
    if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; }
    $('preview').srcObject = null;
    $('mosaic').srcObject = null;
    $('mosaic-wrap').hidden = true;
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    if (ducker) { ducker.stop(); ducker = null; }
    if (leveler) { leveler.stop(); leveler = null; }
    people.clear();
    setRecording(false, false, false);
  }

  function end(message) {
    cleanup();
    $('end-msg').textContent = message || 'Merci pour votre participation !';
    show('step-end');
    $('end-title').focus();
    announce($('end-title').textContent + '. ' + $('end-msg').textContent);
  }

  function leave() {
    if (recording && !window.confirm("L'enregistrement est en cours. Voulez-vous vraiment quitter le canal ?")) return;
    end('Merci pour votre participation !');
  }

  function toggleMute(silent) {
    if (!localStream) return;
    const track = localStream.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    const muted = !track.enabled;
    if (mesh) mesh.setMic(muted);
    const btn = $('mute-btn');
    btn.setAttribute('aria-pressed', String(muted));
    btn.textContent = muted ? 'Réactiver le micro' : 'Couper le micro';
    if (silent !== true) announce(muted ? 'Micro coupé.' : 'Micro réactivé.');
    renderPeople();
  }

  // ---------- Initialisation ----------
  try { $('name').value = localStorage.getItem('acc-name') || ''; } catch (e) { /* ignore */ }
  const mod = isMac ? 'Option + Maj' : 'Alt + Maj';
  $('shortcuts').textContent = 'Raccourcis clavier : ' + mod + ' + M pour couper ou réactiver le micro, ' + mod + ' + Q pour quitter.';

  $('join-form').addEventListener('submit', join);
  $('mute-btn').addEventListener('click', toggleMute);
  const chat = new ChatUI({
    list: $('chat-list'), input: $('chat-input'), sendBtn: $('chat-send'), diagBtn: $('chat-diag'), empty: $('chat-empty'),
    announce, getMesh: () => mesh, getDiagnostic: () => (mesh ? mesh.diagnostics() : Promise.resolve('Pas connecté.')),
  });
  const applyMosaicSize = () => {
    $('mosaic-wrap').dataset.size = $('mosaic-size').value;
    try { localStorage.setItem('acc-mosaic-size', $('mosaic-size').value); } catch (e) { /* ignore */ }
  };
  try { const saved = localStorage.getItem('acc-mosaic-size'); if (saved) $('mosaic-size').value = saved; } catch (e) { /* ignore */ }
  applyMosaicSize();
  $('mosaic-size').addEventListener('change', () => {
    applyMosaicSize();
    announce('Taille de la vidéo : ' + $('mosaic-size').selectedOptions[0].textContent + '.');
  });
  $('mosaic-full').addEventListener('click', () => {
    const v = $('mosaic');
    const req = v.requestFullscreen || v.webkitRequestFullscreen || v.webkitEnterFullscreen;
    if (req) Promise.resolve(req.call(v)).catch(() => announce('Plein écran impossible sur cet appareil.', true));
  });
  $('diag-btn').addEventListener('click', async () => {
    const text = mesh ? await mesh.diagnostics() : 'Pas connecté.';
    try {
      await navigator.clipboard.writeText(text);
      announce('Diagnostic copié. Collez-le dans un message pour le transmettre.');
    } catch (e) {
      window.prompt('Copiez ce diagnostic :', text);
    }
  });
  $('leave-btn').addEventListener('click', leave);
  $('rejoin-btn').addEventListener('click', () => {
    $('join-btn').disabled = false;
    $('join-btn').textContent = 'Rejoindre';
    show('step-form');
    $('name').focus();
  });
  $('sound-btn').addEventListener('click', () => {
    for (const el of audioEls.values()) el.play().catch(() => {});
    if (audioCtx) audioCtx.resume().catch(() => {});
    $('sound-btn').hidden = true;
    announce('Son activé.');
  });
  document.addEventListener('keydown', (e) => {
    if (!mesh || !e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
    if (e.code === 'KeyM') { e.preventDefault(); toggleMute(); }
    if (e.code === 'KeyQ') { e.preventDefault(); leave(); }
  });
  document.addEventListener('visibilitychange', () => {
    if (mesh && document.visibilityState === 'visible') keepAwake();
  });
  window.addEventListener('pagehide', () => { if (mesh) mesh.stop(); });
  if (!window.RTCPeerConnection || !navigator.mediaDevices) {
    $('join-btn').disabled = true;
    $('name-error').textContent = "Ce navigateur ne permet pas de participer. Utilisez une version récente de Safari, Chrome, Edge ou Firefox.";
    $('name-error').hidden = false;
  }
})();
