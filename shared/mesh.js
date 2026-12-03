// Connexion audio/vidéo entre participants (partagé entre la page invités et l'app).
// Chaque participant est relié directement à chacun des autres (maillage, 4 personnes maximum).
//  - un invité envoie son micro à tout le monde, et sa caméra uniquement à l'animatrice ;
//  - l'animatrice envoie uniquement son micro.
// Le nouvel arrivant envoie l'offre à ceux déjà présents : il n'y a jamais deux offres croisées.

/* global tuneOpusSdp */

const FATAL_ERRORS = ['unauthorized', 'full', 'invalid-room', 'replaced', 'room-closed', 'banned', 'locked'];
const AUDIO_MAX_BITRATE = 256000;
const VIDEO_MAX_BITRATE = 4000000;
const RELAY_VIDEO_BITRATE = 1500000;
const RETURN_BITRATE = 600000; // mosaïque renvoyée aux invités (640×360, 15 images/s)
const RETURN_RELAY_BITRATE = 300000;
// Délai avant de tenter le relais de secours si la connexion directe n'aboutit pas.
const RELAY_AFTER_MS = 8000;
const STUCK_AFTER_MS = 25000;
const isTurn = (u) => /^turns?:/i.test(String(u));

function candidateType(c) {
  const m = /\btyp (\w+)/.exec(c || '');
  return m ? m[1] : 'fin';
}

class PodcastMesh extends EventTarget {
  /**
   * @param {object} opts
   * @param {string} opts.baseUrl  adresse https du service (ex. https://podcast.xxx.workers.dev)
   * @param {string} opts.roomId
   * @param {'host'|'guest'} opts.role
   * @param {string} opts.name
   * @param {string} [opts.key]     clé de l'animatrice
   * @param {MediaStream} opts.localStream
   */
  constructor(opts) {
    super();
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.roomId = opts.roomId;
    this.role = opts.role;
    this.name = opts.name;
    this.key = opts.key;
    this.client = opts.client || '';
    this.localStream = opts.localStream;
    this.outVideo = opts.outVideo || null; // animatrice : mosaïque renvoyée aux invités
    this.peers = new Map();
    this.id = null;
    this.ws = null;
    this.leaving = false;
    this.retry = 0;
    this.iceServers = [{ urls: ['stun:stun.cloudflare.com:3478'] }];
    this.directServers = this.iceServers;
    this.hasRelay = false;
    this.pingTimer = null;
    this.reconnectTimer = null;
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  async start() {
    this.leaving = false;
    await this.loadIceServers();
    this.openSocket();
  }

  async loadIceServers() {
    try {
      const r = await fetch(this.baseUrl + '/ice?room=' + encodeURIComponent(this.roomId), { cache: 'no-store' });
      if (r.ok) {
        const data = await r.json();
        if (Array.isArray(data.iceServers) && data.iceServers.length) this.iceServers = data.iceServers;
      }
      // Connexion directe d'abord : uniquement STUN. Le relais (TURN) reste en réserve.
      this.directServers = this.iceServers
        .map((s) => ({ ...s, urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !isTurn(u)) }))
        .filter((s) => s.urls.length);
      this.hasRelay = this.iceServers.some((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]).some(isTurn));
    } catch (e) {
      // Le STUN gratuit suffit dans la plupart des cas.
    }
  }

  openSocket() {
    const wsUrl = this.baseUrl.replace(/^http/, 'ws') + '/ws/' + encodeURIComponent(this.roomId);
    this.emit('status', { state: this.retry ? 'reconnecting' : 'connecting' });
    const ws = new WebSocket(wsUrl);
    this.ws = ws;
    ws.onopen = () => {
      this.send({ type: 'join', role: this.role, name: this.name, key: this.key, muted: !!this.muted, client: this.client });
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      this.onMessage(msg).catch((err) => this.emit('warning', { message: String(err && err.message || err) }));
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      clearInterval(this.pingTimer);
      this.closeAllPeers();
      this.id = null;
      if (this.leaving) {
        this.emit('status', { state: 'closed' });
        return;
      }
      this.emit('status', { state: 'reconnecting' });
      const delays = [1000, 2000, 3000, 5000, 10000];
      const delay = delays[Math.min(this.retry, delays.length - 1)];
      this.retry++;
      this.reconnectTimer = setTimeout(() => { if (!this.leaving) this.openSocket(); }, delay);
    };
    ws.onerror = () => { /* onclose suit */ };
  }

  send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  async onMessage(msg) {
    switch (msg.type) {
      case 'welcome': {
        this.id = msg.id;
        this.retry = 0;
        clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => this.send({ type: 'ping' }), 25000);
        this.emit('status', { state: 'connected', peers: msg.peers, recording: !!msg.recording, paused: !!msg.paused, locked: !!msg.locked });
        this.emit('chat-history', { messages: Array.isArray(msg.chat) ? msg.chat : [] });
        for (const p of msg.peers) this.addPeer(p, true);
        break;
      }
      case 'peer-joined':
        this.addPeer(msg.peer, false);
        this.emit('peer-joined', { peer: msg.peer });
        break;
      case 'peer-left':
        this.removePeer(msg.id);
        break;
      case 'signal':
        await this.onSignal(msg.from, msg.data);
        break;
      case 'mic': {
        const entry = this.peers.get(msg.id);
        if (entry) entry.info.muted = !!msg.muted;
        this.emit('mic', { id: msg.id, muted: !!msg.muted, peer: entry ? entry.info : null });
        break;
      }
      case 'chat':
        if (msg.message) this.emit('chat', { message: msg.message, mine: msg.message.id === this.id });
        break;
      case 'host-mic':
        this.emit('host-mic', { muted: !!msg.muted });
        break;
      case 'recording':
        this.emit('recording', { active: !!msg.active, paused: !!msg.paused });
        break;
      case 'room-closed':
        this.emit('error', { code: 'room-closed' });
        this.stop();
        break;
      case 'kicked':
        this.emit('error', { code: msg.ban ? 'kicked-banned' : 'kicked' });
        this.stop();
        break;
      case 'lock':
        this.emit('lock', { locked: !!msg.locked });
        break;
      case 'error':
        this.emit('error', { code: msg.code });
        if (FATAL_ERRORS.includes(msg.code)) this.stop();
        break;
      default:
        break;
    }
  }

  // Ce que l'on envoie et reçoit selon le rôle de l'autre participant.
  // Vidéo : chaque invité envoie sa caméra à l'animatrice ; l'animatrice renvoie à chaque
  // invité la mosaïque de tous les participants (en qualité réduite). Rien entre invités.
  plan(remoteRole) {
    const audio = this.localStream && this.localStream.getAudioTracks()[0];
    const camera = this.localStream && this.localStream.getVideoTracks()[0];
    const withHost = this.role === 'guest' && remoteRole === 'host';
    const withGuest = this.role === 'host' && remoteRole === 'guest';
    return {
      audio,
      video: withHost ? camera : withGuest ? this.outVideo || null : null,
      recvVideo: withHost || withGuest,
    };
  }

  addPeer(info, initiator) {
    if (this.peers.has(info.id)) return;
    const pc = new RTCPeerConnection({ iceServers: this.directServers, bundlePolicy: 'max-bundle' });
    const entry = { info, pc, initiator, pending: [], stream: new MediaStream(), state: 'new', created: Date.now(), localTypes: {}, remoteTypes: {}, escalated: false };
    this.peers.set(info.id, entry);
    const plan = this.plan(info.role);

    if (initiator) {
      pc.addTransceiver(plan.audio || 'audio', {
        direction: plan.audio ? 'sendrecv' : 'recvonly',
        streams: this.localStream ? [this.localStream] : [],
      });
      if (plan.video || plan.recvVideo) {
        pc.addTransceiver(plan.video || 'video', {
          direction: plan.video ? (plan.recvVideo ? 'sendrecv' : 'sendonly') : 'recvonly',
          streams: this.localStream ? [this.localStream] : [],
        });
      }
      pc.onnegotiationneeded = () => this.makeOffer(entry).catch(() => {});
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        const t = candidateType(ev.candidate.candidate);
        entry.localTypes[t] = (entry.localTypes[t] || 0) + 1;
      }
      if (ev.candidate) this.send({ type: 'signal', to: info.id, data: { candidate: ev.candidate.toJSON() } });
    };
    pc.ontrack = (ev) => {
      entry.stream.addTrack(ev.track);
      this.emit('track', { peer: info, track: ev.track, stream: entry.stream });
      ev.track.addEventListener('ended', () => entry.stream.removeTrack(ev.track));
    };
    pc.onconnectionstatechange = () => {
      entry.state = pc.connectionState;
      this.emit('peer-state', { peer: info, state: pc.connectionState });
      if (pc.connectionState === 'connected') this.tuneSenders(entry);
      if (pc.connectionState === 'failed') {
        if (this.hasRelay && !entry.escalated) this.escalate(entry, true);
        else if (initiator) { try { pc.restartIce(); } catch (e) { /* ignore */ } }
      }
    };
    // Si la connexion directe n'aboutit pas, on le signale clairement au lieu de rester « en cours ».
    entry.relayTimer = setTimeout(() => {
      if (this.peers.get(info.id) === entry && pc.connectionState !== 'connected') this.escalate(entry, true);
    }, RELAY_AFTER_MS);
    entry.timer = setTimeout(() => {
      if (this.peers.get(info.id) === entry && pc.connectionState !== 'connected') {
        this.emit('peer-state', { peer: info, state: 'stuck' });
      }
    }, STUCK_AFTER_MS);
    this.emit('peer-added', { peer: info });
  }

  async makeOffer(entry) {
    const { pc } = entry;
    const offer = await pc.createOffer();
    offer.sdp = tuneOpusSdp(offer.sdp);
    await pc.setLocalDescription(offer);
    this.send({ type: 'signal', to: entry.info.id, data: { sdp: pc.localDescription.toJSON() } });
  }

  // La connexion directe a échoué : on ajoute le relais de secours et on relance la négociation.
  escalate(entry, notify) {
    if (entry.escalated || !this.hasRelay || !this.peers.has(entry.info.id)) return;
    entry.escalated = true;
    {
      try {
        entry.pc.setConfiguration({ ...entry.pc.getConfiguration(), iceServers: this.iceServers });
      } catch (e) {
        // Navigateur qui ne permet pas de changer de serveurs en cours de route :
        // l'autre participant fournit alors le relais à lui seul, ce qui suffit en général.
      }
    }
    if (notify) this.send({ type: 'signal', to: entry.info.id, data: { escalate: true } });
    if (entry.initiator) {
      try { entry.pc.restartIce(); } catch (e) { /* ignore */ }
    }
    this.emit('peer-state', { peer: entry.info, state: 'relay-attempt' });
  }

  async onSignal(from, data) {
    const entry = this.peers.get(from);
    if (!entry || !data) return;
    const { pc } = entry;
    if (data.escalate) {
      this.escalate(entry, false);
      return;
    }
    if (data.sdp) {
      await pc.setRemoteDescription(data.sdp);
      if (data.sdp.type === 'offer') {
        await this.attachAnswerTracks(entry);
        const answer = await pc.createAnswer();
        answer.sdp = tuneOpusSdp(answer.sdp);
        await pc.setLocalDescription(answer);
        this.send({ type: 'signal', to: from, data: { sdp: pc.localDescription.toJSON() } });
      }
      for (const c of entry.pending.splice(0)) {
        try { await pc.addIceCandidate(c); } catch (e) { /* ignore */ }
      }
    } else if (data.candidate) {
      const t = candidateType(data.candidate.candidate);
      entry.remoteTypes[t] = (entry.remoteTypes[t] || 0) + 1;
      if (!pc.remoteDescription) entry.pending.push(data.candidate);
      else {
        try { await pc.addIceCandidate(data.candidate); } catch (e) { /* ignore */ }
      }
    }
  }

  async attachAnswerTracks(entry) {
    const plan = this.plan(entry.info.role);
    for (const t of entry.pc.getTransceivers()) {
      if (t.stopped || t.currentDirection === 'stopped') continue;
      const kind = t.receiver.track && t.receiver.track.kind;
      if (kind === 'audio') {
        if (plan.audio && t.sender.track !== plan.audio) {
          await t.sender.replaceTrack(plan.audio);
          if (t.sender.setStreams && this.localStream) t.sender.setStreams(this.localStream);
        }
        t.direction = plan.audio ? 'sendrecv' : 'recvonly';
      } else if (kind === 'video') {
        if (plan.video && t.sender.track !== plan.video) {
          await t.sender.replaceTrack(plan.video);
          if (t.sender.setStreams && this.localStream) t.sender.setStreams(this.localStream);
        }
        t.direction = plan.video ? (plan.recvVideo ? 'sendrecv' : 'sendonly') : (plan.recvVideo ? 'recvonly' : 'inactive');
      }
    }
  }

  // Passe-t-on par un relais (TURN) ? Dans ce cas on réduit le débit vidéo pour ménager le quota gratuit.
  async usesRelay(entry) {
    try {
      const stats = await entry.pc.getStats();
      let id = null;
      stats.forEach((r) => { if (r.type === 'transport' && r.selectedCandidatePairId) id = r.selectedCandidatePairId; });
      const pair = id && stats.get(id);
      if (!pair) return false;
      const l = stats.get(pair.localCandidateId); const rm = stats.get(pair.remoteCandidateId);
      return (l && l.candidateType === 'relay') || (rm && rm.candidateType === 'relay');
    } catch (e) { return false; }
  }

  async tuneSenders(entry) {
    const relay = await this.usesRelay(entry);
    entry.relay = relay;
    for (const sender of entry.pc.getSenders()) {
      if (!sender.track) continue;
      try {
        const params = sender.getParameters();
        if (!params.encodings || !params.encodings.length) params.encodings = [{}];
        if (sender.track.kind === 'audio') {
          params.encodings[0].maxBitrate = AUDIO_MAX_BITRATE;
          params.encodings[0].priority = 'high';
          params.encodings[0].networkPriority = 'high';
        } else {
          if (this.role === 'host') {
            // Retour mosaïque vers les invités : qualité réduite pour économiser les données.
            params.encodings[0].maxBitrate = relay ? RETURN_RELAY_BITRATE : RETURN_BITRATE;
            params.encodings[0].maxFramerate = 15;
          } else {
            params.encodings[0].maxBitrate = relay ? RELAY_VIDEO_BITRATE : VIDEO_MAX_BITRATE;
            params.encodings[0].maxFramerate = 30;
            params.degradationPreference = 'maintain-resolution';
          }
        }
        await sender.setParameters(params);
      } catch (e) {
        // Paramètre non pris en charge par ce navigateur : on garde les valeurs par défaut.
      }
    }
  }

  removePeer(id) {
    const entry = this.peers.get(id);
    if (!entry) return;
    this.peers.delete(id);
    clearTimeout(entry.timer);
    clearTimeout(entry.relayTimer);
    try { entry.pc.close(); } catch (e) { /* ignore */ }
    this.emit('peer-left', { peer: entry.info });
  }

  closeAllPeers() {
    for (const id of [...this.peers.keys()]) this.removePeer(id);
  }

  // Diagnostic sans données personnelles (pas d'adresses IP) : types de candidats et chemin choisi.
  async diagnostics() {
    const lines = [];
    const servers = this.iceServers.map((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]).map((u) => u.split(':')[0]).join('+'));
    lines.push(`Rôle : ${this.role} ; service : ${this.ws && this.ws.readyState === 1 ? 'connecté' : 'non connecté'} ; serveurs ICE : ${servers.join(', ')} ; relais disponible : ${this.hasRelay ? 'oui' : 'non'}`);
    const lt = (kind) => {
      const t = this.localStream && this.localStream.getTracks().find((x) => x.kind === kind);
      return t ? `${t.readyState}${t.enabled ? '' : ' (coupé)'}${t.muted ? ' (sans signal)' : ''}` : 'absent';
    };
    lines.push(`Micro : ${lt('audio')} ; caméra : ${lt('video')}`);
    if (!this.peers.size) lines.push('Aucun autre participant.');
    for (const e of this.peers.values()) {
      const pc = e.pc;
      let pair = 'aucun';
      try {
        const stats = await pc.getStats();
        let selectedId = null;
        stats.forEach((r) => { if (r.type === 'transport' && r.selectedCandidatePairId) selectedId = r.selectedCandidatePairId; });
        stats.forEach((r) => {
          if (r.type === 'candidate-pair' && (r.id === selectedId || (!selectedId && r.nominated && r.state === 'succeeded'))) {
            const l = stats.get(r.localCandidateId); const rm = stats.get(r.remoteCandidateId);
            pair = `${l ? l.candidateType + '/' + l.protocol : '?'} -> ${rm ? rm.candidateType + '/' + rm.protocol : '?'} (${r.state})`;
          }
        });
      } catch (err) { pair = 'stats indisponibles'; }
      const fmt = (o) => Object.entries(o).map(([k, v]) => `${k}:${v}`).join(' ') || 'aucun';
      const media = [];
      for (const tr of e.pc.getTransceivers()) {
        const k = tr.receiver.track && tr.receiver.track.kind;
        media.push(`${k} ${tr.currentDirection || tr.direction}${tr.sender.track ? ' envoi:' + tr.sender.track.readyState : ''}`);
      }
      let bytes = '';
      try {
        const st = await pc.getStats();
        let inA = 0; let inV = 0; let outA = 0; let outV = 0;
        st.forEach((r) => {
          if (r.type === 'inbound-rtp') { if (r.kind === 'audio') inA += r.bytesReceived || 0; else inV += r.bytesReceived || 0; }
          if (r.type === 'outbound-rtp') { if (r.kind === 'audio') outA += r.bytesSent || 0; else outV += r.bytesSent || 0; }
        });
        const ko = (b) => Math.round(b / 1024) + ' Ko';
        bytes = ` ; reçu son ${ko(inA)}, vidéo ${ko(inV)} ; envoyé son ${ko(outA)}, vidéo ${ko(outV)}`;
      } catch (err) { /* ignore */ }
      lines.push(`- ${e.info.name} (${e.info.role}) : médias [${media.join(', ')}]${bytes}`);
      lines.push(`  ${e.info.name} : connexion ${pc.connectionState}, ICE ${pc.iceConnectionState}, collecte ${pc.iceGatheringState}, signalisation ${pc.signalingState}, relais tenté : ${e.escalated ? 'oui' : 'non'} ; candidats locaux ${fmt(e.localTypes)} ; distants ${fmt(e.remoteTypes)} ; chemin ${pair}`);
    }
    lines.push('Navigateur : ' + navigator.userAgent);
    return lines.join('\n');
  }

  // Prévient les autres participants que son micro est coupé ou réactivé.
  setMic(muted) {
    this.muted = !!muted;
    this.send({ type: 'mic', muted: this.muted });
  }

  sendChat(text) {
    const t = String(text || '').trim();
    if (!t || !this.ws || this.ws.readyState !== 1) return false;
    this.send({ type: 'chat', text: t.slice(0, 5000) });
    return true;
  }

  // Animatrice : coupe le micro d'un invité, ou lui demande de le réactiver.
  hostMic(peerId, muted) {
    this.send({ type: 'host-mic', to: peerId, muted: !!muted });
  }

  // Animatrice : retirer un invité (ban : il ne peut plus revenir avec ce lien), verrouiller le canal.
  kick(peerId, ban) {
    this.send({ type: 'kick', to: peerId, ban: !!ban });
  }

  lock(locked) {
    this.send({ type: 'lock', locked: !!locked });
  }

  setRecording(active, paused) {
    this.send({ type: 'recording', active: !!active, paused: !!paused });
  }

  closeRoom() {
    this.send({ type: 'close-room' });
  }

  stop() {
    this.leaving = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    this.closeAllPeers();
    if (this.ws) {
      try { this.ws.close(1000, 'bye'); } catch (e) { /* ignore */ }
    }
    this.emit('status', { state: 'closed' });
  }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { PodcastMesh };
