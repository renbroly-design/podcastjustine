// Onglet Post-production : timelines, lecture, sélection, marqueurs, silences, coupes,
// annuler / rétablir, menus contextuels, réglages mémorisés. Tout est utilisable au clavier
// et au lecteur d'écran (VoiceOver, NVDA) ; chaque action existe en bouton, en menu et en
// menu contextuel.
/* global studio, Timeline, AutoSync, Layout, icon, Changes, Keys, Help, TransitionLib, Studios */
/* exported PostUI */

const PostUI = (() => {
  // Les panneaux peuvent être détachés dans d'autres fenêtres : on cherche partout.
  const docs = () => (typeof Layout !== 'undefined' ? Layout.docs() : [document]);
  const $ = (id) => { for (const d of docs()) { const e = d.getElementById(id); if (e) return e; } return null; };
  const Q = (sel) => { for (const d of docs()) { const e = d.querySelector(sel); if (e) return e; } return null; };
  const QA = (sel) => docs().flatMap((d) => [...d.querySelectorAll(sel)]);
  const activeEl = () => { for (const d of docs()) if (d.hasFocus && d.hasFocus()) return d.activeElement; return document.activeElement; };
  const T = Timeline;
  const isMac = studio.platform === 'darwin';
  const mod = isMac ? 'Cmd' : 'Ctrl';
  const RATE = 48000;
  const MAX_HISTORY = 100;
  const HEIGHTS = { small: 70, medium: 110, large: 170 };

  // ---------- Réglages mémorisés ----------
  const DEFAULT_PREFS = {
    announce: 'detailed', step: '1', laneHeight: 'medium', view: 'wave', variant: 'filtre',
    sounds: true, snap: true, follow: true, contrast: false, thickHead: false, listen: 80, lastTab: 'production',
    labels: 'icons', transport: true, compact: false, laneHeights: {}, layouts: {}, textEdit: true, clipAspect: '9:16',
  };
  let prefs = { ...DEFAULT_PREFS };
  let prefsTimer = null;
  function savePrefs() {
    clearTimeout(prefsTimer);
    prefsTimer = setTimeout(() => studio.setConfig({ post: prefs }), 200);
  }

  // ---------- État ----------
  let project = null;
  let projectFile = null;
  let history = { stack: [], index: -1 };
  const analyses = new Map(); // fichier (relatif) -> { meta, peaks, spec, progress, error }
  const views = new Map(); // id de timeline -> { pps, start }
  let playhead = 0;
  let sel = null; // { lane, a, b } en secondes du montage
  let anchor = null;
  let focusLane = 'master';
  let saveTimer = null;
  let active = false; // onglet affiché
  let userZoomed = false; // tant que l'utilisateur n'a pas zoomé, tout le montage reste affiché

  // ---------- Annonces et sons ----------
  function announce(detailed, brief, urgent) {
    const text = prefs.announce === 'brief' && brief ? brief : detailed;
    // Panneau détaché dans une autre fenêtre : l'annonce part de la fenêtre qui a le focus.
    const other = typeof Layout !== 'undefined' ? docs().find((d) => d !== document && d.hasFocus()) : null;
    const el = (other && other.getElementById('child-announcer')) || (urgent ? document.getElementById('alerter') : document.getElementById('announcer'));
    el.textContent = '';
    setTimeout(() => { el.textContent = text; }, 60);
  }

  let beepCtx = null;
  function beep(kind) {
    if (!prefs.sounds) return;
    try {
      if (!beepCtx) beepCtx = new AudioContext();
      const notes = { marker: [880], chapter: [660, 990], end: [520, 390], done: [740], error: [220, 180] }[kind] || [600];
      let t = beepCtx.currentTime + 0.01;
      for (const f of notes) {
        const o = beepCtx.createOscillator();
        const g = beepCtx.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.12, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
        o.connect(g).connect(beepCtx.destination);
        o.start(t);
        o.stop(t + 0.1);
        t += 0.1;
      }
    } catch (e) { /* sons facultatifs */ }
  }

  const sayT = (t) => T.say(t, prefs.announce === 'brief' ? 1 : 1);

  // ---------- Projet : utilitaires ----------
  const tracks = () => (project ? project.tracks : []);
  // Vidéos d'abord, puis les pistes audio.
  const visibleTracks = () => {
    const v = tracks().filter((t) => t.included);
    return [...v.filter((t) => t.kind === 'video'), ...v.filter((t) => t.kind !== 'video')];
  };
  // Pistes entendues dans la timeline générale : les pistes audio, et le son des vidéos seulement
  // quand on l'a choisi (dans une séance, il double les voix déjà enregistrées à part).
  const masterTracks = () => visibleTracks().filter((t) => t.kind !== 'video' || t.mixAudio);
  const videoTracks = () => visibleTracks().filter((t) => t.kind === 'video');
  const hiddenTracks = () => tracks().filter((t) => !t.included);
  const trackById = (id) => tracks().find((t) => t.id === id);
  const laneName = (id) => (id === 'master' ? 'timeline générale' : (trackById(id) || {}).name || '');

  const gaps = () => (project && project.gaps ? project.gaps : []);
  const fileDur = (t) => { const a = analyses.get(t.file); return a && a.meta ? a.meta.duration : 0; };

  // Fin du projet (temps des fichiers, insertions comprises).
  function sourceDuration() {
    let d = 0;
    for (const t of tracks()) {
      const a = analyses.get(t.file);
      if (a && a.meta) d = Math.max(d, T.trackEnd(t, gaps(), a.meta.duration));
    }
    for (const g of gaps()) d = Math.max(d, g.e);
    return d;
  }

  // Description d'une piste pour le moteur de rendu (écoute et export).
  function trackReq(t) {
    const a = analyses.get(t.file);
    return {
      id: t.id, name: t.name, file: t.file, gainDb: t.gainDb || 0, silences: t.silences || [],
      roomTone: a && a.meta ? a.meta.roomTone : null,
      variant: t.variant, variants: t.variants, denoise: t.denoise || [],
      anchor: T.isAnchored(t) ? t.anchor : undefined, offset: t.offset || 0,
      fadeIn: t.fadeIn || 0, fadeOut: t.fadeOut || 0, duck: t.duck, fx: t.fx, afx: t.afx || [],
    };
  }
  function duration() { return project ? T.duration(sourceDuration(), project.cuts) : 0; }

  // ---------- Historique (annuler / rétablir) ----------
  function snapshot() { return JSON.stringify(project); }

  function updateUndoUi() {
    const u = history.index > 0 ? history.stack[history.index].label : null;
    const r = history.index < history.stack.length - 1 ? history.stack[history.index + 1].label : null;
    studio.post.undoLabels({ undo: u, redo: r });
    setIb($('post-undo'), u ? `Annuler : ${u} (${mod} + Z)` : `Annuler (${mod} + Z)`);
    $('post-undo').disabled = !u;
    setIb($('post-redo'), r ? `Rétablir : ${r} (${isMac ? 'Cmd + Maj + Z' : 'Ctrl + Y'})` : `Rétablir (${isMac ? 'Cmd + Maj + Z' : 'Ctrl + Y'})`);
    $('post-redo').disabled = !r;
  }

  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 250);
  }
  async function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!project) return null;
    const res = await studio.post.save(project, history);
    if (res && res.ok) setStatus(`Enregistré automatiquement à ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}.`);
    else if (res) announce('Échec de l\'enregistrement du projet : ' + (res.message || ''), null, true);
    return res;
  }

  // Applique une modification au projet, l'inscrit dans l'historique et l'enregistre.
  // Plusieurs actions regroupées en une seule étape d'annulation (modèle d'épisode…).
  let batch = null;
  function beginBatch() { batch = { n: 0 }; }
  function endBatch(label, brief) {
    const b = batch; batch = null;
    if (!b || !b.n) return;
    commit(label, () => {}, { brief });
  }
  function commit(label, fn, { brief, sound = 'done' } = {}) {
    fn(project);
    if (batch) { batch.n++; renderAll(); return; }
    history.stack = history.stack.slice(0, history.index + 1);
    history.stack.push({ label, state: snapshot() });
    if (history.stack.length > MAX_HISTORY) history.stack.shift();
    history.index = history.stack.length - 1;
    studio.post.log('action : ' + label);
    updateUndoUi();
    saveSoon();
    renderAll();
    refreshTextSoon();
    beep(sound);
    announce(label + '.', brief);
  }

  function restore(index, verb) {
    const label = verb === 'Annulé' ? history.stack[history.index].label : history.stack[index].label;
    history.index = index;
    project = JSON.parse(history.stack[index].state);
    ensureAnalyses();
    updateUndoUi();
    saveSoon();
    rebuildLanes();
    refreshTextSoon();
    studio.post.log(`${verb.toLowerCase()} : ${label}`);
    beep('done');
    announce(`${verb} : ${label}.`, `${verb}.`);
  }
  function undo() {
    if (!project || history.index <= 0) { announce('Rien à annuler.'); return; }
    restore(history.index - 1, 'Annulé');
  }
  function redo() {
    if (!project || history.index >= history.stack.length - 1) { announce('Rien à rétablir.'); return; }
    restore(history.index + 1, 'Rétabli');
  }

  // ---------- Ouverture / fermeture ----------
  function setStatus(text) { $('post-project-status').textContent = text; }

  async function loadResult(res) {
    if (!res) return;
    if (!res.ok) {
      if (!res.canceled) { beep('error'); announce('Impossible d\'ouvrir : ' + res.message, null, true); }
      return;
    }
    stopPlayback(true);
    analyses.clear();
    videoMedia.clear();
    transcripts.clear();
    thumbCache.clear();
    previewId = null;
    $('post-preview').removeAttribute('src');
    delete $('post-preview').dataset.src;
    setPreviewAvailable(false);
    userZoomed = false;
    project = res.project;
    projectFile = res.file;
    const snap = snapshot();
    const h = res.history;
    if (h && Array.isArray(h.stack) && h.stack[h.index] && h.stack[h.index].state === snap) history = h;
    else history = { stack: [{ label: 'Ouverture du projet', state: snap }], index: 0 };
    playhead = 0;
    sel = null;
    views.clear();
    $('post-project-name').textContent = project.name;
    $('post-start').hidden = true;
    $('post-work').hidden = false;
    setStatus(`Dossier du projet : ${res.dir}`);
    updateUndoUi();
    rebuildLanes();
    ensureAnalyses();
    loadTranscripts();
    showTab('post');
    focusBody('master');
    if (res.created) {
      const tl = await studio.post.tplList();
      const auto = tl.auto && tl.list.find((t) => t.id === tl.auto);
      if (auto) setTimeout(() => applyTemplate(auto, true), 300);
    }
    const n = project.tracks.length;
    const nv = project.tracks.filter((x) => x.kind === 'video').length;
    if (res.addedVideos) setTimeout(() => announce(`${res.addedVideos} vidéo${res.addedVideos > 1 ? 's' : ''} de la séance ajoutée${res.addedVideos > 1 ? 's' : ''} au projet ; préparation en cours.`), 2500);
    announce(`Projet ${project.name} ouvert : ${n} piste${n > 1 ? 's' : ''}${nv ? `, dont ${nv} vidéo${nv > 1 ? 's' : ''}` : ''}. ${res.created ? 'Nouveau projet créé ; les fichiers d\'origine ne seront jamais modifiés.' : 'Montage repris là où il était.'} Analyse des pistes en cours.`, `Projet ${project.name} ouvert.`);
  }

  // Avant d'ouvrir un autre projet : arrêter la lecture et enregistrer celui en cours.
  async function beforeSwitch() {
    stopPlayback(true);
    if (project) await saveNow();
  }

  async function closeProject(silent) {
    stopPlayback();
    if (project) await saveNow();
    await studio.post.close();
    project = null;
    projectFile = null;
    analyses.clear();
    videoMedia.clear();
    thumbCache.clear();
    previewId = null;
    $('post-preview').removeAttribute('src');
    delete $('post-preview').dataset.src;
    setPreviewAvailable(false);
    history = { stack: [], index: -1 };
    sel = null;
    updateUndoUi();
    studio.post.undoLabels({ undo: null, redo: null });
    $('post-lanes').textContent = '';
    $('post-work').hidden = true;
    $('post-start').hidden = false;
    refreshStart();
    if (!silent) { announce('Projet fermé et enregistré.'); $('post-start-title').focus(); }
  }

  async function refreshStart() {
    const [sessions, recent] = await Promise.all([studio.post.sessions(), studio.post.recent()]);
    const fill = (ul, empty, items, label, open) => {
      ul.textContent = '';
      $(empty).hidden = items.length > 0;
      for (const it of items) {
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'link';
        b.textContent = label(it);
        b.addEventListener('click', () => open(it));
        li.appendChild(b);
        ul.appendChild(li);
      }
    };
    fill($('post-sessions'), 'post-sessions-empty', sessions, (s) => `Monter la séance ${s.name}`, async (s) => { await beforeSwitch(); loadResult(await studio.post.openSession(s.path)); });
    fill($('post-recent'), 'post-recent-empty', recent, (r) => `Reprendre le projet ${r.name}`, async (r) => { await beforeSwitch(); loadResult(await studio.post.openProject(r.file)); });
  }

  // ---------- Préparation et analyse des pistes ----------
  // Les vidéos (aperçu, vignettes, son) et les conversions passent une par une, pour ne pas
  // surcharger l'ordinateur ; l'analyse des pistes audio, rapide, se fait en parallèle.
  let prepareChain = Promise.resolve();
  const videoMedia = new Map(); // id de piste -> informations de la vidéo préparée

  function prepareTrack(t, a) {
    const job = prepareChain.then(async () => {
      a.preparing = true;
      a.progress = 0;
      renderLaneStatus(t);
      // Annoncé seulement si la préparation dure (pas pour une vidéo déjà prête dans le cache).
      const slow = t.clip ? setTimeout(() => { if (a.preparing) { a.slowAnnounced = true; announce(`« ${t.name} » : image et son en préparation… Attendez l'annonce « prêt » avant d'écouter ce passage.`, 'Préparation…'); } }, 1500) : null;
      const res = await studio.post.prepare({ id: t.id, kind: t.kind, name: t.name, file: t.file, video: t.video, convertFrom: t.convertFrom });
      a.preparing = false;
      if (!res.ok) throw new Error(res.message);
      if (res.media) { videoMedia.set(t.id, res.media); refreshPreviewChoices(); reconcileClip(t.id, res.media.duration); }
      clearTimeout(slow);
      if (t.clip && a.slowAnnounced) announce(`« ${t.name} » prêt : vous pouvez l'écouter.`, 'Prêt.');
      if (t.convertFrom) {
        // La conversion fait partie de l'ouverture : pas d'entrée dans l'historique.
        for (const st of history.stack) { const x = JSON.parse(st.state); for (const y of x.tracks) if (y.id === t.id) delete y.convertFrom; st.state = JSON.stringify(x); }
        delete t.convertFrom;
        saveSoon();
      }
    });
    prepareChain = job.catch(() => {});
    return job;
  }

  // Un passage inséré doit durer exactement comme son fichier. Si la durée connue à l'insertion
  // était fausse (fichier écrit en direct, sans durée dans son en-tête), on recale le passage
  // dès que la vraie durée est connue : la suite du montage (coupes comprises) suit.
  function reconcileClip(id, real) {
    if (!project || !(real > 0)) return;
    const g = (project.gaps || []).find((x) => x.clipId === id);
    const tr = trackById(id);
    if (!g || !tr || tr.included === false) return;
    const used = (g.e - g.s) + (g.fadeOut || 0) + (g.fadeIn || 0);
    const delta = real - used;
    if (Math.abs(delta) < 0.25) return;
    commit(`Durée de « ${tr.name} » corrigée : ${T.say(real)} (la suite du montage suit)`, (p) => {
      const gg = p.gaps.find((x) => x.clipId === id);
      const end = gg.e;
      T.shiftProject(p, end, delta);
      gg.e = end + delta;
      p.gaps.sort((a, b) => a.s - b.s);
    }, { brief: 'Durée corrigée.' });
    rebuildLanes();
  }

  async function ensureAnalyses() {
    for (const t of tracks()) {
      if (analyses.has(t.file)) continue;
      const a = { progress: 0 };
      analyses.set(t.file, a);
      (async () => {
        try {
          if (t.kind === 'video' || t.convertFrom) await prepareTrack(t, a);
          const cur = analyses.get(t.file) || a;
          const res = await studio.post.analyze(t.id, t.file);
          if (!res.ok) throw new Error(res.message);
          cur.meta = res.meta;
          cur.peaks = new Int16Array(res.peaks);
          cur.spec = new Uint8Array(res.spec);
          cur.progress = 1;
          analyses.set(t.file, cur);
          if (!userZoomed) fitAll();
          renderAll();
          updateTimes();
          const pending = tracks().filter((x) => { const y = analyses.get(x.file); return !y || !y.meta; });
          if (!pending.length) announce(`Analyse terminée. Durée du montage : ${T.say(duration())}.`, 'Analyse terminée.');
        } catch (e) {
          a.error = e.message;
          renderLaneStatus(t);
          announce(`Impossible d'analyser ${t.name} : ${e.message}`, null, true);
          studio.post.log(`analyse impossible (${t.name}) : ${e.message}`);
        }
      })();
    }
  }

  // ---------- Vues (zoom, défilement) ----------
  function bodyWidth() {
    const b = Q('.lane-body');
    return Math.max(200, b ? b.clientWidth : 800);
  }
  function view(id) {
    let v = views.get(id);
    if (!v) { v = { ...(views.get('master') || fitView()) }; views.set(id, v); }
    return v;
  }
  function fitView() {
    const d = Math.max(1, duration());
    return { pps: bodyWidth() / d, start: 0 };
  }
  function clampView(v) {
    const d = Math.max(1, duration());
    const W = bodyWidth();
    v.pps = Math.min(2000, Math.max(W / d / 2, v.pps));
    v.start = Math.max(0, Math.min(v.start, Math.max(0, d - W / v.pps)));
    return v;
  }
  function fitAll() {
    views.clear();
    views.set('master', fitView());
    for (const t of visibleTracks()) views.set(t.id, { ...views.get('master') });
  }
  function zoom(id, factor, around) {
    userZoomed = true;
    const ids = id === 'all' ? ['master', ...visibleTracks().map((t) => t.id)] : [id];
    for (const k of ids) {
      const v = view(k);
      const W = bodyWidth();
      const center = around === undefined ? playhead : around;
      const x = (center - v.start) * v.pps;
      v.pps *= factor;
      v.start = center - (Math.min(Math.max(x, 0), W)) / v.pps;
      clampView(v);
    }
    renderAll();
    const v = view(id === 'all' ? 'master' : id);
    announce(`${id === 'all' ? 'Toutes les timelines' : laneName(id)} : on voit ${T.say(bodyWidth() / v.pps)}.`, `Zoom : ${T.say(bodyWidth() / v.pps)}.`);
  }
  function zoomFit(id) {
    if (id === 'all') userZoomed = false;
    if (id === 'all') fitAll(); else views.set(id, fitView());
    renderAll();
    announce(`${id === 'all' ? 'Toutes les timelines affichent' : laneName(id) + ' affiche'} la totalité du montage.`, 'Tout affiché.');
  }
  function followPlayhead() {
    for (const [id, v] of views) {
      const W = bodyWidth();
      const x = (playhead - v.start) * v.pps;
      if (x < 0 || x > W - 20) { v.start = Math.max(0, playhead - (W * 0.1) / v.pps); clampView(v); scheduleDraw(id); }
    }
  }

  // ---------- Construction des timelines ----------
  function rebuildLanes() {
    const box = $('post-lanes');
    const focused = focusLane;
    box.textContent = '';
    if (!project) return;
    box.appendChild(buildLane('master'));
    for (const t of visibleTracks()) box.appendChild(buildLane(t.id));
    setIb($('post-hidden-btn'), `Pistes masquées (${hiddenTracks().length})`);
    refreshPreviewChoices();
    applyDisplayPrefs();
    renderAll();
    if (!Q(`.lane[data-lane="${CSS.escape(focused)}"]`)) focusLane = 'master';
  }

  function el(tag, attrs = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'text') e.textContent = v;
      else if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
      else if (v !== false && v !== undefined && v !== null) e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children) if (c) e.appendChild(c);
    return e;
  }

  // Nom affiché d'une timeline : avec la version utilisée (brute ou filtrée).
  function laneTitle(id) {
    if (id === 'master') return 'Timeline générale (toutes les pistes incluses)';
    const t = trackById(id);
    if (!t) return '';
    const ck = clipKind(t);
    const ver = t.variants && t.variants.filtre && t.variants.brut ? ` — version ${t.variant === 'brut' ? 'brute' : 'filtrée'}` : '';
    return `${t.name}${ver}${t.kind === 'video' ? ' (vidéo et son)' : ''}${t.ad ? ' (audiodescription)' : ''}${ck ? ` — ${ck}` : ''}`;
  }
  const ibtn = (ico, label0, onClick, extra = {}) => {
    const label = Keys.adapt(label0);
    const b = el('button', { type: 'button', class: 'ib small', 'data-icon': ico, 'aria-label': label, 'data-tip': label, ...extra, on: { click: onClick } }, el('span', { class: 'lbl', text: label.replace(/\s*\([^)]*\)\s*$/, '').replace(/ (de|sur) .*$/, '') }));
    b.insertAdjacentHTML('afterbegin', icon(ico));
    return b;
  };

  function buildLane(id) {
    const isMaster = id === 'master';
    const t = isMaster ? null : trackById(id);
    const titleId = `lane-title-${id}`;
    const lane = el('div', { class: 'lane' + (isMaster ? ' master' : ''), 'data-lane': id });
    const head = el('div', { class: 'lane-head' });
    head.appendChild(el('h3', { id: titleId, text: laneTitle(id), title: laneTitle(id) }));
    if (!isMaster && t.kind === 'video') lane.classList.add('video');
    const ctrl = el('div', { class: 'lane-controls' });
    const name = laneName(id);
    if (!isMaster) {
      const incId = `inc-${id}`;
      const inc = el('input', { type: 'checkbox', id: incId, checked: true, 'aria-label': `Inclure ${name} dans le montage`, 'data-tip': 'Inclure dans le montage' });
      inc.addEventListener('change', () => setIncluded(id, inc.checked));
      ctrl.appendChild(el('span', { class: 'check mini' }, inc, el('label', { for: incId, class: 'lbl', text: 'Inclure' })));
      if (t.kind === 'video') {
        const mixId = `mix-${id}`;
        const mix = el('input', { type: 'checkbox', id: mixId, 'aria-label': `Son de ${name} dans la timeline générale`, 'data-tip': 'Son de la vidéo dans la timeline générale' });
        mix.checked = !!t.mixAudio;
        mix.addEventListener('change', () => setMixAudio(id, mix.checked));
        ctrl.appendChild(el('span', { class: 'check mini' }, mix, el('label', { for: mixId, class: 'lbl', text: 'Son' })));
        ctrl.appendChild(ibtn('monitor-play', `Voir ${name} dans l'aperçu vidéo`, () => setPreviewSource(id, true)));
      }
      ctrl.appendChild(ibtn(t.view === 'spectro' ? 'audio-lines' : 'audio-waveform', `Affichage de ${name} : ${t.view === 'spectro' ? 'spectrogramme' : "forme d'onde"} — basculer (V)`, () => { const x = trackById(id); setView(id, x.view === 'spectro' ? 'wave' : 'spectro'); }));
      if (t.variants && t.variants.filtre && t.variants.brut) {
        const varId = `var-${id}`;
        const sel2 = el('select', { id: varId, class: 'compact', 'data-tip': 'Version utilisée' }, el('option', { value: 'filtre', text: 'Filtrée' }), el('option', { value: 'brut', text: 'Brute' }));
        sel2.value = t.variant;
        sel2.addEventListener('change', () => setVariant(id, sel2.value));
        ctrl.appendChild(el('span', { class: 'inline opt' }, el('label', { for: varId, class: 'visually-hidden', text: `Version de ${t.name}` }), sel2));
      }
      const gId = `gain-${id}`;
      const gain = el('input', { type: 'range', id: gId, min: -24, max: 12, step: 0.5, value: t.gainDb || 0, 'data-tip': "Niveau de la piste (export)" });
      const out = el('output', { for: gId, 'aria-hidden': 'true', text: dbText(t.gainDb || 0) });
      gain.setAttribute('aria-valuetext', dbSpeech(t.gainDb || 0));
      gain.addEventListener('input', () => { out.textContent = dbText(+gain.value); gain.setAttribute('aria-valuetext', dbSpeech(+gain.value)); });
      gain.addEventListener('change', () => setGain(id, +gain.value));
      ctrl.appendChild(el('span', { class: 'inline gain opt' }, el('label', { for: gId, class: 'visually-hidden', text: `Niveau de ${t.name} (export)` }), gain, out));
      ctrl.appendChild(ibtn('sliders-horizontal', `Traitements de ${name}${t.fx ? ' (' + fxText(t.fx) + ')' : ''}…`, () => openFx(id)));
    }
    ctrl.appendChild(el('span', { class: 'btn-group' },
      ibtn('zoom-in', `Zoom avant sur ${name} (+)`, () => zoom(id, 2)),
      ibtn('zoom-out', `Zoom arrière sur ${name} (−)`, () => zoom(id, 0.5)),
      ibtn('scan', `Tout afficher sur ${name} (0)`, () => zoomFit(id))));
    ctrl.appendChild(el('span', { class: 'btn-group' },
      ibtn('unfold-vertical', `Agrandir la hauteur de ${name} (Alt + flèche bas)`, () => laneHeight(id, 1)),
      ibtn('fold-vertical', `Réduire la hauteur de ${name} (Alt + flèche haut)`, () => laneHeight(id, -1))));
    ctrl.appendChild(ibtn('ellipsis-vertical', `Options de ${name} (touche Menu)`, (e) => openContext(id, e.currentTarget), { 'aria-haspopup': 'menu' }));
    head.appendChild(ctrl);
    lane.appendChild(head);

    const body = el('div', {
      class: 'lane-body', tabindex: 0, role: 'application', 'aria-roledescription': 'timeline',
      'aria-labelledby': titleId, 'aria-describedby': 'post-lanes-help', 'data-lane': id,
    });
    const h = prefs.laneHeights && prefs.laneHeights[id];
    if (h) body.style.height = h + 'px';
    body.appendChild(el('canvas', { 'aria-hidden': 'true' }));
    body.appendChild(el('div', { class: 'playhead', 'aria-hidden': 'true' }));
    body.appendChild(el('p', { class: 'lane-status', 'aria-hidden': 'true' }));
    body.addEventListener('keydown', (e) => onKey(e, id));
    body.addEventListener('focus', () => { focusLane = id; markFocus(); });
    body.addEventListener('pointerdown', (e) => onPointerDown(e, id, body));
    body.addEventListener('contextmenu', (e) => { e.preventDefault(); openContext(id, null); });
    body.addEventListener('wheel', (e) => onWheel(e, id), { passive: false });
    lane.appendChild(body);
    const play = el('button', { type: 'button', class: 'small sel-play', hidden: true, text: 'Lire la sélection', on: { click: () => togglePlay() } });
    lane.appendChild(play);
    return lane;
  }

  // ---------- Hauteur des timelines ----------
  const MIN_H = 24, MAX_H = 420;
  function defaultH(id) { const t = trackById(id); return Math.round((HEIGHTS[prefs.laneHeight] || 110) * (t && t.kind === 'video' ? 1.7 : 1)); }
  function laneHeight(id, dir) {
    const body = Q(`.lane-body[data-lane="${CSS.escape(id)}"]`);
    if (!body) return;
    const cur = body.clientHeight || defaultH(id);
    const h = Math.max(MIN_H, Math.min(MAX_H, Math.round(cur * (dir > 0 ? 1.25 : 0.8))));
    prefs.laneHeights = { ...(prefs.laneHeights || {}), [id]: h };
    trimHeights();
    savePrefs();
    body.style.height = h + 'px';
    scheduleDraw(id);
    announce(`Hauteur de ${laneName(id)} : ${h} pixels${h === MIN_H ? ', minimum' : h === MAX_H ? ', maximum' : ''}.`, `${h} pixels.`);
  }
  function trimHeights() {
    const keys = Object.keys(prefs.laneHeights || {});
    if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete prefs.laneHeights[k];
  }
  // Toutes les timelines tiennent dans le panneau, sans faire défiler.
  function fitHeights() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    const box = $('post-lanes');
    const lanes = QA('#post-lanes .lane');
    if (!lanes.length) return;
    const bodies = lanes.map((l) => l.querySelector('.lane-body'));
    const chrome = lanes.reduce((a, l, i) => a + (l.offsetHeight - bodies[i].offsetHeight), 0);
    const avail = box.clientHeight - chrome - 4;
    const weights = lanes.map((l) => (l.classList.contains('video') ? 1.7 : 1));
    const unit = Math.max(MIN_H, Math.floor(avail / weights.reduce((a, b) => a + b, 0)));
    const next = { ...(prefs.laneHeights || {}) };
    const apply = (u) => lanes.forEach((l, i) => { const h = Math.max(MIN_H, Math.min(MAX_H, Math.floor(u * weights[i]))); next[l.dataset.lane] = h; bodies[i].style.height = h + 'px'; });
    let u = unit;
    apply(u);
    // En mode compact, la colonne des noms peut imposer une hauteur : on corrige ce qui dépasse.
    for (let k = 0; k < 4 && box.scrollHeight > box.clientHeight + 1 && u > MIN_H; k++) {
      u = Math.max(MIN_H, u - Math.ceil((box.scrollHeight - box.clientHeight) / weights.reduce((a2, b2) => a2 + b2, 0)) - 1);
      apply(u);
    }
    prefs.laneHeights = next; trimHeights(); savePrefs();
    renderAll();
    const fits = box.scrollHeight <= box.clientHeight + 2;
    announce(fits ? `${lanes.length} timelines ajustées à la fenêtre.` : `${lanes.length} timelines au minimum de hauteur ; essayez le mode compact ou un panneau plus grand.`, 'Timelines ajustées.');
  }
  function toggleCompact() {
    prefs.compact = !prefs.compact;
    savePrefs();
    for (const d of docs()) d.body.classList.toggle('lanes-compact', prefs.compact);
    renderAll();
    announce(prefs.compact ? 'Timelines compactes : le nom est dans une colonne étroite à gauche.' : 'Timelines normales.');
  }

  function dbText(v) { return (v > 0 ? '+' : '') + v.toFixed(1).replace('.', ',') + ' dB'; }
  function dbSpeech(v) { return v === 0 ? '0 décibel, niveau d\'origine' : `${v > 0 ? 'plus' : 'moins'} ${Math.abs(v).toFixed(1).replace('.', ',')} décibels`; }

  function markFocus() {
    for (const l of QA('.lane')) l.classList.toggle('focused', l.dataset.lane === focusLane);
  }

  function focusBody(id) {
    const b = Q(`.lane-body[data-lane="${CSS.escape(id)}"]`);
    if (b) b.focus();
  }

  // ---------- Dessin ----------
  const drawQueue = new Set();
  let drawPending = false;
  function scheduleDraw(id) {
    drawQueue.add(id);
    if (drawPending) return;
    drawPending = true;
    requestAnimationFrame(() => {
      drawPending = false;
      const ids = [...drawQueue];
      drawQueue.clear();
      for (const k of ids) drawLane(k);
    });
  }
  function renderAll() {
    if (!project) return;
    scheduleDraw('master');
    for (const t of visibleTracks()) scheduleDraw(t.id);
    updatePlayheads();
    updateSelectionUi();
    updateTimes();
  }

  function colors() {
    const cs = getComputedStyle(document.documentElement);
    const g = (n) => cs.getPropertyValue(n).trim();
    return {
      bg: g('--lane-bg'), wave: g('--wave'), waveDim: g('--wave-dim'), sel: g('--sel'), silence: g('--silence'),
      marker: g('--marker'), chapter: g('--chapter'), join: g('--join'), fg: g('--fg'), ghost: g('--ghost'),
      insert: g('--insert') || '#d08a1e', insertText: g('--insert-text') || g('--fg'), ruler: g('--ruler') || g('--lane-bg'), rulerText: g('--ruler-text') || g('--fg'),
    };
  }

  // Palette du spectrogramme (du sombre au clair), ou niveaux de gris en contraste élevé.
  let palette = null;
  let paletteContrast = null;
  function getPalette() {
    if (palette && paletteContrast === prefs.contrast) return palette;
    paletteContrast = prefs.contrast;
    palette = new Uint8ClampedArray(256 * 3);
    const stops = prefs.contrast
      ? [[0, 0, 0], [255, 255, 255]]
      : [[12, 7, 40], [84, 22, 120], [180, 54, 100], [240, 120, 50], [252, 230, 140]];
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * (stops.length - 1);
      const k = Math.min(stops.length - 2, Math.floor(x));
      const f = x - k;
      for (let c = 0; c < 3; c++) palette[i * 3 + c] = stops[k][c] + (stops[k + 1][c] - stops[k][c]) * f;
    }
    return palette;
  }

  function laneTracks(id) { return id === 'master' ? masterTracks() : [trackById(id)].filter(Boolean); }

  // Morceaux d'origine couvrant la colonne de pixels [ta, tb) du montage.
  function columnSources(segs, ta, tb, ptr) {
    const out = [];
    let i = ptr.i;
    while (i < segs.length && segs[i].tl0 + (segs[i].src1 - segs[i].src0) <= ta) i++;
    ptr.i = i;
    for (let k = i; k < segs.length && segs[k].tl0 < tb; k++) {
      const g = segs[k];
      const a = Math.max(ta, g.tl0), b = Math.min(tb, g.tl0 + (g.src1 - g.src0));
      if (b > a) out.push([g.src0 + (a - g.tl0), g.src0 + (b - g.tl0)]);
    }
    return out;
  }

  function drawLane(id) {
    const body = Q(`.lane-body[data-lane="${CSS.escape(id)}"]`);
    if (!body || !project) return;
    const canvas = body.querySelector('canvas');
    const dpr = window.devicePixelRatio || 1;
    const W = body.clientWidth, HR = body.clientHeight;
    if (!W || !HR) return;
    // Règle graduée en bas de chaque timeline (suit le zoom et le défilement).
    const RH = HR >= 30 ? (HR >= 50 ? 14 : 12) : 0;
    const H = HR - RH;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(HR * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(HR * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const c = colors();
    g.fillStyle = c.bg;
    g.fillRect(0, 0, W, HR);
    const v = clampView(view(id));
    const t0 = v.start, t1 = v.start + W / v.pps;
    const cuts = project.cuts;
    const segs = T.segments(t0, t1, cuts);
    const list = laneTracks(id);
    const track = id === 'master' ? null : list[0];

    // Vidéo : bande d'images en haut, son en dessous (un seul bloc, toujours lié).
    let top = 0;
    if (track && track.kind === 'video') {
      top = Math.round(H * 0.55);
      drawThumbs(g, track, segs, t0, v, W, top, c);
    }
    const showSpec = track && track.view === 'spectro';
    const pairs = list.map((t) => [t, analyses.get(t.file)]).filter(([, a]) => a && a.meta);
    const an = pairs.map(([, a]) => a);
    // Un passage remplacé par un silence est dessiné tel qu'il sera entendu : plat.
    const silencedAt = (t, src) => t.silences.some((r) => src >= r.s && src < r.e);
    if (showSpec && an[0]) {
      const a = an[0];
      const img = g.createImageData(Math.round(W * dpr), Math.max(1, Math.round((H - top) * dpr)));
      const pal = getPalette();
      const bands = a.meta.bands;
      const IW = img.width, IH = img.height;
      const ptr = { i: 0 };
      const col = new Uint8Array(bands);
      for (let x = 0; x < IW; x++) {
        const ta = t0 + x / dpr / v.pps, tb = t0 + (x + 1) / dpr / v.pps;
        col.fill(0);
        for (const [s0, s1] of columnSources(segs, ta, tb, ptr)) for (const pc of T.trackPieces(track, s0, s1, gaps(), a.meta.duration)) {
          const fa = pc.f0, fb = pc.f0 + (pc.s1 - pc.s0);
          const f0 = Math.floor(fa * a.meta.specPerSec), f1 = Math.max(f0 + 1, Math.ceil(fb * a.meta.specPerSec));
          const stride = Math.max(1, Math.floor((f1 - f0) / 24));
          for (let f = f0; f < f1 && f < a.meta.nSpec; f += stride) {
            for (let b = 0; b < bands; b++) { const val = a.spec[f * bands + b]; if (val > col[b]) col[b] = val; }
          }
        }
        for (let y = 0; y < IH; y++) {
          const b = Math.min(bands - 1, Math.floor((1 - y / IH) * bands));
          const p = (y * IW + x) * 4, q = col[b] * 3;
          img.data[p] = pal[q]; img.data[p + 1] = pal[q + 1]; img.data[p + 2] = pal[q + 2]; img.data[p + 3] = 255;
        }
      }
      g.putImageData(img, 0, Math.round(top * dpr));
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    } else if (an.length) {
      // Forme d'onde (enveloppe min/max ; sur la timeline générale, toutes les pistes incluses).
      const half = (H - top) / 2;
      const mid = top + half;
      g.fillStyle = id === 'master' ? c.waveDim : c.wave;
      const ptr = { i: 0 };
      for (let x = 0; x < W; x++) {
        const ta = t0 + x / v.pps, tb = t0 + (x + 1) / v.pps;
        let mn = 0, mx = 0;
        for (const [s0, s1] of columnSources(segs, ta, tb, ptr)) {
          for (const [tr, a] of pairs) for (const pc of T.trackPieces(tr, s0, s1, gaps(), a.meta.duration)) {
            if (silencedAt(tr, (pc.s0 + pc.s1) / 2)) continue;
            const pps = a.meta.peaksPerSec;
            const fa = pc.f0, fb = pc.f0 + (pc.s1 - pc.s0);
            const b0 = Math.floor(fa * pps), b1 = Math.min(a.meta.nPeaks, Math.max(b0 + 1, Math.ceil(fb * pps)));
            const stride = Math.max(1, Math.floor((b1 - b0) / 400));
            for (let b = b0; b < b1; b += stride) {
              const lo = a.peaks[b * 2], hi = a.peaks[b * 2 + 1];
              if (lo < mn) mn = lo;
              if (hi > mx) mx = hi;
            }
          }
        }
        const y0 = mid - (mx / 32767) * half * 0.95, y1 = mid - (mn / 32767) * half * 0.95;
        g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
      }
      g.fillStyle = c.join;
      g.fillRect(0, mid, W, 0.5);
    }

    // Zones remplacées par un silence.
    for (const t of list) {
      for (const r of T.visibleRanges(t.silences, cuts)) {
        if (r.t1 < t0 || r.t0 > t1) continue;
        const x0 = (r.t0 - t0) * v.pps, x1 = (r.t1 - t0) * v.pps;
        g.fillStyle = c.silence;
        g.fillRect(x0, id === 'master' ? H - 6 : 0, Math.max(1, x1 - x0), id === 'master' ? 6 : H);
      }
    }
    // Sélection faite sur la timeline générale : rappel léger sur chaque piste concernée.
    if (sel && sel.lane === 'master' && id !== 'master') {
      const a = Math.min(sel.a, sel.b), b = Math.max(sel.a, sel.b);
      g.fillStyle = c.ghost;
      g.fillRect((a - t0) * v.pps, 0, (b - a) * v.pps, H);
    }

    // Jonctions des coupes.
    g.fillStyle = c.join;
    for (const j of T.joins(cuts)) {
      if (j < t0 || j > t1) continue;
      const x = (j - t0) * v.pps;
      g.beginPath(); g.moveTo(x - 5, 0); g.lineTo(x + 5, 0); g.lineTo(x, 8); g.closePath(); g.fill();
      g.fillRect(x - 0.5, 0, 1, H);
    }
    // Marqueurs (montage : pointillés ; chapitres : trait plein et titre).
    for (const m of visibleMarkers()) {
      if (m.t < t0 || m.t > t1) continue;
      const x = (m.t - t0) * v.pps;
      g.strokeStyle = m.kind === 'chapter' ? c.chapter : c.marker;
      g.lineWidth = m.kind === 'chapter' ? 2 : 1.5;
      g.setLineDash(m.kind === 'chapter' ? [] : [4, 3]);
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
      g.setLineDash([]);
      if (m.kind === 'chapter' && id === 'master' && m.title) {
        g.font = '600 12px system-ui, sans-serif';
        const w = g.measureText(m.title).width;
        g.fillStyle = c.bg;
        g.fillRect(x + 2, 1, w + 6, 16);
        g.fillStyle = c.chapter;
        g.fillText(m.title, x + 5, 13);
      }
    }
    // Blocs d'insertion (générique, jingle…) : visibles sur toutes les timelines ; plein sur
    // celles qui reçoivent le fichier, hachuré ailleurs (silence). Superpositions : trait en bas.
    for (const gp of gaps()) {
      const a = T.toTimeline(gp.s, cuts).t, b = T.toTimeline(gp.e, cuts).t;
      if (b < t0 || a > t1 || b - a < 1e-6) continue;
      const clip = gp.clipId ? trackById(gp.clipId) : null;
      const x0 = (a - t0) * v.pps, x1 = (b - t0) * v.pps;
      const mine = clip && (id === 'master' || id === clip.id || (clip.targets ? clip.targets.includes(id) : false));
      g.fillStyle = c.insert;
      g.globalAlpha = mine ? 0.35 : 0.14;
      g.fillRect(x0, 0, x1 - x0, H);
      g.globalAlpha = 1;
      g.strokeStyle = c.insert; g.lineWidth = 2;
      g.strokeRect(x0 + 1, 1, Math.max(1, x1 - x0 - 2), H - 2);
      if (clip && x1 - x0 > 40 && H >= 30) {
        g.font = '600 11px system-ui, sans-serif';
        g.fillStyle = c.insertText;
        g.save(); g.beginPath(); g.rect(x0, 0, x1 - x0, H); g.clip();
        g.fillText((mine ? '' : '(silence) ') + clip.name, x0 + 5, H - 6);
        g.restore();
      }
    }
    if (id === 'master') {
      for (const tr of project.tracks) {
        if (!T.isAnchored(tr) || gaps().some((gp) => gp.clipId === tr.id) || tr.included === false) continue;
        const a = T.toTimeline(tr.anchor, cuts).t, b = T.toTimeline(tr.anchor + fileDur(tr), cuts).t;
        if (b < t0 || a > t1) continue;
        g.fillStyle = c.insert;
        g.fillRect((a - t0) * v.pps, H - 4, Math.max(2, (b - a) * v.pps), 3);
      }
    }
    // Sélection.
    if (sel && sel.lane === id) {
      const a = Math.min(sel.a, sel.b), b = Math.max(sel.a, sel.b);
      g.fillStyle = c.sel;
      g.fillRect((a - t0) * v.pps, 0, Math.max(1, (b - a) * v.pps), H);
    }
    if (RH) drawRuler(g, t0, t1, v.pps, W, H, RH, c);
    renderLaneStatusById(id);
    placeSelPlay(id);
  }

  // Règle : graduations adaptées au zoom (au moins ~80 pixels entre deux temps écrits).
  const RULER_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  function rulerLabel(sec, step) {
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
    const ss = step < 1 ? x.toFixed(1).padStart(4, '0') : String(Math.round(x)).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  }
  function drawRuler(g, t0, t1, pps, W, H, RH, c) {
    g.fillStyle = c.ruler;
    g.fillRect(0, H, W, RH);
    g.fillStyle = c.join;
    g.fillRect(0, H, W, 1);
    const step = RULER_STEPS.find((st) => st * pps >= 80) || 7200;
    const minor = step / 5;
    g.font = '10px system-ui, sans-serif';
    g.fillStyle = c.rulerText;
    const first = Math.floor(t0 / minor) * minor;
    for (let k = 0, x0; (x0 = first + k * minor) <= t1 + minor; k++) {
      const x = Math.round((x0 - t0) * pps);
      if (x < -1 || x > W + 1) continue;
      const major = Math.abs(x0 / step - Math.round(x0 / step)) < 1e-6;
      g.fillRect(x, H + 1, 1, major ? RH - 3 : 3);
      if (major) g.fillText(rulerLabel(Math.max(0, x0), step), x + 3, H + RH - 3);
    }
  }

  // ---------- Aperçu vidéo ----------
  let previewId = null;
  let previewSeekAt = 0;

  function refreshPreviewChoices() {
    if (!project) return;
    const list = videoTracks().filter((t) => videoMedia.has(t.id));
    setPreviewAvailable(list.length > 0);
    const sel = $('post-preview-source');
    sel.textContent = '';
    for (const t of list) sel.appendChild(el('option', { value: t.id, text: t.name }));
    if (!list.length) { previewId = null; return; }
    const want = list.some((t) => t.id === previewId) ? previewId : list.some((t) => t.id === project.previewTrack) ? project.previewTrack : list[0].id;
    setPreviewSource(want, false);
  }

  function setPreviewSource(id, speak) {
    const m = videoMedia.get(id);
    const t = trackById(id);
    if (!m || !t) { if (speak) announce('Cette vidéo est encore en préparation.'); return; }
    previewId = id;
    $('post-preview-source').value = id;
    const vid = $('post-preview');
    if (vid.dataset.src !== m.proxyUrl) { vid.dataset.src = m.proxyUrl; vid.src = m.proxyUrl; }
    vid.setAttribute('aria-label', `Aperçu de ${t.name} : image seulement, le son vient du montage`);
    if (project.previewTrack !== id) { project.previewTrack = id; saveSoon(); }
    syncPreview(true);
    if (speak) { announce(`Aperçu : ${t.name}.`); }
  }

  function syncPreview(force) {
    // En multicaméra, l'aperçu montre la caméra choisie à cet instant.
    if (project && multicamOn()) {
      const c = shotAt(T.toSource(playhead, project.cuts));
      if (c && c !== 'grid' && c !== previewId && videoMedia.has(c)) { setPreviewSource(c, false); return; }
    }
    const vid = $('post-preview');
    if (!previewId || !vid.src || !project) return;
    const t = trackById(previewId);
    const m = videoMedia.get(previewId);
    const ft = t && m ? T.fileTime(t, T.toSource(playhead, project.cuts), gaps(), m.duration) : null;
    vid.style.opacity = ft === null ? '0' : '1';
    const src = ft === null ? 0 : ft;
    const now = performance.now();
    if (playing && !reverse && ft !== null) {
      if (Math.abs(vid.playbackRate - speed) > 0.01) vid.playbackRate = speed;
      if (vid.paused) vid.play().catch(() => {});
      if (Math.abs(vid.currentTime - src) > 0.3 && now - previewSeekAt > 400) { previewSeekAt = now; vid.currentTime = src; }
    } else {
      if (!vid.paused) vid.pause();
      if ((force || now - previewSeekAt > 120) && Math.abs(vid.currentTime - src) > 0.03) { previewSeekAt = now; vid.currentTime = src; }
    }
  }

  // ---------- Vignettes des vidéos ----------
  const thumbCache = new Map(); // id -> Map(index -> ImageBitmap | 'loading')
  function drawThumbs(g, track, segs, t0, v, W, H, c) {
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    const m = videoMedia.get(track.id);
    if (!m || !m.thumbs) return;
    const tw = Math.max(16, Math.round(H * ((m.proxyW || 16) / (m.proxyH || 9))));
    let cache = thumbCache.get(track.id);
    if (!cache) { cache = new Map(); thumbCache.set(track.id, cache); }
    const missing = [];
    for (let x = 0; x < W; x += tw) {
      const tl = t0 + (x + tw / 2) / v.pps;
      const src = T.toSource(tl, project.cuts);
      const ft = T.fileTime(track, src, gaps(), m.duration);
      if (ft === null) continue;
      const k = Math.max(0, Math.min(m.thumbs - 1, Math.round(ft / m.thumbInterval)));
      const bmp = cache.get(k);
      if (bmp && bmp !== 'loading') g.drawImage(bmp, x, 0, tw, H);
      else if (!bmp) { cache.set(k, 'loading'); missing.push(k); }
    }
    g.strokeStyle = c.bg;
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, H); g.lineTo(W, H); g.stroke();
    if (missing.length) loadThumbs(track.id, m.dir, missing.slice(0, 80));
    void segs;
  }

  async function loadThumbs(id, dir, indexes) {
    const bufs = await studio.post.thumbs(dir, indexes);
    const cache = thumbCache.get(id);
    if (!cache) return;
    await Promise.all(bufs.map(async (b, i) => {
      if (!b) { cache.delete(indexes[i]); return; }
      try { cache.set(indexes[i], await createImageBitmap(new Blob([b], { type: 'image/jpeg' }))); } catch (e) { cache.delete(indexes[i]); }
    }));
    scheduleDraw(id);
  }

  function renderLaneStatus(t) { renderLaneStatusById(t.id); renderLaneStatusById('master'); }
  function renderLaneStatusById(id) {
    const body = Q(`.lane-body[data-lane="${CSS.escape(id)}"]`);
    if (!body) return;
    const p = body.querySelector('.lane-status');
    const list = laneTracks(id);
    const waiting = list.map((t) => analyses.get(t.file)).filter((a) => !a || !a.meta);
    if (!waiting.length) { p.textContent = ''; p.hidden = true; return; }
    p.hidden = false;
    const err = waiting.find((a) => a && a.error);
    if (err) { p.textContent = 'Erreur : ' + err.error; return; }
    const prep = waiting.find((a) => a && a.preparing);
    const pr = Math.round((waiting.reduce((s, a) => s + ((a && a.progress) || 0), 0) / waiting.length) * 100);
    p.textContent = prep ? `Préparation en cours (aperçu, vignettes, son)… ${pr} %` : waiting.some((a) => !a || (!a.preparing && a.progress === 0)) && list.some((t) => t.kind === 'video') ? 'En attente de préparation…' : `Analyse en cours… ${pr} %`;
  }

  function placeSelPlay(id) {
    const lane = Q(`.lane[data-lane="${CSS.escape(id)}"]`);
    if (!lane) return;
    const btn = lane.querySelector('.sel-play');
    if (!sel || sel.lane !== id || Math.abs(sel.b - sel.a) < 1e-3) { btn.hidden = true; return; }
    const body = lane.querySelector('.lane-body');
    const v = view(id);
    const a = Math.min(sel.a, sel.b), b = Math.max(sel.a, sel.b);
    const x = ((a + b) / 2 - v.start) * v.pps;
    btn.hidden = false;
    btn.textContent = playing ? 'Pause' : 'Lire la sélection';
    btn.style.left = Math.max(0, Math.min(body.clientWidth - 120, body.offsetLeft + x - 60)) + 'px';
    btn.style.top = (body.offsetTop + 4) + 'px';
  }

  function updatePlayheads() {
    for (const body of QA('.lane-body')) {
      const v = view(body.dataset.lane);
      const x = (playhead - v.start) * v.pps;
      const ph = body.querySelector('.playhead');
      ph.hidden = x < 0 || x > body.clientWidth;
      ph.style.transform = `translateX(${x}px)`;
    }
    $('post-position').textContent = T.clock(playhead);
    syncPreview(false);
  }

  function updateTimes() { $('post-duration').textContent = T.clock(duration()); }

  function applyDisplayPrefs() {
    document.documentElement.style.setProperty('--lane-h', (HEIGHTS[prefs.laneHeight] || 110) + 'px');
    for (const d of docs()) {
      d.body.classList.toggle('post-contrast', !!prefs.contrast);
      d.body.classList.toggle('post-thick', !!prefs.thickHead);
      if (d !== document) d.documentElement.style.setProperty('--lane-h', document.documentElement.style.getPropertyValue('--lane-h'));
    }
    for (const d of docs()) d.body.classList.toggle('lanes-compact', !!prefs.compact);
  }

  // ---------- Marqueurs ----------
  function visibleMarkers() {
    if (!project) return [];
    const out = [];
    for (const m of project.markers) {
      const r = T.toTimeline(m.src, project.cuts);
      if (!r.inCut) out.push({ ...m, t: r.t });
    }
    return out.sort((a, b) => a.t - b.t);
  }

  function addMarker(kind, title) {
    const src = T.toSource(playhead, project.cuts);
    const label = kind === 'chapter' ? `Chapitre « ${title} » à ${T.say(playhead)}` : `Marqueur à ${T.say(playhead)}`;
    commit(label, (p) => {
      p.markers.push({ id: 'm' + Date.now().toString(36), src, kind, ...(title ? { title } : {}) });
    }, { brief: kind === 'chapter' ? 'Chapitre posé.' : 'Marqueur posé.', sound: kind === 'chapter' ? 'chapter' : 'marker' });
  }

  function nearestMarker(kind) {
    let best = null;
    for (const m of visibleMarkers()) {
      if (kind && m.kind !== kind) continue;
      if (!best || Math.abs(m.t - playhead) < Math.abs(best.t - playhead)) best = m;
    }
    return best;
  }

  function deleteNearestMarker() {
    const m = nearestMarker();
    if (!m) { announce('Aucun marqueur.'); return; }
    const what = m.kind === 'chapter' ? `chapitre « ${m.title} »` : 'marqueur';
    commit(`Suppression du ${what} à ${T.say(m.t)}`, (p) => { p.markers = p.markers.filter((x) => x.id !== m.id); }, { brief: 'Marqueur supprimé.' });
  }

  function gotoMarker(dir) {
    const list = visibleMarkers();
    const m = dir > 0 ? list.find((x) => x.t > playhead + 0.01) : [...list].reverse().find((x) => x.t < playhead - 0.01);
    if (!m) { announce(dir > 0 ? 'Aucun marqueur après.' : 'Aucun marqueur avant.'); beep('error'); return; }
    setPlayhead(m.t, false);
    announce(`${m.kind === 'chapter' ? `Chapitre « ${m.title} »` : 'Marqueur'} : ${sayT(m.t)}.`);
  }

  function selectBetweenMarkers() {
    const list = visibleMarkers();
    const before = [...list].reverse().find((x) => x.t <= playhead + 0.01);
    const after = list.find((x) => x.t > playhead + 0.01);
    const a = before ? before.t : 0;
    const b = after ? after.t : duration();
    if (!before && !after) { announce('Aucun marqueur : posez des marqueurs avec M pour délimiter une zone.'); beep('error'); return; }
    setSelection(focusLane, a, b, true);
  }

  async function askChapterTitle(current) {
    const dlg = $('post-chapter-dialog');
    const input = $('post-chapter-input');
    input.value = current || '';
    dlg.showModal();
    input.focus();
    return new Promise((resolve) => {
      dlg.addEventListener('close', () => {
        const v = input.value.trim();
        resolve(dlg.returnValue === 'ok' && v ? v : null);
        focusBody(focusLane);
      }, { once: true });
    });
  }

  async function chapter() {
    const n = visibleMarkers().filter((m) => m.kind === 'chapter').length + 1;
    const title = await askChapterTitle(`Chapitre ${n}`);
    if (title) addMarker('chapter', title);
  }

  async function renameChapter() {
    const m = nearestMarker('chapter');
    if (!m) { announce('Aucun chapitre.'); return; }
    const title = await askChapterTitle(m.title);
    if (title && title !== m.title) commit(`Chapitre renommé « ${title} »`, (p) => { const x = p.markers.find((y) => y.id === m.id); if (x) x.title = title; });
  }

  // ---------- Tête de lecture et sélection ----------
  function setPlayhead(t, speak) {
    playhead = Math.max(0, Math.min(duration(), t));
    if (prefs.follow || !playing) followPlayhead();
    updatePlayheads();
    if (speak) announce(sayT(playhead));
  }

  function setSelection(lane, a, b, speak) {
    sel = { lane, a: Math.max(0, Math.min(duration(), a)), b: Math.max(0, Math.min(duration(), b)) };
    anchor = sel.a;
    renderAll();
    if (speak) speakSelection();
  }

  function selectionRange() {
    if (!sel) return null;
    // Jamais avant le début ni après la fin du montage (une coupe annoncée « à -2,5 s »).
    const a = Math.max(0, Math.min(sel.a, sel.b)), b = Math.min(duration(), Math.max(sel.a, sel.b));
    return b - a > 1e-3 ? { lane: sel.lane, a, b } : null;
  }

  function speakSelection() {
    const r = selectionRange();
    if (!r) { announce('Aucune sélection.'); return; }
    announce(`Sélection sur ${laneName(r.lane)} : de ${sayT(r.a)} à ${sayT(r.b)}, durée ${T.say(r.b - r.a, 2)}.`, `Sélection : ${T.say(r.b - r.a, 2)}.`);
  }

  function updateSelectionUi() {
    const r = selectionRange();
    $('post-selection').textContent = r
      ? `Sélection sur ${laneName(r.lane)} : de ${T.clock(r.a)} à ${T.clock(r.b)} (${T.say(r.b - r.a, 2)}).`
      : 'Aucune sélection.';
    for (const id of ['post-cut', 'post-silence']) $(id).disabled = !r;
  }

  function snap(t, id) {
    if (!prefs.snap) return t;
    const v = view(id);
    const tol = 8 / v.pps;
    let best = t, d = tol;
    for (const c of [0, duration(), ...T.joins(project.cuts), ...visibleMarkers().map((m) => m.t)]) {
      if (Math.abs(c - t) < d) { d = Math.abs(c - t); best = c; }
    }
    return best;
  }

  // ---------- Actions de montage ----------
  function needSelection() {
    const r = selectionRange();
    if (!r) { announce('Sélectionnez d\'abord une zone (Maj + flèches, souris, ou B entre deux marqueurs).'); beep('error'); }
    return r;
  }

  function cutSelection() {
    const r = needSelection();
    if (!r) return;
    commit(`Coupe de ${T.say(r.b - r.a, 2)} à ${T.say(r.a)} sur toutes les pistes`, (p) => { p.cuts = T.addCut(p.cuts, r.a, r.b); }, { brief: 'Coupé.' });
    sel = null;
    setPlayhead(r.a, false);
    renderAll();
  }

  function silenceSelection(kind) {
    const r = needSelection();
    if (!r) return;
    const targets = r.lane === 'master' ? visibleTracks() : [trackById(r.lane)];
    if (kind === 'tone') {
      const missing = targets.filter((t) => { const a = analyses.get(t.file); return !(a && a.meta && a.meta.roomTone); });
      if (missing.length) { announce(`Pas d'ambiance de la pièce disponible pour ${missing.map((t) => t.name).join(', ')} : silence pur utilisé.`); }
    }
    const who = r.lane === 'master' ? 'toutes les pistes incluses' : targets[0].name;
    const what = kind === 'tone' ? "Ambiance de la pièce" : 'Silence';
    commit(`${what} de ${T.say(r.b - r.a, 2)} sur ${who}`, (p) => {
      for (const t of p.tracks) {
        if (!targets.some((x) => x.id === t.id)) continue;
        const a = analyses.get(t.file);
        const k = kind === 'tone' && a && a.meta && a.meta.roomTone ? 'tone' : 'pure';
        t.silences = T.addRanges(t.silences, r.a, r.b, p.cuts, { kind: k });
      }
    }, { brief: kind === 'tone' ? 'Ambiance posée.' : 'Silence posé.' });
  }

  function unsilenceSelection() {
    const r = needSelection();
    if (!r) return;
    const targets = r.lane === 'master' ? visibleTracks() : [trackById(r.lane)];
    commit(`Son rétabli sur ${r.lane === 'master' ? 'toutes les pistes incluses' : targets[0].name}`, (p) => {
      for (const t of p.tracks) if (targets.some((x) => x.id === t.id)) t.silences = T.removeRanges(t.silences, r.a, r.b, p.cuts);
    }, { brief: 'Son rétabli.' });
  }

  function setIncluded(id, included) {
    const t = trackById(id);
    if (!t || t.included === included) return;
    stopPlayback();
    commit(included ? `${t.name} réaffichée et incluse` : `${t.name} exclue et masquée`, (p) => {
      const x = p.tracks.find((y) => y.id === id);
      x.included = included;
    }, { brief: included ? 'Piste réaffichée.' : 'Piste masquée.' });
    if (!included && sel && sel.lane === id) sel = null;
    rebuildLanes();
    if (!included) {
      announce(`${t.name} est exclue du montage et masquée. Pour la réafficher : bouton « Pistes masquées » ou menu Fichier.`, `${t.name} masquée.`);
      focusBody('master');
    } else focusBody(id);
  }

  function setView(id, value) {
    const t = trackById(id);
    if (!t) return;
    t.view = value;
    saveSoon();
    scheduleDraw(id);
    const vb = Q(`.lane[data-lane="${CSS.escape(id)}"] [data-icon="audio-waveform"], .lane[data-lane="${CSS.escape(id)}"] [data-icon="audio-lines"]`);
    if (vb) setIb(vb, `Affichage de ${laneName(id)} : ${value === 'spectro' ? 'spectrogramme' : "forme d'onde"} — basculer (V)`, value === 'spectro' ? 'audio-lines' : 'audio-waveform');
    announce(`${t.name} : ${value === 'spectro' ? 'spectrogramme' : "forme d'onde"}.`);
  }

  function setMixAudio(id, on) {
    const t = trackById(id);
    if (!t || !!t.mixAudio === on) return;
    stopPlayback(true);
    commit(on ? `Son de ${t.name} ajouté à la timeline générale` : `Son de ${t.name} retiré de la timeline générale`, (p) => {
      p.tracks.find((y) => y.id === id).mixAudio = on;
    }, { brief: on ? 'Son ajouté.' : 'Son retiré.' });
    const c = $(`mix-${id}`);
    if (c && c.checked !== on) c.checked = on;
  }

  function setVariant(id, value) {
    const t = trackById(id);
    if (!t || !t.variants || !t.variants[value] || t.variant === value) return;
    stopPlayback();
    commit(`Version ${value === 'brut' ? 'brute' : 'filtrée'} de ${t.name}`, (p) => {
      const x = p.tracks.find((y) => y.id === id);
      x.variant = value;
      x.file = x.variants[value];
    });
    ensureAnalyses();
    rebuildLanes();
    focusBody(id);
  }

  function setGain(id, db) {
    const t = trackById(id);
    if (!t || t.gainDb === db) return;
    commit(`Niveau de ${t.name} : ${dbText(db)}`, (p) => { p.tracks.find((y) => y.id === id).gainDb = db; }, { brief: dbText(db) });
    const input = $(`gain-${id}`);
    if (input && +input.value !== db) { input.value = db; input.setAttribute('aria-valuetext', dbSpeech(db)); }
  }

  async function addFiles(files) {
    if (!project) return;
    const res = await studio.post.addFiles(Array.isArray(files) ? files : undefined);
    if (!res.ok) { if (!res.canceled) announce('Ajout impossible : ' + res.message, null, true); return; }
    commit(`Ajout de ${res.tracks.map((t) => t.name).join(', ')}`, (p) => { p.tracks.push(...res.tracks); });
    ensureAnalyses();
    rebuildLanes();
  }

  function showHidden() {
    const ul = $('post-hidden-list');
    ul.textContent = '';
    const list = hiddenTracks();
    $('post-hidden-empty').hidden = list.length > 0;
    for (const t of list) {
      const b = el('button', { type: 'button', class: 'link', text: `Réafficher ${t.name}` });
      b.addEventListener('click', () => { $('post-hidden-dialog').close(); setIncluded(t.id, true); });
      ul.appendChild(el('li', {}, b));
    }
    $('post-hidden-dialog').showModal();
  }

  // ---------- Lecture ----------
  let player = null;
  let playing = false;
  let compareBefore = false; // écoute « avant » : son d'origine, sans traitements ni silences
  let speed = 1;
  let reverse = false;

  function outputDevice() { return (window.__postOutputId || ''); }

  function ensurePlayer() {
    if (player) return player;
    const ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'playback' });
    const gain = ctx.createGain();
    gain.gain.value = prefs.listen / 100;
    gain.connect(ctx.destination);
    const dev = outputDevice();
    if (dev && ctx.setSinkId) ctx.setSinkId(dev).catch(() => {});
    player = { ctx, gain, gen: 0, sources: [] };
    return player;
  }

  // Ce qui sera lu : la sélection si elle existe, sinon de la tête de lecture à la fin.
  // Sur une piste : cette piste seule ; sur la timeline générale : toutes les pistes incluses.
  function playScope() {
    const r = selectionRange();
    const lane = r ? r.lane : focusLane;
    const list = lane === 'master' ? masterTracks() : [trackById(lane)].filter(Boolean);
    let from = playhead, to = duration();
    if (r) {
      from = playhead >= r.a && playhead < r.b - 0.05 ? playhead : r.a;
      to = r.b;
    }
    return { lane, list, from, to, bounded: !!r };
  }

  async function startPlayback(opts = {}) {
    if (!project) return;
    const p = ensurePlayer();
    if (p.ctx.state === 'suspended') await p.ctx.resume();
    stopPlayback(true);
    const scope = playScope();
    reverse = !!opts.reverse;
    speed = opts.speed || 1;
    if (!scope.list.length) { announce('Aucune piste incluse à lire.'); return; }
    if (!reverse && scope.to - scope.from < 0.05) { scope.from = scope.bounded ? Math.min(...[sel.a, sel.b]) : 0; }
    const gen = ++p.gen;
    playing = true;
    const req = scope.list.map(trackReq);
    const CH = 0.5;
    const t0ctx = p.ctx.currentTime + 0.15;
    const startPos = scope.from;
    const limit = reverse ? (scope.bounded ? Math.min(sel.a, sel.b) : 0) : scope.to;
    let k = 0;
    p.state = { t0ctx, startPos, limit, scope };
    setIb($('post-play'), 'Pause (Espace)', 'pause');
    $('post-play').setAttribute('aria-pressed', 'true');
    placeSelPlay(scope.lane);
    const who = scope.lane === 'master' ? 'toutes les pistes incluses' : `${scope.list[0].name} seule`;
    announce(`Lecture${reverse ? ' arrière' : ''}${speed !== 1 ? ` vitesse ${speed}` : ''} de ${who}, depuis ${sayT(startPos)}.`, 'Lecture.');
    const pump = async () => {
      while (playing && p.gen === gen) {
        const ahead = t0ctx + (k * CH) / speed - p.ctx.currentTime;
        if (ahead > 1.5) { await new Promise((r) => setTimeout(r, 120)); continue; }
        const segA = reverse ? startPos - (k + 1) * CH : startPos + k * CH;
        const segB = segA + CH;
        const a = Math.max(reverse ? limit : 0, segA), b = Math.min(reverse ? startPos : limit, segB);
        if (b - a <= 0.001) break;
        const frames = Math.round((b - a) * RATE);
        const buf = new Float32Array(await studio.post.render({ tracks: req, cuts: project.cuts, gaps: gaps(), t0: a, frames, rate: RATE, bypass: compareBefore, key: reverse ? 'arriere' : 'lecture' }));
        if (!playing || p.gen !== gen) return;
        if (reverse) buf.reverse();
        const ab = p.ctx.createBuffer(1, buf.length, RATE);
        ab.copyToChannel(buf, 0);
        const src = p.ctx.createBufferSource();
        src.buffer = ab;
        src.playbackRate.value = speed;
        src.connect(p.gain);
        const when = t0ctx + (k * CH) / speed;
        src.start(Math.max(p.ctx.currentTime, when));
        p.sources.push(src);
        src.onended = () => { p.sources = p.sources.filter((s) => s !== src); };
        k++;
      }
    };
    pump().catch((e) => { studio.post.log('lecture : ' + e.message); stopPlayback(); });
    tick();
  }

  function tick() {
    if (!playing || !player || !player.state) return;
    const { t0ctx, startPos, limit } = player.state;
    const el2 = Math.max(0, player.ctx.currentTime - t0ctx) * speed;
    const pos = reverse ? startPos - el2 : startPos + el2;
    if ((!reverse && pos >= limit - 0.01) || (reverse && pos <= limit + 0.01)) {
      playhead = Math.max(0, Math.min(duration(), limit));
      stopPlayback();
      beep('end');
      announce(`Fin de la lecture, ${sayT(playhead)}.`, 'Fin.');
      return;
    }
    playhead = pos;
    if (prefs.follow) followPlayhead();
    updatePlayheads();
    requestAnimationFrame(tick);
  }

  function stopPlayback(quiet) {
    if (player) {
      player.gen++;
      for (const s of player.sources) { try { s.stop(); } catch (e) { /* déjà arrêté */ } }
      player.sources = [];
    }
    const was = playing;
    playing = false;
    setIb($('post-play'), 'Lire (Espace)', 'play');
    $('post-play').setAttribute('aria-pressed', 'false');
    syncPreview(true);
    if (sel) placeSelPlay(sel.lane);
    if (was && !quiet) updatePlayheads();
    return was;
  }

  function togglePlay() {
    if (playing) {
      stopPlayback();
      announce(`Pause, ${sayT(playhead)}.`, 'Pause.');
    } else startPlayback();
  }

  // J / K / L : arrière, pause, avant ; appuyer de nouveau accélère (x2, x4).
  function shuttle(dir) {
    if (dir === 0) { if (playing) { stopPlayback(); announce(`Pause, ${sayT(playhead)}.`, 'Pause.'); } return; }
    const rev = dir < 0;
    const next = playing && reverse === rev ? Math.min(4, speed * 2) : 1;
    startPlayback({ reverse: rev, speed: next });
  }

  // ---------- Clavier ----------
  function stepSize(e) {
    if (e.altKey) return 0.1;
    if (e.ctrlKey || e.metaKey) return 10;
    return parseFloat(prefs.step) || 1;
  }

  function moveHead(delta, extend) {
    const before = playhead;
    if (extend) {
      if (!sel || sel.lane !== focusLane) { sel = { lane: focusLane, a: playhead, b: playhead }; anchor = playhead; }
      setPlayhead(playhead + delta, false);
      sel = { lane: focusLane, a: anchor, b: playhead };
      renderAll();
      const r = selectionRange();
      announce(r ? `Sélection : ${T.say(r.b - r.a, 2)}, jusqu'à ${sayT(playhead)}.` : sayT(playhead), r ? T.say(r.b - r.a, 2) : null);
    } else {
      setPlayhead(playhead + delta, false);
      if (playing) startPlayback({ reverse, speed });
      if (playhead === before) { beep('error'); announce(delta < 0 ? 'Début.' : 'Fin.'); } else announce(sayT(playhead));
    }
  }

  function lanesOrder() { return ['master', ...visibleTracks().map((t) => t.id)]; }

  function onKey(e, id) {
    focusLane = id;
    const k = e.key;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    if ((k === 'F10' && e.shiftKey) || k === 'ContextMenu') { handled(); openContext(id, null); return; }
    if (e.metaKey && !['ArrowLeft', 'ArrowRight'].includes(k)) return; // raccourcis du menu
    if (e.ctrlKey && !isMac && !['ArrowLeft', 'ArrowRight'].includes(k)) return;
    if (e.altKey && (k === 'ArrowUp' || k === 'ArrowDown')) { handled(); laneHeight(id, k === 'ArrowDown' ? 1 : -1); return; }
    if (k === ']' || k === '[') { handled(); gotoChange(k === ']' ? 1 : -1); return; }
    switch (k) {
      case ' ': case 'Enter': handled(); togglePlay(); return;
      case 'ArrowLeft': handled(); moveHead(-stepSize(e), e.shiftKey); return;
      case 'ArrowRight': handled(); moveHead(stepSize(e), e.shiftKey); return;
      case 'Home': handled(); if (e.shiftKey) { moveHead(-playhead, true); } else { setPlayhead(0); announce('Début, ' + sayT(0)); } return;
      case 'End': handled(); if (e.shiftKey) { moveHead(duration() - playhead, true); } else { setPlayhead(duration()); announce('Fin, ' + sayT(duration())); } return;
      case 'ArrowUp': case 'ArrowDown': {
        handled();
        const order = lanesOrder();
        const i = order.indexOf(id) + (k === 'ArrowUp' ? -1 : 1);
        if (i < 0 || i >= order.length) { beep('error'); announce(k === 'ArrowUp' ? 'Première timeline.' : 'Dernière timeline.'); return; }
        focusBody(order[i]);
        return;
      }
      case 'PageUp': handled(); gotoMarker(-1); return;
      case 'PageDown': handled(); gotoMarker(1); return;
      case 'Escape': if (sel) { handled(); sel = null; renderAll(); announce('Sélection effacée.'); } return;
      case 'Delete': case 'Backspace':
        handled();
        if (id === 'master') cutSelection(); else silenceSelection('pure');
        return;
      case '+': case '=': handled(); zoom(e.altKey ? 'all' : id, 2); return;
      case '-': case '_': handled(); zoom(e.altKey ? 'all' : id, 0.5); return;
      case '0': handled(); zoomFit(e.altKey ? 'all' : id); return;
      default: break;
    }
    // Raccourcis à une lettre : personnalisables (Aide › Personnaliser les raccourcis).
    const combo = keyCombo(e);
    const item = KEYMAP.find((x) => effKey(x) === combo);
    if (item) { handled(); item.run(id); }
  }

  // Combinaison au format affiché : « Maj+M », « Alt+S », « K ».
  function keyCombo(e) {
    const k = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    return `${e.altKey ? 'Alt+' : ''}${e.shiftKey && e.key.length === 1 && /[A-Z]/i.test(e.key) ? 'Maj+' : ''}${k}`;
  }
  const KEYMAP = [
    { id: 'marker', key: 'M', label: 'Poser un marqueur de montage', run: () => addMarker('edit') },
    { id: 'chapter', key: 'Maj+M', label: 'Poser un chapitre (avec un titre)', run: () => chapter() },
    { id: 'del-marker', key: 'Maj+X', label: 'Supprimer le marqueur le plus proche', run: () => deleteNearestMarker() },
    { id: 'silence', key: 'S', label: 'Silence sur la sélection (ne décale rien)', run: () => silenceSelection('pure') },
    { id: 'tone', key: 'Maj+S', label: 'Ambiance de la pièce sur la sélection', run: () => silenceSelection('tone') },
    { id: 'unsilence', key: 'R', label: 'Rétablir le son de la sélection', run: () => unsilenceSelection() },
    { id: 'between', key: 'B', label: 'Sélectionner entre deux marqueurs', run: () => selectBetweenMarkers() },
    { id: 'select-all', key: 'A', label: 'Tout sélectionner', run: (id) => setSelection(id, 0, duration(), true) },
    { id: 'shuttle-back', key: 'J', label: 'Lecture arrière (encore : plus vite)', run: () => shuttle(-1) },
    { id: 'shuttle-stop', key: 'K', label: 'Pause', run: () => shuttle(0) },
    { id: 'shuttle-fwd', key: 'L', label: 'Lecture avant (encore : plus vite)', run: () => shuttle(1) },
    { id: 'position', key: 'P', label: 'Annoncer la position (et la sélection)', run: (id) => { runAction('position', id); if (selectionRange()) setTimeout(speakSelection, 1200); } },
    { id: 'view', key: 'V', label: 'Forme d\'onde ou spectrogramme', run: (id) => { if (id !== 'master') { const t = trackById(id); setView(id, t.view === 'spectro' ? 'wave' : 'spectro'); } } },
    { id: 'compare', key: 'C', label: 'Écouter sans les traitements (avant) ou avec (après)', run: () => toggleCompare() },
    { id: 'exclude', key: 'I', label: 'Exclure la piste du montage', run: (id) => { if (id !== 'master') setIncluded(id, false); } },
  ];
  // Touches de déplacement et de lecture, fixes.
  const FIXED_KEYS = [
    ['Espace ou Entrée', 'Lire / pause'], ['Flèches gauche et droite', 'Déplacer la tête de lecture (réglable : 0,5, 1, 2 ou 5 s ; Alt : 0,1 s ; Ctrl ou Cmd : 10 s)'],
    ['Maj + flèches', 'Sélectionner'], ['Flèches haut et bas', 'Timeline précédente ou suivante'], ['Alt + flèches haut et bas', 'Hauteur de la timeline'],
    [isMac ? 'Début / Fin (Fn + flèche gauche / droite)' : 'Début / Fin', 'Début / fin du montage'],
    [isMac ? 'Page précédente / suivante (Fn + flèche haut / bas)' : 'Page précédente / suivante', 'Marqueur précédent / suivant'],
    ['[ / ]', 'Modification précédente / suivante'], ['Échap', 'Effacer la sélection'],
    [isMac ? 'Suppr ou Retour arrière' : 'Suppr', 'Timeline générale : couper ; piste : silence'], ['+ / − / 0', 'Zoom avant / arrière / tout afficher (Alt : toutes)'],
    ['Touche Menu ou Maj + F10', 'Menu contextuel'], ['F6 / Maj + F6', 'Panneau suivant / précédent'],
  ];
  const FIXED_COMBOS = new Set([' ', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Escape', 'Delete', 'Backspace', '+', '=', '-', '_', '0', 'ContextMenu', 'Tab']);
  const effKey = (x) => (prefs.keys && Object.prototype.hasOwnProperty.call(prefs.keys, x.id) ? prefs.keys[x.id] : x.key);
  function keymap() { return KEYMAP.map((x) => ({ id: x.id, label: x.label, key: effKey(x), defaultKey: x.key })); }
  // Change une touche : null = d'origine, '' = aucune. Renvoie la commande qui l'a perdue, s'il y en a une.
  function setKey(id, combo) {
    if (combo && FIXED_COMBOS.has(combo.replace(/^(Alt\+|Maj\+)+/, ''))) return { ok: false, message: 'Cette touche sert au déplacement dans les timelines.' };
    prefs.keys = { ...(prefs.keys || {}) };
    let lost = null;
    if (combo) for (const x of KEYMAP) if (x.id !== id && effKey(x) === combo) { prefs.keys[x.id] = ''; lost = x.label; }
    if (combo === null) delete prefs.keys[id]; else prefs.keys[id] = combo;
    savePrefs();
    return { ok: true, lost };
  }
  function resetKeys() { prefs.keys = {}; savePrefs(); }
  function runKey(id) { const x = KEYMAP.find((k) => k.id === id); if (x && project) x.run(focusLane || 'master'); else if (!project) announce("Ouvrez d'abord un projet."); }

  // ---------- Souris ----------
  function timeAt(e, id, body) {
    const v = view(id);
    const r = body.getBoundingClientRect();
    return v.start + (e.clientX - r.left) / v.pps;
  }

  function onPointerDown(e, id, body) {
    if (e.button !== 0) return;
    body.focus();
    focusLane = id;
    const t = snap(timeAt(e, id, body), id);
    if (e.shiftKey && sel && sel.lane === id) {
      sel.b = t;
      setPlayhead(t, false);
      renderAll();
      speakSelection();
      return;
    }
    const startX = e.clientX;
    anchor = t;
    sel = { lane: id, a: t, b: t };
    setPlayhead(t, false);
    body.setPointerCapture(e.pointerId);
    const move = (ev) => {
      sel.b = snap(timeAt(ev, id, body), id);
      scheduleDraw(id);
      if (id === 'master') for (const x of visibleTracks()) scheduleDraw(x.id);
      updateSelectionUi();
    };
    const up = (ev) => {
      body.removeEventListener('pointermove', move);
      body.removeEventListener('pointerup', up);
      if (Math.abs(ev.clientX - startX) < 3) { sel = null; renderAll(); announce(sayT(playhead)); } else { renderAll(); speakSelection(); }
    };
    body.addEventListener('pointermove', move);
    body.addEventListener('pointerup', up);
  }

  function onWheel(e, id) {
    e.preventDefault();
    const body = e.currentTarget;
    if (e.ctrlKey || e.metaKey) {
      zoom(e.altKey ? 'all' : id, e.deltaY < 0 ? 1.25 : 0.8, timeAt(e, id, body));
      return;
    }
    const v = view(id);
    userZoomed = true;
    v.start += (e.deltaX || e.deltaY) / v.pps;
    clampView(v);
    scheduleDraw(id);
    updatePlayheads();
  }

  // ---------- Menu contextuel ----------
  async function openContext(id, _anchorEl) {
    if (!project) return;
    focusLane = id;
    const isMaster = id === 'master';
    const t = isMaster ? null : trackById(id);
    const r = selectionRange();
    const near = nearestMarker();
    const nearCh = nearestMarker('chapter');
    const u = history.index > 0 ? history.stack[history.index].label : null;
    const rd = history.index < history.stack.length - 1 ? history.stack[history.index + 1].label : null;
    const items = [
      { id: 'play', label: playing ? 'Pause (Espace)' : (r ? 'Lire la sélection (Espace)' : 'Lire depuis la tête de lecture (Espace)') },
      { id: 'start', label: 'Revenir au début (Début)' },
      { type: 'separator' },
      { id: 'select-all', label: 'Sélectionner toute la timeline (A)' },
      { id: 'select-markers', label: 'Sélectionner entre les marqueurs (B)' },
      { id: 'clear-sel', label: 'Effacer la sélection (Échap)', enabled: !!sel },
      { type: 'separator' },
      { id: 'cut', label: 'Couper la sélection sur toutes les pistes' + (isMaster ? ' (Suppr)' : ''), enabled: !!r },
      { id: 'silence', label: 'Remplacer la sélection par un silence (S)' + (isMaster ? ' sur toutes les pistes incluses' : ''), enabled: !!r },
      { id: 'silence-tone', label: "Remplacer par l'ambiance de la pièce (Maj + S)", enabled: !!r },
      { id: 'unsilence', label: 'Rétablir le son de la sélection (R)', enabled: !!r },
      { id: 'denoise-zone', label: 'Intensité du filtre anti-bruit sur la sélection…', enabled: !!r },
      { id: 'export-selection', label: 'Exporter la sélection…', enabled: !!r },
      { type: 'separator' },
      { id: 'marker', label: 'Poser un marqueur (M)' },
      { id: 'chapter', label: 'Poser un chapitre… (Maj + M)' },
      { id: 'prev-marker', label: 'Marqueur précédent (Page précédente)' },
      { id: 'next-marker', label: 'Marqueur suivant (Page suivante)' },
      { id: 'rename-chapter', label: nearCh ? `Renommer le chapitre « ${nearCh.title} »…` : 'Renommer le chapitre…', enabled: !!nearCh },
      { id: 'delete-marker', label: near ? `Supprimer le marqueur le plus proche (${T.clock(near.t)}) (Maj + X)` : 'Supprimer le marqueur le plus proche', enabled: !!near },
      { type: 'separator' },
      { id: 'zoom-in', label: 'Zoom avant (+)' },
      { id: 'zoom-out', label: 'Zoom arrière (−)' },
      { id: 'zoom-fit', label: 'Tout afficher (0)' },
      { id: 'zoom-all-in', label: 'Zoom avant sur toutes les timelines (Alt + +)' },
      { id: 'zoom-all-out', label: 'Zoom arrière sur toutes les timelines (Alt + −)' },
    ];
    if (!isMaster) {
      items.push(
        { type: 'separator' },
        { id: 'view-wave', label: "Afficher la forme d'onde", checked: t.view !== 'spectro' },
        { id: 'view-spectro', label: 'Afficher le spectrogramme (V pour basculer)', checked: t.view === 'spectro' },
      );
      if (t.variants && t.variants.filtre && t.variants.brut) {
        items.push(
          { id: 'variant-filtre', label: 'Utiliser la version filtrée', checked: t.variant === 'filtre' },
          { id: 'variant-brut', label: 'Utiliser la version brute', checked: t.variant === 'brut' },
        );
      }
      items.push(
        { id: 'gain-up', label: `Niveau d'export +1 dB (actuel ${dbText(t.gainDb || 0)})` },
        { id: 'gain-down', label: "Niveau d'export −1 dB" },
        { id: 'gain-reset', label: "Niveau d'export d'origine (0 dB)", enabled: !!t.gainDb },
        { type: 'separator' },
        { id: 'fx', label: `Traitements de la piste… (actuellement : ${fxText(t.fx)})` },
        { id: 'sync', label: 'Synchroniser ou décaler…' },
        ...(T.isAnchored(t) ? [
          { id: 'clip-settings', label: "Réglages de l'insertion (fondus, baisse, fond vidéo)…" },
          { id: 'clip-duck', label: "Baisser ce son quand quelqu'un parle", checked: !!(t.duck && t.duck.on) },
          ...(clipKind(t) === 'superposé' ? [{ id: 'clip-move', label: 'Déplacer le début à la tête de lecture' }] : []),
          ...(clipKind(t) === 'inséré' ? [{ label: 'Déplacer ce passage', submenu: [
            { id: 'clip-to:start', label: 'Tout au début' },
            { id: 'clip-to:end', label: 'À la fin' },
            { id: 'clip-to:head', label: `À la tête de lecture (${T.say(playhead)})` },
            ...gaps().filter((g) => g.clipId && g.clipId !== t.id).flatMap((g) => [
              { id: 'clip-to:before:' + g.clipId, label: `Juste avant « ${gapName(g)} »` },
              { id: 'clip-to:after:' + g.clipId, label: `Juste après « ${gapName(g)} »` },
            ]),
          ] }] : []),
          { id: 'clip-mode', label: clipKind(t) === 'inséré' ? 'Passer en superposé (par-dessus, ne décale plus la suite)' : 'Passer en inséré (placé avant, décale la suite)' },
          { id: 'clip-remove', label: `Supprimer « ${t.name} » du montage${clipKind(t) === 'inséré' ? ' (la suite revient en place)' : ''}` },
        ] : [
          { label: 'Transformer en passage inséré (intro, générique…)', submenu: [
            { id: 'to-insert:start', label: 'Au début (la suite est décalée)' },
            { id: 'to-insert:head', label: `À la tête de lecture (${T.say(playhead)})` },
            { id: 'to-insert:end', label: 'À la fin' },
          ] },
          { id: 'track-remove', label: `Retirer « ${t.name} » du projet (le fichier reste sur le disque)` },
        ]),
        ...(t.kind === 'video' ? [
          { id: 'preview', label: "Voir cette vidéo dans l'aperçu" },
          { id: 'mix-audio', label: 'Son de la vidéo dans la timeline générale', checked: !!t.mixAudio },
          { id: 'export-track', label: `Exporter la vidéo « ${t.name} »…` },
        ] : [{ id: 'afx-track', label: `Effet audio sur ${t.name}…` }, { id: 'ad-toggle', label: "Piste d'audiodescription (exportée à part)", checked: !!t.ad }, { id: 'export-track', label: `Exporter ${t.name} seule…` }]),
        { id: 'exclude', label: `Exclure ${t.name} du montage et la masquer (I)` },
      );
    } else {
      const hidden = hiddenTracks();
      items.push(
        { type: 'separator' },
        { label: `Pistes masquées (${hidden.length})`, enabled: hidden.length > 0, submenu: hidden.map((h) => ({ id: 'show:' + h.id, label: `Réafficher ${h.name}` })) },
        { id: 'add-files', label: 'Ajouter des fichiers audio ou vidéo au projet…' },
        { id: 'package', label: 'Exporter le projet complet (pour un autre ordinateur)…' },
        { id: 'insert', label: `Insérer un fichier… (${mod} + I)` },
        { id: 'library', label: 'Bibliothèque de génériques…' },
        { id: 'sfx', label: `Bibliothèque de bruitages… (${mod} + Alt + U)` },
        { id: 'photos', label: `Insérer des photos… (${mod} + Alt + I)` },
        { id: 'templates', label: "Modèles d'épisode (habillage habituel)…" },
        { id: 'voiceover', label: 'Enregistrer une voix off…' },
        { id: 'export', label: `Exporter le son… (${mod} + E)` },
        { id: 'export-video', label: `Exporter une vidéo… (${mod} + Alt + E)` },
        { id: 'youtube', label: `Publier sur YouTube… (${mod} + Alt + Y)` },
      );
    }
    items.push({ type: 'separator' }, { label: 'Vidéo', submenu: videoMenuItems() }, { label: 'Effets (transitions, vidéo, audio)', submenu: effectsMenuItems() }, { label: 'Texte et repérage', submenu: textMenuItems() });
    items.push(
      { type: 'separator' },
      { id: 'undo', label: u ? `Annuler : ${u}` : 'Annuler', enabled: !!u },
      { id: 'redo', label: rd ? `Rétablir : ${rd}` : 'Rétablir', enabled: !!rd },
      { id: 'compare', label: 'Écouter sans les traitements (avant) (C)', checked: compareBefore },
      { id: 'position', label: 'Annoncer la position (P)' },
    );
    const choice = await postContext(items);
    focusBody(id);
    if (choice) runAction(choice, id);
  }

  // Trois familles bien séparées : transitions, effets vidéo, effets audio.
  function effectsMenuItems() {
    const nv = project ? ((V().effects || []).length + (V().anims || []).length) : 0;
    const na = project ? tracks().reduce((n, t) => n + (t.afx || []).length, 0) : 0;
    return [
      { id: 'transitions', label: `Transitions : bibliothèque de transitions… (${mod} + Alt + Maj + T)` },
      { type: 'separator' },
      { id: 'vfx-lib', label: `Effets vidéo : bibliothèque (couleurs, styles, 3D, éléments animés)… (${mod} + Alt + Maj + V)` },
      { id: 'vfx-posed', label: `Effets vidéo déjà posés (${nv})…` },
      { type: 'separator' },
      { id: 'afx-lib', label: `Effets audio : bibliothèque (voix, écho, réverbération…)… (${mod} + Alt + Maj + A)` },
      { id: 'afx-posed', label: `Effets audio déjà posés (${na})…` },
    ];
  }

  function videoMenuItems() {
    const has = camList().length > 0;
    const r = selectionRange();
    const items = [
      { id: 'vfx', label: "Effets de la vidéo (flou ou fond, retouches)…", enabled: has },
      { id: 'multicam', label: 'Montage multicaméra…', enabled: camList().length > 1 },
      { id: 'smooth-cuts', label: "Coupes adoucies (saut d'image presque invisible)", checked: (V().transition || {}).kind === 'smooth', enabled: has },
      { id: 'transitions', label: `Bibliothèque de transitions… (${mod} + Alt + Maj + T)` },
      { id: 'photos', label: `Insérer des photos… (${mod} + Alt + I)` },
    ];
    if (multicamOn()) {
      items.push({ type: 'separator' });
      for (const c of V().multicam.cams) items.push({ id: 'shot:' + c, label: `Montrer « ${camName(c)} » à partir d'ici` });
      items.push({ id: 'shot-grid', label: "Montrer tout le monde (grille) à partir d'ici" }, { id: 'shot-remove', label: 'Retirer le changement de plan le plus proche' });
    }
    items.push(
      { type: 'separator' },
      { id: 'dress', label: 'Habillage (bandeaux, logo, transitions, fondus)…' },
      { id: 'add-banner', label: r ? 'Ajouter un bandeau de nom sur la sélection…' : "Ajouter un bandeau de nom ici…" },
      { id: 'add-image', label: 'Ajouter une image à l\'écran ici…' },
      { id: 'add-pip', label: "Ajouter une image dans l'image ici…", enabled: has },
      { id: 'card', label: 'Insérer un carton de titre…' },
      { id: 'credits', label: 'Insérer un générique de fin…' },
      { id: 'speed', label: 'Ralenti ou accéléré sur la sélection…', enabled: !!r && has },
      { type: 'separator' },
      { id: 'video-preview', label: `Aperçu avec les effets (${previewDur()} s) à la tête de lecture…`, enabled: has },
      { id: 'thumb-studio', label: `Studio de miniature (YouTube, Shorts, TikTok, Instagram)… (${mod} + Alt + N)` },
      { id: 'credits-studio', label: `Studio de générique (animé, musique, bruitages)… (${mod} + Alt + G)` },
      { id: 'thumbnail', label: 'Miniature YouTube rapide à la tête de lecture…', enabled: has },
      { id: 'audiogram', label: 'Créer un audiogramme…' },
    );
    return items;
  }

  function runAction(a, id = focusLane) {
    const t = trackById(id);
    if (a.startsWith('show:')) { setIncluded(a.slice(5), true); return; }
    if (a.startsWith('shot:')) { addShot(a.slice(5)); return; }
    if (a.startsWith('clip-to:')) { moveInsertion(id, a.slice(8)); return; }
    if (a.startsWith('to-insert:')) { transformToInsertion(id, a.slice(10)); return; }
    switch (a) {
      case 'play': togglePlay(); break;
      case 'start': setPlayhead(0); announce('Début.'); break;
      case 'select-all': setSelection(id, 0, duration(), true); break;
      case 'select-markers': selectBetweenMarkers(); break;
      case 'clear-sel': sel = null; renderAll(); announce('Sélection effacée.'); break;
      case 'cut': cutSelection(); break;
      case 'silence': silenceSelection('pure'); break;
      case 'silence-tone': silenceSelection('tone'); break;
      case 'unsilence': unsilenceSelection(); break;
      case 'marker': addMarker('edit'); break;
      case 'chapter': chapter(); break;
      case 'prev-marker': gotoMarker(-1); break;
      case 'next-marker': gotoMarker(1); break;
      case 'rename-chapter': renameChapter(); break;
      case 'delete-marker': deleteNearestMarker(); break;
      case 'zoom-in': zoom(id, 2); break;
      case 'zoom-out': zoom(id, 0.5); break;
      case 'zoom-fit': zoomFit(id); break;
      case 'zoom-all-in': zoom('all', 2); break;
      case 'zoom-all-out': zoom('all', 0.5); break;
      case 'view-wave': setView(id, 'wave'); break;
      case 'view-spectro': setView(id, 'spectro'); break;
      case 'variant-filtre': setVariant(id, 'filtre'); break;
      case 'variant-brut': setVariant(id, 'brut'); break;
      case 'gain-up': if (t) setGain(id, Math.min(12, (t.gainDb || 0) + 1)); break;
      case 'gain-down': if (t) setGain(id, Math.max(-24, (t.gainDb || 0) - 1)); break;
      case 'gain-reset': setGain(id, 0); break;
      case 'exclude': setIncluded(id, false); break;
      case 'add-files': askAddKind(); break;
      case 'export': openExport(); break;
      case 'export-selection': openExport({ selection: true }); break;
      case 'export-track': { const tr = trackById(id); if (tr && tr.kind === 'video') openVideoExport({ track: id }); else openExport({ track: id }); break; }
      case 'export-video': openVideoExport(); break;
      case 'insert': openInsert(); break;
      case 'changes': openChanges(); break;
      case 'next-change': gotoChange(1); break;
      case 'prev-change': gotoChange(-1); break;
      case 'append': openAppend(); break;
      case 'fit-heights': fitHeights(); break;
      case 'toggle-compact': toggleCompact(); break;
      case 'lane-taller': laneHeight(id, 1); break;
      case 'lane-shorter': laneHeight(id, -1); break;
      case 'library': openLibrary(); break;
      case 'voiceover': openVoiceOver(); break;
      case 'compare': toggleCompare(); break;
      case 'denoise-zone': openDenoise(); break;
      case 'fx': openFx(id); break;
      case 'sync': openSync(id); break;
      case 'clip-settings': openInsert({ edit: id }); break;
      case 'clip-remove': removeInsertion(id); break;
      case 'clip-mode': toggleClipMode(id); break;
      case 'track-remove': removeTrack(id); break;
      case 'clip-move': moveClipToHead(id); break;
      case 'clip-duck': { const tr = trackById(id); if (tr) commit(tr.duck && tr.duck.on ? `« ${tr.name} » ne baisse plus quand on parle` : `« ${tr.name} » baisse quand quelqu'un parle`, (p) => { const x = p.tracks.find((y) => y.id === id); x.duck = x.duck && x.duck.on ? undefined : { on: true, db: -12 }; }); break; }
      case 'preview': setPreviewSource(id, true); break;
      case 'mix-audio': { const tr = trackById(id); if (tr) setMixAudio(id, !tr.mixAudio); break; }
      case 'undo': undo(); break;
      case 'redo': redo(); break;
      case 'position': { const c = shotAt(sOf(playhead)); announce(`Position : ${sayT(playhead)} sur ${T.say(duration())}.${c ? ` Caméra : ${camName(c)}.` : ''}`); break; }
      case 'vfx': openVfx(id); break;
      case 'multicam': openMulticam(); break;
      case 'shot-grid': addShot('grid'); break;
      case 'shot-remove': removeShot(); break;
      case 'dress': openDress(); break;
      case 'transitions': openTransitions(); break;
      case 'vfx-lib': openVfxLib(); break;
      case 'vfx-posed': openVfxLib({ posed: true }); break;
      case 'afx-lib': openAfxLib(); break;
      case 'afx-posed': openAfxLib({ posed: true }); break;
      case 'afx-track': openAfxLib({ track: id }); break;
      case 'photos': openPhotos(); break;
      case 'thumb-studio': openThumbStudio(); break;
      case 'credits-studio': openCreditsStudio(); break;
      case 'sfx': openSfx(); break;
      case 'add-banner': openOverlay('banner', null, true); break;
      case 'add-image': openOverlay('image', null, true); break;
      case 'add-pip': openOverlay('pip', null, true); break;
      case 'card': openCard('title'); break;
      case 'credits': openCard('credits'); break;
      case 'speed': openSpeed(); break;
      case 'video-preview': { const c = camList(); if (!c.length) { announce('Pas de vidéo dans le projet.'); break; } previewFive(videoSpec(multicamOn() ? V().multicam.cams[0] : (c.find((x) => x.id === previewId) || c[0]).id, { multicam: true })); break; }
      case 'thumbnail': openThumb(); break;
      case 'audiogram': openAudiogram(); break;
      case 'package': openPackage(); break;
      case 'transcribe': openTranscribe(); break;
      case 'text': openText(); break;
      case 'find': openFind(); break;
      case 'toggle-text-edit': setTextEdit(!teOn()); break;
      case 'go-text-edit': focusPanel('text'); break;
      case 'templates': openTemplates(); break;
      case 'smooth-cuts': toggleSmoothCuts(); break;
      case 'youtube': openYouTube(); break;
      case 'cut-fillers': cutFillers(); break;
      case 'clip': openClip(); break;
      case 'export-srt': if (!transcripts.size) { announce('Aucune transcription.'); break; } $('txt-names').checked = !!(prefs.txt && prefs.txt.names); exportText('srt'); break;
      case 'export-txt': if (!transcripts.size) { announce('Aucune transcription.'); break; } exportText('txt'); break;
      case 'voiceover-ad': openVoiceOver({ ad: true }); break;
      case 'ad-toggle': toggleAd(id); break;
      default: break;
    }
  }

  // ---------- Onglets ----------
  function showTab(tab) {
    const post = tab === 'post';
    active = post;
    $('production-panel').hidden = post;
    $('post-panel').hidden = !post;
    $('tab-production').setAttribute('aria-selected', String(!post));
    $('tab-post').setAttribute('aria-selected', String(post));
    $('tab-production').tabIndex = post ? -1 : 0;
    $('tab-post').tabIndex = post ? 0 : -1;
    studio.post.tab(post ? 'post' : 'production');
    if (!post) stopPlayback(true);
    if (prefs.lastTab !== tab) { prefs.lastTab = tab; savePrefs(); }
    if (post) {
      if (!project) refreshStart();
      else requestAnimationFrame(() => { if (!userZoomed) fitAll(); renderAll(); });
    }
  }

  function initTabs() {
    const tabs = [$('tab-production'), $('tab-post')];
    tabs[0].addEventListener('click', () => { showTab('production'); });
    tabs[1].addEventListener('click', () => { showTab('post'); });
    for (const tb of tabs) {
      tb.addEventListener('keydown', (e) => {
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
          e.preventDefault();
          const other = tb === tabs[0] ? tabs[1] : tabs[0];
          const target = e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs[1] : other;
          target.focus();
          showTab(target === tabs[1] ? 'post' : 'production');
        }
      });
    }
  }

  // ---------- Réglages ----------
  function initPrefs(saved) {
    prefs = { ...DEFAULT_PREFS, ...(saved || {}) };
    // Mise à jour de décembre 2026 : un extrait vertical avait pu rester comme format par défaut
    // de l'export normal ; on repart une fois sur l'horizontal.
    if (!prefs.vxFixed1) { if (prefs.videoExport && prefs.videoExport.aspect && prefs.videoExport.aspect !== '16:9') prefs.videoExport.aspect = '16:9'; prefs.vxFixed1 = true; savePrefs(); }
    const bindSelect = (id, key, after) => {
      const s = $(id);
      s.value = String(prefs[key]);
      s.addEventListener('change', () => { prefs[key] = s.value; savePrefs(); if (after) after(); announce('Réglage mémorisé.'); });
    };
    const bindCheck = (id, key, after) => {
      const c = $(id);
      c.checked = !!prefs[key];
      c.addEventListener('change', () => { prefs[key] = c.checked; savePrefs(); if (after) after(); });
    };
    bindSelect('pref-announce', 'announce');
    bindSelect('pref-step', 'step');
    bindSelect('pref-height', 'laneHeight', () => { applyDisplayPrefs(); renderAll(); });
    bindSelect('pref-view', 'view');
    bindSelect('pref-variant', 'variant');
    bindCheck('pref-sounds', 'sounds', () => { if (prefs.sounds) beep('done'); });
    bindCheck('pref-snap', 'snap');
    bindCheck('pref-follow', 'follow');
    bindCheck('pref-contrast', 'contrast', () => { applyDisplayPrefs(); renderAll(); });
    bindCheck('pref-thick', 'thickHead', applyDisplayPrefs);
    bindSelect('pref-labels', 'labels', applyLabels);
    bindCheck('pref-transport', 'transport', () => setTransport(prefs.transport));
    $('pref-textedit').checked = prefs.textEdit !== false;
    $('pref-textedit').addEventListener('change', () => setTextEdit($('pref-textedit').checked));
    const listen = $('post-listen');
    listen.value = prefs.listen;
    listen.setAttribute('aria-valuetext', prefs.listen + ' %');
    listen.addEventListener('input', () => {
      prefs.listen = +listen.value;
      listen.setAttribute('aria-valuetext', prefs.listen + ' %');
      if (player) player.gain.gain.value = prefs.listen / 100;
      savePrefs();
    });
    applyDisplayPrefs();
  }




  // ---------- Montage par le texte (option) ----------
  // Le texte de l'épisode, dans l'ordre du montage, dans un champ en lecture seule : on
  // sélectionne des mots (Maj + flèches, ou à la souris) et Suppr les coupe sur toutes les
  // pistes, comme une coupe sur la timeline générale. Tout est annulable.
  const te = { words: [], text: '', timer: null, lastCaretT: null };
  const teOn = () => prefs.textEdit !== false;
  function teTrackIds() { return project ? project.tracks.filter((t) => t.included !== false && !t.ad).map((t) => t.id) : []; }
  function buildTeText() {
    const ws = ST.words(project, trObj(), { trackIds: teTrackIds() });
    const parts = [];
    const map = [];
    let len = 0, who = null, last = -1;
    const push = (x) => { parts.push(x); len += x.length; };
    for (const w of ws) {
      if (w.who !== who || w.t - last > 2.5) {
        if (who !== null) push('\n\n');
        push(`${w.who} (${T.clock(w.t).replace(/\.\d$/, '')}) : `);
        who = w.who;
      } else push(' ');
      const start = len;
      push(w.w);
      map.push({ a: start, b: len, t: w.t, e: w.e, w: w.w, who: w.who });
      last = w.e;
    }
    return { text: parts.join(''), words: map };
  }
  function teWordAt(pos, after) {
    const W = te.words;
    if (!W.length) return -1;
    let lo = 0, hi = W.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (W[m].b < pos) lo = m + 1; else hi = m; }
    if (!after && W[lo].a > pos && lo > 0) return lo - 1;
    return lo;
  }
  // Mots touchés par la sélection du champ ; [] si rien n'est sélectionné.
  function teSelectedWords() {
    const ta = $('post-te-text');
    if (!ta || ta.selectionStart === ta.selectionEnd) return [];
    const a = ta.selectionStart, b = ta.selectionEnd;
    return te.words.filter((w) => w.b > a && w.a < b);
  }
  function teRange(list) { return list.length ? { a: Math.max(0, list[0].t - 0.02), b: Math.min(duration(), list[list.length - 1].e + 0.02) } : null; }
  function refreshTextSoon() { clearTimeout(te.timer); te.timer = setTimeout(refreshText, 120); }
  function refreshText() {
    const ta = $('post-te-text');
    if (!ta || !project) return;
    const empty = $('post-te-empty');
    if (!transcripts.size) {
      te.words = []; ta.value = ''; ta.hidden = true;
      empty.hidden = false;
      empty.textContent = "Aucune transcription : menu Texte › Transcrire. Le texte apparaîtra ici ; supprimer des mots coupera le son et l'image.";
      for (const id of ['post-te-cut', 'post-te-fillers', 'post-te-clip']) $(id).disabled = true;
      return;
    }
    ta.hidden = false; empty.hidden = true;
    for (const id of ['post-te-cut', 'post-te-fillers', 'post-te-clip']) $(id).disabled = false;
    // Garder le curseur au même moment du montage.
    const keepT = te.words.length ? (te.words[Math.max(0, teWordAt(ta.selectionStart, true))] || {}).t : null;
    const built = buildTeText();
    te.words = built.words;
    if (ta.value !== built.text) {
      const focused = ta.ownerDocument.activeElement === ta;
      ta.value = built.text;
      if (keepT !== null && keepT !== undefined) {
        const i = te.words.findIndex((w) => w.e >= keepT);
        const pos = i >= 0 ? te.words[i].a : ta.value.length;
        ta.setSelectionRange(pos, pos);
      }
      if (focused) ta.focus();
    }
  }
  function teCut() {
    const list = teSelectedWords();
    const r = teRange(list);
    if (!r) { beep('error'); announce('Sélectionnez d\'abord des mots (Maj + flèches).'); return; }
    stopPlayback(true);
    const said = list.length > 6 ? `${list.slice(0, 3).map((w) => w.w).join(' ')} … ${list.slice(-2).map((w) => w.w).join(' ')}` : list.map((w) => w.w).join(' ');
    commit(`Coupe par le texte : « ${said} » (${T.say(r.b - r.a, 2)})`, (p) => { p.cuts = T.addCut(p.cuts, r.a, r.b); }, { brief: 'Coupé.' });
    setPlayhead(r.a, false);
  }
  function cutFillers() {
    if (!project) return;
    if (!transcripts.size) { announce("Aucune transcription : menu Texte › Transcrire (cochez « Écrire aussi les hésitations »)."); return; }
    const all = ST.words(project, trObj(), { trackIds: teTrackIds() });
    const speech = all.filter((w) => !isFillerWord(w.w));
    // Une hésitation pendant laquelle quelqu'un d'autre parle n'est pas coupée (on couperait sa voix).
    const ws = all.filter((w) => isFillerWord(w.w) && !speech.some((o) => o.trackId !== w.trackId && o.t < w.e && o.e > w.t));
    if (!ws.length) { announce("Aucune hésitation trouvée. Pour qu'elles soient écrites, transcrivez avec « Écrire aussi les hésitations »."); return; }
    stopPlayback(true);
    const ranges = ws.map((w) => [T.toSource(w.t, project.cuts), T.toSource(w.e, project.cuts)]).filter(([a, b]) => b > a);
    commit(`${ws.length} hésitation(s) coupée(s) par le texte`, (p) => {
      // Les coupes sont en temps du projet : elles ne se décalent pas entre elles.
      for (const [a, b] of ranges) p.cuts = T.normalize([...(p.cuts || []), { s: a, e: b }]);
    }, { brief: `${ws.length} hésitations coupées.` });
  }
  function teKey(e) {
    const ta = e.currentTarget;
    const k = e.key;
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); teCut(); return; }
    if (k === ' ') {
      e.preventDefault();
      const r = teRange(teSelectedWords());
      if (playing) { stopPlayback(); announce('Pause.'); return; }
      if (r) { setSelection('master', r.a, r.b); } else { sel = null; const i = teWordAt(ta.selectionStart, true); if (i >= 0) setPlayhead(te.words[i].t, false); }
      startPlayback();
      return;
    }
    if (k === 'Enter') {
      e.preventDefault();
      const r = teRange(teSelectedWords());
      if (r) setSelection('master', r.a, r.b); else { const i = teWordAt(ta.selectionStart, true); if (i >= 0) setPlayhead(te.words[i].t, false); }
      focusBody('master');
      announce(r ? `Sélection de ${T.say(r.b - r.a, 2)} sur la timeline générale.` : `Timeline générale, ${sayT(playhead)}.`);
      return;
    }
    if ((k === 'F10' && e.shiftKey) || k === 'ContextMenu') { e.preventDefault(); teMenu(); }
  }
  async function teMenu() {
    const has = teSelectedWords().length > 0;
    const choice = await postContext([
      { id: 'cut', label: 'Couper les mots sélectionnés sur toutes les pistes (Suppr)', enabled: has },
      { id: 'play', label: 'Écouter (Espace)' },
      { id: 'goto', label: 'Aller à ce moment dans la timeline générale (Entrée)' },
      { id: 'clip', label: 'Créer un extrait pour les réseaux avec la sélection… (Cmd/Ctrl + Alt + X)', enabled: has },
      { type: 'separator' },
      { id: 'fillers', label: 'Couper toutes les hésitations (euh, hum…)' },
      { id: 'text', label: "Texte de l'épisode et sous-titres (corriger, exporter)…" },
      { type: 'separator' },
      { id: 'off', label: 'Désactiver le montage par le texte' },
    ]);
    const ta = $('post-te-text');
    if (choice === 'cut') teCut();
    else if (choice === 'play') teKey({ key: ' ', currentTarget: ta, preventDefault() {} });
    else if (choice === 'goto') teKey({ key: 'Enter', currentTarget: ta, preventDefault() {} });
    else if (choice === 'clip') openClip();
    else if (choice === 'fillers') cutFillers();
    else if (choice === 'text') openText();
    else if (choice === 'off') setTextEdit(false);
    if (choice && choice !== 'goto' && choice !== 'clip' && choice !== 'text' && ta.isConnected) ta.focus();
  }
  function setTextEdit(on) {
    prefs.textEdit = !!on;
    savePrefs();
    if ($('pref-textedit')) $('pref-textedit').checked = prefs.textEdit;
    if (on && Layout.isHidden('text')) Layout.setHidden('text', false); else Layout.render();
    refreshText();
    announce(on ? 'Montage par le texte activé : panneau « Montage par le texte » (Cmd/Ctrl + Alt + K pour y aller).' : 'Montage par le texte désactivé.');
  }
  // Extrait pour les réseaux : la sélection (texte ou timeline) exportée en vidéo verticale
  // sous-titrée, cadrée sur la personne ; sans vidéo, la sélection en son.
  function openClip() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    const r = teRange(teSelectedWords());
    if (r) setSelection('master', r.a, r.b);
    if (!selectionRange()) { beep('error'); announce('Sélectionnez d\'abord le passage : des mots dans le montage par le texte, ou une sélection sur une timeline.'); return; }
    if (!videoTracks().length) { announce("Pas de vidéo dans ce projet : l'extrait sera exporté en son."); openExport({ selection: true }); return; }
    openVideoExport({ selection: true, aspect: prefs.clipAspect || '9:16', subs: transcripts.size ? 'burn' : undefined, clip: true });
  }
  let teLastAnnounce = 0;
  function initTextEdit() {
    const ta = $('post-te-text');
    ta.addEventListener('keydown', teKey);
    ta.addEventListener('contextmenu', (e) => { e.preventDefault(); teMenu(); });
    // Suivre : le curseur du texte place la tête de lecture (sans annonce, le lecteur d'écran lit déjà le texte).
    ta.ownerDocument.addEventListener('selectionchange', () => {
      if (!ta.isConnected || ta.ownerDocument.activeElement !== ta || playing) return;
      const i = teWordAt(ta.selectionStart, true);
      if (i >= 0 && Math.abs(te.words[i].t - playhead) > 0.05) { setPlayhead(te.words[i].t, false); teLastAnnounce = Date.now(); }
    });
    $('post-te-cut').addEventListener('click', teCut);
    $('post-te-fillers').addEventListener('click', cutFillers);
    $('post-te-clip').addEventListener('click', openClip);
  }



  // ---------- Publication sur YouTube ----------
  const yt = { status: null, url: '', busy: false, lastVideo: '' };
  async function ytRefresh() {
    yt.status = await studio.post.ytStatus();
    const st = yt.status;
    $('yt-conn').textContent = st.connected ? `Connectée à YouTube${st.channel ? ` : chaîne « ${st.channel} »` : ''}.` : st.configured ? "Pas encore connectée : « Se connecter à YouTube »." : "Pas encore reliée à YouTube : suivez « Première fois » ci-dessous.";
    $('yt-connect').disabled = !st.configured || yt.busy;
    $('yt-disconnect').disabled = !st.connected || yt.busy;
    $('yt-setup').open = !st.configured;
    $('yt-client-id').value = st.clientId || '';
    $('yt-client-secret').value = '';
    $('yt-client-secret').placeholder = st.configured ? 'Enregistré (laisser vide pour garder)' : '';
    $('yt-go').disabled = !st.connected || yt.busy || !$('yt-file').value;
  }
  function ytDescription() {
    const meta = project.exportMeta || {};
    const ch = exportChapters(0, duration());
    let d = meta.description || '';
    // Crédit facultatif pour les bruitages BigSoundBank (CC0 : non obligatoire).
    if (project.credits && project.credits.bigsoundbank && prefs.sfxCredit && !/BigSoundBank/i.test(d)) d += `${d ? '\n\n' : ''}Sons additionnels : Joseph Sardin – BigSoundBank.com`;
    if (ch.length) {
      const list = ch.slice().sort((a, b) => a.t - b.t);
      if (list[0].t > 0.5) list.unshift({ t: 0, title: 'Début' });
      list[0].t = 0;
      d += `${d ? '\n\n' : ''}Chapitres :\n${list.map((c) => `${clockYT(c.t)} ${c.title}`).join('\n')}`;
    }
    return d;
  }
  async function openYouTube(file) {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    $('yt-file').value = file || yt.lastVideo || '';
    $('yt-title').value = (project.exportMeta && project.exportMeta.title) || defaultTitle();
    $('yt-desc').value = ytDescription();
    $('yt-privacy').value = (prefs.youtube && prefs.youtube.privacy) || 'private';
    $('yt-kids').checked = !!(prefs.youtube && prefs.youtube.kids);
    $('yt-captions').disabled = !transcripts.size;
    $('yt-captions').checked = transcripts.size > 0 && !(prefs.youtube && prefs.youtube.captions === false);
    $('yt-captions-label').textContent = transcripts.size ? "Envoyer les sous-titres (d'après la transcription)" : "Envoyer les sous-titres (transcrivez d'abord : menu Texte › Transcrire)";
    $('yt-thumb').value = yt.presetThumb || '';
    $('yt-result').textContent = '';
    $('yt-open').hidden = true;
    $('yt-progress').hidden = true;
    await ytRefresh();
    $('yt-dialog').showModal();
    (yt.status.connected ? (file ? $('yt-title') : $('yt-file-pick')) : yt.status.configured ? $('yt-connect') : $('yt-setup').querySelector('summary')).focus();
    announce(yt.status.connected ? 'Publier sur YouTube.' : 'Publier sur YouTube : il faut d\'abord relier l\'app à la chaîne.');
  }
  async function ytGo() {
    const file = $('yt-file').value;
    if (!file) { announce('Choisissez d\'abord la vidéo.'); return; }
    const title = $('yt-title').value.trim();
    if (!title) { announce('Le titre est vide.'); $('yt-title').focus(); return; }
    prefs.youtube = { privacy: $('yt-privacy').value, kids: $('yt-kids').checked, captions: $('yt-captions').checked };
    savePrefs();
    const captions = $('yt-captions').checked && transcripts.size ? ST.srt(subtitleCues({ names: !!(prefs.videoExport && prefs.videoExport.subNames) })) : null;
    yt.busy = true;
    $('yt-go').disabled = true; $('yt-cancel').hidden = false;
    const prog = $('yt-progress'); prog.hidden = false; prog.value = 0;
    $('yt-result').textContent = 'Envoi en cours…';
    announce('Envoi vers YouTube en cours ; la fin sera annoncée.');
    const r = await studio.post.ytUpload({ file, title, description: $('yt-desc').value, privacy: $('yt-privacy').value, madeForKids: $('yt-kids').checked, captions, thumbnail: $('yt-thumb').value || null, language: 'fr' });
    yt.busy = false;
    $('yt-cancel').hidden = true;
    prog.hidden = true;
    await ytRefresh();
    if (!r.ok) { $('yt-result').textContent = 'Échec : ' + r.message; announce('Publication impossible : ' + r.message, null, true); return; }
    yt.url = r.url;
    $('yt-open').hidden = false;
    const vis = { private: 'privée', unlisted: 'non répertoriée', public: 'publique' }[$('yt-privacy').value];
    $('yt-result').textContent = `Publiée (${vis}) : ${r.url}${r.warnings.length ? '. ' + r.warnings.join(' ') : ''}. YouTube la traite encore quelques minutes avant qu'elle soit visible en haute qualité.`;
    beep('done');
    announce($('yt-result').textContent);
    $('yt-open').focus();
  }
  // Assistant de première connexion : une étape à la fois, étape retenue d'une fois sur l'autre.
  function ytShowStep(n, focus) {
    const steps = QA('#yt-setup .yt-step');
    const k = Math.max(1, Math.min(steps.length, n || 1));
    for (const sec of steps) sec.hidden = +sec.dataset.step !== k;
    $('yt-step-pos').textContent = `Étape ${k} sur ${steps.length}.`;
    $('yt-step-prev').disabled = k === 1;
    $('yt-step-next').disabled = k === steps.length;
    if (prefs.ytStep !== k) { prefs.ytStep = k; savePrefs(); }
    if (focus) { const h = Q(`#yt-setup .yt-step[data-step="${k}"] h3`); if (h) { h.tabIndex = -1; h.focus(); } announce(h ? h.textContent : `Étape ${k}.`); }
  }
  function initYouTube() {
    for (const b of document.querySelectorAll('[data-yt-link]')) b.addEventListener('click', () => { studio.post.openUrl(b.dataset.ytLink); announce('Page ouverte dans le navigateur. Revenez ici pour l\'étape suivante.'); });
    ytShowStep(prefs.ytStep || 1, false);
    $('yt-step-prev').addEventListener('click', () => ytShowStep((prefs.ytStep || 1) - 1, true));
    $('yt-step-next').addEventListener('click', () => ytShowStep((prefs.ytStep || 1) + 1, true));
    $('yt-guide').addEventListener('click', () => { $('yt-dialog').close(); Help.openManual('post-youtube'); });
    $('yt-setup').addEventListener('toggle', () => { if ($('yt-setup').open) ytShowStep(prefs.ytStep || 1, false); });
    $('yt-connect-cancel').addEventListener('click', () => { studio.post.ytConnectCancel(); });
    $('yt-save-setup').addEventListener('click', async () => {
      const r = await studio.post.ytSetup($('yt-client-id').value, $('yt-client-secret').value);
      if (!r.ok) { announce(r.message, null, true); return; }
      $('yt-client-id').value = String($('yt-client-id').value).replace(/\s+/g, '');
      $('yt-client-secret').value = '';
      await ytRefresh();
      announce('Enregistré. Maintenant : « Se connecter à YouTube », en haut de la fenêtre.');
      $('yt-connect').focus();
    });
    $('yt-connect').addEventListener('click', async () => {
      yt.busy = true; await ytRefresh();
      $('yt-connect-cancel').hidden = false;
      announce("Le navigateur s'ouvre. Choisissez le compte de la chaîne ; sur « Google n'a pas validé cette application », cliquez « Continuer » ; cochez toutes les autorisations ; puis revenez ici. L'app attend jusqu'à 15 minutes.");
      const r = await studio.post.ytConnect();
      yt.busy = false; $('yt-connect-cancel').hidden = true; await ytRefresh();
      if (!r.ok) { announce('Connexion impossible : ' + r.message, null, true); return; }
      beep('done');
      announce(`Connectée à YouTube${r.channel ? ` : chaîne « ${r.channel} »` : ''}.`);
      $('yt-file-pick').focus();
    });
    $('yt-disconnect').addEventListener('click', async () => { await studio.post.ytDisconnect(); await ytRefresh(); announce('Déconnectée de YouTube.'); });
    $('yt-file-pick').addEventListener('click', async () => { const f = await studio.post.ytPickVideo(); if (f) { $('yt-file').value = f; yt.lastVideo = f; await ytRefresh(); announce('Vidéo choisie : ' + f.split(/[\\/]/).pop()); } });
    $('yt-thumb-pick').addEventListener('click', async () => { const f = await studio.post.ytPickImage(); if (f) { $('yt-thumb').value = f; announce('Miniature choisie : ' + f.split(/[\\/]/).pop()); } });
    $('yt-thumb-clear').addEventListener('click', () => { $('yt-thumb').value = ''; announce('Pas de miniature : YouTube en choisira une.'); });
    $('yt-go').addEventListener('click', ytGo);
    $('yt-cancel').addEventListener('click', () => { studio.post.ytCancel(); announce('Arrêt de l\'envoi demandé.'); });
    $('yt-open').addEventListener('click', () => { if (yt.url) studio.post.openUrl(yt.url); });
    studio.post.onProgress((id, ratio) => {
      if (id !== 'youtube') return;
      const p = $('yt-progress'); p.value = ratio; p.setAttribute('aria-valuetext', `${Math.round(ratio * 100)} %`);
      const pc = Math.floor(ratio * 4);
      if (pc !== yt.lastQuarter && pc > 0 && pc < 4) { yt.lastQuarter = pc; announce(`Envoi : ${pc * 25} %.`); }
    });
  }

  // ---------- Coupes adoucies ----------
  function toggleSmoothCuts() {
    if (!project) return;
    if (!videoTracks().length) { announce('Pas de vidéo dans ce projet : les coupes adoucies ne concernent que l\'image.'); return; }
    const on = (V().transition || {}).kind !== 'smooth';
    commit(on ? "Coupes adoucies : le saut d'image aux coupes sera presque invisible (export vidéo)" : 'Coupes adoucies désactivées : coupes franches', (p) => {
      p.vfx = p.vfx || {};
      p.vfx.transition = on ? { kind: 'smooth', at: 'cuts', dur: 0.25 } : { kind: 'none', at: 'cuts', dur: 0.5 };
    }, { brief: on ? 'Coupes adoucies.' : 'Coupes franches.' });
  }

  // ---------- Modèles d'épisode ----------
  let tplState = { list: [], auto: '' };
  const tplCur = () => tplState.list.find((t) => t.id === $('tpl-list').value);
  function tplDescribe(t) {
    const parts = [];
    const n = (w) => (t.clips || []).filter((c) => c.pos === w).map((c) => c.name);
    if (n('start').length) parts.push(`début : ${n('start').join(', ')}`);
    if (n('end').length) parts.push(`fin : ${n('end').join(', ')}`);
    if (t.dress && t.dress.logo && t.dress.logo.on) parts.push('logo');
    if (t.dress && t.dress.transition && t.dress.transition.kind !== 'none') parts.push('transitions');
    if (t.dress && t.dress.fade && (t.dress.fade.start || t.dress.fade.end)) parts.push('fondus');
    if (t.exportPrefs) parts.push("réglages d'export");
    return parts.join(' ; ') || 'vide';
  }
  // Ce que le projet ouvert donnerait comme modèle.
  function tplFromProject() {
    const end = sourceDuration();
    const clips = [];
    for (const t of project.tracks) {
      if (!T.isAnchored(t) || t.voiceover || t.ad) continue;
      const g = gaps().find((x) => x.clipId === t.id);
      const s0 = g ? g.s : t.anchor, len = g ? g.e - g.s : fileDur(t);
      const pos = s0 <= 0.5 ? 'start' : s0 + len >= end - 0.5 ? 'end' : null;
      if (!pos) continue;
      clips.push({
        name: t.name, file: t.video || t.file, pos, mode: g ? 'insert' : 'overlay', sort: s0,
        fadeIn: t.fadeIn || 0, fadeOut: t.fadeOut || 0, xfade: g ? Math.max(g.fadeOut || 0, g.fadeIn || 0) : 0,
        duck: !!(t.duck && t.duck.on), duckDb: t.duck ? t.duck.db : -12, gainDb: t.gainDb || 0, fx: t.fx || null,
        fill: (t.videoFill && t.videoFill.kind === 'color') ? 'color' : 'black', color: t.videoFill && t.videoFill.color,
      });
    }
    clips.sort((a, b) => a.sort - b.sort);
    const v = V();
    return { clips, dress: { logo: v.logo, transition: v.transition, fade: v.fade }, exportPrefs: { export: prefs.export || null, videoExport: prefs.videoExport || null } };
  }
  async function renderTpl(keep) {
    tplState = await studio.post.tplList();
    const list = $('tpl-list');
    list.textContent = '';
    for (const t of tplState.list) list.appendChild(el('option', { value: t.id, text: `${t.name}${t.id === tplState.auto ? ' (automatique)' : ''} — ${tplDescribe(t)}` }));
    if (tplState.list.length) list.value = keep && tplState.list.some((t) => t.id === keep) ? keep : tplState.list[0].id;
    list.hidden = !tplState.list.length;
    $('tpl-empty').hidden = !!tplState.list.length;
    for (const b of ['tpl-apply', 'tpl-delete']) $(b).disabled = !tplState.list.length || !project;
    $('tpl-auto').disabled = !tplState.list.length;
    $('tpl-auto').checked = !!tplState.auto && tplState.auto === list.value;
    $('tpl-save').disabled = !project;
    $('tpl-summary').textContent = project ? `Ce projet donnerait : ${tplDescribe(tplFromProject())}.` : "Ouvrez un projet pour l'enregistrer comme modèle.";
  }
  async function openTemplates() {
    await renderTpl();
    $('tpl-name').value = '';
    $('tpl-dialog').showModal();
    (tplState.list.length ? $('tpl-list') : $('tpl-name')).focus();
    announce(`Modèles d'épisode : ${tplState.list.length}.`);
  }
  async function saveTemplate() {
    if (!project) return;
    const name = $('tpl-name').value.trim() || `Modèle ${tplState.list.length + 1}`;
    const base = tplFromProject();
    const tpl = { name, clips: $('tpl-with-clips').checked ? base.clips : [], dress: $('tpl-with-dress').checked ? base.dress : undefined, exportPrefs: $('tpl-with-export').checked ? base.exportPrefs : undefined };
    const r = await studio.post.tplSave(tpl);
    if (!r.ok) { announce('Enregistrement impossible : ' + r.message, null, true); return; }
    await renderTpl(r.item.id);
    beep('done');
    announce(`Modèle « ${name} » enregistré : ${tplDescribe(r.item)}.`);
  }
  async function applyTemplate(t, auto) {
    if (!project || !t) return;
    stopPlayback(true);
    const done = [];
    beginBatch();
    try {
      const starts = (t.clips || []).filter((c) => c.pos === 'start').reverse();
      const ends = (t.clips || []).filter((c) => c.pos === 'end');
      for (const c of [...starts, ...ends]) {
        const prep = await studio.post.insertPrepare(c.file);
        if (!prep || !prep.ok) { announce(`« ${c.name} » introuvable : ignoré.`); continue; }
        prep.track.name = c.name;
        doInsert(prep, { pos: c.pos, mode: c.mode, fadeIn: c.fadeIn, fadeOut: c.fadeOut, xfade: c.xfade, duck: c.duck, duckDb: c.duckDb, fill: c.fill, color: c.color, zoom: 'none' });
        const id = project.tracks[project.tracks.length - 1].id;
        commit('', (p) => { const x = p.tracks.find((y) => y.id === id); if (x) { x.gainDb = c.gainDb || 0; if (c.fx) x.fx = JSON.parse(JSON.stringify(c.fx)); } });
        done.push(c.name);
      }
      if (t.dress) {
        const d = JSON.parse(JSON.stringify(t.dress));
        if (d.logo && d.logo.image) d.logo.image = await studio.post.tplImage(d.logo.image);
        if (d.logo && d.logo.on && !d.logo.image) d.logo.on = false;
        commit('', (p) => { p.vfx = p.vfx || {}; for (const k of ['logo', 'transition', 'fade']) if (d[k]) p.vfx[k] = d[k]; });
        if (d.logo && d.logo.on) done.push('logo');
        if (d.transition && d.transition.kind !== 'none') done.push('transitions');
      }
    } finally {
      endBatch(`Modèle d'épisode « ${t.name} »${done.length ? ' : ' + done.join(', ') : ''}`, 'Modèle appliqué.');
    }
    if (t.exportPrefs) {
      if (t.exportPrefs.export) prefs.export = JSON.parse(JSON.stringify(t.exportPrefs.export));
      if (t.exportPrefs.videoExport) prefs.videoExport = JSON.parse(JSON.stringify(t.exportPrefs.videoExport));
      savePrefs();
    }
    ensureAnalyses();
    rebuildLanes();
    if (auto) announce(`Modèle d'épisode « ${t.name} » appliqué automatiquement (Annuler pour le retirer).`);
  }
  function initTemplates() {
    $('tpl-list').addEventListener('change', () => { $('tpl-auto').checked = tplState.auto === $('tpl-list').value; });
    $('tpl-apply').addEventListener('click', async () => { const t = tplCur(); if (!t) return; $('tpl-dialog').close(); await applyTemplate(t); });
    $('tpl-delete').addEventListener('click', async () => {
      const t = tplCur(); if (!t) return;
      tplState = await studio.post.tplRemove(t.id);
      await renderTpl();
      announce(`Modèle « ${t.name} » supprimé.`);
    });
    $('tpl-auto').addEventListener('change', async () => {
      const t = tplCur(); if (!t) return;
      await studio.post.tplAuto($('tpl-auto').checked ? t.id : '');
      await renderTpl(t.id);
      announce($('tpl-auto').checked ? `« ${t.name} » sera appliqué à chaque nouvelle séance.` : 'Plus de modèle automatique.');
    });
    $('tpl-save').addEventListener('click', saveTemplate);
  }

  // ---------- Liste des modifications (coupes, insertions, superpositions, silences) ----------
  function changeItems() { return Changes.list(project, (t) => fileDur(t)); }
  function gotoChange(dir) {
    if (!project) return;
    const items = changeItems();
    const t = Changes.next(items, playhead, dir);
    if (t === undefined) { beep('error'); announce(dir > 0 ? 'Aucune modification après.' : 'Aucune modification avant.'); return; }
    setPlayhead(t, false);
    const here = items.filter((x) => Math.abs(x.t0 - t) < 0.002 || Math.abs(x.t1 - t) < 0.002);
    const say = here.map((x) => (Math.abs(x.t1 - t) < 0.002 && x.t1 > x.t0 + 0.002 ? `fin : ${x.label}` : x.label)).join(' ; ');
    announce(`${say}, ${sayT(t)}.`, `${here[0] ? here[0].label : ''}, ${T.clock(t)}.`);
  }
  function fillChanges(keepIndex) {
    const list = $('post-changes-list');
    const items = changeItems();
    list.textContent = '';
    for (const x of items) list.appendChild(el('option', { value: x.id, text: `${T.clock(x.t0)}${x.t1 > x.t0 + 0.002 ? ' à ' + T.clock(x.t1) : ''} — ${x.label}` }));
    $('post-changes-empty').hidden = items.length > 0;
    list.hidden = !items.length;
    $('post-changes-goto').disabled = $('post-changes-revert').disabled = !items.length;
    if (items.length) list.selectedIndex = Math.max(0, Math.min(items.length - 1, keepIndex !== undefined ? keepIndex : items.findIndex((x) => x.t0 >= playhead - 0.01)));
    return items;
  }
  function openChanges() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    const items = fillChanges();
    studio.focusMain();
    $('post-changes-dialog').showModal();
    (items.length ? $('post-changes-list') : $('post-changes-empty')).focus();
    if (!items.length) announce("Aucune modification pour l'instant.");
  }
  function changesGoto() {
    const list = $('post-changes-list');
    const x = changeItems().find((y) => y.id === list.value);
    if (!x) return;
    $('post-changes-dialog').close();
    setPlayhead(x.t0, false);
    focusBody(focusLane);
    announce(`${x.label}, ${sayT(x.t0)}.`);
  }
  function changesRevert() {
    const list = $('post-changes-list');
    const idx = list.selectedIndex;
    const x = changeItems().find((y) => y.id === list.value);
    if (!x) return;
    let said = null;
    stopPlayback(true);
    commit(`Retrait : ${x.label}`, (p) => { said = Changes.revert(p, x.id); }, { brief: 'Retiré.' });
    ensureAnalyses();
    rebuildLanes();
    fillChanges(idx);
    if (said) announce(`${said}. Annuler le remet.`, 'Retiré.');
    list.focus();
  }
  function initChanges() {
    $('post-changes-goto').addEventListener('click', changesGoto);
    $('post-changes-revert').addEventListener('click', changesRevert);
    $('post-changes-list').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); changesGoto(); } else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); changesRevert(); }
    });
    $('post-changes-list').addEventListener('dblclick', changesGoto);
  }

  // ---------- Ajouter une séance ou des fichiers à la suite ----------
  const ap = { entries: null, busy: false };
  function openAppend() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    ap.entries = null;
    $('post-append-review').hidden = true;
    $('post-append-where').hidden = true;
    $('post-append-go').disabled = true;
    $('post-append-summary').textContent = '';
    $('post-append-progress').hidden = true;
    $('ap-pos-head-label').textContent = `À la tête de lecture (${T.say(playhead)})`;
    studio.focusMain();
    $('post-append-dialog').showModal();
    $('post-append-session').focus();
  }
  async function appendPick(kind, files) {
    const r = await studio.post.appendPick(kind, files);
    if (!r.ok) { if (!r.canceled) announce('Ajout impossible : ' + r.message, null, true); return; }
    ap.entries = r.entries;
    const box = $('post-append-list');
    box.textContent = '';
    const rec = project.tracks.filter((t) => !T.isAnchored(t));
    r.entries.forEach((e, i) => {
      const sid = `ap-target-${i}`;
      const s2 = el('select', { id: sid });
      for (const t of rec.filter((x) => (e.kind === 'video') === (x.kind === 'video'))) s2.appendChild(el('option', { value: t.id, text: `Timeline « ${t.name} »` }));
      s2.appendChild(el('option', { value: 'new', text: 'Nouvelle timeline' }));
      s2.appendChild(el('option', { value: 'skip', text: 'Ignorer ce fichier' }));
      s2.value = e.target;
      s2.addEventListener('change', () => { e.target = s2.value; updateAppendSummary(); });
      const files = Object.entries(e.files).map(([k, f]) => `${k === 'main' ? '' : k === 'brut' ? 'brute : ' : 'filtrée : '}${f.split(/[\\/]/).pop()}`).join(', ');
      box.appendChild(el('div', { class: 'append-row' },
        el('p', { text: `${e.kind === 'video' ? 'Vidéo' : 'Son'} « ${e.name} » (${T.say(e.duration || 0)}) — ${files}${e.error ? ' — illisible : ' + e.error : ''}` }),
        el('label', { for: sid, class: 'visually-hidden', text: `Timeline pour ${e.name}` }), s2));
    });
    $('post-append-review').hidden = false;
    $('post-append-where').hidden = false;
    updateAppendSummary();
    const first = box.querySelector('select');
    if (first) first.focus();
    const matched = r.entries.filter((e) => e.target !== 'new').length;
    announce(`${r.entries.length} élément(s) trouvé(s) : ${matched} rattaché(s) à une timeline d'après le prénom, ${r.entries.length - matched} sans timeline (nouvelle timeline proposée). Vérifiez la liste puis validez.`);
  }
  function appendPos() {
    const v = (document.querySelector('input[name="ap-pos"]:checked') || {}).value || 'end';
    return { v, X: v === 'start' ? 0 : v === 'head' ? T.toSource(playhead, project.cuts) : sourceDuration() };
  }
  function updateAppendSummary() {
    if (!ap.entries) return;
    const used = ap.entries.filter((e) => e.target !== 'skip');
    const L = Math.max(0, ...used.map((e) => e.duration || 0));
    const { v } = appendPos();
    $('post-append-go').disabled = !used.length || ap.busy;
    $('post-append-summary').textContent = used.length
      ? `${T.say(L)} ajoutées ${{ end: 'à la fin', head: `à ${T.say(playhead)}`, start: 'au début' }[v]} : ${used.filter((e) => e.target !== 'new').map((e) => trackById(e.target) ? trackById(e.target).name : e.name).join(', ') || 'aucune timeline existante'}${used.some((e) => e.target === 'new') ? ` ; nouvelle(s) timeline(s) : ${used.filter((e) => e.target === 'new').map((e) => e.name).join(', ')}` : ''}. Les autres timelines reçoivent ${T.say(L)} de silence${v === 'end' ? ' (rien à décaler à la fin)' : ''}.`
      : 'Aucun fichier retenu.';
  }
  async function appendGo() {
    if (!ap.entries || ap.busy) return;
    const { X } = appendPos();
    ap.busy = true;
    $('post-append-go').disabled = true;
    const prog = $('post-append-progress');
    prog.hidden = false; prog.value = 0;
    announce('Préparation de la suite… Cela peut prendre un moment pour les vidéos ; la fin sera annoncée.');
    await saveNow();
    const res = await studio.post.appendApply(project, ap.entries, X);
    ap.busy = false;
    prog.hidden = true;
    if (!res.ok) { announce('Ajout impossible : ' + res.message, null, true); updateAppendSummary(); return; }
    stopPlayback(true);
    const shift = X < sourceDuration() - 1e-6;
    commit(`Suite ajoutée (${T.say(res.L)})`, (p) => {
      if (shift) T.shiftProject(p, X, res.L);
      for (const u of res.updates) {
        const t = p.tracks.find((y) => y.id === u.id);
        if (!t) continue;
        if (u.variants) t.variants = u.variants;
        if (u.file) t.file = u.file;
        if (u.video) t.video = u.video;
      }
      p.tracks.push(...res.newTracks);
    });
    $('post-append-dialog').close();
    for (const u of res.updates) { analyses.delete(u.file); videoMedia.delete(u.id); }
    ensureAnalyses();
    rebuildLanes();
    beep('done');
    announce(`Suite ajoutée : ${T.say(res.L)}${shift ? ', la suite du montage est décalée' : ' à la fin'}. ${res.updates.length} timeline(s) prolongée(s)${res.newTracks.length ? `, ${res.newTracks.length} nouvelle(s)` : ''}. Annuler revient à l'état d'avant.`, 'Suite ajoutée.');
  }
  function initAppend() {
    $('post-append-session').addEventListener('click', () => appendPick('session'));
    $('post-append-files').addEventListener('click', () => appendPick('files'));
    $('post-append-go').addEventListener('click', appendGo);
    for (const rb of document.querySelectorAll('input[name="ap-pos"]')) rb.addEventListener('change', updateAppendSummary);
    studio.post.onProgress((id, ratio, name) => {
      if (id !== 'append') return;
      const prog = $('post-append-progress');
      prog.value = ratio;
      prog.setAttribute('aria-valuetext', `${Math.round(ratio * 100)} %${name ? ', ' + name : ''}`);
    });
  }

  // Menus contextuels : noms des touches du système (Cmd et Option sur Mac).
  const adaptItems = (items) => items.map((it) => ({ ...it, ...(it.label ? { label: Keys.adapt(it.label) } : {}), ...(it.submenu ? { submenu: adaptItems(it.submenu) } : {}) }));
  function postContext(items) { return studio.post.context(adaptItems(items)); }

  // ---------- Boutons à icônes, info-bulles ----------
  // Chaque bouton a un nom complet (avec son raccourci) lu par VoiceOver / NVDA, et une
  // info-bulle visible au survol de la souris comme au passage du clavier.
  function decorate(root) {
    for (const b of root.querySelectorAll('[aria-label]')) { const a = b.getAttribute('aria-label'); const x = Keys.adapt(a); if (x !== a) b.setAttribute('aria-label', x); }
    for (const b of root.querySelectorAll('[data-tip]')) b.dataset.tip = Keys.adapt(b.dataset.tip);
    for (const elx of root.querySelectorAll('[data-icon]')) {
      if (elx.querySelector(':scope > svg.ico')) continue;
      elx.insertAdjacentHTML('afterbegin', icon(elx.dataset.icon));
    }
  }
  function setIb(btn, label, ico) {
    if (!btn) return;
    label = Keys.adapt(label);
    btn.setAttribute('aria-label', label);
    btn.dataset.tip = label;
    const l = btn.querySelector('.lbl');
    if (l) l.textContent = label.replace(/\s*\((?!\d+\))[^)]*\)\s*$/, '');
    if (ico && ico !== btn.dataset.icon) {
      btn.dataset.icon = ico;
      const old = btn.querySelector(':scope > svg.ico');
      if (old) old.remove();
      btn.insertAdjacentHTML('afterbegin', icon(ico));
    }
    if (tipFor === btn) showTip(btn);
  }
  let tipFor = null;
  function tipEl(d) {
    let t = d.getElementById('ui-tip');
    if (!t) {
      t = d.createElement('div');
      t.id = 'ui-tip';
      t.className = 'ui-tip';
      t.setAttribute('aria-hidden', 'true'); // le nom est déjà lu par le lecteur d'écran
      t.hidden = true;
      d.body.appendChild(t);
    }
    return t;
  }
  function showTip(target) {
    const d = target.ownerDocument;
    const t = tipEl(d);
    tipFor = target;
    t.textContent = target.dataset.tip;
    t.hidden = false;
    const r = target.getBoundingClientRect();
    const w = t.offsetWidth, h = t.offsetHeight, vw = d.documentElement.clientWidth, vh = d.documentElement.clientHeight;
    let y = r.bottom + 6;
    if (y + h > vh - 4) y = r.top - h - 6;
    t.style.left = Math.max(4, Math.min(vw - w - 4, r.left + r.width / 2 - w / 2)) + 'px';
    t.style.top = Math.max(4, y) + 'px';
  }
  function hideTip(d) { const t = (d || document).getElementById('ui-tip'); if (t) t.hidden = true; tipFor = null; }
  function initTips(d) {
    if (d.__tips) return;
    d.__tips = true;
    let timer = null;
    const find = (e) => e.target && e.target.closest && e.target.closest('[data-tip]');
    d.addEventListener('mouseover', (e) => { const b = find(e); clearTimeout(timer); if (!b) return; timer = setTimeout(() => showTip(b), 350); });
    d.addEventListener('mouseout', (e) => { const b = find(e); if (b && !b.contains(e.relatedTarget)) { clearTimeout(timer); if (tipFor === b) hideTip(d); } });
    d.addEventListener('focusin', (e) => { const b = find(e); if (b && b.matches(':focus-visible')) showTip(b); else hideTip(d); });
    d.addEventListener('focusout', () => hideTip(d));
    d.addEventListener('keydown', (e) => { if (e.key === 'Escape' && tipFor) hideTip(d); }, true);
    d.addEventListener('pointerdown', () => hideTip(d), true);
  }
  function applyLabels() {
    for (const d of docs()) d.body.classList.toggle('labels-text', prefs.labels === 'text');
    if (typeof Layout !== 'undefined') requestAnimationFrame(() => { if (project && active) renderAll(); });
  }
  function toggleLabels() {
    prefs.labels = prefs.labels === 'text' ? 'icons' : 'text';
    $('pref-labels').value = prefs.labels;
    savePrefs(); applyLabels();
    announce(prefs.labels === 'text' ? 'Boutons : icônes et texte.' : 'Boutons : icônes seules, le nom apparaît en info-bulle.');
  }

  // ---------- Panneaux ----------
  const PANELS = ['transport', 'timelines', 'preview', 'text', 'exports'];
  let previewAvailable = false;
  function setPreviewAvailable(v) {
    if (previewAvailable === v) return;
    previewAvailable = v;
    Layout.render();
  }
  function setTransport(show, say) {
    prefs.transport = !!show;
    $('pref-transport').checked = prefs.transport;
    savePrefs();
    if (Layout.isDetached('transport') && !show) Layout.attach('transport');
    Layout.render();
    if (say !== false) announce(show ? 'Barre de lecture affichée.' : 'Barre de lecture masquée. Affichage, « afficher ou masquer la barre de lecture » pour la retrouver ; les raccourcis restent actifs.');
  }
  function panelShown(id) { const p = Q(`.panel[data-panel="${id}"]`); return p && p.isConnected && !p.closest('[hidden]'); }
  function focusPanel(id) {
    if (id === 'transport' && !prefs.transport) setTransport(true, false);
    if (id === 'preview' && !previewAvailable) { announce("Pas d'aperçu vidéo : aucune piste vidéo dans ce projet."); return; }
    if (id === 'text' && !teOn()) { setTextEdit(true); }
    if (Layout.isHidden(id)) Layout.setHidden(id, false);
    const p = Q(`.panel[data-panel="${id}"]`);
    if (!p) return;
    const w = p.ownerDocument.defaultView;
    if (w !== window) w.focus(); else studio.focusMain();
    const target = id === 'timelines' ? (Q(`.lane-body[data-lane="${CSS.escape(focusLane)}"]`) || Q('.lane-body'))
      : id === 'transport' ? $('post-play') : id === 'preview' ? $('post-preview-source') : id === 'text' ? ($('post-te-text').hidden ? $('post-text-title') : $('post-te-text')) : (p.querySelector('#post-exports button, #post-exports a') || $('post-exports-title'));
    if (target) { if (!target.hasAttribute('tabindex') && !/^(BUTTON|SELECT|INPUT|A)$/.test(target.tagName)) target.tabIndex = -1; target.focus(); }
    announce(`Panneau ${Layout.NAMES[id]}${Layout.isDetached(id) ? ' (fenêtre séparée)' : ''}.`);
  }
  function cyclePanel(dir) {
    const list = PANELS.filter(panelShown);
    if (!list.length) return;
    const cur = activeEl();
    const curP = cur && cur.closest && cur.closest('.panel');
    const i = curP ? list.indexOf(curP.dataset.panel) : -1;
    focusPanel(list[(i + dir + list.length) % list.length]);
  }
  async function panelMenu(id) {
    const choice = await postContext(Layout.menuItems(id));
    if (choice === 'hide' && id === 'transport') setTransport(false);
    else Layout.runMenu(id, choice);
  }
  function openSettings() {
    const dlg = $('post-settings-dialog');
    if (!dlg.open) { studio.focusMain(); dlg.showModal(); }
    $('pref-announce').focus();
  }
  async function initPanels() {
    // Les fenêtres de dialogue s'ouvrent dans la fenêtre principale : on y ramène le focus.
    const showModal = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function () { if (Layout.windows().length) studio.focusMain(); return showModal.call(this); };
    const panels = {};
    for (const id of PANELS) panels[id] = document.querySelector(`#post-panel-store .panel[data-panel="${id}"]`);
    decorate(document);
    initTips(document);
    for (const b of document.querySelectorAll('[data-panel-menu]')) b.addEventListener('click', () => panelMenu(b.dataset.panelMenu));
    for (const p of Object.values(panels)) {
      p.addEventListener('contextmenu', (e) => { if (e.target.closest('.panel-head') && !e.target.closest('button, select, input')) { e.preventDefault(); panelMenu(p.dataset.panel); } });
    }
    $('post-fit-heights').addEventListener('click', fitHeights);
    $('post-fit-heights2').addEventListener('click', fitHeights);
    $('post-layout-reset').addEventListener('click', () => Layout.reset());
    await Layout.init({
      root: $('post-dock'),
      store: $('post-panel-store'),
      panels,
      announce: (m) => announce(m),
      load: () => prefs.layouts,
      save: (all) => { prefs.layouts = all; savePrefs(); },
      canShow: (id) => (id === 'transport' ? prefs.transport : id === 'preview' ? previewAvailable : id === 'text' ? teOn() : true),
      onResize: () => { for (const d of docs()) { initTips(d); d.body.classList.toggle('labels-text', prefs.labels === 'text'); d.body.classList.toggle('lanes-compact', !!prefs.compact); } if (project && active) { if (!userZoomed) fitAll(); renderAll(); } },
      onChildKey: (e) => {
        // Raccourcis de la fenêtre principale qui ne sont pas dans les menus de la fenêtre séparée.
        if (e.key === 'F6') { e.preventDefault(); cyclePanel(e.shiftKey ? -1 : 1); }
      },
    });
    applyLabels();
  }

  // ---------- Diagnostic ----------
  async function diagnostic() {
    const lines = [];
    if (project) {
      lines.push(`Projet « ${project.name} » (${project.source}), ${projectFile}`);
      lines.push(`Durée du montage : ${T.say(duration())} ; coupes : ${project.cuts.length} ; marqueurs : ${project.markers.length}`);
      lines.push(`Historique : ${history.stack.length} état(s), position ${history.index}`);
      lines.push(`Transcriptions : ${transcripts.size} piste(s)${transcripts.size ? ' — ' + [...transcripts].map(([id, d]) => `${(trackById(id) || {}).name || id} (${d.model}, ${d.segments.length} passages, ${d.seconds} s)`).join(', ') : ''} ; pistes d'audiodescription : ${adTracks().length}`);
      if (project.vfx) { try { lines.push(effectsSummary(null, multicamOn()) + ' Détail : ' + JSON.stringify(project.vfx).slice(0, 1500)); } catch (e) { lines.push('Effets vidéo : ' + e.message); } }
      for (const t of project.tracks) {
        const a = analyses.get(t.file);
        lines.push(`- ${t.name} : ${t.included ? 'incluse' : 'masquée'}, ${t.variant || 'fichier'}, niveau ${dbText(t.gainDb || 0)}, ${t.silences.length} silence(s), ${a && a.meta ? `${T.say(a.meta.duration)} à ${a.meta.rate} Hz, ${a.meta.channels} canal(aux)` : a && a.error ? 'erreur : ' + a.error : 'analyse en cours'} — ${t.file}`);
      }
    } else lines.push('Aucun projet ouvert.');
    lines.push(`Réglages : ${JSON.stringify(prefs)}`);
    const text = await studio.post.diagnostic(lines.join('\n'));
    $('post-report-text').value = text;
    $('post-report-dialog').showModal();
    $('post-report-text').focus();
  }


  // ---------- Export ----------
  const QUALITIES = {
    mp3: [['320', '320 kb/s (maximum)'], ['256', '256 kb/s'], ['192', '192 kb/s'], ['160', '160 kb/s'], ['128', '128 kb/s (léger)'], ['V0', 'Variable, très haute qualité'], ['V2', 'Variable, haute qualité']],
    m4a: [['320', '320 kb/s'], ['256', '256 kb/s'], ['192', '192 kb/s'], ['128', '128 kb/s']],
    wav: [['24', '24 bits (recommandé)'], ['16', '16 bits (qualité CD)'], ['32', '32 bits flottant']],
    flac: [['24', '24 bits'], ['16', '16 bits (qualité CD)']],
    opus: [['192', '192 kb/s'], ['128', '128 kb/s'], ['96', '96 kb/s'], ['64', '64 kb/s']],
  };
  const PRESETS = {
    podcast: { format: 'mp3', quality: '320', rate: '44100', channels: 'mono', loudness: '-16' },
    'podcast-stereo': { format: 'mp3', quality: '320', rate: '44100', channels: 'placement', loudness: '-16' },
    headphones: { format: 'mp3', quality: '320', rate: '44100', channels: 'binaural', loudness: '-16' },
    youtube: { format: 'm4a', quality: '256', rate: '48000', channels: 'placement', loudness: '-14' },
    archive: { format: 'wav', quality: '24', rate: '48000', channels: 'mono', loudness: 'none' },
  };
  const DEFAULT_EXPORT = {
    what: 'mix', preset: 'podcast', ...PRESETS.podcast, fadeIn: '0', fadeOut: '0',
    artist: 'À contre clichés', album: 'À contre clichés', cover: '', chapters: true, youtube: true, dir: '',
  };
  const exportJobs = new Map();

  function exportPrefs() { return { ...DEFAULT_EXPORT, ...(prefs.export || {}) }; }

  function fillQuality(format, value) {
    const q = $('exp-quality');
    q.textContent = '';
    for (const [v, label] of QUALITIES[format]) q.appendChild(el('option', { value: v, text: label }));
    q.value = QUALITIES[format].some(([v]) => v === value) ? value : QUALITIES[format][0][0];
  }

  function applyPreset(name) {
    const p = PRESETS[name];
    if (!p) return;
    $('exp-format').value = p.format;
    fillQuality(p.format, p.quality);
    $('exp-rate').value = p.rate;
    $('exp-channels').value = p.channels;
    $('exp-loudness').value = p.loudness;
  }

  function matchPreset() {
    const cur = { format: $('exp-format').value, quality: $('exp-quality').value, rate: $('exp-rate').value, channels: $('exp-channels').value, loudness: $('exp-loudness').value };
    const name = Object.keys(PRESETS).find((k) => Object.keys(cur).every((f) => PRESETS[k][f] === cur[f]));
    $('exp-preset').value = name || 'custom';
  }

  function exportChecked() {
    return [...document.querySelectorAll('#exp-tracks input[type="checkbox"]')].filter((c) => c.checked).map((c) => c.value);
  }

  function placementSpeech(mode, v) {
    if (mode === 'binaural') return v === 0 ? 'devant' : `${Math.abs(v)} degrés à ${v < 0 ? 'gauche' : 'droite'}`;
    return v === 0 ? 'au centre' : `${Math.abs(v)} % à ${v < 0 ? 'gauche' : 'droite'}`;
  }

  function defaultSpread(n, max) {
    if (n <= 1) return [0];
    const span = Math.min(max, 25 * (n - 1));
    return Array.from({ length: n }, (_, i) => Math.round(-span + (2 * span * i) / (n - 1)));
  }

  function placementSliders(box, mode, ids, reset) {
    const max = mode === 'binaural' ? 90 : 100;
    const saved = (project.exportPlacement && project.exportPlacement[mode]) || {};
    const spread = defaultSpread(ids.length, 60);
    box.textContent = '';
    ids.forEach((id, i) => {
      const t = trackById(id);
      const v = reset || saved[id] === undefined ? spread[i] : saved[id];
      const inputId = `exp-pl-${mode}-${id}`;
      const input = el('input', { type: 'range', id: inputId, min: -max, max, step: 5, value: v, 'data-track': id, 'data-mode': mode });
      const out = el('output', { for: inputId, 'aria-hidden': 'true', text: placementSpeech(mode, v) });
      input.setAttribute('aria-valuetext', placementSpeech(mode, v));
      input.addEventListener('input', () => { const x = +input.value; out.textContent = placementSpeech(mode, x); input.setAttribute('aria-valuetext', placementSpeech(mode, x)); });
      const label = mode === 'binaural' && box.id === 'exp-placement-bin' ? `${t.name} (version casque)` : t.name;
      box.appendChild(el('div', { class: 'placement-row' }, el('label', { for: inputId, text: label }), input, out));
    });
  }

  function renderPlacement(reset) {
    const mode = $('exp-channels').value;
    const what = (document.querySelector('input[name="exp-what"]:checked') || {}).value;
    const main = mode === 'placement' || mode === 'binaural';
    const extra = $('exp-binaural-extra').checked && what !== 'tracks' && mode !== 'binaural';
    $('exp-placement').hidden = !main && !extra;
    const ids = exportChecked();
    $('exp-placement-help').hidden = !main;
    $('exp-placement-help').textContent = mode === 'binaural'
      ? 'Angle de chaque voix autour de l\'auditeur, de −90° (tout à gauche) à +90° (tout à droite). Effet à écouter au casque.'
      : 'Position de chaque voix, de −100 (tout à gauche) à +100 (tout à droite). 0 = au centre.';
    if (main) placementSliders($('exp-placement-list'), mode, ids, reset); else $('exp-placement-list').textContent = '';
    $('exp-placement-bin-title').hidden = !extra;
    $('exp-placement-bin-help').hidden = !extra;
    if (extra) placementSliders($('exp-placement-bin'), 'binaural', ids, reset); else $('exp-placement-bin').textContent = '';
  }

  function exportChapters(t0, t1) {
    return visibleMarkers().filter((m) => m.kind === 'chapter' && m.t >= t0 - 0.01 && m.t < t1).map((m) => ({ t: Math.max(0, m.t - t0), title: m.title }));
  }

  function clockYT(sec) {
    const s2 = Math.max(0, Math.round(sec));
    const h = Math.floor(s2 / 3600), m = Math.floor((s2 % 3600) / 60), r2 = s2 % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(r2).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(r2).padStart(2, '0')}`;
  }

  function exportRange() {
    const r = selectionRange();
    return $('exp-range-sel').checked && r ? { t0: r.a, t1: r.b, part: true } : { t0: 0, t1: duration(), part: false };
  }

  function updateExportSummary() {
    const what = document.querySelector('input[name="exp-what"]:checked').value;
    const ids = exportChecked();
    const fmt = $('exp-format').value;
    const { t0, t1 } = exportRange();
    const extraBin = $('exp-binaural-extra').checked && what !== 'tracks' && $('exp-channels').value !== 'binaural';
    $('exp-binaural-extra').disabled = what === 'tracks' || $('exp-channels').value === 'binaural';
    const n = (what !== 'tracks' ? 1 : 0) + (what !== 'mix' ? ids.length : 0) + (extraBin ? 1 : 0);
    const chapters = exportChapters(t0, t1);
    $('exp-chapters-label').textContent = `Inclure les chapitres dans le fichier (${chapters.length} chapitre${chapters.length > 1 ? 's' : ''})`;
    const noChap = fmt === 'wav';
    $('exp-chapters').disabled = noChap || !chapters.length;
    $('exp-youtube').disabled = !chapters.length;
    $('exp-cover-help').textContent = fmt === 'wav' || fmt === 'opus' ? `L'image de couverture n'est pas prise en charge en ${fmt === 'wav' ? 'WAV' : 'Opus'} : elle sera ignorée.` : '';
    const warn = $('exp-chapter-warnings');
    warn.textContent = '';
    if ($('exp-youtube').checked && chapters.length) {
      const list = chapters.slice();
      if (list[0].t > 0.5) warn.appendChild(el('li', { text: 'YouTube exige que la liste commence à 00:00 : un chapitre « Début » sera ajouté.' }));
      if (list.length + (list[0].t > 0.5 ? 1 : 0) < 3) warn.appendChild(el('li', { text: 'YouTube demande au moins 3 chapitres pour les afficher.' }));
      list.forEach((c, i) => { const end = i + 1 < list.length ? list[i + 1].t : t1 - t0; if (end - c.t < 10) warn.appendChild(el('li', { text: `Le chapitre « ${c.title} » dure moins de 10 secondes (minimum demandé par YouTube).` })); });
    }
    $('exp-summary').textContent = ids.length
      ? `${n} fichier${n > 1 ? 's' : ''} ${QUALITIES[fmt] ? $('exp-format').selectedOptions[0].textContent.split(' (')[0] : ''}, durée ${T.say(t1 - t0)}.`
      : 'Cochez au moins une piste.';
    $('exp-go').disabled = !ids.length || n === 0;
  }

  async function openExport(opts = {}) {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    if (!duration()) { announce('Attendez la fin de l\'analyse des pistes.'); return; }
    const ep = exportPrefs();
    const meta = project.exportMeta || {};
    const what = opts.track ? 'tracks' : ep.what;
    for (const rb of document.querySelectorAll('input[name="exp-what"]')) rb.checked = rb.value === what;
    // Pistes : toutes les pistes incluses (ou celle demandée).
    const box = $('exp-tracks');
    box.textContent = '';
    for (const t of visibleTracks()) {
      const id = `exp-tr-${t.id}`;
      const cb = el('input', { type: 'checkbox', id, value: t.id });
      cb.checked = opts.track ? t.id === opts.track : (t.kind !== 'video' || !!t.mixAudio);
      cb.addEventListener('change', () => { renderPlacement(false); updateExportSummary(); });
      box.appendChild(el('div', { class: 'field check' }, cb, el('label', { for: id, text: `${t.kind === 'video' ? `Son de « ${t.name} »` : t.name}${t.gainDb ? ` (niveau ${dbText(t.gainDb)})` : ''}` })));
    }
    const r = selectionRange();
    $('exp-range-sel').disabled = !r;
    $('exp-range-sel-label').textContent = r ? `Seulement la sélection, de ${T.clock(r.a)} à ${T.clock(r.b)} (${T.say(r.b - r.a)})` : 'Seulement la sélection (aucune sélection)';
    $('exp-range-all-label').textContent = `Tout le montage (${T.say(duration())})`;
    $('exp-range-all').checked = !(opts.selection && r);
    $('exp-range-sel').checked = !!(opts.selection && r);
    $('exp-format').value = ep.format;
    fillQuality(ep.format, ep.quality);
    $('exp-rate').value = ep.rate;
    $('exp-channels').value = ep.channels;
    $('exp-loudness').value = ep.loudness;
    $('exp-fadein').value = ep.fadeIn;
    $('exp-fadeout').value = ep.fadeOut;
    matchPreset();
    $('exp-title-input').value = meta.title || defaultTitle();
    $('exp-episode').value = meta.episode || '';
    $('exp-description').value = meta.description || '';
    $('exp-artist').value = ep.artist;
    $('exp-album').value = ep.album;
    $('exp-year').value = meta.year || String(new Date().getFullYear());
    exportCover = ep.cover || '';
    $('exp-cover-name').textContent = exportCover ? `Image : ${exportCover.split(/[\\/]/).pop()}` : 'Aucune image.';
    $('exp-chapters').checked = !!ep.chapters;
    $('exp-binaural-extra').checked = !!ep.binauralExtra;
    { const nAd = adTracks().length; $('exp-ad-extra').checked = ep.adExtra !== false && nAd > 0; $('exp-ad-extra').disabled = !nAd; $('exp-ad-extra-label').textContent = nAd ? `Audiodescription : version audiodécrite en plus (${nAd} piste${nAd > 1 ? 's' : ''} ; les autres fichiers sont sans elle)` : "Audiodescription : version audiodécrite en plus (aucune piste d'audiodescription)"; }
    $('exp-youtube').checked = !!ep.youtube;
    exportDir = ep.dirMode === 'custom' && ep.dir ? ep.dir : await studio.post.exportDefaultDir();
    $('exp-dir').value = exportDir;
    $('exp-error').hidden = true;
    renderPlacement(false);
    updateExportSummary();
    const dlg = $('post-export-dialog');
    dlg.showModal();
    document.querySelector('input[name="exp-what"]:checked').focus();
    announce('Fenêtre d\'export ouverte. Les réglages de la dernière fois sont repris.', 'Exporter.');
  }

  // Titre proposé : « À contre clichés du 3 décembre 2026 » pour une séance, sinon le nom du fichier.
  function defaultTitle() {
    const m = project.source === 'session' && project.name.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return project.name;
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    return `À contre clichés du ${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}`;
  }

  let exportCover = '';
  let exportDir = '';

  async function startExport() {
    const what = document.querySelector('input[name="exp-what"]:checked').value;
    const ids = exportChecked();
    const { t0, t1, part } = exportRange();
    const settings = {
      format: $('exp-format').value, quality: $('exp-quality').value, rate: $('exp-rate').value,
      channels: $('exp-channels').value, loudness: $('exp-loudness').value, fadeIn: $('exp-fadein').value, fadeOut: $('exp-fadeout').value,
    };
    const placements = {};
    for (const inp of document.querySelectorAll('#exp-placement-list input')) placements[inp.dataset.track] = +inp.value;
    const binPlacements = {};
    for (const inp of document.querySelectorAll('#exp-placement-bin input')) binPlacements[inp.dataset.track] = +inp.value;
    const extraBin = $('exp-binaural-extra').checked && what !== 'tracks' && settings.channels !== 'binaural';
    const meta = {
      title: $('exp-title-input').value.trim() || project.name,
      artist: $('exp-artist').value.trim(), album: $('exp-album').value.trim(), episode: $('exp-episode').value.trim(),
      year: $('exp-year').value.trim(), description: $('exp-description').value.trim(), cover: exportCover,
    };
    // Mémoriser : réglages généraux dans les préférences, informations propres au projet dans le projet.
    const defaultDir = await studio.post.exportDefaultDir();
    prefs.export = {
      ...exportPrefs(), what, preset: $('exp-preset').value, ...settings, artist: meta.artist, album: meta.album, cover: exportCover,
      chapters: $('exp-chapters').checked, youtube: $('exp-youtube').checked, binauralExtra: $('exp-binaural-extra').checked, adExtra: $('exp-ad-extra').disabled ? exportPrefs().adExtra : $('exp-ad-extra').checked,
      dirMode: exportDir && exportDir !== defaultDir ? 'custom' : 'project', dir: exportDir,
    };
    savePrefs();
    project.exportMeta = { title: meta.title, episode: meta.episode, description: meta.description, year: meta.year };
    const pl = { ...(project.exportPlacement || {}) };
    if (settings.channels === 'placement' || settings.channels === 'binaural') pl[settings.channels] = { ...(pl[settings.channels] || {}), ...placements };
    if (extraBin) pl.binaural = { ...(pl.binaural || {}), ...binPlacements };
    project.exportPlacement = pl;
    saveSoon();
    const base = `${meta.episode ? `${meta.episode} - ` : ''}${meta.title}${part ? ' - extrait' : ''}`;
    const outputs = [];
    // Audiodescription : versions habituelles sans elle, et une version audiodécrite en plus.
    const adIds = ids.filter((id) => trackById(id).ad);
    const adExtra = $('exp-ad-extra').checked && adIds.length > 0 && what !== 'tracks';
    const mainIds = adExtra ? ids.filter((id) => !adIds.includes(id)) : ids;
    if (what !== 'tracks') outputs.push({ kind: 'mix', label: 'piste fusionnée', trackIds: mainIds, fileBase: `${base} - podcast` });
    if (adExtra) outputs.push({ kind: 'mix', label: 'version audiodécrite', trackIds: ids, fileBase: `${base} - podcast audiodécrit` });
    if (extraBin) outputs.push({ kind: 'mix', label: 'version casque (binaurale)', trackIds: mainIds, fileBase: `${base} - podcast casque (binaural)`, channels: 'binaural', placements: binPlacements });
    if (what !== 'mix') for (const id of ids) { const t = trackById(id); outputs.push({ kind: 'track', label: t.name, trackIds: [id, ...clipsFor(id)], fileBase: `${base} - ${t.name}` }); }
    const chapters = $('exp-chapters').checked || $('exp-youtube').checked ? exportChapters(t0, t1) : [];
    const req = {
      label: `${base} (${outputs.length} fichier${outputs.length > 1 ? 's' : ''}, ${$('exp-format').selectedOptions[0].textContent.split(' (')[0]})`,
      baseName: base,
      dir: exportDir || undefined,
      tracks: [...new Set([...ids, ...outputs.flatMap((o) => o.trackIds)])].map((id) => trackReq(trackById(id))),
      cuts: project.cuts, gaps: gaps(), t0, t1, settings, placements, meta,
      chapters: $('exp-chapters').checked && settings.format !== 'wav' ? chapters : [],
      youtubeChapters: chapters,
      youtubeList: $('exp-youtube').checked && chapters.length > 0,
      outputs,
    };
    const res = await studio.post.exportStart(req);
    if (!res.ok) { announce('Export impossible : ' + res.message, null, true); return; }
    exportJobs.set(res.id, { label: req.label, dir: res.dir, last: -1 });
    renderExport({ id: res.id, label: req.label, state: 'queued', ratio: 0, dir: res.dir, results: [] });
    announce(`Export lancé : ${req.label}. Vous pouvez continuer à travailler ; la fin de l'export sera annoncée.`, 'Export lancé.');
  }

  function renderExport(st) {
    const list = $('post-exports');
    $('post-exports-empty').hidden = true;
    let li = list.querySelector(`li[data-job="${st.id}"]`);
    if (!li) {
      li = el('li', { 'data-job': st.id },
        el('h3', { text: st.label }),
        el('label', { for: `exp-prog-${st.id}`, class: 'visually-hidden', text: `Progression de l'export ${st.label}` }),
        el('progress', { id: `exp-prog-${st.id}`, max: 100, value: 0 }),
        el('p', { class: 'exp-status' }),
        el('ul', { class: 'exp-results' }),
        el('div', { class: 'actions' }));
      list.prepend(li);
    }
    const job = exportJobs.get(st.id) || {};
    Object.assign(job, { state: st.state, dir: st.dir || job.dir, youtube: st.youtube || job.youtube });
    exportJobs.set(st.id, job);
    const pct = Math.round((st.ratio || 0) * 100);
    li.querySelector('progress').value = pct;
    const phases = { mesure: 'mesure du volume', encodage: 'encodage', 'vérification': 'vérification du fichier' };
    const stText = {
      queued: 'En attente.',
      running: `${pct} % — ${phases[st.phase] || ''}${st.current ? ` (${st.current})` : ''}${st.eta !== undefined ? ` — reste environ ${T.say(st.eta, 0)}` : ''}.`,
      done: 'Terminé et vérifié.',
      error: `Erreur : ${st.message || ''}`,
      canceled: 'Annulé.',
    }[st.state] || '';
    li.querySelector('.exp-status').textContent = stText;
    const ul = li.querySelector('.exp-results');
    ul.textContent = '';
    for (const r of st.results || []) {
      const name = r.file.split(/[\\/]/).pop();
      const loud = Number.isFinite(r.lufs) ? `${r.lufs.toFixed(1).replace('.', ',')} LUFS` : 'volume non mesuré';
      ul.appendChild(el('li', { text: `${name} : ${T.say(r.duration)}, ${loud}, crête ${r.peakDb.toFixed(1).replace('.', ',')} dB, ${(r.size / 1048576).toFixed(1).replace('.', ',')} Mo${r.ok ? '' : ' — ATTENTION : durée inattendue'}` }));
    }
    const actions = li.querySelector('.actions');
    actions.textContent = '';
    if (st.state === 'queued' || st.state === 'running') {
      actions.appendChild(el('button', { type: 'button', text: 'Annuler cet export', on: { click: () => studio.post.exportCancel(st.id) } }));
    } else {
      if (job.dir) actions.appendChild(el('button', { type: 'button', text: 'Ouvrir le dossier d\'export', on: { click: () => studio.openPath(job.dir) } }));
      const vid = st.state === 'done' && (st.results || []).map((r) => r.file).find((f) => /\.(mp4|mov|mkv|webm|m4v)$/i.test(f));
      if (vid) { yt.lastVideo = vid; actions.appendChild(el('button', { type: 'button', text: 'Publier sur YouTube…', on: { click: () => openYouTube(vid) } })); }
      if (job.youtube) {
        actions.appendChild(el('button', { type: 'button', text: 'Copier la liste des chapitres pour YouTube', on: { click: async () => { await studio.post.copy(job.youtube.text); announce('Liste des chapitres copiée : collez-la dans la description de la vidéo sur YouTube.'); } } }));
      }
    }
    // Annonces : début, chaque quart, fin.
    if (st.state === 'running') {
      const q = Math.floor(pct / 25);
      if (q > (job.last ?? -1) && q > 0 && q < 4) { job.last = q; announce(`Export : ${q * 25} %.`); }
    } else if (st.state === 'done' && !job.announced) {
      job.announced = true;
      beep('done');
      const n = (st.results || []).length;
      const bad = (st.results || []).filter((r) => !r.ok).length;
      announce(`Export terminé : ${n} fichier${n > 1 ? 's' : ''} créé${n > 1 ? 's' : ''}${bad ? `, dont ${bad} à vérifier` : ' et vérifié' + (n > 1 ? 's' : '')}.${job.youtube && job.youtube.warnings.length ? ' Attention, la liste des chapitres YouTube ne respecte pas toutes les règles de YouTube.' : ''}`, 'Export terminé.');
    } else if (st.state === 'error' && !job.announced) {
      job.announced = true;
      beep('error');
      announce(`L'export a échoué : ${st.message}`, null, true);
    } else if (st.state === 'canceled' && !job.announced) {
      job.announced = true;
      announce('Export annulé.');
    }
  }

  function initExport() {
    const dlg = $('post-export-dialog');
    $('exp-format').addEventListener('change', () => { fillQuality($('exp-format').value, $('exp-quality').value); matchPreset(); updateExportSummary(); });
    for (const id of ['exp-quality', 'exp-rate', 'exp-loudness']) $(id).addEventListener('change', () => { matchPreset(); updateExportSummary(); });
    $('exp-channels').addEventListener('change', () => { matchPreset(); renderPlacement(false); updateExportSummary(); });
    $('exp-preset').addEventListener('change', () => { applyPreset($('exp-preset').value); renderPlacement(false); updateExportSummary(); });
    for (const rb of document.querySelectorAll('input[name="exp-what"], input[name="exp-range"]')) rb.addEventListener('change', updateExportSummary);
    for (const id of ['exp-chapters', 'exp-youtube']) $(id).addEventListener('change', updateExportSummary);
    $('exp-binaural-extra').addEventListener('change', () => { renderPlacement(false); updateExportSummary(); });
    for (const rb of document.querySelectorAll('input[name="exp-what"]')) rb.addEventListener('change', () => renderPlacement(false));
    $('exp-spread').addEventListener('click', () => { renderPlacement(true); announce('Voix réparties automatiquement.'); });
    $('exp-cover-pick').addEventListener('click', async () => {
      const f = await studio.post.pickCover();
      if (f) { exportCover = f; $('exp-cover-name').textContent = `Image : ${f.split(/[\\/]/).pop()}`; announce('Image de couverture choisie.'); }
    });
    $('exp-cover-clear').addEventListener('click', () => { exportCover = ''; $('exp-cover-name').textContent = 'Aucune image.'; announce('Image retirée.'); });
    $('exp-dir-pick').addEventListener('click', async () => {
      const d = await studio.post.pickExportDir(exportDir);
      if (d) { exportDir = d; $('exp-dir').value = d; announce('Dossier choisi.'); }
    });
    $('exp-dir-reset').addEventListener('click', async () => { exportDir = await studio.post.exportDefaultDir(); $('exp-dir').value = exportDir; announce('Dossier « Exports » du projet.'); });
    dlg.addEventListener('close', () => {
      if (dlg.returnValue === 'ok') startExport();
      focusBody(focusLane);
    });
    studio.post.onExportStatus(renderExport);
  }


  // ---------- Export vidéo ----------
  const DEFAULT_VIDEO = { aspect: '16:9', reframe: 'face', reframeX: 50, sound: 'original', channels: 'stereo', loudness: '-14', fadeIn: '0', fadeOut: '0', format: 'mp4-h264', res: 'source', quality: 'high', hw: true, chapters: true, youtube: true, dirMode: 'project', dir: '' };
  let vxDir = '';
  let encodersInfo = null;

  // Les extraits pour les réseaux (vertical, sous-titres incrustés) ont leurs propres réglages :
  // ils ne changent jamais ceux de l'export normal (un export complet sorti en vertical).
  let vxClip = false;
  function videoPrefs() { return { ...DEFAULT_VIDEO, ...(prefs.videoExport || {}), ...(vxClip ? (prefs.clipExport || {}) : {}) }; }

  function vxRange() {
    const r = selectionRange();
    return $('vx-range-sel').checked && r ? { t0: r.a, t1: r.b, part: true } : { t0: 0, t1: duration(), part: false };
  }

  let vxConfirm = false;
  function updateVideoSummary() {
    const sound = $('vx-sound').value;
    $('vx-tracks-wrap').hidden = !(sound === 'mix' || sound === 'both');
    const { t0, t1 } = vxRange();
    const ch = exportChapters(t0, t1);
    $('vx-chapters-label').textContent = `Inclure les chapitres dans la vidéo (${ch.length})`;
    $('vx-chapters').disabled = !ch.length || $('vx-format').value.startsWith('webm');
    $('vx-youtube').disabled = !ch.length;
    const mcSel = $('vx-source').value === '__mc';
    const t = mcSel ? trackById((V().multicam.cams || [])[0]) : trackById($('vx-source').value);
    const asp = $('vx-aspect').value;
    $('vx-reframe-wrap').hidden = asp === '16:9';
    $('vx-reframe-x-wrap').hidden = asp === '16:9' || $('vx-reframe').value !== 'manual';
    if (t) $('vx-effects-summary').textContent = effectsSummary(t.id, mcSel);
    $('vx-subs-help').textContent = !transcripts.size ? 'Pour des sous-titres, transcrivez d\'abord (menu Texte › Transcrire).' : { none: '', file: 'YouTube : envoyez le fichier .srt dans « Sous-titres » ; chaque spectateur les affiche ou non.', embed: 'Le lecteur vidéo (VLC, QuickTime…) propose de les afficher ou non ; fichier .srt aussi pour YouTube.', burn: 'Toujours visibles, pratique pour les réseaux sociaux (vidéo regardée sans le son).', 'burn-file': 'Incrustés, et fichier .srt en plus.' }[$('vx-subs').value];
    const mixIds = [...document.querySelectorAll('#vx-tracks input:checked')].map((c) => c.value);
    const needMix = (sound === 'mix' || sound === 'both') && !mixIds.length;
    $('vx-go').disabled = !t || needMix;
    $('vx-summary').textContent = !t ? 'Aucune vidéo prête.' : needMix ? 'Cochez au moins une piste pour la piste fusionnée.'
      : `${mcSel ? 'Montage multicaméra' : `Vidéo « ${t.name} »`}, ${{ '16:9': 'HORIZONTALE 16:9 (YouTube)', '9:16': 'VERTICALE 9:16 (Shorts, Reels, TikTok)', '1:1': 'CARRÉE 1:1' }[asp]}, ${$('vx-format').selectedOptions[0].textContent.split(' (')[0]}, durée ${T.say(t1 - t0)}.`;
    // Tout un épisode en vertical ou en carré : on demande de confirmer (un oubli coûte un long export).
    const risky = t && asp !== '16:9' && !vxRange().part && duration() > 180;
    $('vx-go').textContent = risky && !vxConfirm ? `Exporter tout le montage en ${asp === '9:16' ? 'vertical' : 'carré'}…` : 'Exporter la vidéo';
    if (risky) $('vx-summary').textContent += ` Attention : tout le montage sera ${asp === '9:16' ? 'VERTICAL' : 'CARRÉ'}. Pour YouTube, choisissez « Format de l'image : Horizontal ».`;
  }

  async function openVideoExport(opts = {}) {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    vxClip = !!opts.clip;
    vxConfirm = false;
    const vids = videoTracks().filter((t) => videoMedia.has(t.id));
    if (!vids.length) { announce(videoTracks().length ? 'Les vidéos sont encore en préparation : réessayez dans un moment.' : 'Ce projet ne contient pas de vidéo. Ajoutez-en une avec « Ajouter des fichiers audio ou vidéo ».', null, true); return; }
    const vp = videoPrefs();
    const sel = $('vx-source');
    sel.textContent = '';
    if (multicamOn()) sel.appendChild(el('option', { value: '__mc', text: `Montage multicaméra (${(V().multicam.cams || []).length} caméras, ${(V().multicam.shots || []).length} plans)` }));
    for (const t of vids) sel.appendChild(el('option', { value: t.id, text: t.name }));
    const want = opts.track && vids.some((t) => t.id === opts.track) ? opts.track : multicamOn() && vp.lastSourceName === '__mc' ? '__mc' : vids.some((t) => t.name === vp.lastSourceName) ? vids.find((t) => t.name === vp.lastSourceName).id : (vids.find((t) => t.id === previewId) || vids[0]).id;
    sel.value = want;
    const r = selectionRange();
    $('vx-range-sel').disabled = !r;
    $('vx-range-sel-label').textContent = r ? `Seulement la sélection, de ${T.clock(r.a)} à ${T.clock(r.b)}` : 'Seulement la sélection (aucune sélection)';
    $('vx-range-all-label').textContent = `Tout le montage (${T.say(duration())})`;
    $('vx-range-all').checked = !(opts.selection && r);
    $('vx-range-sel').checked = !!(opts.selection && r);
    $('vx-sound').value = vp.sound;
    const box = $('vx-tracks');
    box.textContent = '';
    for (const t of visibleTracks().filter((x) => x.kind !== 'video' || x.mixAudio)) {
      const id = `vx-tr-${t.id}`;
      const cb = el('input', { type: 'checkbox', id, value: t.id });
      cb.checked = true;
      cb.addEventListener('change', updateVideoSummary);
      box.appendChild(el('div', { class: 'field check' }, cb, el('label', { for: id, text: t.kind === 'video' ? `Son de « ${t.name} »` : t.name })));
    }
    for (const k of ['channels', 'loudness', 'fadein', 'fadeout', 'format', 'res', 'quality']) {
      const key = { fadein: 'fadeIn', fadeout: 'fadeOut' }[k] || k;
      $(`vx-${k}`).value = vp[key];
    }
    $('vx-hw').checked = !!vp.hw;
    const nAd = adTracks().length;
    $('vx-ad-extra').checked = vp.adExtra !== false && nAd > 0; $('vx-ad-extra').disabled = !nAd;
    $('vx-ad-extra-label').textContent = nAd ? 'Version audiodécrite en plus (vidéo sans audiodescription + vidéo audiodécrite)' : "Version audiodécrite en plus (aucune piste d'audiodescription)";
    $('vx-subs').disabled = !transcripts.size;
    $('vx-subs').value = transcripts.size ? (opts.subs || vp.subs || 'file') : 'none';
    $('vx-sub-names').checked = !!vp.subNames;
    $('vx-aspect').value = opts.aspect || vp.aspect || '16:9'; $('vx-reframe').value = vp.reframe || 'face'; $('vx-reframe-x').value = String(vp.reframeX ?? 50);
    $('vx-chapters').checked = !!vp.chapters;
    $('vx-youtube').checked = !!vp.youtube;
    $('vx-title-input').value = `${(project.exportMeta && project.exportMeta.title) || defaultTitle()}${opts.clip ? ' - extrait' : ''}`;
    vxDir = vp.dirMode === 'custom' && vp.dir ? vp.dir : await studio.post.exportDefaultDir();
    $('vx-dir').value = vxDir;
    updateVideoSummary();
    $('post-video-dialog').showModal();
    $('vx-source').focus();
    announce("Fenêtre d'export vidéo ouverte. Les réglages de la dernière fois sont repris.", 'Exporter une vidéo.');
    if (!encodersInfo) {
      encodersInfo = await studio.post.encoders();
      const hw = encodersInfo.filter((e) => /videotoolbox|nvenc|qsv|amf/.test(e));
      $('vx-hw-help').textContent = hw.length
        ? `Puce vidéo disponible (${hw.map((e) => ({ videotoolbox: 'Apple', nvenc: 'NVIDIA', qsv: 'Intel', amf: 'AMD' })[e.split('_')[1]] || e).filter((x, i, a) => a.indexOf(x) === i).join(', ')}). En cas de souci, l'app repasse toute seule à l'encodage classique.`
        : "Aucune puce vidéo utilisable n'a été trouvée : l'encodage classique sera utilisé (plus lent).";
    }
  }

  // Ce que montre l'image pendant chaque passage inséré : la vidéo insérée, ou le fond choisi.
  // Génériques insérés « sur » une timeline (voir doInsert, targets).
  function clipsFor(id) {
    return project.tracks.filter((c) => c.targets && c.targets.includes(id) && gaps().some((g) => g.clipId === c.id)).map((c) => c.id);
  }
  function gapFills(forId) {
    return gaps().map((g) => {
      let c = g.clipId ? trackById(g.clipId) : null;
      // Timeline vidéo non choisie pour ce générique : écran du fond (noir par défaut) à la place de son image.
      if (c && forId && c.targets && !c.targets.includes(forId)) c = { ...c, kind: 'audio', videoFill: c.kind === 'video' ? { kind: 'color', color: '#000000' } : c.videoFill };
      if (c && c.kind === 'video') {
        const m = videoMedia.get(c.id);
        return { s: g.s, kind: 'video', rel: c.video, anchor: c.anchor, duration: m ? m.duration : fileDur(c), fadeIn: c.fadeIn || 0, fadeOut: c.fadeOut || 0 };
      }
      const f = (c && c.videoFill) || { kind: 'color', color: '#000000' };
      const hasImg = f.kind === 'image' && (f.image || f.imageRel);
      return { s: g.s, kind: hasImg ? 'image' : 'color', path: f.imageRel ? undefined : f.image, imageRel: f.imageRel, zoom: f.zoom || 'none', color: f.color || '#000000' };
    });
  }

  function vxSpecFromDialog() {
    const mcSel = $('vx-source').value === '__mc';
    const id = mcSel ? (V().multicam.cams || [])[0] : $('vx-source').value;
    return videoSpec(id, { multicam: mcSel, aspect: $('vx-aspect').value, reframe: $('vx-reframe').value, reframeX: Math.max(0, Math.min(100, +$('vx-reframe-x').value || 50)) / 100 });
  }
  async function startVideoExport() {
    const mcSel = $('vx-source').value === '__mc';
    const t = mcSel ? trackById((V().multicam.cams || [])[0]) : trackById($('vx-source').value);
    const { t0, t1, part } = vxRange();
    const sound = $('vx-sound').value;
    const mixIds = [...document.querySelectorAll('#vx-tracks input:checked')].map((c) => c.value);
    const [container, codec] = $('vx-format').value.split('-');
    const settings = { channels: $('vx-channels').value, loudness: $('vx-loudness').value, fadeIn: $('vx-fadein').value, fadeOut: $('vx-fadeout').value };
    const defaultDir = await studio.post.exportDefaultDir();
    const saved = {
      ...videoPrefs(), sound, ...settings, format: $('vx-format').value, res: $('vx-res').value, quality: $('vx-quality').value,
      hw: $('vx-hw').checked, chapters: $('vx-chapters').checked, youtube: $('vx-youtube').checked, lastSourceName: mcSel ? '__mc' : t.name,
      aspect: $('vx-aspect').value, reframe: $('vx-reframe').value, reframeX: +$('vx-reframe-x').value || 50,
      subs: transcripts.size ? $('vx-subs').value : (videoPrefs().subs || 'file'), subNames: $('vx-sub-names').checked, adExtra: $('vx-ad-extra').disabled ? videoPrefs().adExtra : $('vx-ad-extra').checked,
      dirMode: vxDir && vxDir !== defaultDir ? 'custom' : 'project', dir: vxDir,
    };
    if (vxClip) prefs.clipExport = { aspect: saved.aspect, reframe: saved.reframe, reframeX: saved.reframeX, subs: saved.subs };
    else prefs.videoExport = saved;
    savePrefs();
    const title = $('vx-title-input').value.trim() || defaultTitle();
    project.exportMeta = { ...(project.exportMeta || {}), title };
    saveSoon();
    const chapters = exportChapters(t0, t1);
    const ids = [...new Set([t.id, ...mixIds])];
    const placements = (project.exportPlacement && project.exportPlacement[settings.channels]) || {};
    const asp = $('vx-aspect').value;
    const srcName = mcSel ? 'multicaméra' : t.name;
    const fmtName = asp === '9:16' ? ' - vertical' : asp === '1:1' ? ' - carré' : '';
    const base = `${(project.exportMeta && project.exportMeta.episode) ? project.exportMeta.episode + ' - ' : ''}${title}${part ? ' - extrait' : ''}`;
    const spec = vxSpecFromDialog();
    if (!(await ensureMasks(masksNeeded(spec)))) return;
    // Sous-titres d'après la transcription (fichier .srt, piste activable, incrustés).
    const subsMode = transcripts.size ? $('vx-subs').value : 'none';
    if (subsMode !== 'none') {
      const cues = subtitleCues({ names: $('vx-sub-names').checked }).filter((c) => c.e > t0 && c.s < t1).map((c) => ({ ...c, s: Math.max(c.s, t0), e: Math.min(c.e, t1) }));
      spec.subtitles = { srt: ST.srt(cues, t0), sidecar: subsMode !== 'burn', embed: subsMode === 'embed' };
      if (subsMode.startsWith('burn')) {
        announce('Préparation des sous-titres incrustés…');
        const b = await burnList(cues, t0, t1, asp);
        if (!b.ok) { announce('Sous-titres incrustés impossibles.', null, true); return; }
        spec.subtitles.burn = { list: b.list, dir: b.dir };
      }
    }
    // Audiodescription : vidéo sans elle, et une vidéo audiodécrite en plus.
    const adIds = adTracks().map((x) => x.id);
    const adExtra = $('vx-ad-extra').checked && adIds.length > 0;
    const mainMix = adExtra ? mixIds.filter((id) => !adIds.includes(id)) : mixIds;
    const jobs = [{ suffix: '', mix: mainMix, sound }];
    if (adExtra) jobs.push({ suffix: ' - audiodécrit', mix: [...new Set([...mainMix, ...adIds])], sound: sound === 'original' ? 'both' : sound === 'none' ? 'mix' : sound });
    for (const [ji, jb] of jobs.entries()) {
    const sub = spec.subtitles ? { ...spec.subtitles, burn: spec.subtitles.burn ? { ...spec.subtitles.burn, temporary: ji === jobs.length - 1 } : undefined } : undefined;
    const req = {
      label: `${base} — vidéo « ${srcName} »${fmtName} (${$('vx-format').selectedOptions[0].textContent.split(' (')[0]})`,
      baseName: base,
      dir: vxDir || undefined,
      tracks: ids.map((id) => trackReq(trackById(id))),
      cuts: project.cuts, gaps: gaps(), t0, t1, settings, placements,
      meta: { title, artist: exportPrefs().artist, album: exportPrefs().album, description: (project.exportMeta || {}).description || '', year: (project.exportMeta || {}).year || '' },
      chapters: $('vx-chapters').checked && container !== 'webm' ? chapters : [],
      youtubeChapters: chapters,
      youtubeList: $('vx-youtube').checked && chapters.length > 0,
      outputs: [{ kind: 'video', label: srcName + jb.suffix, trackIds: [], fileBase: `${base} - ${srcName}${fmtName}${jb.suffix}` }],
      video: { ...spec, subtitles: sub, mixIds: jb.mix, sound: jb.sound, container, codec, resolution: $('vx-res').value, quality: $('vx-quality').value, hw: $('vx-hw').checked },
    };
    if (jb.suffix) { req.label += jb.suffix; req.tracks = [...new Set([...ids, ...jb.mix])].map((id) => trackReq(trackById(id))); }
    const res = await studio.post.exportStart(req);
    if (!res.ok) { announce('Export impossible : ' + res.message, null, true); return; }
    exportJobs.set(res.id, { label: req.label, dir: res.dir, last: -1 });
    renderExport({ id: res.id, label: req.label, state: 'queued', ratio: 0, dir: res.dir, results: [] });
    }
    announce(`Export vidéo lancé : ${base}${jobs.length > 1 ? ', avec la version audiodécrite en plus' : ''}${subsMode !== 'none' ? ', avec sous-titres' : ''}. Vous pouvez continuer à travailler ; la fin sera annoncée.`, 'Export vidéo lancé.');
  }

  function initVideoExport() {
    for (const id of ['vx-source', 'vx-sound', 'vx-format', 'vx-res', 'vx-quality', 'vx-channels', 'vx-loudness', 'vx-aspect', 'vx-reframe']) $(id).addEventListener('change', updateVideoSummary);
    $('vx-preview').addEventListener('click', () => previewFive(vxSpecFromDialog()));
    for (const rb of document.querySelectorAll('input[name="vx-range"]')) rb.addEventListener('change', updateVideoSummary);
    $('vx-dir-pick').addEventListener('click', async () => { const d = await studio.post.pickExportDir(vxDir); if (d) { vxDir = d; $('vx-dir').value = d; announce('Dossier choisi.'); } });
    $('vx-dir-reset').addEventListener('click', async () => { vxDir = await studio.post.exportDefaultDir(); $('vx-dir').value = vxDir; announce('Dossier « Exports » du projet.'); });
    const dlg = $('post-video-dialog');
    // Premier clic sur un export complet vertical ou carré : demande de confirmation.
    $('vx-go').addEventListener('click', (e) => {
      const asp = $('vx-aspect').value;
      if (asp !== '16:9' && !vxRange().part && duration() > 180 && !vxConfirm) {
        e.preventDefault();
        vxConfirm = true;
        $('vx-go').textContent = `Confirmer : tout le montage en ${asp === '9:16' ? 'vertical' : 'carré'}`;
        announce(`Vous allez exporter tout le montage en ${asp === '9:16' ? 'vertical' : 'carré'} (${T.say(duration())}). Activez à nouveau le bouton pour confirmer, ou changez « Format de l'image ».`, null, true);
      }
    });
    $('vx-aspect').addEventListener('change', () => { vxConfirm = false; });
    dlg.addEventListener('close', () => { if (dlg.returnValue === 'ok') startVideoExport(); focusBody(focusLane); });
  }


  // ======================= Étape 4 : insertion, génériques, voix off, synchronisation, traitements =======================
  const newTrackId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const DEFAULT_INSERT = { pos: 'head', mode: 'insert', fadeIn: '0', fadeOut: '0', xfade: '0', duck: false, duckDb: '-12', fill: 'black', color: '#8a2c0f', image: '' };
  const insertPrefs = () => ({ ...DEFAULT_INSERT, ...(prefs.insert || {}) });
  const ins = { prepared: null, libItem: null, image: '', editId: null, lib: [] };

  function clipKind(t) {
    if (!T.isAnchored(t)) return null;
    return gaps().some((g) => g.clipId === t.id) ? 'inséré' : 'superposé';
  }

  // Timelines qui reçoivent le fichier inséré : toutes celles qui sont incluses, cochées par
  // défaut ; en partant d'une timeline précise, seulement celle-là.
  function fillInsertTargets() {
    const box = $('ins-targets');
    box.textContent = '';
    const rec = project.tracks.filter((t) => !T.isAnchored(t) && t.included !== false);
    const only = focusLane !== 'master' && rec.some((t) => t.id === focusLane) ? focusLane : null;
    for (const t of rec) {
      const cid = `ins-tg-${t.id}`;
      const c = el('input', { type: 'checkbox', id: cid, value: t.id });
      c.checked = !only || only === t.id;
      c.addEventListener('change', updateInsertUi);
      box.appendChild(el('div', { class: 'field check' }, c, el('label', { for: cid, text: `${t.name}${t.kind === 'video' ? ' (image et son)' : ' (son seulement)'}` })));
    }
  }
  function readTargets() { return [...document.querySelectorAll('#ins-targets input:checked')].map((c) => c.value); }

  function readInsertForm() {
    const v = (n) => (document.querySelector(`input[name="${n}"]:checked`) || {}).value;
    return {
      pos: v('ins-pos'), mode: v('ins-mode'), fadeIn: $('ins-fadein').value, fadeOut: $('ins-fadeout').value, xfade: $('ins-xfade').value,
      duck: $('ins-duck').checked, duckDb: $('ins-duck-db').value, fill: $('ins-fill').value, color: $('ins-color').value, image: ins.image, zoom: $('ins-zoom').value,
      targets: $('ins-targets') && $('ins-targets').childElementCount ? readTargets() : undefined,
    };
  }

  function writeInsertForm(st) {
    for (const rb of document.querySelectorAll('input[name="ins-pos"]')) rb.checked = rb.value === st.pos;
    for (const rb of document.querySelectorAll('input[name="ins-mode"]')) rb.checked = rb.value === st.mode;
    $('ins-fadein').value = String(st.fadeIn); $('ins-fadeout').value = String(st.fadeOut); $('ins-xfade').value = String(st.xfade);
    $('ins-duck').checked = !!st.duck; $('ins-duck-db').value = String(st.duckDb);
    $('ins-fill').value = st.fill; $('ins-color').value = st.color || '#8a2c0f'; $('ins-zoom').value = st.zoom || 'none';
    ins.image = st.image || '';
    $('ins-image-name').textContent = ins.image ? `Image : ${ins.image.split(/[\\/]/).pop()}` : 'Aucune image.';
  }

  function updateInsertUi() {
    const st = readInsertForm();
    const isVideo = ins.prepared ? ins.prepared.isVideo : ins.libItem ? ins.libItem.isVideo : (ins.editId && trackById(ins.editId) || {}).kind === 'video';
    $('ins-color-wrap').hidden = st.fill !== 'color';
    $('ins-image-wrap').hidden = st.fill !== 'image';
    $('ins-fill-set').hidden = !!isVideo;
    $('ins-targets-set').hidden = st.mode !== 'insert' || !!ins.editId;
    $('ins-xfade').disabled = st.mode !== 'insert' || !!ins.editId;
    $('ins-duck-db').disabled = !st.duck;
    $('ins-lib-name').disabled = !$('ins-save-lib').checked;
    const what = ins.prepared ? `« ${ins.prepared.track.name} » (${T.say(ins.prepared.duration)}, ${ins.prepared.isVideo ? 'vidéo' : 'son'})`
      : ins.libItem ? `le générique « ${ins.libItem.name} » (${T.say(ins.libItem.duration || 0)})` : null;
    $('ins-file-name').textContent = ins.editId ? `Réglages de « ${trackById(ins.editId).name} »` : what ? `Fichier : ${what}` : 'Aucun fichier choisi.';
    $('ins-go').disabled = !ins.editId && !what;
    $('ins-summary').textContent = ins.editId ? '' : what
      ? `${st.mode === 'insert' ? 'Insertion' : 'Superposition'} ${{ start: 'au début', head: `à ${T.say(playhead)}`, end: 'à la fin' }[st.pos]}${st.mode === 'insert' ? ' : la suite du montage sera décalée' : ' : joué PAR-DESSUS le montage, rien n\'est décalé'}.${st.mode === 'insert' && +st.xfade && st.pos !== 'end' ? ` Avec le fondu enchaîné, la fin du fichier chevauchera ${T.say(+st.xfade)} du montage.` : ''}`
      : '';
  }

  async function openInsert(opts = {}) {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    ins.prepared = null; ins.libItem = null; ins.editId = opts.edit || null;
    ins.lib = await studio.post.libList();
    const sel = $('ins-lib');
    sel.textContent = '';
    sel.appendChild(el('option', { value: '', text: ins.lib.length ? '— Aucun —' : '— La bibliothèque est vide —' }));
    for (const g of ins.lib) sel.appendChild(el('option', { value: g.id, text: `${g.name} (${T.say(g.duration || 0)}, ${g.isVideo ? 'vidéo' : 'son'})` }));
    let st = insertPrefs();
    if (opts.libId) {
      ins.libItem = ins.lib.find((g) => g.id === opts.libId) || null;
      sel.value = opts.libId;
      if (ins.libItem) st = { ...st, ...ins.libItem.settings };
    }
    if (ins.editId) {
      const t = trackById(ins.editId);
      const f = t.videoFill || {};
      st = { ...st, fadeIn: String(t.fadeIn || 0), fadeOut: String(t.fadeOut || 0), duck: !!(t.duck && t.duck.on), duckDb: String((t.duck && t.duck.db) || -12), fill: f.kind || 'black', color: f.color || '#8a2c0f', image: f.image || (f.imageRel ? f.imageRel : ''), zoom: f.zoom || 'none' };
    }
    if (opts.pos) st.pos = opts.pos;
    writeInsertForm(st);
    fillInsertTargets();
    $('ins-pos-head-label').textContent = `À la tête de lecture (${T.say(playhead)})`;
    for (const id of ['ins-source-set', 'ins-where', 'ins-how', 'ins-lib-set']) $(id).hidden = !!ins.editId;
    $('ins-title').textContent = ins.editId ? "Réglages de l'insertion" : 'Insérer un fichier';
    $('ins-go').textContent = ins.editId ? 'Appliquer' : 'Insérer';
    $('ins-save-lib').checked = false;
    $('ins-lib-name').value = '';
    ins.modeTouched = !!opts.libId;
    if (opts.prepared) { ins.prepared = opts.prepared; ins.libItem = null; }
    updateInsertUi();
    $('ins-dialog').showModal();
    (ins.editId ? $('ins-fadein') : $('ins-pick')).focus();
  }

  // Insère (ou superpose) un fichier déjà préparé. st.at : position imposée (temps du projet).
  function doInsert(prep, st) {
    const D = prep.duration;
    if (!(D > 0.05)) { announce(`« ${prep.track.name} » : durée du fichier introuvable, insertion annulée pour ne rien abîmer dans le montage. Réessayez dans un moment ; si le problème continue, envoyez le rapport de diagnostic.`, 'Durée introuvable : rien inséré.', true); return; }
    const end = sourceDuration();
    const X = st.at !== undefined ? st.at : st.pos === 'start' ? 0 : st.pos === 'end' ? end : T.toSource(playhead, project.cuts);
    const name = prep.track.name;
    const where = st.at !== undefined ? `à ${T.say(playhead)}` : { start: 'au début', head: `à ${T.say(playhead)}`, end: 'à la fin' }[st.pos];
    const label = st.mode === 'insert' ? `Insertion de « ${name} » ${where} (la suite est décalée)` : `Superposition de « ${name} » ${where}`;
    const id = prep.track.id || newTrackId();
    commit(label, (p) => {
      const tr = {
        ...prep.track, id, clip: true, included: true, fadeIn: +st.fadeIn || 0, fadeOut: +st.fadeOut || 0,
        duck: st.duck ? { on: true, db: +st.duckDb } : undefined,
        ...(st.gainDb !== undefined ? { gainDb: +st.gainDb || 0 } : {}),
        ...(st.sfx ? { sfx: st.sfx } : {}),
        videoFill: { kind: st.fill || 'black', color: st.color, image: st.image, imageRel: st.imageRel, zoom: st.zoom || 'none' },
      };
      if (st.mode === 'insert') tr.targets = (st.targets || p.tracks.filter((x) => !T.isAnchored(x) && x.included !== false).map((x) => x.id)).slice();
      if (tr.kind === 'video') tr.mixAudio = true;
      if (st.mode === 'insert') {
        const xf = +st.xfade || 0;
        const cs = st.pos === 'start' || X <= 0 ? 0 : Math.min(xf, D / 3);
        const ce = st.pos === 'end' && st.at === undefined ? 0 : Math.min(xf, D / 3);
        const len = Math.max(0.01, D - cs - ce);
        T.shiftProject(p, X, len);
        p.gaps = [...(p.gaps || []), { id: 'g' + id, s: X, e: X + len, fadeOut: cs, fadeIn: ce, clipId: id }].sort((a, b) => a.s - b.s);
        tr.anchor = X - cs;
        tr.fadeIn = Math.max(tr.fadeIn, cs);
        tr.fadeOut = Math.max(tr.fadeOut, ce);
      } else {
        tr.anchor = st.pos === 'end' && st.at === undefined ? Math.max(0, end - D) : X;
      }
      p.tracks.push(tr);
    }, { brief: st.mode === 'insert' ? 'Inséré.' : 'Superposé.' });
    ensureAnalyses();
    rebuildLanes();
  }

  async function confirmInsert() {
    const st = readInsertForm();
    if (ins.editId) {
      const t = trackById(ins.editId);
      commit(`Réglages de « ${t.name} »`, (p) => {
        const x = p.tracks.find((y) => y.id === t.id);
        x.fadeIn = +st.fadeIn; x.fadeOut = +st.fadeOut;
        // Le fondu enchaîné d'une insertion reste au moins aussi long que son chevauchement.
        const g = (p.gaps || []).find((y) => y.clipId === t.id);
        if (g) { x.fadeIn = Math.max(x.fadeIn, g.fadeOut || 0); x.fadeOut = Math.max(x.fadeOut, g.fadeIn || 0); }
        x.duck = st.duck ? { on: true, db: +st.duckDb } : undefined;
        x.videoFill = { ...(x.videoFill || {}), kind: st.fill, color: st.color, image: st.image || (x.videoFill || {}).image, zoom: st.zoom };
      });
      rebuildLanes();
      return;
    }
    prefs.insert = { ...st };
    savePrefs();
    let prep = ins.prepared;
    if (!prep && ins.libItem) {
      prep = await studio.post.insertPrepare(ins.libItem.file);
      if (!prep.ok) { announce('Insertion impossible : ' + prep.message, null, true); return; }
      prep.track.name = ins.libItem.name;
    }
    if (!prep) return;
    if ($('ins-save-lib').checked && ins.prepared) {
      const name = $('ins-lib-name').value.trim() || prep.track.name;
      const res = await studio.post.libAdd(name, { mode: st.mode, fadeIn: st.fadeIn, fadeOut: st.fadeOut, xfade: st.xfade, duck: st.duck, duckDb: st.duckDb, fill: st.fill, color: st.color, image: st.image }, prep.source);
      if (res.ok) announce(`« ${name} » ajouté à la bibliothèque de génériques.`);
    }
    doInsert(prep, st);
  }

  function removeInsertion(id) {
    const t = trackById(id);
    if (!t) return;
    stopPlayback(true);
    commit(`Suppression de « ${t.name} »`, (p) => {
      const g = (p.gaps || []).find((x) => x.clipId === id);
      p.tracks = p.tracks.filter((x) => x.id !== id);
      if (g) {
        const L = g.e - g.s;
        p.gaps = p.gaps.filter((x) => x !== g);
        // Ce qui était dans le passage inséré disparaît avec lui.
        p.cuts = (p.cuts || []).map((c) => ({ s: c.s < g.s ? c.s : Math.max(c.s, g.e), e: c.e > g.e ? c.e : Math.min(c.e, g.s) })).filter((c) => c.e > c.s + 1e-6);
        p.markers = (p.markers || []).map((m) => (m.src > g.s && m.src < g.e ? { ...m, src: g.s } : m));
        T.shiftProject(p, g.e, -L);
      }
    });
    if (sel && sel.lane === id) sel = null;
    rebuildLanes();
    focusBody('master');
  }

  // ---------- Passages insérés : déplacer, changer de mode, transformer une piste ----------
  // Retire le passage d'un fichier inséré (la suite revient en place) sans retirer la piste.
  function liftGapIn(p, id) {
    const g = (p.gaps || []).find((x) => x.clipId === id);
    if (!g) return null;
    const L = g.e - g.s;
    p.gaps = p.gaps.filter((x) => x !== g);
    p.cuts = T.normalize(T.subtract(p.cuts || [], g.s, g.e));
    p.markers = (p.markers || []).map((m) => (m.src > g.s && m.src < g.e ? { ...m, src: g.s } : m));
    T.shiftProject(p, g.e, -L);
    return { len: L, cs: g.fadeOut || 0, ce: g.fadeIn || 0, at: g.s };
  }
  // Place un passage inséré de durée totale D en X (temps du projet) : tout ce qui suit est décalé.
  function dropGapIn(p, tr, X, D, cs, ce) {
    const c0 = X <= 1e-6 ? 0 : cs;
    const len = Math.max(0.01, D - c0 - ce);
    T.shiftProject(p, X, len);
    p.gaps = [...(p.gaps || []), { id: 'g' + tr.id + Date.now().toString(36), s: X, e: X + len, fadeOut: c0, fadeIn: ce, clipId: tr.id }].sort((a, b) => a.s - b.s);
    tr.anchor = X - c0;
    if (!tr.targets) tr.targets = p.tracks.filter((x) => !T.isAnchored(x) && x.included !== false && x.id !== tr.id).map((x) => x.id);
  }
  const clipFullDur = (t) => { const m = videoMedia.get(t.id); return (m && m.duration) || fileDur(t); };
  const gapName = (g) => { const t = g && trackById(g.clipId); return t ? t.name : 'passage inséré'; };

  // Déplace un passage inséré : 'start', 'end', 'head', 'before:<id>' ou 'after:<id>'.
  function moveInsertion(id, where) {
    const t = trackById(id);
    if (!t || clipKind(t) !== 'inséré') return;
    const D = clipFullDur(t);
    if (!(D > 0.05)) { announce(`Durée de « ${t.name} » encore inconnue : réessayez dans un moment.`, null, true); return; }
    const headSrc = T.toSource(playhead, project.cuts);
    const other = where.includes(':') ? trackById(where.split(':')[1]) : null;
    const said = { start: 'tout au début', end: 'à la fin', head: `à ${T.say(playhead)}` }[where] || (where.startsWith('before:') ? `juste avant « ${other ? other.name : '?'} »` : `juste après « ${other ? other.name : '?'} »`);
    stopPlayback(true);
    commit(`« ${t.name} » déplacé ${said}`, (p) => {
      const tr = p.tracks.find((x) => x.id === id);
      const old = liftGapIn(p, id);
      let X;
      if (where === 'start') X = 0;
      else if (where === 'end') X = sourceDuration();
      else if (where === 'head') X = Math.max(0, headSrc - (headSrc > old.at ? old.len : 0));
      else {
        const g = (p.gaps || []).find((x) => x.clipId === where.split(':')[1]);
        X = g ? (where.startsWith('before:') ? g.s : g.e) : 0;
      }
      dropGapIn(p, tr, X, D, old.cs, old.ce);
    }, { brief: 'Déplacé.' });
    rebuildLanes();
  }

  // Inséré (décale la suite) ↔ superposé (par-dessus, sans rien décaler), sans supprimer.
  function toggleClipMode(id) {
    const t = trackById(id);
    if (!t || !T.isAnchored(t)) return;
    const D = clipFullDur(t);
    if (clipKind(t) === 'inséré') {
      stopPlayback(true);
      commit(`« ${t.name} » passe en superposé : la suite revient en place`, (p) => {
        const tr = p.tracks.find((x) => x.id === id);
        const old = liftGapIn(p, id);
        tr.anchor = old.at - old.cs;
      }, { brief: 'Superposé.' });
    } else {
      if (!(D > 0.05)) { announce(`Durée de « ${t.name} » encore inconnue : réessayez dans un moment.`, null, true); return; }
      stopPlayback(true);
      commit(`« ${t.name} » passe en inséré : la suite est décalée de ${T.say(D)}`, (p) => {
        const tr = p.tracks.find((x) => x.id === id);
        dropGapIn(p, tr, Math.max(0, tr.anchor), D, 0, 0);
      }, { brief: 'Inséré.' });
    }
    rebuildLanes();
  }

  // Une piste ajoutée comme « enregistrement de la séance » (intro ajoutée par erreur avec
  // « Ajouter des fichiers ») devient un passage inséré, au début, à la fin ou à la tête de lecture.
  function transformToInsertion(id, where) {
    const t = trackById(id);
    if (!t || T.isAnchored(t)) return;
    const D = clipFullDur(t);
    if (!(D > 0.05)) { announce(`Durée de « ${t.name} » encore inconnue : réessayez quand la piste est prête.`, null, true); return; }
    const X0 = where === 'start' ? 0 : where === 'end' ? null : T.toSource(playhead, project.cuts);
    stopPlayback(true);
    commit(`« ${t.name} » transformée en passage inséré ${{ start: 'au début', end: 'à la fin' }[where] || `à ${T.say(playhead)}`} (la suite est décalée)`, (p) => {
      const tr = p.tracks.find((x) => x.id === id);
      delete tr.offset;
      tr.silences = [];
      delete tr.denoise;
      tr.clip = true;
      tr.included = true;
      if (tr.kind === 'video') tr.mixAudio = true;
      tr.fadeIn = tr.fadeIn || 0; tr.fadeOut = tr.fadeOut || 0;
      tr.videoFill = tr.videoFill || { kind: 'black' };
      tr.targets = p.tracks.filter((x) => !T.isAnchored(x) && x.included !== false && x.id !== id).map((x) => x.id);
      tr.anchor = -1e9; // provisoire : hors du calcul de la fin et du décalage
      const X = X0 === null ? sourceDuration() : X0;
      dropGapIn(p, tr, X, D, 0, 0);
    }, { brief: 'Transformée en insertion.' });
    rebuildLanes();
  }

  // Retire une piste du projet (le fichier reste sur le disque) ; annulable.
  function removeTrack(id) {
    const t = trackById(id);
    if (!t) return;
    if (clipKind(t) === 'inséré') { removeInsertion(id); return; }
    stopPlayback(true);
    commit(`Piste « ${t.name} » retirée du projet (le fichier reste sur le disque)`, (p) => {
      p.tracks = p.tracks.filter((x) => x.id !== id);
      for (const x of p.tracks) if (x.targets) x.targets = x.targets.filter((y) => y !== id);
      if (p.previewTrack === id) delete p.previewTrack;
    }, { brief: 'Piste retirée.' });
    if (sel && sel.lane === id) sel = null;
    rebuildLanes();
    focusBody('master');
  }

  // « Ajouter des fichiers » : on demande d'abord ce que c'est, pour ne pas confondre un
  // enregistrement de la séance (qui démarre avec les autres pistes) et une vidéo à placer.
  function askAddKind() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    $('addkind-dialog').showModal();
    $('addkind-insert').focus();
  }

  function moveClipToHead(id) {
    const t = trackById(id);
    if (!t || clipKind(t) !== 'superposé') return;
    const X = T.toSource(playhead, project.cuts);
    commit(`« ${t.name} » déplacé à ${T.say(playhead)}`, (p) => { p.tracks.find((x) => x.id === id).anchor = X; });
  }

  // ---------- Bibliothèque de génériques ----------
  async function openLibrary() {
    renderLibrary(await studio.post.libList());
    $('lib-dialog').showModal();
    announce('Bibliothèque de génériques.');
  }

  function renderLibrary(list) {
    const ul = $('lib-list');
    ul.textContent = '';
    $('lib-empty').hidden = list.length > 0;
    for (const g of list) {
      const s0 = { ...DEFAULT_INSERT, ...(g.settings || {}) };
      const desc = `${T.say(g.duration || 0)}, ${g.isVideo ? 'vidéo' : 'son'}, ${s0.mode === 'insert' ? 'inséré (décale la suite)' : 'superposé'}${+s0.xfade ? `, fondu enchaîné ${s0.xfade.replace('.', ',')} s` : ''}${s0.duck ? ', baisse quand on parle' : ''}`;
      const quick = (pos, text) => el('button', { type: 'button', text, 'aria-label': `${text} : ${g.name}`, on: { click: () => quickInsert(g, pos) } });
      const modeId = `lib-mode-${g.id}`;
      const modeSel = el('select', { id: modeId, on: { change: async () => {
        const settings = { ...(g.settings || {}), mode: modeSel.value };
        renderLibrary(await studio.post.libUpdate(g.id, { settings }));
        announce(`« ${g.name} » : ${modeSel.value === 'insert' ? 'inséré (placé avant, décale la suite)' : 'superposé (par-dessus, sans rien décaler)'}.`);
      } } }, el('option', { value: 'insert', text: 'Insérer : placé avant, décale la suite (intro, générique)' }), el('option', { value: 'overlay', text: 'Superposer : par-dessus, sans rien décaler (musique de fond)' }));
      modeSel.value = s0.mode === 'overlay' ? 'overlay' : 'insert';
      ul.appendChild(el('li', {},
        el('h3', { text: g.name }),
        el('p', { class: 'help', text: desc }),
        el('div', { class: 'field' }, el('label', { for: modeId, text: `Comment insérer « ${g.name} »` }), modeSel),
        el('div', { class: 'actions' },
          quick('start', 'Insérer au début'), quick('head', 'Insérer à la tête de lecture'), quick('end', 'Insérer à la fin'),
          el('button', { type: 'button', text: 'Autres réglages…', 'aria-label': `Insérer ${g.name} avec d'autres réglages`, on: { click: () => { $('lib-dialog').close(); openInsert({ libId: g.id }); } } }),
          g.studio ? el('button', { type: 'button', text: 'Modifier dans le Studio de générique', 'aria-label': `Modifier ${g.name} dans le Studio de générique`, on: { click: () => { $('lib-dialog').close(); openCreditsStudio(g); } } }) : null,
          el('button', { type: 'button', text: 'Retirer', 'aria-label': `Retirer ${g.name} de la bibliothèque`, on: { click: async () => { renderLibrary(await studio.post.libRemove(g.id)); announce(`« ${g.name} » retiré de la bibliothèque.`); } } }))));
    }
  }

  async function quickInsert(g, pos) {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    $('lib-dialog').close();
    const prep = await studio.post.insertPrepare(g.file);
    if (!prep.ok) { announce('Insertion impossible : ' + prep.message, null, true); return; }
    prep.track.name = g.name;
    doInsert(prep, { ...DEFAULT_INSERT, ...(g.settings || {}), pos });
  }

  async function addToLibrary() {
    const name = $('lib-new-name').value.trim();
    const res = await studio.post.libAdd(name, { mode: 'insert', fadeIn: '0', fadeOut: '0', xfade: '0' });
    if (!res.ok) { if (!res.canceled) announce('Ajout impossible : ' + res.message, null, true); return; }
    $('lib-new-name').value = '';
    renderLibrary(res.list);
    announce(`« ${res.item.name} » ajouté à la bibliothèque. Réglages par défaut : inséré (placé avant, décale la suite), sans fondu ; modifiables ci-dessous ou avec « Autres réglages ».`);
  }

  // ---------- Voix off ----------
  let vo = null;
  const DEFAULT_VOICE = { mode: 'overlay', listen: false, filter: true };

  async function openVoiceOver(opts = {}) {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    const vp = { ...DEFAULT_VOICE, ...(prefs.voice || {}) };
    $('vo-ad').checked = opts.ad !== undefined ? !!opts.ad : !!vp.ad;
    for (const rb of document.querySelectorAll('input[name="vo-mode"]')) rb.checked = rb.value === vp.mode;
    $('vo-listen').checked = !!vp.listen;
    $('vo-filter').checked = !!vp.filter;
    $('vo-at').textContent = T.say(playhead);
    $('vo-status').textContent = '00:00:00';
    const micSel = $('vo-mic');
    micSel.textContent = '';
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
      devs.forEach((d, i) => micSel.appendChild(el('option', { value: d.deviceId, text: d.label || `Micro ${i + 1}` })));
      const want = vp.mic || window.__postMicId;
      if (want && devs.some((d) => d.deviceId === want)) micSel.value = want;
    } catch (e) { /* liste indisponible : micro par défaut */ }
    $('vo-start').disabled = false;
    $('vo-stop').disabled = true;
    $('vo-dialog').showModal();
    $('vo-start').focus();
  }

  async function startVoice() {
    const mode = document.querySelector('input[name="vo-mode"]:checked').value;
    prefs.voice = { mode, listen: $('vo-listen').checked, filter: $('vo-filter').checked, mic: $('vo-mic').value, ad: $('vo-ad').checked };
    savePrefs();
    const n = tracks().filter((t) => /^Voix off/.test(t.name)).length + 1;
    const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '-');
    const rel = `voix-off/Voix off ${n} - ${stamp}_brut.wav`;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: $('vo-mic').value ? { exact: $('vo-mic').value } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
      const ctx = new AudioContext({ sampleRate: RATE });
      await ctx.audioWorklet.addModule('capture-worklet.js');
      const src = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'capture');
      const mute = ctx.createGain();
      mute.gain.value = 0;
      src.connect(node); node.connect(mute); mute.connect(ctx.destination);
      const writer = await studio.post.wavOpen(rel, RATE);
      const rec = { ctx, stream, node, writer, rel, n, mode, start: -1, frames: 0, X: T.toSource(playhead, project.cuts), headAt: playhead, writes: [], closed: false };
      vo = rec;
      node.port.onmessage = (e) => {
        if (rec.closed) return;
        const { frame, data } = e.data;
        if (rec.start < 0) rec.start = frame;
        rec.writes.push(studio.post.wavWrite(writer, data, frame - rec.start));
        rec.frames = Math.max(rec.frames, frame - rec.start + data.length);
      };
      rec.timer = setInterval(() => { $('vo-status').textContent = T.clock(rec.frames / RATE).slice(0, 8); }, 250);
      $('vo-start').disabled = true;
      $('vo-stop').disabled = false;
      $('vo-stop').focus();
      beep('marker');
      if ($('vo-listen').checked) { focusLane = 'master'; startPlayback(); }
      announce('Enregistrement de la voix off en cours. Bouton « Arrêter et placer la voix off » pour terminer.', 'Enregistrement.');
      studio.post.log('voix off : enregistrement démarré');
    } catch (e) {
      announce('Impossible d\'utiliser le micro : ' + e.message, null, true);
    }
  }

  async function stopVoice(place) {
    if (!vo) return;
    const v = vo;
    vo = null;
    clearInterval(v.timer);
    try { v.node.port.postMessage('flush'); } catch (e) { /* déjà arrêté */ }
    await new Promise((r) => setTimeout(r, 200));
    v.closed = true;
    for (const tr of v.stream.getTracks()) tr.stop();
    try { await v.ctx.close(); } catch (e) { /* déjà fermé */ }
    stopPlayback(true);
    await Promise.all(v.writes);
    await studio.post.wavClose(v.writer);
    $('vo-start').disabled = false;
    $('vo-stop').disabled = true;
    const D = v.frames / RATE;
    if (!place || D < 0.2) { announce(place ? 'Voix off trop courte : rien n\'a été placé.' : 'Enregistrement abandonné.'); return; }
    if ($('vo-dialog').open) $('vo-dialog').close();
    const isAd = $('vo-ad').checked;
    const track = { id: newTrackId(), kind: 'audio', name: isAd ? `Audiodescription ${v.n}` : `Voix off ${v.n}`, ad: isAd || undefined, file: v.rel, view: prefs.view || 'wave', gainDb: 0, silences: [], included: true };
    if (prefs.voice && prefs.voice.filter) {
      announce(`Voix off de ${T.say(D)} enregistrée. Création de la version filtrée…`);
      const res = await studio.post.denoiseVoice(v.rel);
      if (res.ok) { track.variants = { brut: v.rel, filtre: res.filtre }; track.variant = 'filtre'; track.file = res.filtre; }
    }
    doInsert({ track, duration: D }, { ...DEFAULT_INSERT, mode: v.mode, at: v.X });
    studio.post.log(`voix off placée : ${T.say(D)}`);
  }

  // ---------- Synchronisation et décalage ----------
  function envelope(a, rate) {
    const per = a.meta.peaksPerSec / rate;
    const n = Math.floor(a.meta.nPeaks / per);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let m = 0;
      const b0 = Math.floor(i * per), b1 = Math.floor((i + 1) * per);
      for (let b = b0; b < b1; b++) m = Math.max(m, -a.peaks[b * 2], a.peaks[b * 2 + 1]);
      out[i] = m / 32767;
    }
    return out;
  }

  function referenceEnvelope(list, rate, total) {
    const ref = new Float32Array(Math.ceil(total * rate) + 1);
    for (const r of list) {
      const a = analyses.get(r.file);
      if (!a || !a.meta) continue;
      const env = envelope(a, rate);
      for (const pc of T.trackPieces(r, 0, total, gaps(), a.meta.duration)) {
        const i0 = Math.round(pc.s0 * rate), f0 = Math.round(pc.f0 * rate), n = Math.round((pc.s1 - pc.s0) * rate);
        for (let i = 0; i < n && i0 + i < ref.length && f0 + i < env.length; i++) ref[i0 + i] += env[f0 + i];
      }
    }
    return ref;
  }

  function openSync(id) {
    const t = trackById(id);
    if (!t) { announce('Allez d\'abord sur la timeline de la piste à synchroniser (flèches haut et bas).'); return; }
    syncTarget = id;
    const sel2 = $('sync-ref');
    sel2.textContent = '';
    sel2.appendChild(el('option', { value: 'master', text: 'Toutes les autres pistes de la timeline générale' }));
    for (const x of visibleTracks()) if (x.id !== id) sel2.appendChild(el('option', { value: x.id, text: x.name }));
    $('sync-title').textContent = `Synchroniser « ${t.name} »`;
    const anchored = T.isAnchored(t);
    $('sync-help').textContent = `L'app compare le son de « ${t.name} » avec la référence choisie et le cale au bon endroit (précision d'environ 5 millièmes de seconde). Utile pour un enregistrement fait à part (téléphone d'un invité) ou une vidéo légèrement décalée de son son.`;
    $('sync-manual').labels[0].textContent = anchored ? 'Ou position du début, en secondes dans le projet' : 'Ou décalage en secondes (positif : plus tard ; négatif : plus tôt)';
    $('sync-manual').value = anchored ? t.anchor.toFixed(3) : (t.offset || 0).toFixed(3);
    $('sync-dialog').showModal();
    sel2.focus();
  }
  let syncTarget = null;

  async function runSync(id, refId) {
    const t = trackById(id);
    const a = analyses.get(t.file);
    if (!a || !a.meta) { announce('Attendez la fin de l\'analyse de la piste.'); return; }
    announce(`Synchronisation de ${t.name} en cours…`);
    await new Promise((r) => setTimeout(r, 50));
    const refs = refId === 'master' ? masterTracks().filter((x) => x.id !== id) : [trackById(refId)];
    const total = Math.max(sourceDuration(), 1);
    const coarse = 50;
    const res = AutoSync.findOffset(referenceEnvelope(refs, coarse, total), envelope(a, coarse), coarse);
    // Affinage à 200 points par seconde autour du résultat.
    const fine = 200;
    const ref = referenceEnvelope(refs, fine, total);
    const sig = envelope(a, fine);
    let best = -Infinity, bestLag = res.lag;
    for (let d = -12; d <= 12; d++) {
      const lag = res.lag + d / fine;
      const k0 = Math.round(lag * fine);
      let acc = 0;
      for (let i = 0; i < sig.length; i += 2) { const j = i + k0; if (j >= 0 && j < ref.length) acc += Math.log10(sig[i] + 1e-4) * Math.log10(ref[j] + 1e-4); }
      if (acc > best) { best = acc; bestLag = lag; }
    }
    const sure = res.confidence >= 1.3;
    const anchored = T.isAnchored(t);
    const label = `Synchronisation automatique de « ${t.name} »${anchored ? ` : début à ${T.say(bestLag, 2)}` : ` : décalage de ${bestLag >= 0 ? '+' : ''}${bestLag.toFixed(3).replace('.', ',')} s`}`;
    commit(label, (p) => {
      const x = p.tracks.find((y) => y.id === id);
      if (anchored) x.anchor = Math.max(0, bestLag);
      else x.offset = bestLag - T.gapsBefore(bestLag, p.gaps || []);
    }, { brief: 'Synchronisé.' });
    if (!sure) setTimeout(() => announce('Attention : résultat incertain (les deux sons se ressemblent peu). Écoutez pour vérifier ; « Annuler » revient en arrière.', null, true), 1500);
  }

  function applyManualShift(id, value) {
    const t = trackById(id);
    if (!t || !Number.isFinite(value)) return;
    const anchored = T.isAnchored(t);
    commit(anchored ? `« ${t.name} » placé à ${T.say(value, 2)}` : `Décalage de « ${t.name} » : ${value >= 0 ? '+' : ''}${value.toFixed(3).replace('.', ',')} s`, (p) => {
      const x = p.tracks.find((y) => y.id === id);
      if (anchored) x.anchor = Math.max(0, value); else x.offset = value;
    });
  }

  // ---------- Traitements ----------
  let fxTarget = null;
  function fxText(fx) {
    if (!fx) return 'aucun';
    const parts = [];
    if (fx.preset && fx.preset !== 'none') parts.push({ warm: 'voix plus chaude', clear: 'voix plus claire', radio: 'voix radio' }[fx.preset]);
    if (fx.deess) parts.push('sifflantes réduites');
    if (fx.hum && fx.hum !== 'off') parts.push(`ronflement ${fx.hum} Hz supprimé`);
    if (fx.declick) parts.push('clics supprimés');
    return parts.length ? parts.join(', ') : 'aucun';
  }

  function openFx(id) {
    const t = trackById(id);
    if (!t) { announce('Allez d\'abord sur la timeline d\'une piste (flèches haut et bas).'); return; }
    fxTarget = id;
    const fx = t.fx || prefs.fxLast || {};
    $('fx-title').textContent = `Traitements de « ${t.name} »`;
    $('fx-preset').value = fx.preset || 'none';
    $('fx-deess').checked = !!fx.deess;
    $('fx-hum').value = fx.hum || 'off';
    $('fx-declick').checked = !!fx.declick;
    $('fx-all').checked = false;
    $('fx-dialog').showModal();
    $('fx-preset').focus();
  }

  function applyFx() {
    const t = trackById(fxTarget);
    if (!t) return;
    const fx = { preset: $('fx-preset').value, deess: $('fx-deess').checked, hum: $('fx-hum').value, declick: $('fx-declick').checked };
    prefs.fxLast = fx;
    savePrefs();
    const all = $('fx-all').checked;
    const isVoice = (x) => x.kind === 'audio' && (!x.clip || !!x.variants);
    commit(`Traitements de ${all ? 'toutes les voix' : `« ${t.name} »`} : ${fxText(fx)}`, (p) => {
      for (const x of p.tracks) if (x.id === t.id || (all && isVoice(x))) x.fx = fx;
    });
  }

  // ---------- Intensité du filtre anti-bruit ----------
  function denoiseTargets(r) {
    return (r.lane === 'master' ? visibleTracks() : [trackById(r.lane)]).filter((t) => t && t.variants && t.variants.filtre && t.variants.brut);
  }

  function openDenoise() {
    const r = needSelection();
    if (!r) return;
    const targets = denoiseTargets(r);
    if (!targets.length) { announce('Le réglage du filtre demande une piste qui a une version brute et une version filtrée (pistes de séance, voix off).', null, true); return; }
    const src = T.toSource(r.a, project.cuts);
    const t0 = targets[0];
    const z = (t0.denoise || []).find((x) => src >= x.s && src < x.e);
    const cur = Math.round((z ? z.amount : t0.variant === 'brut' ? 0 : 1) * 100);
    $('dn-amount').value = cur;
    $('dn-out').textContent = cur + ' %';
    $('dn-amount').setAttribute('aria-valuetext', cur + ' %');
    $('dn-help').textContent = `Sur la sélection de ${T.say(r.b - r.a)}, pour ${targets.map((t) => t.name).join(', ')} : 0 % = son brut, 100 % = filtre complet. Le reste de la piste ne change pas.`;
    $('dn-dialog').showModal();
    $('dn-amount').focus();
  }

  function applyDenoise(reset) {
    const r = selectionRange();
    if (!r) return;
    const targets = denoiseTargets(r);
    const amount = +$('dn-amount').value;
    commit(reset ? 'Filtre anti-bruit d\'origine sur la sélection' : `Filtre anti-bruit à ${amount} % sur la sélection`, (p) => {
      for (const t of p.tracks) {
        if (!targets.some((x) => x.id === t.id)) continue;
        t.denoise = T.removeRanges(t.denoise || [], r.a, r.b, p.cuts);
        if (!reset) t.denoise = T.addRanges(t.denoise, r.a, r.b, p.cuts, { kind: 'a' + amount, amount: amount / 100 });
      }
    });
  }

  // ---------- Écoute avant / après ----------
  function toggleCompare() {
    compareBefore = !compareBefore;
    $('post-compare').setAttribute('aria-pressed', String(compareBefore));
    setIb($('post-compare'), compareBefore ? "Écoute : avant (son d'origine) — revenir à l'après (C)" : 'Écouter sans les traitements (C)');
    announce(compareBefore ? 'Écoute « avant » : son d\'origine, sans traitements, silences ni filtre réglé.' : 'Écoute « après » : avec tous les traitements.', compareBefore ? 'Avant.' : 'Après.');
    if (playing) startPlayback({ reverse, speed });
  }

  function initStep4() {
    $('post-insert').addEventListener('click', () => openInsert());
    $('post-voiceover').addEventListener('click', openVoiceOver);
    $('post-compare').addEventListener('click', toggleCompare);
    $('ins-pick').addEventListener('click', async () => {
      const res = await studio.post.insertPrepare();
      if (!res.ok) { if (!res.canceled) announce('Fichier impossible à utiliser : ' + res.message, null, true); return; }
      ins.prepared = res; ins.libItem = null; $('ins-lib').value = '';
      $('ins-lib-name').value = res.track.name;
      updateInsertUi();
      announce(`Fichier choisi : ${res.track.name}, ${T.say(res.duration)}.`);
    });
    $('ins-lib').addEventListener('change', () => {
      ins.libItem = ins.lib.find((g) => g.id === $('ins-lib').value) || null;
      if (ins.libItem) {
        ins.prepared = null;
        const before = readInsertForm();
        writeInsertForm({ ...before, ...ins.libItem.settings, pos: before.pos });
        const after = readInsertForm();
        const said = { insert: 'Insérer (placé avant, décale la suite)', overlay: 'Superposer (par-dessus, sans rien décaler)' };
        if (after.mode !== before.mode) announce(`Réglages de « ${ins.libItem.name} » repris. Attention : « Comment » est maintenant « ${said[after.mode]} ».`, null, true);
        else announce(`Réglages de « ${ins.libItem.name} » repris : ${said[after.mode]}.`);
        ins.modeTouched = true;
      }
      updateInsertUi();
    });
    $('ins-image-pick').addEventListener('click', async () => {
      const f = await studio.post.pickCover();
      if (f) { ins.image = f; $('ins-image-name').textContent = `Image : ${f.split(/[\\/]/).pop()}`; announce('Image choisie.'); }
    });
    for (const elx of document.querySelectorAll('#ins-form input, #ins-form select')) elx.addEventListener('change', updateInsertUi);
    $('ins-dialog').addEventListener('close', () => { if ($('ins-dialog').returnValue === 'ok') confirmInsert(); else focusBody(focusLane); });
    $('lib-add').addEventListener('click', addToLibrary);
    $('lib-studio').addEventListener('click', () => { $('lib-dialog').close(); openCreditsStudio('new'); });
    $('addkind-dialog').addEventListener('close', () => {
      const rv = $('addkind-dialog').returnValue;
      if (rv === 'insert') openInsert();
      else if (rv === 'session') addFiles();
      else focusBody(focusLane);
    });
    for (const rb of document.querySelectorAll('input[name="ins-mode"]')) rb.addEventListener('change', () => { ins.modeTouched = true; });
    for (const rb of document.querySelectorAll('input[name="ins-pos"]')) rb.addEventListener('change', () => {
      // Au début ou à la fin, on place AVANT ou APRÈS : « Insérer » est proposé, sauf choix fait ici.
      const pos = (document.querySelector('input[name="ins-pos"]:checked') || {}).value;
      if ((pos === 'start' || pos === 'end') && !ins.modeTouched && !ins.editId && $('ins-mode-overlay').checked) {
        $('ins-mode-insert').checked = true;
        announce('« Comment » passe sur « Insérer » : le fichier sera placé ' + (pos === 'start' ? 'avant' : 'après') + ' le montage. Choisissez « Superposer » pour une musique de fond.');
        updateInsertUi();
      }
    });
    $('vo-start').addEventListener('click', startVoice);
    $('vo-stop').addEventListener('click', () => stopVoice(true));
    $('vo-cancel').addEventListener('click', () => { if (vo) stopVoice(false); $('vo-dialog').close(); });
    $('vo-dialog').addEventListener('close', () => { if (vo) stopVoice(false); focusBody(focusLane); });
    $('fx-dialog').addEventListener('close', () => { if ($('fx-dialog').returnValue === 'ok') applyFx(); focusBody(focusLane); });
    $('dn-amount').addEventListener('input', () => { const v = $('dn-amount').value; $('dn-out').textContent = v + ' %'; $('dn-amount').setAttribute('aria-valuetext', v + ' %'); });
    $('dn-dialog').addEventListener('close', () => { const rv = $('dn-dialog').returnValue; if (rv === 'ok' || rv === 'reset') applyDenoise(rv === 'reset'); focusBody(focusLane); });
    $('sync-dialog').addEventListener('close', () => {
      const rv = $('sync-dialog').returnValue;
      if (rv === 'auto') runSync(syncTarget, $('sync-ref').value);
      else if (rv === 'manual') applyManualShift(syncTarget, parseFloat(String($('sync-manual').value).replace(',', '.')));
      focusBody(focusLane);
    });
  }

  // ======================= Étape 5 : traitement de l'image =======================
  // Tout est rangé dans project.vfx (temps du projet) ; rien n'est appliqué tant qu'on ne l'a pas choisi.
  const V = () => (project && project.vfx) || {};
  const camSet = (id) => (V().cams || {})[id] || {};
  const camList = () => videoTracks().filter((t) => !T.isAnchored(t) && videoMedia.has(t.id));
  const tlOf = (S) => T.toTimeline(S, project.cuts).t;
  const sOf = (t) => T.toSource(t, project.cuts);
  const selParts = () => { const r = selectionRange(); return r ? T.segments(r.a, r.b, project.cuts).map((g) => ({ s: g.src0, e: g.src1 })) : []; };
  const bgText = { blur: 'arrière-plan flouté', image: 'arrière-plan remplacé par une image', color: 'arrière-plan remplacé par une couleur' };
  const multicamOn = () => !!(V().multicam && V().multicam.on && (V().multicam.cams || []).length);

  function shotAt(S) {
    const mc = V().multicam;
    if (!multicamOn()) return null;
    let cam = null;
    for (const sh of mc.shots || []) { if (sh.s <= S + 1e-6) cam = sh.cam; else break; }
    return cam || (mc.cams || [])[0];
  }
  const camName = (id) => (id === 'grid' ? 'tout le monde (grille)' : (trackById(id) || {}).name || id);

  // Description complète de l'image pour l'export, l'aperçu et la miniature.
  function videoSpec(mainId, extra = {}) {
    const v = V();
    const cams = {};
    for (const t of camList()) {
      const m = videoMedia.get(t.id);
      const c = camSet(t.id);
      cams[t.id] = { videoRel: t.video, offset: t.offset || 0, duration: m.duration, w: m.w, h: m.h, adj: c.adj, bg: c.bg && c.bg.mode && c.bg.mode !== 'none' ? { ...c.bg, imageRel: c.bg.image } : null };
    }
    const useMc = extra.multicam && multicamOn();
    const mc = v.multicam || {};
    const id = useMc ? (mc.cams || [])[0] : mainId;
    const main = trackById(id);
    const m = videoMedia.get(id);
    const out = {
      videoRel: main.video, trackId: id, fps: m.fps, width: m.w, height: m.h, duration: m.duration, offset: main.offset || 0,
      gapFills: gapFills(id), cams,
      shots: useMc ? (mc.shots || []) : [], grid: useMc ? mc.cams : [],
      overlays: (v.overlays || []).map((o) => ({ ...o, kind: o.kind === 'pip' ? 'pip' : 'png', rel: o.kind === 'pip' ? undefined : (o.png || o.image) })),
      logo: v.logo && v.logo.on && v.logo.image ? { ...v.logo, rel: v.logo.image } : null,
      transition: v.transition, fade: v.fade, speed: v.speed || [], joinTr: joinTrMap(),
      effects: (v.effects || []).filter((z) => z.on !== false).map((z) => ({ ...z, params: { ...(z.params || {}) } })),
      anims: (v.anims || []).filter((z) => z.on !== false).map((z) => ({ ...z })),
    };
    delete extra.multicam;
    return { ...out, ...extra };
  }

  // ---------- Studios de miniature et de générique ----------
  let studios = null;
  function studioApi() {
    return {
      el, decorate,
      announce: (m, urgent) => announce(m, null, !!urgent),
      beep,
      prefs: () => prefs,
      setPref: (k, v) => { prefs[k] = v; savePrefs(); },
      title: () => (project && project.exportMeta && project.exportMeta.title) || (project ? defaultTitle() : ''),
      durText: () => { const d = Math.round(duration()); const h = Math.floor(d / 3600), m = Math.floor((d % 3600) / 60), sec = d % 60; return `${h ? h + ':' + String(m).padStart(2, '0') : m}:${String(sec).padStart(2, '0')}`; },
      // Image de la vidéo à la tête de lecture, en 1080 lignes, avec les effets (flou, couleurs…).
      frameAt: async () => {
        const c = camList();
        if (!c.length) { announce('Pas de vidéo dans le projet.', null, true); return null; }
        const mc = multicamOn();
        const spec = videoSpec(mc ? V().multicam.cams[0] : (c.find((x) => x.id === previewId) || c[0]).id, { multicam: mc, aspect: '16:9', resolution: '1080' });
        spec.overlays = []; spec.logo = null;
        if (!(await ensureMasks(masksNeeded(spec)))) return null;
        const res = await studio.post.thumbnail({ video: spec, t0: playhead, cuts: project.cuts, gaps: gaps(), outH: 1080, name: `image ${T.clock(playhead).replace(/:/g, '-')}` });
        if (!res.ok) { announce('Image impossible : ' + res.message, null, true); return null; }
        return { file: res.file, url: res.url };
      },
      // Vidéo de l'épisode à la tête de lecture (fond du générique).
      videoAt: async () => {
        const c = camList();
        if (!c.length) return null;
        const t = c.find((x) => x.id === previewId) || c[0];
        const m = videoMedia.get(t.id);
        if (!m || !m.proxyUrl) return null;
        return { url: m.proxyUrl, t0: T.fileTime(t, T.toSource(playhead, project.cuts), gaps(), m.duration) || 0 };
      },
      useForYouTube: (file) => { yt.presetThumb = file; },
      closed: () => focusBody(focusLane),
    };
  }
  function getStudios() {
    if (!studios) studios = { thumb: Studios.create('thumb', studioApi()), credits: Studios.create('credits', studioApi()) };
    return studios;
  }
  async function openThumbStudio() { if (!project) { announce("Ouvrez d'abord un projet."); return; } await getStudios().thumb.open(); }
  async function openCreditsStudio(item) {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    if (item && item.studio) {
      const d = await studio.post.readJsonFile(item.studio);
      if (d) { await getStudios().credits.open({ doc: { ...d, name: item.name }, replaceId: item.id }); return; }
    }
    await getStudios().credits.open(item === 'new' ? { doc: null } : {});
  }

  // ---------- Bibliothèque de bruitages ----------
  const sfx = { list: [], cats: [] };
  const sfxCur = () => sfx.list.find((x) => (x.id || x.file) === $('sfx-list').value) || null;
  async function sfxRefresh(keep) {
    const q = $('sfx-q').value.trim(), cat = $('sfx-cat').value;
    let list = await studio.post.sfxSearch(q, cat === '__fav' ? '' : cat);
    const fav = prefs.sfxFav || [];
    if (cat === '__fav') list = list.filter((x) => fav.includes(x.id || x.file));
    else if (!q) list.sort((a, b) => (fav.includes(b.id || b.file) - fav.includes(a.id || a.file)));
    sfx.list = list;
    const sel = $('sfx-list');
    sel.textContent = '';
    for (const x of list) sel.appendChild(el('option', { value: x.id || x.file, text: `${fav.includes(x.id || x.file) ? '★ ' : ''}${x.name} — ${x.catName}` }));
    if (keep && list.some((x) => (x.id || x.file) === keep)) sel.value = keep; else if (list.length) sel.selectedIndex = 0;
    $('sfx-count').textContent = list.length ? `${list.length} son${list.length > 1 ? 's' : ''}.` : (q ? 'Aucun son ne correspond. Essayez un autre mot, ou « Télécharger plus de sons » dans une catégorie.' : 'Aucun son dans cette catégorie : « Télécharger plus de sons » (Internet, sans compte).');
    sfxShow();
  }
  function sfxShow() {
    const x = sfxCur();
    const fav = (prefs.sfxFav || []).includes(x && (x.id || x.file));
    setIb($('sfx-fav'), fav ? 'Retirer des favoris' : 'Ajouter aux favoris');
    $('sfx-fav').setAttribute('aria-pressed', String(!!fav));
    $('sfx-download').disabled = ['__fav', '', 'MINE'].includes($('sfx-cat').value);
    $('sfx-go').disabled = !x;
    const r = selectionRange();
    const where = (document.querySelector('input[name="sfx-where"]:checked') || {}).value || 'head';
    $('sfx-summary').textContent = !x ? 'Choisissez un son.' : `« ${x.name} » ${where === 'head' ? `à ${T.say(playhead)}` : r ? `${where === 'fit' ? 'sur' : 'au début de'} la sélection (${T.say(r.a)} – ${T.say(r.b)})` : '(aucune sélection)'}, par-dessus le montage.`;
  }
  function sfxPlay() {
    const x = sfxCur();
    if (!x) return;
    const a = $('sfx-audio');
    if (!a.paused && a.dataset.id === (x.id || x.file)) { a.pause(); announce('Arrêt.'); return; }
    a.src = x.url; a.dataset.id = x.id || x.file;
    a.play().then(() => announce(`Écoute : ${x.name}.`, 'Écoute.')).catch(() => announce('Lecture impossible.', null, true));
  }
  async function openSfx() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    sfx.cats = await studio.post.sfxCategories();
    const cs = $('sfx-cat');
    cs.textContent = '';
    cs.appendChild(el('option', { value: '', text: 'Toutes les catégories' }));
    cs.appendChild(el('option', { value: '__fav', text: `Favoris (${(prefs.sfxFav || []).length})` }));
    for (const c of sfx.cats) cs.appendChild(el('option', { value: c.code, text: `${c.name} (${c.count})` }));
    const sp = prefs.sfx || {};
    cs.value = sp.cat && [...cs.options].some((o) => o.value === sp.cat) ? sp.cat : '';
    $('sfx-vol').value = String(sp.vol ?? -6); $('sfx-fadein').value = String(sp.fadeIn ?? 0); $('sfx-fadeout').value = String(sp.fadeOut ?? 0.2);
    $('sfx-duck').checked = !!sp.duck; $('sfx-credit').checked = !!prefs.sfxCredit;
    const r = selectionRange();
    $('sfx-where-fit').disabled = !r; $('sfx-where-sel').disabled = !r;
    $('sfx-where-head-label').textContent = `À la tête de lecture (${T.say(playhead)}), durée naturelle du son`;
    const w = r ? (sp.where && sp.where !== 'head' ? sp.where : 'fit') : 'head';
    for (const rb of document.querySelectorAll('input[name="sfx-where"]')) rb.checked = rb.value === w;
    await sfxRefresh();
    $('sfx-dialog').showModal();
    $('sfx-q').focus();
    const total = sfx.cats.reduce((n, c) => n + c.count, 0);
    announce(`Bibliothèque de bruitages : ${total} son${total > 1 ? 's' : ''}.`, 'Bruitages.');
  }
  async function insertSfx() {
    const x = sfxCur();
    if (!x) return;
    const where = (document.querySelector('input[name="sfx-where"]:checked') || {}).value || 'head';
    const r = selectionRange();
    prefs.sfx = { cat: $('sfx-cat').value, where, vol: +$('sfx-vol').value, fadeIn: +$('sfx-fadein').value, fadeOut: +$('sfx-fadeout').value, duck: $('sfx-duck').checked };
    prefs.sfxCredit = $('sfx-credit').checked;
    prefs.sfxRecent = [x.id || x.file, ...(prefs.sfxRecent || []).filter((y) => y !== (x.id || x.file))].slice(0, 20);
    savePrefs();
    const fill = where === 'fit' && r;
    const prepRes = await studio.post.sfxPrepare({ file: x.file, name: x.name, fill: !!fill, dur: fill ? r.b - r.a : 0 });
    if (!prepRes.ok) { announce('Bruitage impossible : ' + prepRes.message, null, true); return; }
    const prep = await studio.post.insertPrepare(prepRes.file);
    if (!prep.ok) { announce('Bruitage impossible : ' + prep.message, null, true); return; }
    prep.track.name = `Bruitage : ${x.name}`;
    const at = where === 'head' || !r ? T.toSource(playhead, project.cuts) : T.toSource(r.a, project.cuts);
    doInsert(prep, { ...DEFAULT_INSERT, mode: 'overlay', at, fadeIn: String(prefs.sfx.fadeIn), fadeOut: String(prefs.sfx.fadeOut), duck: prefs.sfx.duck, duckDb: '-12', gainDb: prefs.sfx.vol, sfx: { id: x.id, source: x.source, bundled: x.bundled } });
    if (x.source === 'BigSoundBank') { project.credits = { ...(project.credits || {}), bigsoundbank: true }; saveSoon(); }
  }
  function initSfx() {
    let timer = null;
    $('sfx-q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => sfxRefresh(), 250); });
    $('sfx-cat').addEventListener('change', () => sfxRefresh());
    $('sfx-list').addEventListener('change', sfxShow);
    $('sfx-list').addEventListener('keydown', (e) => { if (e.key === ' ') { e.preventDefault(); sfxPlay(); } else if (e.key === 'Enter') { e.preventDefault(); $('sfx-dialog').close('ok'); } });
    $('sfx-list').addEventListener('dblclick', sfxPlay);
    for (const rb of document.querySelectorAll('input[name="sfx-where"]')) rb.addEventListener('change', sfxShow);
    $('sfx-play').addEventListener('click', sfxPlay);
    $('sfx-fav').addEventListener('click', () => {
      const x = sfxCur(); if (!x) return;
      const k = x.id || x.file, f = prefs.sfxFav || [];
      prefs.sfxFav = f.includes(k) ? f.filter((y) => y !== k) : [k, ...f];
      savePrefs();
      announce(prefs.sfxFav.includes(k) ? `« ${x.name} » ajouté aux favoris.` : `« ${x.name} » retiré des favoris.`);
      sfxRefresh(k);
    });
    $('sfx-download').addEventListener('click', async () => {
      const cat = $('sfx-cat').value;
      if (['__fav', '', 'MINE'].includes(cat)) return;
      $('sfx-progress').hidden = false; $('sfx-progress').value = 0;
      announce('Téléchargement des sons de cette catégorie (sans compte)…');
      const r = await studio.post.sfxDownload(cat);
      $('sfx-progress').hidden = true;
      if (!r.ok) { announce('Téléchargement impossible : ' + r.message, null, true); return; }
      announce(r.added ? `${r.added} son${r.added > 1 ? 's' : ''} ajouté${r.added > 1 ? 's' : ''} à la bibliothèque.` : 'Tous les sons de cette catégorie sont déjà là.');
      sfx.cats = await studio.post.sfxCategories();
      const o = [...$('sfx-cat').options].find((y) => y.value === cat); const c = sfx.cats.find((y) => y.code === cat);
      if (o && c) o.textContent = `${c.name} (${c.count})`;
      sfxRefresh();
    });
    $('sfx-import').addEventListener('click', async () => {
      const r = await studio.post.sfxImport();
      if (!r.ok) return;
      announce(`${r.added} son${r.added > 1 ? 's' : ''} importé${r.added > 1 ? 's' : ''} dans « Mes sons ».`);
      $('sfx-cat').value = 'MINE';
      sfx.cats = await studio.post.sfxCategories();
      sfxRefresh();
    });
    studio.post.onProgress((id, ratio) => { if (id === 'sfx') { $('sfx-progress').value = ratio; } if (id === 'photos') { $('photos-progress').value = ratio; } });
    $('sfx-dialog').addEventListener('close', () => { $('sfx-audio').pause(); if ($('sfx-dialog').returnValue === 'ok') insertSfx(); focusBody(focusLane); });
  }

  // ---------- Insérer des photos (diaporama ou par-dessus la vidéo) ----------
  const ph = { items: [], music: null };
  async function composePhoto(it, fit) {
    const im = await loadImage(it.url);
    const cv = document.createElement('canvas');
    cv.width = 1920; cv.height = 1080;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 1920, 1080);
    const cover = Math.max(1920 / im.width, 1080 / im.height), contain = Math.min(1920 / im.width, 1080 / im.height);
    if (fit === 'blur') {
      ctx.save(); ctx.filter = 'blur(40px) brightness(0.6)';
      ctx.drawImage(im, (1920 - im.width * cover) / 2 - 40, (1080 - im.height * cover) / 2 - 40, im.width * cover + 80, im.height * cover + 80);
      ctx.restore();
      ctx.drawImage(im, (1920 - im.width * contain) / 2, (1080 - im.height * contain) / 2, im.width * contain, im.height * contain);
    } else ctx.drawImage(im, (1920 - im.width * cover) / 2, (1080 - im.height * cover) / 2, im.width * cover, im.height * cover);
    if (it.caption) {
      ctx.font = '600 54px system-ui, -apple-system, "Segoe UI", sans-serif';
      const w = Math.min(1700, ctx.measureText(it.caption).width + 80);
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect((1920 - w) / 2, 1080 - 150, w, 96);
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(it.caption, 960, 1080 - 102, 1640);
    }
    return saveCanvas(cv, 'photo ' + it.name);
  }
  function renderPhotos() {
    const ol = $('photos-list');
    ol.textContent = '';
    $('photos-empty').hidden = ph.items.length > 0;
    ph.items.forEach((it, i) => {
      const dId = `ph-desc-${i}`, cId = `ph-cap-${i}`;
      const desc = el('input', { id: dId, type: 'text', maxlength: '300', value: it.desc || '', on: { input: (e) => { it.desc = e.target.value; } } });
      const cap = el('input', { id: cId, type: 'text', maxlength: '80', value: it.caption || '', on: { input: (e) => { it.caption = e.target.value; } } });
      const mv = (d) => { const j = i + d; if (j < 0 || j >= ph.items.length) return; [ph.items[i], ph.items[j]] = [ph.items[j], ph.items[i]]; renderPhotos(); announce(`« ${it.name} » en position ${j + 1} sur ${ph.items.length}.`); const b = Q(`#photos-list li:nth-child(${j + 1}) button`); if (b) b.focus(); };
      const btn = (icn, label, fn) => { const b = el('button', { type: 'button', class: 'ib', 'data-icon': icn, 'aria-label': label, 'data-tip': label, on: { click: fn } }, el('span', { class: 'lbl', text: label })); return b; };
      ol.appendChild(el('li', {},
        el('img', { src: it.url, alt: '' }),
        el('div', {},
          el('p', { class: 'summary', text: `${i + 1}. ${it.name}` }),
          el('div', { class: 'field' }, el('label', { for: dId, text: `Description de « ${it.name} » (pour l'audiodescription)` }), desc),
          el('div', { class: 'field' }, el('label', { for: cId, text: 'Légende à l\'écran (facultatif)' }), cap)),
        el('div', { class: 'actions' },
          btn('chevron-left', `Monter « ${it.name} »`, () => mv(-1)),
          btn('chevron-right', `Descendre « ${it.name} »`, () => mv(1)),
          btn('trash-2', `Retirer « ${it.name} » de la liste`, () => { ph.items.splice(i, 1); renderPhotos(); announce(`« ${it.name} » retirée de la liste.`); }))));
    });
    decorate(ol);
    updatePhotosUi();
  }
  function updatePhotosUi() {
    const mode = $('photos-mode').value;
    $('photos-place-wrap').hidden = mode !== 'overlay';
    $('photos-move-wrap').hidden = mode !== 'insert';
    $('photos-tr-wrap').hidden = mode !== 'insert';
    $('photos-music-wrap').hidden = mode !== 'insert';
    $('photos-targets-set').hidden = mode !== 'insert';
    const n = ph.items.length, D = +$('photos-dur').value;
    $('photos-go').disabled = !n;
    $('photos-summary').textContent = !n ? 'Ajoutez au moins une photo.' : `${n} photo${n > 1 ? 's' : ''}, ${T.say(n * D)} : ${mode === 'insert' ? 'diaporama inséré (la suite est décalée)' : 'par-dessus la vidéo, rien n\'est décalé'} ${{ start: 'au début', head: `à ${T.say(playhead)}`, end: 'à la fin' }[$('photos-pos').value]}.`;
  }
  async function openPhotos() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    const pp = prefs.photos || {};
    ph.items = []; ph.music = null;
    $('photos-mode').value = pp.mode || 'insert'; $('photos-pos').value = pp.pos || 'head'; $('photos-dur').value = String(pp.dur || 4);
    $('photos-fit').value = pp.fit || 'blur'; $('photos-move').value = pp.move || 'alt'; $('photos-place').value = pp.place || 'full';
    const trSel = $('photos-tr'); trSel.textContent = '';
    trSel.appendChild(el('option', { value: 'none', text: 'Coupe franche' }));
    for (const t of TransitionLib.all.filter((x) => ['fade', 'fadeblack', 'dissolve', 'slideleft', 'smoothleft', 'wipeleft', 'circleopen', 'zoomin', 'coverleft', 'pixelize'].includes(x.id))) trSel.appendChild(el('option', { value: t.id, text: t.name }));
    trSel.value = pp.tr || 'fade';
    $('photos-music-name').textContent = 'Sans musique (silence).';
    const box = $('photos-targets'); box.textContent = '';
    for (const t of tracks().filter((x) => !T.isAnchored(x) && x.included !== false)) {
      const cid = `ph-tg-${t.id}`;
      box.appendChild(el('div', { class: 'field check' }, el('input', { type: 'checkbox', id: cid, value: t.id, checked: true }), el('label', { for: cid, text: `${t.name}${t.kind === 'video' ? ' (image et son)' : ' (son seulement)'}` })));
    }
    renderPhotos();
    $('photos-dialog').showModal();
    $('photos-add').focus();
  }
  async function confirmPhotos() {
    const mode = $('photos-mode').value, pos = $('photos-pos').value, D = +$('photos-dur').value, fit = $('photos-fit').value;
    prefs.photos = { mode, pos, dur: D, fit, move: $('photos-move').value, place: $('photos-place').value, tr: $('photos-tr').value };
    savePrefs();
    const items = ph.items.slice();
    if (!items.length) return;
    announce(`Préparation de ${items.length} photo${items.length > 1 ? 's' : ''}…`);
    const comp = [];
    for (const it of items) { const g = await composePhoto(it, mode === 'overlay' && $('photos-place').value !== 'full' ? 'cover' : fit); if (!g) { announce(`Photo « ${it.name} » illisible : ignorée.`, null, true); continue; } comp.push({ ...it, png: g.rel }); }
    if (!comp.length) return;
    const descs = comp.map((c, i) => ({ i, name: c.name, desc: c.desc || '' }));
    if (mode === 'overlay') {
      const startTl = pos === 'start' ? 0 : pos === 'end' ? Math.max(0, duration() - comp.length * D) : playhead;
      const place = $('photos-place').value;
      commit(`${comp.length} photo${comp.length > 1 ? 's' : ''} par-dessus la vidéo à ${T.say(startTl)}`, (p) => {
        p.vfx = p.vfx || {};
        const ovs = p.vfx.overlays || [];
        comp.forEach((c, i) => {
          const a = startTl + i * D, b = Math.min(duration(), a + D);
          ovs.push({ id: 'ph' + Date.now().toString(36) + i, kind: 'image', image: c.png, s: sOf(a), e: sOf(b), pos: place === 'full' ? 'c' : place, userSize: place === 'full' ? 100 : 35, size: place === 'full' ? 100 : 35, fadeIn: 0.3, fadeOut: 0.3, opacity: 100, border: place !== 'full', desc: c.desc || '', photoName: c.name });
        });
        p.vfx.overlays = ovs;
      }, { brief: 'Photos ajoutées.' });
      return;
    }
    $('photos-progress').hidden = false;
    const res = await studio.post.slideshow({ images: comp.map((c) => c.png), dur: D, movement: $('photos-move').value, transition: $('photos-tr').value, music: ph.music && ph.music.rel, name: comp.length === 1 ? comp[0].name : `Photos (${comp.length})` });
    $('photos-progress').hidden = true;
    if (!res.ok) { announce('Diaporama impossible : ' + res.message, null, true); return; }
    const prep = await studio.post.insertPrepare(res.file);
    if (!prep.ok) { announce('Insertion impossible : ' + prep.message, null, true); return; }
    prep.track.name = comp.length === 1 ? `Photo : ${comp[0].name}` : `Photos (${comp.length})`;
    prep.track.photos = descs;
    const targets = [...document.querySelectorAll('#photos-targets input:checked')].map((c) => c.value);
    doInsert(prep, { ...DEFAULT_INSERT, mode: 'insert', pos, fill: 'black', xfade: '0', targets: targets.length ? targets : undefined });
  }
  function initPhotos() {
    $('photos-add').addEventListener('click', async () => {
      const list = await studio.post.pickImages();
      if (!list || !list.length) return;
      for (const x of list) ph.items.push({ ...x, desc: '', caption: '' });
      renderPhotos();
      announce(`${list.length} photo${list.length > 1 ? 's' : ''} ajoutée${list.length > 1 ? 's' : ''}. Total : ${ph.items.length}.`);
    });
    for (const id of ['photos-mode', 'photos-pos', 'photos-dur']) $(id).addEventListener('change', updatePhotosUi);
    $('photos-music-pick').addEventListener('click', async () => {
      const r = await studio.post.insertPrepare();
      if (!r || !r.ok) { if (r && !r.canceled) announce('Musique impossible : ' + r.message, null, true); return; }
      if (r.isVideo) { announce('Choisissez un fichier audio (pas une vidéo) pour la musique.', null, true); return; }
      ph.music = { rel: r.track.convertFrom || r.track.file, name: r.track.name };
      $('photos-music-name').textContent = `Musique : ${r.track.name}.`;
      announce(`Musique choisie : ${r.track.name}.`);
    });
    $('photos-music-clear').addEventListener('click', () => { ph.music = null; $('photos-music-name').textContent = 'Sans musique (silence).'; announce('Sans musique.'); });
    $('photos-dialog').addEventListener('close', () => { if ($('photos-dialog').returnValue === 'ok') confirmPhotos(); focusBody(focusLane); });
  }

  // ---------- Bibliothèque de transitions ----------
  // Réglage propre à une jonction : sur la coupe (c.vtr, clé = fin de la coupe) ou sur le passage
  // inséré (g.trIn à son début, g.trOut à sa fin). Clé = instant de la jonction (temps du projet).
  function joinTrMap() {
    const m = {};
    for (const c of project.cuts || []) if (c.vtr) m[(+c.e).toFixed(2)] = c.vtr;
    for (const g of gaps()) { if (g.trIn) m[(+g.s).toFixed(2)] = g.trIn; if (g.trOut) m[(+g.e).toFixed(2)] = g.trOut; }
    return m;
  }
  // Toutes les jonctions du montage, dans l'ordre : { kind: 'cut'|'in'|'out', t (montage), ref }.
  function allJoins() {
    const out = [];
    for (const c of project.cuts || []) { const t = T.toTimeline(c.s, project.cuts).t; if (t > 0.01 && t < duration() - 0.01) out.push({ kind: 'cut', t, key: 'c' + c.s }); }
    for (const g of gaps()) {
      const tIn = T.toTimeline(g.s, project.cuts).t, tOut = T.toTimeline(g.e, project.cuts).t;
      if (tIn > 0.01) out.push({ kind: 'in', t: tIn, key: 'gi' + g.id, name: gapName(g) });
      if (tOut < duration() - 0.01) out.push({ kind: 'out', t: tOut, key: 'go' + g.id, name: gapName(g) });
    }
    return out.sort((a, b) => a.t - b.t);
  }
  const trl = { names: null };
  function trTargets(where) {
    const js = allJoins();
    if (where === 'here') { let best = null; for (const j of js) if (!best || Math.abs(j.t - playhead) < Math.abs(best.t - playhead)) best = j; return best ? [best] : []; }
    if (where === 'sel') { const r = selectionRange(); return r ? js.filter((j) => j.t >= r.a - 0.05 && j.t <= r.b + 0.05) : []; }
    if (where === 'cuts') return js.filter((j) => j.kind === 'cut');
    if (where === 'inserts') return js.filter((j) => j.kind !== 'cut');
    return js;
  }
  function trJoinText(j) { return j.kind === 'cut' ? `la coupe à ${T.say(j.t)}` : j.kind === 'in' ? `l'entrée de « ${j.name} » (${T.say(j.t)})` : `la sortie de « ${j.name} » (${T.say(j.t)})`; }
  function trlFill() {
    const sel = $('trl-name');
    const cur = sel.value || prefs.trLast || 'fade';
    sel.textContent = '';
    const ok = (id) => !trl.names || trl.names.includes(id);
    const opt = (t, prefix) => el('option', { value: t.id, text: `${prefix || ''}${t.name} — ${t.desc}` });
    const fav = (prefs.trFav || []).map((id) => TransitionLib.byId(id)).filter((t) => t && ok(t.id));
    const rec = (prefs.trRecent || []).map((id) => TransitionLib.byId(id)).filter((t) => t && ok(t.id) && !fav.includes(t));
    if (fav.length) { const g = el('optgroup', { label: 'Favorites' }); for (const t of fav) g.appendChild(opt(t, '★ ')); sel.appendChild(g); }
    if (rec.length) { const g = el('optgroup', { label: 'Récentes' }); for (const t of rec.slice(0, 5)) g.appendChild(opt(t)); sel.appendChild(g); }
    for (const f of TransitionLib.families) {
      const items = f.items.filter((t) => ok(t.id));
      if (!items.length) continue;
      const g = el('optgroup', { label: f.family });
      for (const t of items) g.appendChild(opt(t));
      sel.appendChild(g);
    }
    sel.value = [...sel.options].some((o) => o.value === cur) ? cur : 'fade';
  }
  async function trlShow() {
    const id = $('trl-name').value;
    const t = TransitionLib.byId(id);
    if (!t) return;
    const isFav = (prefs.trFav || []).includes(id);
    setIb($('trl-fav'), isFav ? 'Retirer des favorites' : 'Ajouter aux favorites');
    $('trl-fav').setAttribute('aria-pressed', String(isFav));
    $('trl-desc').textContent = `${t.family} › ${t.name} : ${t.desc}.`;
    trlSummary();
    const r = await studio.post.trPreview(id, +$('trl-dur').value);
    if (r.ok && $('trl-name').value === id) { const v = $('trl-anim'); v.src = r.url; v.play().catch(() => {}); }
  }
  function trlSummary() {
    const where = (document.querySelector('input[name="trl-where"]:checked') || {}).value || 'here';
    const js = where === 'all' ? null : trTargets(where);
    $('trl-summary').textContent = where === 'all' ? 'Transition par défaut du projet : toutes les jonctions sans réglage propre.'
      : !js.length ? 'Aucune jonction à cet endroit.' : js.length === 1 ? `Jonction : ${trJoinText(js[0])}.` : `${js.length} jonctions concernées.`;
  }
  async function openTransitions() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    if (!trl.names) { try { trl.names = await studio.post.xfadeList(); if (!trl.names || !trl.names.length) trl.names = null; } catch (e) { trl.names = null; } }
    trlFill();
    $('trl-dur').value = String(prefs.trDur || 0.75);
    const r = selectionRange();
    $('trl-where-sel').disabled = !r;
    const here = trTargets('here')[0];
    $('trl-where-here-label').textContent = here ? `À la jonction la plus proche : ${trJoinText(here)}` : 'À la jonction la plus proche (aucune)';
    $('trl-where-here').disabled = !here;
    const w = prefs.trWhere && !(prefs.trWhere === 'sel' && !r) && !(prefs.trWhere === 'here' && !here) ? prefs.trWhere : (here ? 'here' : 'all');
    for (const rb of document.querySelectorAll('input[name="trl-where"]')) rb.checked = rb.value === w;
    $('trl-audio').checked = !!prefs.trAudio;
    $('trl-dialog').showModal();
    $('trl-name').focus();
    trlShow();
  }
  function applyTransitions(remove) {
    const id = $('trl-name').value;
    const d = +$('trl-dur').value;
    const where = (document.querySelector('input[name="trl-where"]:checked') || {}).value || 'here';
    const audio = $('trl-audio').checked;
    prefs.trLast = id; prefs.trDur = d; prefs.trWhere = where; prefs.trAudio = audio;
    if (!remove) prefs.trRecent = [id, ...(prefs.trRecent || []).filter((x) => x !== id)].slice(0, 8);
    savePrefs();
    const name = TransitionLib.label(id);
    const val = remove ? { name: 'none' } : { name: id, d };
    if (where === 'all') {
      commit(remove ? 'Transition par défaut retirée (coupe franche)' : `Transition par défaut : ${name} (${T.say(d)})`, (p) => {
        p.vfx = p.vfx || {};
        p.vfx.transition = remove ? { kind: 'none', at: 'cuts', dur: 0.5 } : { kind: 'xfade', name: id, at: 'all', dur: d };
        if (audio && !remove) p.cuts = p.cuts.map((c) => ({ ...c, af: 0.06 }));
        if (remove) p.cuts = p.cuts.map((c) => { const x = { ...c }; delete x.af; return x; });
      }, { brief: 'Transition appliquée.' });
      return;
    }
    const js = trTargets(where);
    if (!js.length) { announce('Aucune jonction à cet endroit : rien n\'a changé.', null, true); return; }
    const keys = new Set(js.map((j) => j.key));
    commit(`${remove ? 'Coupe franche' : `Transition ${name} (${T.say(d)})`} : ${js.length === 1 ? trJoinText(js[0]) : `${js.length} jonctions`}`, (p) => {
      p.cuts = p.cuts.map((c) => {
        if (!keys.has('c' + c.s)) return c;
        const x = { ...c, vtr: val };
        if (audio && !remove) x.af = 0.06; else if (remove) delete x.af;
        return x;
      });
      for (const g of p.gaps || []) { if (keys.has('gi' + g.id)) g.trIn = val; if (keys.has('go' + g.id)) g.trOut = val; }
    }, { brief: 'Transition appliquée.' });
  }
  // Petite fenêtre « Nom » (préréglages) : le focus revient là où il était.
  function askText(title, value) {
    const dlg = $('askname-dialog'), input = $('askname-input'), back = document.activeElement;
    $('askname-title').textContent = title; $('askname-label').textContent = title;
    input.value = value || '';
    dlg.showModal();
    input.select();
    return new Promise((resolve) => {
      dlg.addEventListener('close', () => {
        const v = input.value.trim();
        resolve(dlg.returnValue === 'ok' && v ? v.slice(0, 60) : null);
        if (back && back.focus) back.focus();
      }, { once: true });
    });
  }
  // ---------- Bibliothèques d'effets vidéo et audio (façon After Effects) ----------
  // Deux fenêtres bien séparées (et la bibliothèque de transitions à part) : effets vidéo (FFmpeg),
  // éléments animés et titres 3D (dessinés ici, puis incrustés), effets audio (moteur de son).
  const fxl = { filters: null, job: null, vEdit: null, aEdit: null, raf: 0, title: null, titleKey: '', aSrc: null };
  const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const fxOk = (it) => it.kind !== 'video' || !fxl.filters || (it.needs || []).every((f) => fxl.filters.includes(f));
  const fxItemText = (it) => `${it.name} — ${it.desc}`;
  function fxFill(selId, families, pre, q, cur) {
    const sel = $(selId);
    sel.textContent = '';
    const f = fold(q).trim();
    const match = (it) => !f || f.split(/\s+/).every((w) => fold(`${it.name} ${it.desc} ${it.family}`).includes(w));
    const all = families.flatMap((x) => x.items).filter((it) => fxOk(it) && match(it));
    const byId = (id) => all.find((x) => x.id === id);
    const fav = (prefs[pre + 'Fav'] || []).map(byId).filter(Boolean);
    const rec = (prefs[pre + 'Recent'] || []).map(byId).filter((x) => x && !fav.includes(x)).slice(0, 5);
    if (fav.length) { const g = el('optgroup', { label: 'Favoris' }); for (const it of fav) g.appendChild(el('option', { value: it.id, text: '★ ' + fxItemText(it) })); sel.appendChild(g); }
    if (rec.length) { const g = el('optgroup', { label: 'Récents' }); for (const it of rec) g.appendChild(el('option', { value: it.id, text: fxItemText(it) })); sel.appendChild(g); }
    for (const fam of families) {
      const items = fam.items.filter((it) => all.includes(it));
      if (!items.length) continue;
      const g = el('optgroup', { label: fam.family });
      for (const it of items) g.appendChild(el('option', { value: it.id, text: fxItemText(it) }));
      sel.appendChild(g);
    }
    const opts = [...sel.options];
    sel.value = opts.some((o) => o.value === cur) ? cur : opts.length ? opts[0].value : '';
    return opts.length;
  }
  // Réglages propres à un effet, construits à partir de la bibliothèque (étiquettes lues au lecteur d'écran).
  function fxParamsUi(boxId, item, values, pre) {
    const box = $(boxId);
    box.textContent = '';
    for (const p of item.params || []) {
      const id = `${pre}-p-${p.k}`;
      const v = values && values[p.k] !== undefined ? values[p.k] : p.def;
      const f = el('div', { class: 'field' });
      if (p.type === 'range') {
        const lab = el('label', { for: id });
        const inp = el('input', { id, type: 'range', min: String(p.min), max: String(p.max), step: String(p.step || 1), value: String(v) });
        inp.dataset.k = p.k;
        const say = () => { const t = `${String(inp.value).replace('.', ',')}${p.unit || ''}`; lab.textContent = `${p.label} : ${t}`; inp.setAttribute('aria-valuetext', t); };
        inp.addEventListener('input', () => { say(); fxParamsChanged(pre); });
        say();
        f.append(lab, inp);
      } else if (p.type === 'select') {
        const s = el('select', { id });
        s.dataset.k = p.k;
        for (const [ov, ol] of p.options) s.appendChild(el('option', { value: ov, text: ol }));
        s.value = String(v);
        s.addEventListener('change', () => fxParamsChanged(pre));
        f.append(el('label', { for: id, text: p.label }), s);
      } else if (p.type === 'color') {
        const inp = el('input', { id, type: 'color', value: /^#[0-9a-f]{6}$/i.test(v || '') ? v : '#ffcc66' });
        inp.dataset.k = p.k;
        inp.addEventListener('input', () => fxParamsChanged(pre));
        f.append(el('label', { for: id, text: p.label }), inp);
        if (p.def === '') {
          const cb = el('input', { id: id + '-auto', type: 'checkbox' });
          cb.checked = !v;
          inp.disabled = cb.checked;
          cb.addEventListener('change', () => { inp.disabled = cb.checked; fxParamsChanged(pre); });
          const c2 = el('div', { class: 'field check' });
          c2.append(cb, el('label', { for: id + '-auto', text: 'Couleurs automatiques (variées)' }));
          f.append(c2);
        }
      } else if (p.type === 'text') {
        const inp = el('input', { id, type: 'text', value: String(v || '') });
        inp.dataset.k = p.k;
        inp.addEventListener('input', () => fxParamsChanged(pre));
        f.append(el('label', { for: id, text: p.label + ' (un « | » passe à la ligne)' }), inp);
      } else if (p.type === 'file') {
        const name = el('span', { id: id + '-name', text: v ? String(v).split('/').pop() : 'aucun fichier' });
        const b = el('button', { type: 'button', id, text: 'Choisir un fichier .cube…' });
        b.dataset.k = p.k;
        b.dataset.value = v || '';
        b.addEventListener('click', async () => {
          const r = await studio.post.pickLut();
          if (r) { b.dataset.value = r.rel; name.textContent = r.name; announce(`Fichier choisi : ${r.name}.`); fxParamsChanged(pre); }
        });
        f.append(el('span', { class: 'help', text: p.label + ' : ' }), name, b);
      }
      box.appendChild(f);
    }
    $(pre + '-params').hidden = !(item.params || []).length;
  }
  function fxParamsRead(boxId, item) {
    const o = {};
    for (const p of item.params || []) {
      const n = document.getElementById(`${boxId.split('-')[0]}-p-${p.k}`);
      if (!n) continue;
      if (p.type === 'range') o[p.k] = +n.value;
      else if (p.type === 'color') { const a = document.getElementById(n.id + '-auto'); o[p.k] = a && a.checked ? '' : n.value; }
      else if (p.type === 'file') o[p.k] = n.dataset.value || '';
      else o[p.k] = n.value;
    }
    return o;
  }
  function fxParamsChanged(pre) { if (pre === 'vfl') { vflSummary(); vflLive(); } else aflSummary(); }
  function fxPresetsFill(pre, item) {
    const s = $(pre + '-preset');
    const list = ((prefs[pre + 'Presets'] || {})[item.id]) || [];
    s.textContent = '';
    s.appendChild(el('option', { value: '', text: list.length ? 'Choisir un préréglage…' : 'Aucun préréglage enregistré' }));
    list.forEach((x, i) => s.appendChild(el('option', { value: String(i), text: x.name })));
    $(pre + '-preset-field').hidden = !list.length;
  }
  async function fxPresetSave(pre, item, params) {
    const name = await askText('Nom du préréglage', `${item.name} ${(((prefs[pre + 'Presets'] || {})[item.id]) || []).length + 1}`);
    if (!name) return;
    const all = prefs[pre + 'Presets'] || {};
    all[item.id] = [...(all[item.id] || []).filter((x) => x.name !== name), { name, params }];
    prefs[pre + 'Presets'] = all;
    savePrefs();
    fxPresetsFill(pre, item);
    announce(`Préréglage « ${name} » enregistré pour ${item.name}.`);
  }
  function fxRemember(pre, id) {
    prefs[pre + 'Recent'] = [id, ...(prefs[pre + 'Recent'] || []).filter((x) => x !== id)].slice(0, 8);
    savePrefs();
  }
  function fxToggleFav(pre, id, label) {
    const f = prefs[pre + 'Fav'] || [];
    prefs[pre + 'Fav'] = f.includes(id) ? f.filter((x) => x !== id) : [id, ...f];
    savePrefs();
    announce(prefs[pre + 'Fav'].includes(id) ? `${label} ajouté aux favoris.` : `${label} retiré des favoris.`);
  }
  // Intervalle (temps du projet) choisi dans « Où l'appliquer ».
  function fxRange(pre, edit) {
    const where = (document.querySelector(`input[name="${pre}-where"]:checked`) || {}).value || 'head';
    if (where === 'keep' && edit) return { s: edit.s, e: edit.e, where };
    if (where === 'sel') { const r = selectionRange(); return r ? { s: sOf(r.a), e: sOf(r.b), where } : null; }
    if (where === 'gap') { const g = nearestGap(); return g ? { s: g.s, e: g.e, where } : null; }
    if (where === 'all') return { s: 0, e: sOf(duration()) + 0.01, where };
    const d = +$(pre + '-dur').value || 3;
    return { s: sOf(playhead), e: sOf(Math.min(duration(), playhead + d)), where };
  }
  function nearestGap() {
    const S = sOf(playhead);
    let best = null;
    for (const g of gaps()) { const dd = S < g.s ? g.s - S : S > g.e ? S - g.e : 0; if (!best || dd < best.dd) best = { g, dd }; }
    return best ? best.g : null;
  }
  const rangeText = (s, e) => (e - s > duration() - 0.05 ? 'sur tout le montage' : `de ${T.say(tlOf(s))} à ${T.say(tlOf(e))}`);
  function fxWhereSetup(pre, edit) {
    const r = selectionRange();
    $(pre + '-where-sel').disabled = !r;
    $(pre + '-where-sel-label').textContent = r ? `Sur la sélection (de ${T.say(r.a)} à ${T.say(r.b)})` : 'Sur la sélection (aucune sélection)';
    $(pre + '-where-head-label').textContent = `À la tête de lecture (${T.say(playhead)})`;
    if (pre === 'vfl') { const g = nearestGap(); $('vfl-where-gap').disabled = !g; $('vfl-where-gap-label').textContent = g ? `Sur le passage inséré le plus proche (« ${gapName(g)} »)` : 'Sur le passage inséré le plus proche (aucun)'; }
    $(pre + '-keep-field').hidden = !edit;
    if (edit) $(pre + '-where-keep-label').textContent = `Au même endroit (${rangeText(edit.s, edit.e)})`;
    let w = edit ? 'keep' : prefs[pre + 'Where'] || (r ? 'sel' : 'head');
    if ((w === 'sel' && !r) || (w === 'gap' && $('vfl-where-gap') && $('vfl-where-gap').disabled) || (w === 'keep' && !edit)) w = r ? 'sel' : 'head';
    for (const rb of document.querySelectorAll(`input[name="${pre}-where"]`)) rb.checked = rb.value === w;
  }

  // ----- Effets vidéo -----
  const vflFamilies = () => [...EffectsLib.video, ...EffectsLib.anim];
  const vflItem = () => EffectsLib.videoById($('vfl-name').value);
  function mainVideoSize() {
    const c = camList();
    const m = c.length ? videoMedia.get(c[0].id) : null;
    let w = m && m.w ? m.w : 1280, h = m && m.h ? m.h : 720;
    if (h > 1080) { w = Math.round(w * 1080 / h); h = 1080; }
    return { w: Math.max(2, Math.round(w / 2) * 2), h: Math.max(2, Math.round(h / 2) * 2), fps: Math.max(15, Math.min(60, Math.round((m && m.fps) || 30))) };
  }
  function vflList() {
    const v = V();
    const out = [];
    (v.effects || []).forEach((z, i) => out.push({ list: 'effects', z, i }));
    (v.anims || []).forEach((z, i) => out.push({ list: 'anims', z, i }));
    return out;
  }
  function vflPosedFill(keep) {
    const s = $('vfl-posed');
    const cur = keep || s.value;
    s.textContent = '';
    const list = vflList();
    list.forEach(({ list: l, z }, n) => {
      const it = EffectsLib.videoById(z.fx);
      const where = z.target === 'person' ? ', sur la personne' : z.target === 'background' ? ', sur le fond' : z.behind ? ', derrière la personne' : '';
      s.appendChild(el('option', { value: `${l}:${z.id}`, text: `${n + 1}. ${it ? it.name : z.fx} ${rangeText(z.s, z.e)}${where}${z.on === false ? ' (désactivé)' : ''}` }));
    });
    if (!list.length) s.appendChild(el('option', { value: '', text: 'Aucun effet vidéo posé pour le moment.' }));
    if ([...s.options].some((o) => o.value === cur)) s.value = cur;
    $('vfl-posed-label').textContent = `Effets vidéo déjà posés (${list.length}), dans l'ordre où ils s'appliquent`;
  }
  function vflShow() {
    const it = vflItem();
    if (!it) { $('vfl-desc').textContent = 'Aucun effet ne correspond à la recherche.'; return; }
    const isFav = (prefs.vflFav || []).includes(it.id);
    setIb($('vfl-fav'), isFav ? 'Retirer des favoris' : 'Ajouter aux favoris');
    $('vfl-fav').setAttribute('aria-pressed', String(isFav));
    $('vfl-desc').textContent = `${it.family} › ${it.name} : ${it.desc}.${it.kind === 'anim' ? ' Dessiné par l’app sur fond transparent, puis incrusté.' : ''}`;
    const editing = fxl.vEdit && fxl.vEdit.z.fx === it.id ? fxl.vEdit.z.params : null;
    fxParamsUi('vfl-params', it, editing || ((prefs.vflParams || {})[it.id]), 'vfl');
    $('vfl-params-legend').textContent = `Réglages de l'effet « ${it.name} »`;
    fxPresetsFill('vfl', it);
    $('vfl-target-field').hidden = !(it.kind === 'video' && it.maskable);
    $('vfl-behind-field').hidden = it.kind !== 'anim';
    vflSummary();
    vflLive();
  }
  function vflSummary() {
    const it = vflItem();
    if (!it) return;
    const rg = fxRange('vfl', fxl.vEdit && fxl.vEdit.z);
    const tg = it.kind === 'video' && it.maskable ? $('vfl-target').value : 'all';
    $('vfl-summary').textContent = !rg ? 'Choisissez où appliquer l’effet (aucune sélection ni passage inséré).'
      : `${fxl.vEdit ? 'Modification : ' : ''}« ${it.name} » ${rangeText(rg.s, rg.e)}${tg === 'person' ? ', seulement sur la personne' : tg === 'background' ? ', seulement sur le fond' : ''}${it.kind === 'anim' && $('vfl-behind').checked ? ', derrière la personne' : ''}.${it.maxLen && rg.e - rg.s > it.maxLen ? ` Limité aux ${it.maxLen} premières secondes.` : ''}`;
  }
  // Aperçu animé dans la fenêtre : éléments animés et titres 3D dessinés en direct.
  async function vflLive() {
    cancelAnimationFrame(fxl.raf);
    const it = vflItem();
    const cv = $('vfl-canvas');
    $('vfl-video').hidden = true;
    if (!it || it.kind !== 'anim') { cv.hidden = true; return; }
    cv.hidden = false;
    const P = fxParamsRead('vfl-params', it);
    const ctx = cv.getContext('2d');
    let draw;
    if (it.id === 'title3d') {
      const key = JSON.stringify(P);
      if (fxl.titleKey !== key) {
        if (fxl.title) fxl.title.dispose();
        fxl.title = null; fxl.titleKey = key;
        try {
          const mod = await import('./title3d.js');
          const bytes = await studio.post.fontBytes(P.font || 'Anton');
          if (fxl.titleKey !== key) return;
          fxl.title = await mod.createTitle3D({ W: 480, H: 270, P, fontName: P.font || 'Anton', fontBytes: bytes });
        } catch (e) { $('vfl-desc').textContent += ' (Aperçu 3D impossible sur cet ordinateur : ' + e.message + ')'; return; }
      }
      const tt = fxl.title;
      draw = (t) => { ctx.clearRect(0, 0, 480, 270); ctx.drawImage(tt.render(t % 5, 5), 0, 0); };
    } else draw = (t) => Particles.draw(ctx, it.id, P, t, 480, 270);
    const t0 = performance.now();
    const loop = () => { if (!$('vfl-dialog').open) return; draw((performance.now() - t0) / 1000); fxl.raf = requestAnimationFrame(loop); };
    loop();
  }
  // Rend un élément animé (images PNG transparentes → vidéo sans perte dans « effets » du projet).
  async function renderAnimFile(it, P, dur, temp) {
    const { w: W, h: H, fps } = mainVideoSize();
    if (dur > 120) { announce('Un élément animé dure au plus 2 minutes : réduisez la durée.', null, true); return null; }
    const N = Math.max(1, Math.ceil(dur * fps));
    const b = await studio.post.animBegin({ w: W, h: H, fps, name: it.id, temp: !!temp });
    if (!b.ok) { announce('Effet impossible : ' + b.message, null, true); return null; }
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    let drawer = null;
    try {
      if (it.id === 'title3d') {
        const mod = await import('./title3d.js');
        drawer = await mod.createTitle3D({ W, H, P, fontName: P.font || 'Anton', fontBytes: await studio.post.fontBytes(P.font || 'Anton'), canvas });
      } else { const ctx = canvas.getContext('2d'); drawer = { render: (t) => Particles.draw(ctx, it.id, P, t, W, H) }; }
    } catch (e) { await studio.post.animEnd(b.id, true); announce('Effet impossible sur cet ordinateur : ' + e.message, null, true); return null; }
    const job = fxl.job = { cancel: false };
    const pr = $('vfl-progress');
    pr.hidden = false; pr.value = 0;
    announce(`Préparation de « ${it.name} » : ${N} images, comptez environ ${Math.max(2, Math.round(N / 25))} secondes…`);
    let said = 0;
    for (let i = 0; i < N; i++) {
      if (job.cancel) { await studio.post.animEnd(b.id, true); pr.hidden = true; announce('Préparation de l’effet annulée.'); return null; }
      drawer.render(i / fps, dur);
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      await studio.post.animFrame(b.id, await blob.arrayBuffer());
      pr.value = (i + 1) / N;
      const q = Math.floor(((i + 1) / N) * 4);
      if (q > said && q < 4) { said = q; announce(`Préparation : ${q * 25} %.`); }
    }
    if (drawer.dispose) drawer.dispose();
    fxl.job = null;
    const r = await studio.post.animEnd(b.id);
    pr.hidden = true;
    if (!r.ok) { announce('Effet impossible : ' + r.message, null, true); return null; }
    return r;
  }
  async function openVfxLib(opts = {}) {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    if (!fxl.filters) { try { fxl.filters = await studio.post.fxFilterList(); if (!fxl.filters || !fxl.filters.length) fxl.filters = null; } catch (e) { fxl.filters = null; } }
    fxl.vEdit = null;
    $('vfl-q').value = '';
    const n = fxFill('vfl-name', vflFamilies(), 'vfl', '', prefs.vflLast || 'cinema');
    $('vfl-amount').value = String(prefs.vflAmount ?? 100);
    $('vfl-fadein').value = String(prefs.vflFadeIn ?? 0.3);
    $('vfl-fadeout').value = String(prefs.vflFadeOut ?? 0.3);
    $('vfl-dur').value = String(prefs.vflDur || 5);
    $('vfl-target').value = prefs.vflTarget || 'all';
    $('vfl-behind').checked = !!prefs.vflBehind;
    fxWhereSetup('vfl', null);
    vflPosedFill();
    $('vfl-dialog').showModal();
    (opts.posed ? $('vfl-posed') : $('vfl-name')).focus();
    vflShow();
    announce(`Bibliothèque d'effets vidéo : ${n} effets. ${vflList().length} déjà posé${vflList().length > 1 ? 's' : ''}.`, 'Effets vidéo.');
  }
  async function applyVfxLib() {
    const it = vflItem();
    if (!it) return;
    const rg = fxRange('vfl', fxl.vEdit && fxl.vEdit.z);
    if (!rg || rg.e - rg.s < 0.05) { announce('Choisissez où appliquer l’effet : sélection, tête de lecture, passage inséré ou tout le montage.', null, true); return; }
    const params = fxParamsRead('vfl-params', it);
    if (it.id === 'lut' && !params.file) { announce('Choisissez d’abord un fichier LUT (.cube).', null, true); return; }
    const z = { fx: it.id, s: rg.s, e: rg.e, params, amount: +$('vfl-amount').value, fadeIn: +$('vfl-fadein').value, fadeOut: +$('vfl-fadeout').value };
    prefs.vflLast = it.id; prefs.vflAmount = z.amount; prefs.vflFadeIn = z.fadeIn; prefs.vflFadeOut = z.fadeOut; prefs.vflDur = +$('vfl-dur').value;
    if (rg.where !== 'keep') prefs.vflWhere = rg.where;
    prefs.vflParams = { ...(prefs.vflParams || {}), [it.id]: params };
    fxRemember('vfl', it.id);
    const list = it.kind === 'anim' ? 'anims' : 'effects';
    if (it.kind === 'anim') {
      z.behind = $('vfl-behind').checked; prefs.vflBehind = z.behind;
      const r = await renderAnimFile(it, params, rg.e - rg.s);
      if (!r) return;
      z.rel = r.rel;
    } else { z.target = it.maskable ? $('vfl-target').value : 'all'; prefs.vflTarget = z.target; }
    savePrefs();
    if ((z.target && z.target !== 'all') || z.behind) {
      if (!camList().length) announce('Pas de vidéo dans le projet : le détourage de la personne est impossible, l’effet s’appliquera à toute l’image.', null, true);
    }
    const ed = fxl.vEdit;
    const id = ed ? ed.z.id : 'fx' + Date.now().toString(36);
    commit(`${ed ? 'Effet vidéo modifié' : 'Effet vidéo'} « ${it.name} » ${rangeText(z.s, z.e)}`, (p) => {
      p.vfx = p.vfx || {};
      if (ed) p.vfx[ed.list] = (p.vfx[ed.list] || []).filter((x) => x.id !== ed.z.id || ed.list === list);
      p.vfx[list] = p.vfx[list] || [];
      const i = p.vfx[list].findIndex((x) => x.id === id);
      if (i >= 0) p.vfx[list][i] = { id, ...z }; else p.vfx[list].push({ id, ...z });
    }, { brief: 'Effet appliqué.' });
    fxl.vEdit = null;
    fxWhereSetup('vfl', null);
    vflPosedFill(`${list}:${id}`);
    if ((z.target && z.target !== 'all') || z.behind) announce('La personne sera détourée par l’IA à l’aperçu ou à l’export (la première fois, cela prend environ la moitié de la durée de la vidéo).');
  }
  function vflPosedCur() {
    const v = $('vfl-posed').value;
    if (!v) return null;
    const [list, id] = v.split(':');
    const z = ((V()[list]) || []).find((x) => x.id === id);
    return z ? { list, z } : null;
  }
  async function vflPreviewReal() {
    const it = vflItem();
    if (!it) return;
    const c = camList();
    if (!c.length) { announce('Pas de vidéo dans le projet : l’aperçu sur la vraie vidéo est impossible.', null, true); return; }
    const t0 = Math.max(0, Math.min(playhead, duration() - 3));
    const s = sOf(t0), e = sOf(Math.min(duration(), t0 + 3));
    const P = fxParamsRead('vfl-params', it);
    const z = { id: 'apercu', fx: it.id, s, e, params: P, amount: +$('vfl-amount').value, fadeIn: +$('vfl-fadein').value, fadeOut: +$('vfl-fadeout').value };
    const extra = {};
    if (it.kind === 'anim') {
      const r = await renderAnimFile(it, P, e - s, true);
      if (!r) return;
      extra.anims = [...(V().anims || []).filter((x) => x.on !== false), { ...z, rel: r.rel, behind: $('vfl-behind').checked }];
    } else extra.effects = [...(V().effects || []).filter((x) => x.on !== false), { ...z, target: it.maskable ? $('vfl-target').value : 'all' }];
    const spec = videoSpec(multicamOn() ? V().multicam.cams[0] : (c.find((x) => x.id === previewId) || c[0]).id, { multicam: true, ...extra });
    previewFive(spec, { at: t0, dur: 3 });
  }
  function initVfxLib() {
    $('vfl-q').addEventListener('input', () => { fxFill('vfl-name', vflFamilies(), 'vfl', $('vfl-q').value, $('vfl-name').value); vflShow(); });
    $('vfl-q').addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); $('vfl-name').focus(); } });
    $('vfl-name').addEventListener('change', vflShow);
    $('vfl-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyVfxLib(); } });
    for (const id of ['vfl-amount', 'vfl-fadein', 'vfl-fadeout', 'vfl-target', 'vfl-behind', 'vfl-dur']) $(id).addEventListener('change', vflSummary);
    for (const rb of document.querySelectorAll('input[name="vfl-where"]')) rb.addEventListener('change', vflSummary);
    $('vfl-fav').addEventListener('click', () => { const it = vflItem(); if (!it) return; fxToggleFav('vfl', it.id, it.name); fxFill('vfl-name', vflFamilies(), 'vfl', $('vfl-q').value, it.id); vflShow(); });
    $('vfl-preview').addEventListener('click', vflPreviewReal);
    $('vfl-preset-save').addEventListener('click', () => { const it = vflItem(); if (it) fxPresetSave('vfl', it, fxParamsRead('vfl-params', it)); });
    $('vfl-preset').addEventListener('change', () => {
      const it = vflItem(); const i = $('vfl-preset').value;
      if (!it || i === '') return;
      const ps = ((prefs.vflPresets || {})[it.id] || [])[+i];
      if (ps) { fxParamsUi('vfl-params', it, ps.params, 'vfl'); vflSummary(); vflLive(); announce(`Préréglage « ${ps.name} » chargé.`); }
    });
    $('vfl-apply').addEventListener('click', applyVfxLib);
    $('vfl-posed').addEventListener('keydown', (e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); $('vfl-del').click(); } else if (e.key === 'Enter') { e.preventDefault(); $('vfl-goto').click(); } });
    $('vfl-goto').addEventListener('click', () => { const c = vflPosedCur(); if (!c) return; setPlayhead(tlOf(c.z.s)); announce(`Tête de lecture au début de l'effet, ${T.say(tlOf(c.z.s))}.`); });
    $('vfl-edit').addEventListener('click', () => {
      const c = vflPosedCur(); if (!c) { announce('Choisissez d’abord un effet posé.'); return; }
      fxl.vEdit = c;
      $('vfl-q').value = '';
      fxFill('vfl-name', vflFamilies(), 'vfl', '', c.z.fx);
      $('vfl-amount').value = String(c.z.amount ?? 100); $('vfl-fadein').value = String(c.z.fadeIn ?? 0); $('vfl-fadeout').value = String(c.z.fadeOut ?? 0);
      if (c.z.target) $('vfl-target').value = c.z.target;
      $('vfl-behind').checked = !!c.z.behind;
      fxWhereSetup('vfl', c.z);
      vflShow();
      $('vfl-name').focus();
      announce(`Modification de « ${EffectsLib.label(c.z.fx)} » : changez les réglages puis « Appliquer l'effet ».`);
    });
    const move = (d) => {
      const c = vflPosedCur(); if (!c) return;
      const arr = V()[c.list] || [];
      const i = arr.findIndex((x) => x.id === c.z.id), j = i + d;
      if (j < 0 || j >= arr.length) { announce(d < 0 ? 'Déjà le premier.' : 'Déjà le dernier.'); return; }
      commit(`Ordre des effets : « ${EffectsLib.label(c.z.fx)} » ${d < 0 ? 'plus tôt' : 'plus tard'}`, (p) => { const a = p.vfx[c.list]; [a[i], a[j]] = [a[j], a[i]]; });
      vflPosedFill(`${c.list}:${c.z.id}`);
    };
    $('vfl-up').addEventListener('click', () => move(-1));
    $('vfl-down').addEventListener('click', () => move(1));
    $('vfl-toggle').addEventListener('click', () => {
      const c = vflPosedCur(); if (!c) return;
      const on = c.z.on === false;
      commit(`Effet « ${EffectsLib.label(c.z.fx)} » ${on ? 'réactivé' : 'désactivé'}`, (p) => { const x = p.vfx[c.list].find((y) => y.id === c.z.id); if (on) delete x.on; else x.on = false; });
      vflPosedFill(`${c.list}:${c.z.id}`);
    });
    $('vfl-del').addEventListener('click', () => {
      const c = vflPosedCur(); if (!c) return;
      commit(`Effet vidéo retiré : « ${EffectsLib.label(c.z.fx)} »`, (p) => { p.vfx[c.list] = p.vfx[c.list].filter((y) => y.id !== c.z.id); });
      if (fxl.vEdit && fxl.vEdit.z.id === c.z.id) { fxl.vEdit = null; fxWhereSetup('vfl', null); }
      vflPosedFill();
      $('vfl-posed').focus();
    });
    $('vfl-dialog').addEventListener('close', () => {
      cancelAnimationFrame(fxl.raf);
      if (fxl.job) fxl.job.cancel = true;
      if (fxl.title) { fxl.title.dispose(); fxl.title = null; fxl.titleKey = ''; }
      fxl.vEdit = null;
      focusBody(focusLane);
    });
  }

  // ----- Effets audio -----
  const aflItem = () => EffectsLib.audioById($('afl-name').value);
  function aflTracksFill(pre) {
    const s = $('afl-track');
    const cur = pre || s.value || prefs.aflTrack || 'all';
    s.textContent = '';
    s.appendChild(el('option', { value: 'all', text: 'Toutes les pistes entendues (timeline générale)' }));
    for (const t of masterTracks()) s.appendChild(el('option', { value: t.id, text: t.name }));
    s.value = [...s.options].some((o) => o.value === cur) ? cur : 'all';
  }
  const aflIds = () => ($('afl-track').value === 'all' ? masterTracks().map((t) => t.id) : [$('afl-track').value]);
  function aflList() {
    const out = [];
    for (const t of tracks()) (t.afx || []).forEach((z) => out.push({ t, z }));
    return out;
  }
  function aflPosedFill(keep) {
    const s = $('afl-posed');
    const cur = keep || s.value;
    s.textContent = '';
    const list = aflList();
    list.forEach(({ t, z }, n) => s.appendChild(el('option', { value: `${t.id}:${z.id}`, text: `${n + 1}. ${EffectsLib.label(z.fx)} sur ${t.name}, ${rangeText(z.s, z.e)}${z.on === false ? ' (désactivé)' : ''}` })));
    if (!list.length) s.appendChild(el('option', { value: '', text: 'Aucun effet audio posé pour le moment.' }));
    if ([...s.options].some((o) => o.value === cur)) s.value = cur;
  }
  function aflShow() {
    const it = aflItem();
    if (!it) { $('afl-desc').textContent = 'Aucun effet ne correspond à la recherche.'; return; }
    const isFav = (prefs.aflFav || []).includes(it.id);
    setIb($('afl-fav'), isFav ? 'Retirer des favoris' : 'Ajouter aux favoris');
    $('afl-fav').setAttribute('aria-pressed', String(isFav));
    $('afl-desc').textContent = `${it.family} › ${it.name} : ${it.desc}.`;
    const editing = fxl.aEdit && fxl.aEdit.z.fx === it.id ? fxl.aEdit.z.params : null;
    fxParamsUi('afl-params', it, editing || ((prefs.aflParams || {})[it.id]), 'afl');
    fxPresetsFill('afl', it);
    aflSummary();
  }
  function aflSummary() {
    const it = aflItem();
    if (!it) return;
    const rg = fxRange('afl', fxl.aEdit && fxl.aEdit.z);
    const who = $('afl-track').value === 'all' ? 'toutes les pistes entendues' : (trackById($('afl-track').value) || {}).name;
    $('afl-summary').textContent = !rg ? 'Choisissez où appliquer l’effet (aucune sélection).'
      : `${fxl.aEdit ? 'Modification : ' : ''}« ${it.name} » sur ${who}, ${rangeText(rg.s, rg.e)}.${it.id === 'reverse' && rg.e - rg.s > 20 ? ' Le son à l’envers est limité à 20 secondes.' : ''}`;
  }
  function aflStop() { if (fxl.aSrc) { try { fxl.aSrc.stop(); } catch (e) { /* déjà arrêté */ } fxl.aSrc = null; } setIb($('afl-play'), "Écouter 5 secondes avec l'effet, à la tête de lecture (Espace dans la liste)", 'play'); }
  async function aflListen() {
    if (fxl.aSrc) { aflStop(); announce('Écoute arrêtée.'); return; }
    const it = aflItem();
    if (!it || !project) return;
    stopPlayback(true);
    const t0 = Math.max(0, Math.min(playhead, duration() - 0.5)), t1 = Math.min(duration(), t0 + 5);
    const z = { id: 'ecoute', fx: it.id, s: sOf(t0), e: sOf(t1), params: fxParamsRead('afl-params', it), amount: +$('afl-amount').value, fadeIn: +$('afl-fadein').value, fadeOut: +$('afl-fadeout').value };
    const ids = aflIds();
    const reqs = masterTracks().map((t) => { const r = trackReq(t); if (ids.includes(t.id)) r.afx = [...(r.afx || []), z]; return r; });
    if (!reqs.length) { announce('Aucune piste entendue à écouter.'); return; }
    announce(`Écoute de « ${it.name} », de ${T.say(t0)} à ${T.say(t1)}…`, 'Écoute.');
    const buf = new Float32Array(await studio.post.render({ tracks: reqs, cuts: project.cuts, gaps: gaps(), t0, frames: Math.round((t1 - t0) * RATE), rate: RATE, key: 'ecoute-effet' }));
    const p = ensurePlayer();
    if (p.ctx.state === 'suspended') await p.ctx.resume();
    const ab = p.ctx.createBuffer(1, buf.length, RATE);
    ab.copyToChannel(buf, 0);
    const src = p.ctx.createBufferSource();
    src.buffer = ab;
    src.connect(p.gain);
    src.onended = () => { if (fxl.aSrc === src) aflStop(); };
    fxl.aSrc = src;
    setIb($('afl-play'), "Arrêter l'écoute", 'pause');
    src.start();
  }
  async function openAfxLib(opts = {}) {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    fxl.aEdit = null;
    $('afl-q').value = '';
    const n = fxFill('afl-name', EffectsLib.audio, 'afl', '', prefs.aflLast || 'phone');
    $('afl-amount').value = String(prefs.aflAmount ?? 100);
    $('afl-fadein').value = String(prefs.aflFadeIn ?? 0.2);
    $('afl-fadeout').value = String(prefs.aflFadeOut ?? 0.2);
    $('afl-dur').value = String(prefs.aflDur || 5);
    aflTracksFill(opts.track);
    fxWhereSetup('afl', null);
    aflPosedFill();
    $('afl-dialog').showModal();
    (opts.posed ? $('afl-posed') : $('afl-name')).focus();
    aflShow();
    const k = aflList().length;
    announce(`Bibliothèque d'effets audio : ${n} effets. ${k} déjà posé${k > 1 ? 's' : ''}.`, 'Effets audio.');
  }
  function applyAfx() {
    const it = aflItem();
    if (!it) return;
    const rg = fxRange('afl', fxl.aEdit && fxl.aEdit.z);
    if (!rg || rg.e - rg.s < 0.05) { announce('Choisissez où appliquer l’effet : sélection, tête de lecture ou toute la piste.', null, true); return; }
    let e = rg.e;
    if (it.id === 'reverse' && e - rg.s > 20) { e = rg.s + 20; announce('Le son à l’envers est limité à 20 secondes.', null, true); }
    const params = fxParamsRead('afl-params', it);
    const z = { fx: it.id, s: rg.s, e, params, amount: +$('afl-amount').value, fadeIn: +$('afl-fadein').value, fadeOut: +$('afl-fadeout').value };
    prefs.aflLast = it.id; prefs.aflAmount = z.amount; prefs.aflFadeIn = z.fadeIn; prefs.aflFadeOut = z.fadeOut; prefs.aflDur = +$('afl-dur').value; prefs.aflTrack = $('afl-track').value;
    if (rg.where !== 'keep') prefs.aflWhere = rg.where;
    prefs.aflParams = { ...(prefs.aflParams || {}), [it.id]: params };
    fxRemember('afl', it.id);
    savePrefs();
    const ed = fxl.aEdit;
    const ids = ed ? [ed.t.id] : aflIds();
    if (!ids.length) { announce('Aucune piste entendue : rien n’a changé.', null, true); return; }
    const who = ids.length === 1 ? (trackById(ids[0]) || {}).name : `${ids.length} pistes`;
    let firstId = '';
    commit(`${ed ? 'Effet audio modifié' : 'Effet audio'} « ${it.name} » sur ${who}, ${rangeText(z.s, z.e)}`, (p) => {
      for (const tid of ids) {
        const t = p.tracks.find((x) => x.id === tid);
        if (!t) continue;
        t.afx = t.afx || [];
        const id = ed ? ed.z.id : 'af' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        if (!firstId) firstId = `${tid}:${id}`;
        const i = t.afx.findIndex((x) => x.id === id);
        if (i >= 0) t.afx[i] = { id, ...z }; else t.afx.push({ id, ...z });
      }
    }, { brief: 'Effet appliqué.' });
    fxl.aEdit = null;
    fxWhereSetup('afl', null);
    aflPosedFill(firstId);
  }
  function aflPosedCur() {
    const v = $('afl-posed').value;
    if (!v) return null;
    const [tid, id] = v.split(':');
    const t = trackById(tid);
    const z = t && (t.afx || []).find((x) => x.id === id);
    return z ? { t, z } : null;
  }
  function initAfxLib() {
    $('afl-q').addEventListener('input', () => { fxFill('afl-name', EffectsLib.audio, 'afl', $('afl-q').value, $('afl-name').value); aflShow(); });
    $('afl-q').addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); $('afl-name').focus(); } });
    $('afl-name').addEventListener('change', () => { aflStop(); aflShow(); });
    $('afl-name').addEventListener('keydown', (e) => { if (e.key === ' ') { e.preventDefault(); aflListen(); } else if (e.key === 'Enter') { e.preventDefault(); applyAfx(); } });
    for (const id of ['afl-amount', 'afl-fadein', 'afl-fadeout', 'afl-track', 'afl-dur']) $(id).addEventListener('change', aflSummary);
    for (const rb of document.querySelectorAll('input[name="afl-where"]')) rb.addEventListener('change', aflSummary);
    $('afl-play').addEventListener('click', aflListen);
    $('afl-fav').addEventListener('click', () => { const it = aflItem(); if (!it) return; fxToggleFav('afl', it.id, it.name); fxFill('afl-name', EffectsLib.audio, 'afl', $('afl-q').value, it.id); aflShow(); });
    $('afl-preset-save').addEventListener('click', () => { const it = aflItem(); if (it) fxPresetSave('afl', it, fxParamsRead('afl-params', it)); });
    $('afl-preset').addEventListener('change', () => {
      const it = aflItem(); const i = $('afl-preset').value;
      if (!it || i === '') return;
      const ps = ((prefs.aflPresets || {})[it.id] || [])[+i];
      if (ps) { fxParamsUi('afl-params', it, ps.params, 'afl'); aflSummary(); announce(`Préréglage « ${ps.name} » chargé.`); }
    });
    $('afl-apply').addEventListener('click', applyAfx);
    $('afl-posed').addEventListener('keydown', (e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); $('afl-del').click(); } else if (e.key === 'Enter') { e.preventDefault(); $('afl-goto').click(); } });
    $('afl-goto').addEventListener('click', () => { const c = aflPosedCur(); if (!c) return; setPlayhead(tlOf(c.z.s)); announce(`Tête de lecture au début de l'effet, ${T.say(tlOf(c.z.s))}.`); });
    $('afl-edit').addEventListener('click', () => {
      const c = aflPosedCur(); if (!c) { announce('Choisissez d’abord un effet posé.'); return; }
      fxl.aEdit = c;
      $('afl-q').value = '';
      fxFill('afl-name', EffectsLib.audio, 'afl', '', c.z.fx);
      $('afl-amount').value = String(c.z.amount ?? 100); $('afl-fadein').value = String(c.z.fadeIn ?? 0); $('afl-fadeout').value = String(c.z.fadeOut ?? 0);
      aflTracksFill(c.t.id);
      fxWhereSetup('afl', c.z);
      aflShow();
      $('afl-name').focus();
      announce(`Modification de « ${EffectsLib.label(c.z.fx)} » sur ${c.t.name} : changez les réglages puis « Appliquer l'effet ».`);
    });
    const move = (d) => {
      const c = aflPosedCur(); if (!c) return;
      const arr = c.t.afx;
      const i = arr.findIndex((x) => x.id === c.z.id), j = i + d;
      if (j < 0 || j >= arr.length) { announce(d < 0 ? 'Déjà le premier sur cette piste.' : 'Déjà le dernier sur cette piste.'); return; }
      commit(`Ordre des effets audio : « ${EffectsLib.label(c.z.fx)} » ${d < 0 ? 'plus tôt' : 'plus tard'}`, (p) => { const a = p.tracks.find((x) => x.id === c.t.id).afx; [a[i], a[j]] = [a[j], a[i]]; });
      aflPosedFill(`${c.t.id}:${c.z.id}`);
    };
    $('afl-up').addEventListener('click', () => move(-1));
    $('afl-down').addEventListener('click', () => move(1));
    $('afl-toggle').addEventListener('click', () => {
      const c = aflPosedCur(); if (!c) return;
      const on = c.z.on === false;
      commit(`Effet audio « ${EffectsLib.label(c.z.fx)} » ${on ? 'réactivé' : 'désactivé'}`, (p) => { const x = p.tracks.find((y) => y.id === c.t.id).afx.find((y) => y.id === c.z.id); if (on) delete x.on; else x.on = false; });
      aflPosedFill(`${c.t.id}:${c.z.id}`);
    });
    $('afl-del').addEventListener('click', () => {
      const c = aflPosedCur(); if (!c) return;
      commit(`Effet audio retiré : « ${EffectsLib.label(c.z.fx)} » sur ${c.t.name}`, (p) => { const t = p.tracks.find((y) => y.id === c.t.id); t.afx = t.afx.filter((y) => y.id !== c.z.id); });
      if (fxl.aEdit && fxl.aEdit.z.id === c.z.id) { fxl.aEdit = null; fxWhereSetup('afl', null); }
      aflPosedFill();
      $('afl-posed').focus();
    });
    $('afl-dialog').addEventListener('close', () => { aflStop(); fxl.aEdit = null; focusBody(focusLane); });
  }

  function initTransitions() {
    $('trl-name').addEventListener('change', trlShow);
    $('trl-dur').addEventListener('change', trlShow);
    for (const rb of document.querySelectorAll('input[name="trl-where"]')) rb.addEventListener('change', trlSummary);
    $('trl-fav').addEventListener('click', () => {
      const id = $('trl-name').value;
      const f = prefs.trFav || [];
      prefs.trFav = f.includes(id) ? f.filter((x) => x !== id) : [id, ...f];
      savePrefs();
      announce(prefs.trFav.includes(id) ? `${TransitionLib.label(id)} ajoutée aux favorites.` : `${TransitionLib.label(id)} retirée des favorites.`);
      trlFill(); $('trl-name').value = id; trlShow();
    });
    $('trl-real').addEventListener('click', () => {
      const j = trTargets('here')[0];
      if (!j) { announce('Aucune jonction près de la tête de lecture.'); return; }
      const c = camList();
      if (!c.length) { announce('Pas de vidéo dans le projet.'); return; }
      // Aperçu calculé comme si la transition choisie était appliquée à cette jonction.
      const spec = videoSpec(multicamOn() ? V().multicam.cams[0] : (c.find((x) => x.id === previewId) || c[0]).id, { multicam: true });
      const key = (+T.toSource(j.t + 1e-4, project.cuts)).toFixed(2);
      spec.joinTr = { ...(spec.joinTr || {}), [key]: { name: $('trl-name').value, d: +$('trl-dur').value } };
      if (j.kind === 'in') { const g = gaps().find((x) => 'gi' + x.id === j.key); if (g) spec.joinTr[(+g.s).toFixed(2)] = spec.joinTr[key]; }
      if (j.kind === 'out') { const g = gaps().find((x) => 'go' + x.id === j.key); if (g) spec.joinTr[(+g.e).toFixed(2)] = spec.joinTr[key]; }
      if (j.kind === 'cut') { const c2 = (project.cuts || []).find((x) => 'c' + x.s === j.key); if (c2) spec.joinTr[(+c2.e).toFixed(2)] = spec.joinTr[key]; }
      previewFive(spec, { at: Math.max(0, j.t - 2) });
    });
    $('trl-dialog').addEventListener('close', () => {
      const rv = $('trl-dialog').returnValue;
      $('trl-anim').pause();
      if (rv === 'ok') applyTransitions(false); else if (rv === 'remove') applyTransitions(true);
      focusBody(focusLane);
    });
  }

  function effectsSummary(mainId, multicam) {
    const v = V();
    const parts = [];
    for (const t of camList()) {
      const c = camSet(t.id);
      if (multicam ? !(v.multicam.cams || []).includes(t.id) : t.id !== mainId) continue;
      const bits = [];
      if (c.bg && c.bg.mode && c.bg.mode !== 'none') bits.push(bgText[c.bg.mode] + (c.bg.zones ? ` (${c.bg.zones.length} zone${c.bg.zones.length > 1 ? 's' : ''})` : ''));
      const a = c.adj || {};
      if (a.rotate) bits.push('rotation');
      if (a.flip) bits.push('miroir');
      if (a.crop && (a.crop.l || a.crop.r || a.crop.t || a.crop.b)) bits.push('recadrage');
      if (a.stabilize) bits.push('stabilisation');
      if (a.color && a.color.mode && a.color.mode !== 'none') bits.push(a.color.mode === 'auto' ? 'couleurs automatiques' : 'couleurs réglées');
      if (bits.length) parts.push(`${t.name} : ${bits.join(', ')}`);
    }
    if (multicam) parts.push(`multicaméra (${(v.multicam.shots || []).length} plans)`);
    if ((v.overlays || []).length) parts.push(`${v.overlays.length} élément${v.overlays.length > 1 ? 's' : ''} d'habillage`);
    if (v.logo && v.logo.on && v.logo.image) parts.push('logo');
    if (v.transition && v.transition.kind && v.transition.kind !== 'none') parts.push(v.transition.kind === 'black' ? 'fondus au noir aux coupes' : 'fondus enchaînés');
    if (v.fade && (+v.fade.start || +v.fade.end)) parts.push("fondu au noir de l'image");
    if ((v.speed || []).length) parts.push(`${v.speed.length} ralenti${v.speed.length > 1 ? 's' : ''} ou accéléré${v.speed.length > 1 ? 's' : ''}`);
    return parts.length ? 'Effets de l\'image : ' + parts.join(' ; ') + '.' : "Aucun effet d'image (menu Vidéo pour en ajouter).";
  }

  // Détection de la personne (une fois par vidéo, gardée en cache), avec progression annoncée.
  const maskBusy = new Map();
  async function ensureMasks(ids) {
    const list = [...new Set(ids)].map(trackById).filter((t) => t && t.video);
    if (!list.length) return true;
    const st = await studio.post.maskStatus(list.map((t) => t.video));
    for (const t of list) {
      if (st[t.video]) continue;
      if (!maskBusy.has(t.id)) {
        announce(`Détection de la personne dans « ${t.name} » (IA sur l'ordinateur). Cela prend un moment, environ la moitié de la durée de la vidéo ; la progression est annoncée.`, `Détection de la personne dans ${t.name}.`);
        maskBusy.set(t.id, studio.post.mask(t.id, t.video).then((r) => { maskBusy.delete(t.id); return r; }));
      }
      const r = await maskBusy.get(t.id);
      if (!r.ok) { announce(`Détection de la personne impossible pour « ${t.name} » : ${r.message}`, null, true); return false; }
      beep('done');
      announce(`Personne détectée dans « ${t.name} ».`);
    }
    return true;
  }
  const lastMaskSay = new Map();
  function onMaskProgress(trackId, ratio) {
    const step = Math.floor(ratio * 4);
    if (lastMaskSay.get(trackId) === step || ratio >= 1) return;
    lastMaskSay.set(trackId, step);
    const t = trackById(trackId);
    setStatus(`Détection de la personne${t ? ' dans ' + t.name : ''} : ${Math.round(ratio * 100)} %`);
    if (step > 0) announce(`Détection de la personne : ${step * 25} %.`);
  }
  function masksNeeded(spec) {
    const ids = [];
    const shown = spec.shots && spec.shots.length ? [...new Set([...(spec.grid || []), ...spec.shots.map((s) => s.cam)])] : [spec.trackId];
    for (const id of Object.keys(spec.cams || {})) if (spec.cams[id].bg) ids.push(id);
    if ((spec.aspect === '9:16' || spec.aspect === '1:1') && spec.reframe === 'face') ids.push(...shown.filter((x) => x !== 'grid' && spec.cams[x]));
    // Effets limités à la personne ou au fond, éléments animés derrière la personne : détourage.
    if ((spec.effects || []).some((z) => z.target === 'person' || z.target === 'background') || (spec.anims || []).some((a) => a.behind)) ids.push(...Object.keys(spec.cams || {}));
    return [...new Set(ids)];
  }

  // Aperçu de quelques secondes (sans son) avec tous les effets.
  // Durée choisie par l'utilisatrice (5, 10, 15 ou 30 s ; 30 par défaut), retenue.
  const previewDur = () => [5, 10, 15, 30].includes(+prefs.previewDur) ? +prefs.previewDur : 30;
  let lastPreview = null;
  async function previewFive(spec, opts = {}) {
    if (!project) return;
    lastPreview = { spec, opts };
    if (!(await ensureMasks(masksNeeded(spec)))) return;
    const D = opts.dur || previewDur();
    const t0 = Math.max(0, Math.min(opts.at !== undefined ? opts.at : playhead, duration() - 0.5));
    const t1 = Math.min(duration(), t0 + D);
    opts = { ...opts }; delete opts.at; delete opts.dur;
    announce(`Préparation de l'aperçu avec les effets (${D} secondes) : comptez environ ${Math.max(5, Math.round(D * 0.8))} secondes d'attente…`);
    const res = await studio.post.videoPreview({ video: spec, t0, t1, cuts: project.cuts, gaps: gaps(), height: 480, ...opts });
    if (!res.ok) { announce("Aperçu impossible : " + res.message, null, true); return; }
    const vid = $('vprev-video');
    vid.src = res.url;
    $('vprev-help').textContent = `De ${T.clock(t0)} à ${T.clock(t1)}${opts.audioRel ? '' : ', sans le son'}. Le fichier exporté sera en pleine qualité.`;
    if ([5, 10, 15, 30].includes(D)) $('vprev-dur').value = String(D);
    if (!$('vprev-dialog').open) $('vprev-dialog').showModal();
    vid.play().catch(() => {});
    announce(`Aperçu prêt, de ${T.say(t0)} à ${T.say(t1)}. Il se répète ; Échap pour fermer.`, 'Aperçu prêt.');
  }

  // ---------- Effets d'une vidéo (fond, retouches) ----------
  let vfxTarget = null;
  let vfxImage = '';
  function vfxTargetId(id) {
    const t = trackById(id);
    if (t && t.kind === 'video' && !T.isAnchored(t) && videoMedia.has(id)) return id;
    if (previewId && camList().some((x) => x.id === previewId)) return previewId;
    return camList().length ? camList()[0].id : null;
  }
  function updateVfxUi() {
    const bg = $('vfx-bg').value;
    $('vfx-strength-wrap').hidden = bg !== 'blur';
    $('vfx-color-wrap').hidden = bg !== 'color';
    $('vfx-image-wrap').hidden = bg !== 'image';
    $('vfx-zone-wrap').hidden = bg === 'none';
    $('vfx-soft-wrap').hidden = bg === 'none';
    $('vfx-edge-wrap').hidden = bg === 'none';
    $('vfx-soft').setAttribute('aria-valuetext', `${$('vfx-soft').value} %`);
    $('vfx-manual-wrap').hidden = $('vfx-color-mode').value !== 'manual';
    $('vfx-image-name').textContent = vfxImage ? `Image : ${vfxImage.split(/[\\/]/).pop()}` : 'Aucune image.';
    $('vfx-strength').setAttribute('aria-valuetext', `${$('vfx-strength').value} %`);
  }
  function openVfx(id) {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    vfxTarget = vfxTargetId(id);
    if (!vfxTarget) { announce("Ce projet ne contient pas de vidéo prête. Ajoutez-en une avec « Ajouter des fichiers audio ou vidéo ».", null, true); return; }
    const t = trackById(vfxTarget);
    const c = camSet(vfxTarget);
    const last = prefs.vfxLast || {};
    const bg = c.bg || { mode: 'none', strength: last.strength || 60, color: last.color || '#1e3a5f' };
    const a = c.adj || {};
    $('vfx-title').textContent = `Effets de la vidéo « ${t.name} »`;
    $('vfx-bg').value = bg.mode || 'none';
    $('vfx-strength').value = String(bg.strength || 60);
    $('vfx-soft').value = String(bg.soft === undefined ? (last.soft ?? 40) : bg.soft);
    $('vfx-edge').value = String(bg.edge === undefined ? (last.edge || 0) : bg.edge);
    $('vfx-color').value = bg.color || '#1e3a5f';
    vfxImage = bg.image || last.image || '';
    const r = selectionRange();
    $('vfx-zone-sel').disabled = !r;
    $('vfx-zone-sel-label').textContent = r ? `Seulement de ${T.clock(r.a)} à ${T.clock(r.b)} (s'ajoute aux zones déjà choisies)` : 'Seulement sur la sélection (aucune sélection)';
    $('vfx-zone-all').checked = !bg.zones;
    $('vfx-zone-sel').checked = !!bg.zones && !!r;
    $('vfx-zone-help').textContent = bg.zones ? `Zones actuelles : ${bg.zones.map((z) => `${T.clock(tlOf(z.s))} à ${T.clock(tlOf(z.e))}`).join(', ')}.` : '';
    $('vfx-rotate').value = String(a.rotate || 0);
    $('vfx-flip').checked = !!a.flip;
    $('vfx-stab').checked = !!a.stabilize;
    for (const k of ['l', 'r', 't', 'b']) $(`vfx-crop-${k}`).value = String((a.crop || {})[k] || 0);
    const col = a.color || {};
    $('vfx-color-mode').value = col.mode || 'none';
    $('vfx-bright').value = String(col.brightness || 0); $('vfx-contrast').value = String(col.contrast || 0);
    $('vfx-sat').value = String(col.saturation || 0); $('vfx-temp').value = String(col.temperature || 0);
    $('vfx-all').checked = false;
    $('vfx-mask-help').textContent = "La première fois, l'IA analyse la vidéo (environ la moitié de sa durée) ; ensuite c'est immédiat.";
    updateVfxUi();
    $('vfx-dialog').showModal();
    $('vfx-bg').focus();
    announce(`Effets de la vidéo ${t.name}. Réglages actuels repris.`, 'Effets de la vidéo.');
  }
  function readVfx(existing) {
    const mode = $('vfx-bg').value;
    const n = (id) => Math.max(-100, Math.min(100, parseFloat($(id).value) || 0));
    let zones = null;
    if (mode !== 'none' && $('vfx-zone-sel').checked) {
      const prev = (existing && existing.zones) || [];
      zones = T.normalize(prev.concat(selParts()));
    }
    return {
      bg: mode === 'none' ? undefined : { mode, strength: +$('vfx-strength').value, soft: +$('vfx-soft').value, edge: +$('vfx-edge').value, color: $('vfx-color').value, image: vfxImage, zones },
      adj: {
        rotate: +$('vfx-rotate').value, flip: $('vfx-flip').checked, stabilize: $('vfx-stab').checked,
        crop: { l: Math.min(45, Math.max(0, n('vfx-crop-l'))), r: Math.min(45, Math.max(0, n('vfx-crop-r'))), t: Math.min(45, Math.max(0, n('vfx-crop-t'))), b: Math.min(45, Math.max(0, n('vfx-crop-b'))) },
        color: { mode: $('vfx-color-mode').value, brightness: n('vfx-bright'), contrast: n('vfx-contrast'), saturation: n('vfx-sat'), temperature: n('vfx-temp') },
      },
    };
  }
  function applyVfx(reset) {
    const t = trackById(vfxTarget);
    const ids = $('vfx-all').checked ? camList().map((x) => x.id) : [vfxTarget];
    const val = reset ? null : readVfx(camSet(vfxTarget).bg);
    if (val && val.bg && val.bg.mode === 'image' && !val.bg.image) { announce("Choisissez d'abord une image de fond.", null, true); return; }
    if (val) { prefs.vfxLast = { strength: val.bg ? val.bg.strength : 60, soft: val.bg ? val.bg.soft : 40, edge: val.bg ? val.bg.edge : 0, color: val.bg ? val.bg.color : '#1e3a5f', image: vfxImage }; savePrefs(); }
    const what = reset ? `Effets de « ${t.name} » remis d'origine` : `Effets de la vidéo ${ids.length > 1 ? 'appliqués à toutes les vidéos' : `« ${t.name} »`}${val.bg ? ' : ' + bgText[val.bg.mode] : ''}`;
    commit(what, (p) => {
      p.vfx = p.vfx || {};
      p.vfx.cams = p.vfx.cams || {};
      for (const id of ids) { if (reset) delete p.vfx.cams[id]; else p.vfx.cams[id] = JSON.parse(JSON.stringify(val)); }
    });
    if (val && val.bg) ensureMasks(ids);
  }

  // ---------- Multicaméra ----------
  function voiceFor(cam) {
    const t = trackById(cam);
    const base = t.name.replace(/^Vidéo de\s+/i, '').replace(/\s*\(\d+\)$/, '').toLowerCase();
    const aud = tracks().filter((x) => x.kind !== 'video' && !T.isAnchored(x));
    return (aud.find((x) => x.name.toLowerCase() === base) || aud.find((x) => x.name.toLowerCase().includes(base) || base.includes(x.name.toLowerCase())) || {}).id || '';
  }
  function openMulticam() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    const cams = camList();
    if (cams.length < 2) { announce('Le montage multicaméra demande au moins deux vidéos dans le projet.', null, true); return; }
    const mc = V().multicam || {};
    const box = $('mc-cams');
    box.textContent = '';
    const aud = tracks().filter((x) => x.kind !== 'video' && !T.isAnchored(x));
    for (const t of cams) {
      const cb = el('input', { type: 'checkbox', id: `mc-cam-${t.id}`, value: t.id });
      cb.checked = mc.cams ? mc.cams.includes(t.id) : true;
      const sel = el('select', { id: `mc-voice-${t.id}` });
      sel.appendChild(el('option', { value: '', text: '— Aucune —' }));
      for (const a of aud) sel.appendChild(el('option', { value: a.id, text: a.name }));
      sel.value = (mc.voices && mc.voices[t.id]) || voiceFor(t.id);
      box.appendChild(el('div', { class: 'settings-grid' },
        el('div', { class: 'field check' }, cb, el('label', { for: cb.id, text: `Utiliser « ${t.name} »` })),
        el('div', { class: 'field' }, el('label', { for: sel.id, text: `Voix de la personne filmée par « ${t.name} »` }), sel)));
    }
    $('mc-on').checked = mc.on !== undefined ? !!mc.on : true;
    $('mc-min').value = String(mc.min || 3);
    $('mc-wide').value = mc.wide || 'grid';
    $('mc-auto').checked = !(mc.shots && mc.shots.length);
    $('mc-help').textContent = mc.shots && mc.shots.length ? `${mc.shots.length} changements de plan actuellement. Cocher la case ci-dessus les recrée (vos changements manuels seraient remplacés).` : 'Aucun changement de plan pour le moment.';
    $('mc-dialog').showModal();
    $('mc-on').focus();
    announce('Montage multicaméra. Réglages actuels repris.', 'Multicaméra.');
  }
  // Qui parle, toutes les 0,25 s : la caméra de la personne la plus forte (au moins 6 dB devant).
  function autoShots(camIds, voices, min, wide) {
    const RATE = 4;
    const total = sourceDuration();
    const n = Math.ceil(total * RATE);
    const levels = camIds.map((c) => {
      const a = trackById(voices[c]);
      const an = a && analyses.get(a.file);
      if (!an || !an.meta || !an.peaks) return null;
      const env = envelope(an, RATE);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const ft = T.fileTime(a, i / RATE, gaps(), an.meta.duration);
        const v = ft === null ? 0 : env[Math.min(env.length - 1, Math.max(0, Math.floor(ft * RATE)))] || 0;
        out[i] = 20 * Math.log10(v + 1e-6);
      }
      return out;
    });
    const want = new Array(n);
    for (let i = 0; i < n; i++) {
      let best = -1, bv = -Infinity, second = -Infinity;
      levels.forEach((l, k) => { if (!l) return; const v = l[i]; if (v > bv) { second = bv; bv = v; best = k; } else if (v > second) second = v; });
      if (bv < -36) want[i] = null; // personne ne parle
      else if (second > -36 && bv - second < 6) want[i] = 'both';
      else want[i] = camIds[best];
    }
    const shots = [];
    let cur = null, curStart = 0, cand = null, candStart = 0;
    for (let i = 0; i < n; i++) {
      let w = want[i];
      if (w === 'both' || w === null) w = wide === 'grid' && (w === 'both' || i - candStart > RATE * 4) ? 'grid' : cur;
      if (cur === null) { cur = w || camIds[0]; shots.push({ s: 0, cam: cur }); curStart = 0; continue; }
      if (w !== cand) { cand = w; candStart = i; }
      if (cand && cand !== cur && i - candStart >= RATE * 0.75 && (candStart - curStart) / RATE >= min) {
        cur = cand; curStart = candStart;
        shots.push({ s: candStart / RATE, cam: cur });
      }
    }
    return shots.length ? shots : [{ s: 0, cam: camIds[0] }];
  }
  function applyMulticam() {
    const cams = camList().filter((t) => $(`mc-cam-${t.id}`) && $(`mc-cam-${t.id}`).checked).map((t) => t.id);
    if ($('mc-on').checked && cams.length < 2) { announce('Cochez au moins deux caméras.', null, true); return; }
    const voices = {};
    for (const id of cams) voices[id] = $(`mc-voice-${id}`).value;
    const min = +$('mc-min').value, wide = $('mc-wide').value;
    const old = V().multicam || {};
    let shots = (old.shots || []).filter((s) => cams.includes(s.cam) || s.cam === 'grid');
    if ($('mc-on').checked && ($('mc-auto').checked || !shots.length)) {
      if (cams.some((c) => !voices[c])) announce("Certaines caméras n'ont pas de voix associée : elles ne seront montrées qu'en grille ou à la main.");
      shots = autoShots(cams, voices, min, wide);
    }
    commit($('mc-on').checked ? `Multicaméra : ${shots.length} plan${shots.length > 1 ? 's' : ''}` : 'Multicaméra désactivé', (p) => {
      p.vfx = p.vfx || {};
      p.vfx.multicam = { on: $('mc-on').checked, cams, voices, min, wide, shots };
    });
  }
  function addShot(cam) {
    if (!multicamOn()) { announce("Activez d'abord le montage multicaméra (menu Vidéo)."); return; }
    const S = sOf(playhead);
    commit(`Plan : ${camName(cam)} à partir de ${T.say(playhead)}`, (p) => {
      const mc = p.vfx.multicam;
      mc.shots = (mc.shots || []).filter((x) => Math.abs(x.s - S) > 0.05).concat([{ s: S, cam }]).sort((a, b) => a.s - b.s);
    }, { brief: 'Plan ajouté.' });
  }
  function removeShot() {
    const mc = V().multicam;
    if (!multicamOn() || !(mc.shots || []).length) { announce('Aucun changement de plan.'); return; }
    const S = sOf(playhead);
    const list = mc.shots.filter((x) => x.s > 1e-6);
    if (!list.length) { announce('Aucun changement de plan à retirer.'); return; }
    const near = list.reduce((a, b) => (Math.abs(b.s - S) < Math.abs(a.s - S) ? b : a));
    commit(`Changement de plan retiré à ${T.say(tlOf(near.s))} (${camName(near.cam)})`, (p) => { p.vfx.multicam.shots = p.vfx.multicam.shots.filter((x) => x !== p.vfx.multicam.shots.find((y) => Math.abs(y.s - near.s) < 1e-6)); });
  }

  // ---------- Graphismes (bandeaux, cartons, titres) dessinés ici puis enregistrés en PNG ----------
  const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
  function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
  function wrapLines(ctx, text, maxW) {
    const out = [];
    for (const para of String(text).split('\n')) {
      let line = '';
      for (const w of para.split(/\s+/)) {
        const tryL = line ? line + ' ' + w : w;
        if (ctx.measureText(tryL).width > maxW && line) { out.push(line); line = w; } else line = tryL;
      }
      out.push(line);
    }
    return out;
  }
  async function saveCanvas(cv, name) {
    const blob = await new Promise((ok) => cv.toBlob(ok, 'image/png'));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return studio.post.saveGraphic(name, bytes);
  }
  function loadImage(url) { return new Promise((ok, ko) => { const im = new Image(); im.onload = () => ok(im); im.onerror = ko; im.src = url; }); }
  // Bandeau de nom : largeur naturelle pour une image de 1920 de large (à l'échelle 2).
  async function bannerGraphic(name, sub, bg, fg) {
    const S2 = 2;
    const cv = document.createElement('canvas');
    const ctx = cv.getContext('2d');
    const f1 = `bold ${56 * S2}px ${FONT}`, f2 = `${36 * S2}px ${FONT}`;
    ctx.font = f1; const w1 = ctx.measureText(name).width;
    ctx.font = f2; const w2 = sub ? ctx.measureText(sub).width : 0;
    const pad = 36 * S2, bar = 12 * S2;
    cv.width = Math.ceil(Math.max(w1, w2) + pad * 2 + bar);
    cv.height = Math.ceil((sub ? 56 + 14 + 36 : 56) * S2 + pad * 1.3);
    ctx.globalAlpha = 0.92; ctx.fillStyle = bg; roundRect(ctx, 0, 0, cv.width, cv.height, 14 * S2); ctx.fill();
    ctx.globalAlpha = 1; ctx.fillStyle = fg; ctx.fillRect(0, 0, bar, cv.height);
    ctx.textBaseline = 'top';
    ctx.font = f1; ctx.fillText(name, bar + pad, pad * 0.65);
    if (sub) { ctx.font = f2; ctx.globalAlpha = 0.9; ctx.fillText(sub, bar + pad, pad * 0.65 + (56 + 14) * S2); }
    const r = await saveCanvas(cv, 'bandeau ' + name);
    return { ...r, natural: (cv.width / S2) / 1920 * 100 };
  }
  // Carton plein écran (titre ou générique de fin).
  async function cardGraphic(o) {
    const cv = document.createElement('canvas');
    cv.width = 1920; cv.height = 1080;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = o.color; ctx.fillRect(0, 0, 1920, 1080);
    if (o.bg === 'image' && o.imageUrl) {
      try {
        const im = await loadImage(o.imageUrl);
        const k = Math.max(1920 / im.width, 1080 / im.height);
        ctx.drawImage(im, (1920 - im.width * k) / 2, (1080 - im.height * k) / 2, im.width * k, im.height * k);
        ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(0, 0, 1920, 1080);
      } catch (e) { /* image illisible : fond uni */ }
    }
    ctx.fillStyle = o.fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 12;
    ctx.font = `bold 96px ${FONT}`;
    const tl = wrapLines(ctx, o.title || '', 1600);
    ctx.font = `${o.kind === 'credits' ? 48 : 56}px ${FONT}`;
    const sl = o.sub ? wrapLines(ctx, o.sub, 1600) : [];
    const lh1 = 112, lh2 = o.kind === 'credits' ? 66 : 74;
    const totalH = tl.length * lh1 + (sl.length ? 40 + sl.length * lh2 : 0);
    let y = (1080 - totalH) / 2 + lh1 / 2;
    ctx.font = `bold 96px ${FONT}`;
    for (const l of tl) { ctx.fillText(l, 960, y); y += lh1; }
    y += 40 - lh1 / 2 + lh2 / 2;
    ctx.font = `${o.kind === 'credits' ? 48 : 56}px ${FONT}`;
    for (const l of sl) { ctx.fillText(l, 960, y); y += lh2; }
    return saveCanvas(cv, (o.kind === 'credits' ? 'generique ' : 'carton ') + (o.title || ''));
  }
  // Titre transparent (miniature, audiogramme) : texte sur un bandeau, image de w×h.
  async function textGraphic(text, sub, fg, band, w, h, pos) {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    const size = Math.round(w / 16);
    ctx.font = `bold ${size}px ${FONT}`;
    const lines = wrapLines(ctx, text, w * 0.86);
    const subSize = Math.round(size * 0.6);
    const blockH = lines.length * size * 1.2 + (sub ? subSize * 1.5 : 0) + size * 0.6;
    const y0 = pos === 'tc' ? h * 0.06 : pos === 'c' ? (h - blockH) / 2 : h - blockH - h * 0.06;
    if (band) { ctx.globalAlpha = 0.88; ctx.fillStyle = band; roundRect(ctx, w * 0.04, y0, w * 0.92, blockH, size * 0.25); ctx.fill(); ctx.globalAlpha = 1; }
    ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    let y = y0 + size * 0.3;
    for (const l of lines) { ctx.font = `bold ${size}px ${FONT}`; ctx.fillText(l, w / 2, y); y += size * 1.2; }
    if (sub) { ctx.font = `${subSize}px ${FONT}`; ctx.fillText(sub, w / 2, y); }
    return saveCanvas(cv, 'titre ' + text);
  }

  // ---------- Habillage : bandeaux, images, image dans l'image, logo, transitions, fondus ----------
  let dressState = null; // copie modifiable de l'habillage pendant que la fenêtre est ouverte
  let logoImage = '';
  const ovLabel = (o) => {
    const when = `de ${T.clock(tlOf(o.s))} à ${T.clock(tlOf(o.e))}`;
    if (o.kind === 'banner') return `Bandeau « ${o.name}${o.sub ? ' — ' + o.sub : ''} », ${when}`;
    if (o.kind === 'pip') return `Image dans l'image : ${camName(o.cam)}, ${when}`;
    return `Image « ${(o.image || '').split(/[\\/]/).pop()} », ${when}`;
  };
  function renderDressList(selectId) {
    const list = $('dress-list');
    list.textContent = '';
    const items = (dressState.overlays || []).slice().sort((a, b) => a.s - b.s);
    if (!items.length) list.appendChild(el('option', { value: '', text: 'Aucun élément pour le moment.' }));
    for (const o of items) list.appendChild(el('option', { value: o.id, text: ovLabel(o) }));
    list.value = selectId || (items[0] ? items[0].id : '');
    for (const b of ['dress-edit', 'dress-del', 'dress-goto']) $(b).disabled = !items.length;
  }
  function updateLogoUi() {
    $('logo-wrap').hidden = !$('logo-on').checked;
    $('logo-name').textContent = logoImage ? `Logo : ${logoImage.split(/[\\/]/).pop()}` : 'Aucune image.';
    $('tr-at').disabled = $('tr-dur').disabled = $('tr-kind').value === 'none';
  }
  function openDress() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    const v = V();
    dressState = { overlays: JSON.parse(JSON.stringify(v.overlays || [])) };
    const lg = v.logo || prefs.logoLast || {};
    $('logo-on').checked = !!(v.logo && v.logo.on);
    logoImage = lg.image || '';
    $('logo-pos').value = lg.pos || 'tr'; $('logo-size').value = String(lg.size || 10); $('logo-opacity').value = String(lg.opacity || 80);
    const tr = v.transition || {};
    $('tr-kind').value = tr.kind || 'none'; $('tr-at').value = tr.at || 'cuts'; $('tr-dur').value = String(tr.dur || 0.5);
    $('fade-start').value = String((v.fade || {}).start || 0); $('fade-end').value = String((v.fade || {}).end || 0);
    renderDressList();
    updateLogoUi();
    $('dress-dialog').showModal();
    $('dress-list').focus();
    announce(`Habillage de la vidéo : ${(dressState.overlays || []).length} élément(s).`, 'Habillage.');
  }
  function readDress() {
    return {
      overlays: dressState.overlays,
      logo: { on: $('logo-on').checked, image: logoImage, pos: $('logo-pos').value, size: Math.max(3, Math.min(40, +$('logo-size').value || 10)), opacity: Math.max(10, Math.min(100, +$('logo-opacity').value || 80)) },
      transition: { kind: $('tr-kind').value, at: $('tr-at').value, dur: +$('tr-dur').value, ...($('tr-kind').value === 'xfade' ? { name: (V().transition || {}).name || 'fade' } : {}) },
      fade: { start: +$('fade-start').value, end: +$('fade-end').value },
    };
  }
  function applyDress() {
    const d = readDress();
    if (d.logo.on && !d.logo.image) { announce("Choisissez l'image du logo, ou décochez le logo.", null, true); return; }
    prefs.logoLast = { ...d.logo, on: undefined }; savePrefs();
    commit(`Habillage : ${d.overlays.length} élément(s)${d.logo.on ? ', logo' : ''}${d.transition.kind !== 'none' ? ', transitions' : ''}`, (p) => {
      p.vfx = p.vfx || {};
      Object.assign(p.vfx, JSON.parse(JSON.stringify(d)));
    }, { brief: 'Habillage appliqué.' });
  }

  // Fenêtre d'un élément (bandeau, image, image dans l'image). « direct » : ajouté sans passer par l'habillage.
  const ov = { kind: 'banner', edit: null, image: '', direct: false };
  function updateOvUi() {
    $('ov-banner-wrap').hidden = ov.kind !== 'banner';
    $('ov-image-wrap').hidden = ov.kind !== 'image';
    $('ov-cam-wrap').hidden = ov.kind !== 'pip';
    $('ov-border-wrap').hidden = ov.kind !== 'pip';
    $('ov-image-name').textContent = ov.image ? `Image : ${ov.image.split(/[\\/]/).pop()}` : 'Aucune image.';
    document.querySelector('label[for="ov-size"]').textContent = ov.kind === 'banner' ? 'Taille du bandeau (100 = normale)' : 'Taille (% de la largeur de l\'image)';
  }
  function openOverlay(kind, editId, direct) {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    if (kind === 'pip' && !camList().length) { announce("Il faut une vidéo dans le projet pour l'image dans l'image.", null, true); return; }
    if (direct) dressState = { overlays: JSON.parse(JSON.stringify(V().overlays || [])) };
    ov.direct = !!direct;
    const o = editId ? dressState.overlays.find((x) => x.id === editId) : null;
    ov.kind = o ? o.kind : kind; ov.edit = o ? o.id : null; ov.image = o ? (o.image || '') : '';
    const last = (prefs.ovLast || {})[ov.kind] || {};
    const r = selectionRange();
    const start = o ? tlOf(o.s) : r ? r.a : playhead;
    const dur = o ? Math.max(0.5, tlOf(o.e) - tlOf(o.s)) : r ? Math.max(0.5, r.b - r.a) : (ov.kind === 'banner' ? 6 : 10);
    $('ov-title').textContent = { banner: 'Bandeau de nom', image: 'Image à l\'écran', pip: "Image dans l'image" }[ov.kind] + (o ? ' : modifier' : '');
    $('ov-name').value = o ? o.name || '' : '';
    $('ov-sub').value = o ? o.sub || '' : '';
    $('ov-bgcolor').value = (o && o.bg) || last.bg || '#8a2c0f';
    $('ov-fgcolor').value = (o && o.fg) || last.fg || '#ffffff';
    const cs = $('ov-cam');
    cs.textContent = '';
    for (const t of camList()) cs.appendChild(el('option', { value: t.id, text: t.name }));
    cs.value = (o && o.cam) || (camList().find((t) => t.id !== previewId) || camList()[0] || {}).id || '';
    $('ov-start').value = String(Math.round(start * 10) / 10);
    $('ov-dur').value = String(Math.round(dur * 10) / 10);
    $('ov-pos').value = (o && o.pos) || last.pos || { banner: 'bl', image: 'tr', pip: 'br' }[ov.kind];
    $('ov-size').value = String((o && o.userSize) || last.userSize || { banner: 100, image: 25, pip: 28 }[ov.kind]);
    $('ov-fade').value = String((o && o.fadeIn) || last.fade || (ov.kind === 'banner' ? 0.3 : 0));
    $('ov-opacity').value = String((o && o.opacity) || 100);
    $('ov-border').checked = o ? !!o.border : last.border !== false;
    $('ov-go').textContent = o ? 'Appliquer' : 'Ajouter';
    $('ov-help').textContent = r && !o ? 'Début et durée repris de la sélection.' : 'Début repris de la tête de lecture.';
    updateOvUi();
    $('ov-dialog').showModal();
    (ov.kind === 'banner' ? $('ov-name') : ov.kind === 'image' ? $('ov-image-pick') : $('ov-cam')).focus();
  }
  async function confirmOverlay() {
    const start = Math.max(0, parseFloat(String($('ov-start').value).replace(',', '.')) || 0);
    const dur = Math.max(0.5, parseFloat(String($('ov-dur').value).replace(',', '.')) || 5);
    const userSize = Math.max(5, Math.min(300, +$('ov-size').value || 30));
    const fade = +$('ov-fade').value;
    const o = { id: ov.edit || 'o' + Date.now().toString(36), kind: ov.kind, s: sOf(start), e: sOf(Math.min(duration(), start + dur)), pos: $('ov-pos').value, userSize, size: userSize, fadeIn: fade, fadeOut: fade, opacity: Math.max(10, Math.min(100, +$('ov-opacity').value || 100)) };
    if (o.e <= o.s) o.e = o.s + dur;
    if (ov.kind === 'banner') {
      const name = $('ov-name').value.trim();
      if (!name) { announce('Écrivez le nom du bandeau.', null, true); return false; }
      Object.assign(o, { name, sub: $('ov-sub').value.trim(), bg: $('ov-bgcolor').value, fg: $('ov-fgcolor').value });
      const g = await bannerGraphic(name, o.sub, o.bg, o.fg);
      if (!g) { announce('Bandeau impossible à créer.', null, true); return false; }
      o.png = g.rel; o.size = Math.round(g.natural * userSize) / 100;
    } else if (ov.kind === 'image') {
      if (!ov.image) { announce("Choisissez d'abord l'image.", null, true); return false; }
      o.image = ov.image;
    } else {
      o.cam = $('ov-cam').value; o.border = $('ov-border').checked;
    }
    prefs.ovLast = { ...(prefs.ovLast || {}), [ov.kind]: { bg: o.bg, fg: o.fg, pos: o.pos, userSize, fade, border: o.border } };
    savePrefs();
    dressState.overlays = dressState.overlays.filter((x) => x.id !== o.id).concat([o]);
    if (ov.direct) {
      commit(`${ov.edit ? 'Modifié' : 'Ajouté'} : ${ovLabel(o)}`, (p) => { p.vfx = p.vfx || {}; p.vfx.overlays = JSON.parse(JSON.stringify(dressState.overlays)); }, { brief: ov.edit ? 'Modifié.' : 'Ajouté.' });
    } else {
      renderDressList(o.id);
      announce(`${ovLabel(o)}. Cliquez sur Appliquer dans l'habillage pour valider.`);
    }
    return true;
  }

  // ---------- Carton de titre / générique de fin ----------
  const card = { image: '', music: null };
  function updateCardUi() {
    $('card-color-wrap').hidden = $('card-bg').value !== 'color';
    $('card-image-wrap').hidden = $('card-bg').value !== 'image';
    $('card-image-name').textContent = card.image ? `Image : ${card.image.split(/[\\/]/).pop()}` : 'Aucune image.';
    $('card-music-name').textContent = card.music ? `Musique : « ${card.music.track.name} » (${T.say(card.music.duration)}) ; le carton dure le temps de la musique.` : 'Sans musique (silence).';
    $('card-dur').disabled = !!card.music;
  }
  function openCard(kind) {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    const last = prefs.cardLast || {};
    card.image = last.image || ''; card.music = null;
    $('card-kind').value = kind || last.kind || 'title';
    $('card-text1').value = kind === 'credits' ? 'Merci de nous avoir écoutés' : ((project.exportMeta && project.exportMeta.title) || defaultTitle());
    $('card-text2').value = '';
    $('card-bg').value = last.bg || 'color'; $('card-color').value = last.color || '#8a2c0f'; $('card-fg').value = last.fg || '#ffffff';
    $('card-dur').value = String(last.dur || 5); $('card-zoom').value = last.zoom || 'none';
    $('card-pos').value = kind === 'credits' ? 'end' : (last.pos || 'start');
    updateCardUi();
    $('card-dialog').showModal();
    $('card-text1').focus();
    announce('Carton de titre ou générique de fin.');
  }
  async function confirmCard() {
    const o = { kind: $('card-kind').value, title: $('card-text1').value.trim(), sub: $('card-text2').value.trim(), bg: $('card-bg').value, color: $('card-color').value, fg: $('card-fg').value, dur: +$('card-dur').value, zoom: $('card-zoom').value, pos: $('card-pos').value };
    if (!o.title && !o.sub) { announce('Écrivez au moins un titre.', null, true); return; }
    prefs.cardLast = { ...o, image: card.image, title: undefined, sub: undefined }; savePrefs();
    if (o.bg === 'image' && card.image) o.imageUrl = await studio.post.fileUrl(card.image);
    const g = await cardGraphic(o);
    if (!g) { announce('Carton impossible à créer.', null, true); return; }
    let prep = card.music;
    if (!prep) {
      // Silence de la durée choisie, enregistré dans le dossier du projet.
      const rel = `insertions/${o.kind === 'credits' ? 'Générique de fin' : 'Carton'} - ${Date.now().toString(36)}.wav`;
      const id = await studio.post.wavOpen(rel, 48000);
      await studio.post.wavWrite(id, new Float32Array(Math.round(o.dur * 48000)));
      await studio.post.wavClose(id);
      prep = { track: { id: newTrackId(), kind: 'audio', name: o.kind === 'credits' ? 'Générique de fin' : `Carton : ${o.title || o.sub}`.slice(0, 60), file: rel, view: prefs.view || 'wave', gainDb: 0, silences: [], included: true }, duration: o.dur };
    } else prep = { ...prep, track: { ...prep.track, name: `${o.kind === 'credits' ? 'Générique de fin' : 'Carton'} (${prep.track.name})` } };
    doInsert(prep, { ...DEFAULT_INSERT, mode: 'insert', pos: o.pos, fill: 'image', image: '', imageRel: g.rel, zoom: o.zoom });
  }

  // ---------- Ralenti / accéléré ----------
  function openSpeed() {
    const r = selectionRange();
    if (!project || !r) { announce("Sélectionnez d'abord le passage à ralentir ou accélérer."); return; }
    $('speed-help').textContent = `Sélection de ${T.clock(r.a)} à ${T.clock(r.b)}. Seule l'image change de vitesse ; le son et la durée restent identiques (idéal pour un plan de coupe ou une réaction).`;
    $('speed-k').value = String((prefs.speedLast) || 0.5);
    $('speed-dialog').showModal();
    $('speed-k').focus();
  }
  function applySpeed(remove) {
    const parts = selParts();
    if (!parts.length) return;
    const k = +$('speed-k').value;
    if (!remove) { prefs.speedLast = k; savePrefs(); }
    commit(remove ? 'Ralentis et accélérés retirés de la sélection' : `Image ${k < 1 ? 'ralentie' : 'accélérée'} (×${String(k).replace('.', ',')}) sur la sélection`, (p) => {
      p.vfx = p.vfx || {};
      let list = p.vfx.speed || [];
      for (const pr of parts) {
        const out = [];
        for (const z of list) {
          if (z.e <= pr.s || z.s >= pr.e) { out.push(z); continue; }
          if (z.s < pr.s) out.push({ ...z, e: pr.s });
          if (z.e > pr.e) out.push({ ...z, s: pr.e });
        }
        list = out;
        if (!remove) list.push({ s: pr.s, e: pr.e, k });
      }
      p.vfx.speed = list.sort((a, b) => a.s - b.s);
    });
  }

  // ---------- Miniature YouTube ----------
  let thumbFile = null;
  function openThumb() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    const vids = videoTracks().filter((t) => videoMedia.has(t.id));
    if (!vids.length) { announce('Ce projet ne contient pas de vidéo prête.', null, true); return; }
    const sel = $('thumb-source');
    sel.textContent = '';
    if (multicamOn()) sel.appendChild(el('option', { value: '__mc', text: 'Montage multicaméra (caméra affichée à cet instant)' }));
    for (const t of vids) sel.appendChild(el('option', { value: t.id, text: t.name }));
    sel.value = multicamOn() ? '__mc' : (vids.find((t) => t.id === previewId) || vids[0]).id;
    const last = prefs.thumbLast || {};
    $('thumb-text').value = last.text !== undefined ? last.text : ((project.exportMeta && project.exportMeta.title) || '');
    $('thumb-pos').value = last.pos || 'bc'; $('thumb-fg').value = last.fg || '#ffffff'; $('thumb-band').value = last.band || '#8a2c0f';
    $('thumb-img').hidden = true; thumbFile = null; $('thumb-open').disabled = true;
    $('thumb-help').textContent = `Image prise à ${T.clock(playhead)} (tête de lecture).`;
    $('thumb-dialog').showModal();
    $('thumb-source').focus();
    announce(`Miniature YouTube, image à ${T.say(playhead)}.`, 'Miniature YouTube.');
  }
  async function makeThumb() {
    const src = $('thumb-source').value;
    const text = $('thumb-text').value.trim();
    prefs.thumbLast = { text, pos: $('thumb-pos').value, fg: $('thumb-fg').value, band: $('thumb-band').value }; savePrefs();
    const mc = src === '__mc';
    const id = mc ? null : src;
    const spec = videoSpec(id || (V().multicam.cams || [])[0], { multicam: mc, aspect: '16:9', resolution: '720' });
    if (text) {
      const g = await textGraphic(text, '', $('thumb-fg').value, $('thumb-band').value, 1280, 720, $('thumb-pos').value);
      spec.overlays = spec.overlays.concat([{ kind: 'png', rel: g.rel, s: -1e9, e: 1e9, pos: 'c', size: 100 }]);
    }
    if (!(await ensureMasks(masksNeeded(spec)))) return;
    $('thumb-help').textContent = 'Création de la miniature…';
    const res = await studio.post.thumbnail({ video: spec, t0: playhead, cuts: project.cuts, gaps: gaps(), name: `${(project.exportMeta && project.exportMeta.title) || defaultTitle()} - miniature` });
    if (!res.ok) { $('thumb-help').textContent = 'Miniature impossible : ' + res.message; announce('Miniature impossible : ' + res.message, null, true); return; }
    thumbFile = res.file;
    const img = $('thumb-img');
    img.src = res.url; img.alt = `Miniature créée (${res.w} × ${res.h})${text ? ', avec le texte « ' + text + ' »' : ''}`; img.hidden = false;
    $('thumb-open').disabled = false;
    $('thumb-help').textContent = `Miniature enregistrée : ${res.file} (${Math.round(res.size / 1024)} Ko).`;
    beep('done');
    announce(`Miniature enregistrée dans ${res.file}, ${Math.round(res.size / 1024)} kilo-octets.`, 'Miniature enregistrée.');
  }

  // ---------- Audiogramme ----------
  let agImage = '';
  function agRange() {
    const r = selectionRange();
    return $('ag-range-sel').checked && r ? { t0: r.a, t1: r.b } : { t0: 0, t1: duration() };
  }
  function updateAgUi() {
    $('ag-color-wrap').hidden = $('ag-bg').value !== 'color';
    $('ag-image-wrap').hidden = $('ag-bg').value !== 'image';
    $('ag-image-name').textContent = agImage ? `Image : ${agImage.split(/[\\/]/).pop()}` : 'Aucune image.';
    const ids = [...document.querySelectorAll('#ag-tracks input:checked')].map((c) => c.value);
    const { t0, t1 } = agRange();
    $('ag-go').disabled = !ids.length;
    $('ag-summary').textContent = ids.length ? `Durée ${T.say(t1 - t0)}${t1 - t0 > 90 ? ' (les réseaux sociaux préfèrent souvent moins de 90 secondes : sélectionnez un extrait)' : ''}.` : 'Cochez au moins une piste.';
  }
  function openAudiogram() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    const last = prefs.agLast || {};
    const r = selectionRange();
    $('ag-range-sel').disabled = !r;
    $('ag-range-sel-label').textContent = r ? `La sélection, de ${T.clock(r.a)} à ${T.clock(r.b)} (${T.say(r.b - r.a)})` : 'La sélection (aucune sélection)';
    $('ag-range-all-label').textContent = `Tout le montage (${T.say(duration())})`;
    $('ag-range-sel').checked = !!r; $('ag-range-all').checked = !r;
    $('ag-aspect').value = last.aspect || '1:1'; $('ag-bg').value = last.bg || 'color'; $('ag-color').value = last.color || '#8a2c0f';
    $('ag-wave').value = last.wave || 'line'; $('ag-wcolor').value = last.waveColor || '#ffffff'; $('ag-res').value = last.res || '1080';
    agImage = last.image || '';
    $('ag-text').value = (project.exportMeta && project.exportMeta.title) || defaultTitle();
    $('ag-sub').value = last.sub || 'À contre clichés';
    const box = $('ag-tracks');
    box.textContent = '';
    for (const t of visibleTracks().filter((x) => x.kind !== 'video' || x.mixAudio)) {
      const cb = el('input', { type: 'checkbox', id: `ag-tr-${t.id}`, value: t.id });
      cb.checked = true;
      cb.addEventListener('change', updateAgUi);
      box.appendChild(el('div', { class: 'field check' }, cb, el('label', { for: cb.id, text: t.kind === 'video' ? `Son de « ${t.name} »` : t.name })));
    }
    updateAgUi();
    $('ag-dialog').showModal();
    $('ag-aspect').focus();
    announce('Audiogramme. Réglages de la dernière fois repris.', 'Audiogramme.');
  }
  async function agSpec(t0, t1) {
    const o = { aspect: $('ag-aspect').value, bg: $('ag-bg').value, color: $('ag-color').value, wave: $('ag-wave').value, waveColor: $('ag-wcolor').value, res: $('ag-res').value, image: agImage, sub: $('ag-sub').value.trim() };
    prefs.agLast = o; savePrefs();
    if (o.bg === 'image' && !agImage) { announce("Choisissez d'abord l'image de fond.", null, true); return null; }
    const text = $('ag-text').value.trim();
    const overlays = [];
    if (text || o.sub) {
      const vertical = o.aspect === '9:16';
      const g = await textGraphic(text || o.sub, text ? o.sub : '', '#ffffff', o.bg === 'image' ? 'rgba(0,0,0,0.55)' : '', 1600, vertical ? 1200 : 700, 'c');
      overlays.push({ kind: 'png', rel: g.rel, s: t0 - 1, e: t1 + 1, pos: 'tc', size: 92 });
    }
    return {
      audiogram: { bg: o.bg, color: o.color, wave: o.wave, waveColor: o.waveColor, imageRel: o.bg === 'image' ? agImage : undefined },
      aspect: o.aspect, resolution: o.res, overlays, fps: 30, trackId: null, path: null,
    };
  }
  async function startAudiogram() {
    const ids = [...document.querySelectorAll('#ag-tracks input:checked')].map((c) => c.value);
    const { t0, t1 } = agRange();
    const spec = await agSpec(t0, t1);
    if (!spec) return;
    const title = (project.exportMeta && project.exportMeta.title) || defaultTitle();
    const base = `${title} - audiogramme${t1 - t0 < duration() - 0.1 ? ' (extrait)' : ''}`;
    const req = {
      label: `${title} — audiogramme ${spec.aspect}`, baseName: base,
      tracks: ids.map((id) => trackReq(trackById(id))), cuts: project.cuts, gaps: gaps(), t0, t1,
      settings: { channels: 'stereo', loudness: '-14', fadeIn: '0.3', fadeOut: '0.5' }, placements: {},
      meta: { title, artist: exportPrefs().artist, album: exportPrefs().album, description: '', year: '' },
      chapters: [], youtubeChapters: [], youtubeList: false,
      outputs: [{ kind: 'video', label: 'audiogramme', trackIds: [], fileBase: base }],
      video: { ...spec, mixIds: ids, sound: 'mix', container: 'mp4', codec: 'h264', quality: 'high', hw: videoPrefs().hw },
    };
    const res = await studio.post.exportStart(req);
    if (!res.ok) { announce('Audiogramme impossible : ' + res.message, null, true); return; }
    exportJobs.set(res.id, { label: req.label, dir: res.dir, last: -1 });
    renderExport({ id: res.id, label: req.label, state: 'queued', ratio: 0, dir: res.dir, results: [] });
    announce(`Audiogramme lancé : ${T.say(t1 - t0)}. La fin sera annoncée.`, 'Audiogramme lancé.');
  }

  function initVideoFx() {
    // Effets d'une vidéo.
    for (const id of ['vfx-bg', 'vfx-color-mode']) $(id).addEventListener('change', updateVfxUi);
    $('vfx-strength').addEventListener('input', updateVfxUi);
    $('vfx-soft').addEventListener('input', updateVfxUi);
    $('vprev-dur').addEventListener('change', () => { prefs.previewDur = +$('vprev-dur').value; savePrefs(); announce(`Durée de l'aperçu : ${prefs.previewDur} secondes (retenue).`); });
    $('vprev-redo').addEventListener('click', () => { prefs.previewDur = +$('vprev-dur').value; savePrefs(); if (lastPreview) previewFive(lastPreview.spec, lastPreview.opts); });
    $('vfx-image-pick').addEventListener('click', async () => { const r = await studio.post.pickImage('Image de fond'); if (r) { vfxImage = r.rel; updateVfxUi(); announce('Image choisie : ' + r.name); } });
    $('vfx-preview').addEventListener('click', async () => {
      const val = readVfx(camSet(vfxTarget).bg);
      if (val.bg && val.bg.mode === 'image' && !val.bg.image) { announce("Choisissez d'abord une image de fond.", null, true); return; }
      const spec = videoSpec(vfxTarget, { overlays: [], logo: null, transition: null, fade: null });
      spec.cams[vfxTarget] = { ...spec.cams[vfxTarget], adj: val.adj, bg: val.bg ? { ...val.bg, imageRel: val.bg.image } : null };
      previewFive(spec);
    });
    $('vfx-dialog').addEventListener('close', () => { const rv = $('vfx-dialog').returnValue; if (rv === 'ok') applyVfx(false); else if (rv === 'reset') applyVfx(true); focusBody(focusLane); });
    // Multicaméra.
    $('mc-on').addEventListener('change', () => { $('mc-set').disabled = !$('mc-on').checked; });
    $('mc-dialog').addEventListener('close', () => { if ($('mc-dialog').returnValue === 'ok') applyMulticam(); focusBody(focusLane); });
    // Habillage.
    $('logo-on').addEventListener('change', updateLogoUi);
    $('tr-kind').addEventListener('change', updateLogoUi);
    $('logo-pick').addEventListener('click', async () => { const r = await studio.post.pickImage('Logo (PNG transparent conseillé)'); if (r) { logoImage = r.rel; updateLogoUi(); announce('Logo choisi : ' + r.name); } });
    $('dress-add-banner').addEventListener('click', () => openOverlay('banner'));
    $('dress-add-image').addEventListener('click', () => openOverlay('image'));
    $('dress-add-pip').addEventListener('click', () => openOverlay('pip'));
    $('dress-edit').addEventListener('click', () => { if ($('dress-list').value) openOverlay(null, $('dress-list').value); });
    $('dress-goto').addEventListener('click', () => { const o = dressState.overlays.find((x) => x.id === $('dress-list').value); if (o) { setPlayhead(tlOf(o.s)); announce(`Tête de lecture à ${T.say(tlOf(o.s))}.`); } });
    $('dress-del').addEventListener('click', () => {
      const id = $('dress-list').value;
      const o = dressState.overlays.find((x) => x.id === id);
      if (!o) return;
      dressState.overlays = dressState.overlays.filter((x) => x.id !== id);
      renderDressList();
      announce(`Retiré : ${ovLabel(o)}. Cliquez sur Appliquer pour valider.`);
      $('dress-list').focus();
    });
    $('dress-list').addEventListener('keydown', (e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); $('dress-del').click(); } else if (e.key === 'Enter') { e.preventDefault(); $('dress-edit').click(); } });
    $('dress-preview').addEventListener('click', () => {
      const vids = camList();
      if (!vids.length) { announce('Pas de vidéo dans le projet.', null, true); return; }
      const d = readDress();
      const spec = videoSpec(multicamOn() ? vids[0].id : (vids.find((t) => t.id === previewId) || vids[0]).id, { multicam: true });
      Object.assign(spec, { overlays: d.overlays.map((o) => ({ ...o, kind: o.kind === 'pip' ? 'pip' : 'png', rel: o.kind === 'pip' ? undefined : (o.png || o.image) })), logo: d.logo.on && d.logo.image ? { ...d.logo, rel: d.logo.image } : null, transition: d.transition, fade: d.fade });
      previewFive(spec);
    });
    $('dress-dialog').addEventListener('close', () => { if ($('dress-dialog').returnValue === 'ok') applyDress(); focusBody(focusLane); });
    // Élément d'habillage.
    $('ov-image-pick').addEventListener('click', async () => { const r = await studio.post.pickImage('Image à afficher'); if (r) { ov.image = r.rel; updateOvUi(); announce('Image choisie : ' + r.name); } });
    $('ov-form').addEventListener('submit', async (e) => {
      if (e.submitter && e.submitter.value === 'ok') { e.preventDefault(); if (await confirmOverlay()) $('ov-dialog').close('ok'); }
    });
    $('ov-dialog').addEventListener('close', () => { if (ov.direct || !$('dress-dialog').open) focusBody(focusLane); else $('dress-list').focus(); });
    // Carton.
    $('card-bg').addEventListener('change', updateCardUi);
    $('card-image-pick').addEventListener('click', async () => { const r = await studio.post.pickImage('Image de fond du carton'); if (r) { card.image = r.rel; updateCardUi(); announce('Image choisie : ' + r.name); } });
    $('card-music-pick').addEventListener('click', async () => { const r = await studio.post.insertPrepare(); if (r && r.ok) { card.music = r; updateCardUi(); announce(`Musique choisie : ${r.track.name}, ${T.say(r.duration)}.`); } else if (r && !r.canceled) announce('Musique impossible : ' + r.message, null, true); });
    $('card-music-clear').addEventListener('click', () => { card.music = null; updateCardUi(); announce('Sans musique.'); });
    $('card-dialog').addEventListener('close', () => { if ($('card-dialog').returnValue === 'ok') confirmCard(); focusBody(focusLane); });
    // Vitesse.
    $('speed-dialog').addEventListener('close', () => { const rv = $('speed-dialog').returnValue; if (rv === 'ok' || rv === 'remove') applySpeed(rv === 'remove'); focusBody(focusLane); });
    // Miniature.
    $('thumb-go').addEventListener('click', makeThumb);
    $('thumb-open').addEventListener('click', () => { if (thumbFile) studio.openPath(thumbFile.replace(/[\\/][^\\/]*$/, '')); });
    $('thumb-dialog').addEventListener('close', () => focusBody(focusLane));
    // Audiogramme.
    for (const id of ['ag-bg', 'ag-aspect']) $(id).addEventListener('change', updateAgUi);
    for (const rb of document.querySelectorAll('input[name="ag-range"]')) rb.addEventListener('change', updateAgUi);
    $('ag-image-pick').addEventListener('click', async () => { const r = await studio.post.pickImage("Image de fond de l'audiogramme"); if (r) { agImage = r.rel; updateAgUi(); announce('Image choisie : ' + r.name); } });
    $('ag-preview').addEventListener('click', async () => {
      const ids = [...document.querySelectorAll('#ag-tracks input:checked')].map((c) => c.value);
      if (!ids.length) return;
      const t0 = Math.max(0, Math.min(playhead, duration() - 0.5));
      const spec = await agSpec(t0, t0 + 5);
      if (!spec) return;
      const t = trackById(ids[0]);
      previewFive(spec, { audioRel: t.kind === 'video' ? t.file : t.file, audioAt: T.fileTime(t, sOf(t0), gaps(), fileDur(t)) || 0 });
    });
    $('ag-dialog').addEventListener('close', () => { if ($('ag-dialog').returnValue === 'ok') startAudiogram(); focusBody(focusLane); });
    // Aperçu.
    $('vprev-dialog').addEventListener('close', () => { const v = $('vprev-video'); v.pause(); v.removeAttribute('src'); v.load(); });
    studio.post.onProgress((trackId, ratio, kind) => { if (kind === 'masque') onMaskProgress(trackId, ratio); });
  }

  // ======================= Étape 6 : transcription, sous-titres, repérage, audiodescription =======================
  const ST = Subtitles;
  const transcripts = new Map(); // trackId → { segments, model, … } (enregistré dans le dossier du projet)
  const HALLU = /(sous-titr|amara\.org|merci d'avoir regard|abonnez-vous|n'oubliez pas de vous abonner|♪|^\s*\[.*\]\s*$|^\s*\(.*\)\s*$)/i;
  const FILLER = /^(euh+|heu+|hum+|hmm+|mmh+|hein|bah|ben|beh|euhm+|ehm+)$/i;
  const isFillerWord = (w) => FILLER.test(String(w).toLowerCase().replace(/[.,!?;:…«»"]/g, ''));
  const norm = (x) => String(x).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const trObj = () => Object.fromEntries([...transcripts].filter(([id]) => trackById(id)).map(([id, d]) => [id, d]));
  const adTracks = () => (project ? project.tracks.filter((t) => t.ad && t.included !== false) : []);

  async function loadTranscripts() {
    transcripts.clear();
    if (!project) return;
    const res = await studio.post.transcriptLoad(project.tracks.map((t) => t.id));
    for (const [id, d] of Object.entries(res || {})) transcripts.set(id, d);
    refreshTextSoon();
  }

  // Passages (segments) placés sur le montage, dans l'ordre.
  function trSegments() {
    const out = [];
    const cuts = T.normalize(project.cuts || []);
    for (const [id, d] of transcripts) {
      const t = trackById(id);
      if (!t) continue;
      d.segments.forEach((seg, si) => {
        const S0 = ST.sourceTime(t, seg.s, project.gaps), S1 = ST.sourceTime(t, seg.e, project.gaps);
        const a = T.toTimeline(S0, cuts), b = T.toTimeline(S1, cuts);
        if (a.inCut && b.inCut && T.toTimeline((S0 + S1) / 2, cuts).inCut && Math.abs(b.t - a.t) < 0.05) return;
        out.push({ id, si, seg, who: t.name, t: a.t, e: Math.max(a.t + 0.1, b.t) });
      });
    }
    return out.sort((x, y) => x.t - y.t);
  }
  function subtitleCues(opts = {}) {
    const ids = project.tracks.filter((t) => t.included !== false && (opts.withAd || !t.ad)).map((t) => t.id);
    return ST.cues(ST.words(project, trObj(), { trackIds: ids, dropFillers: true }), { names: !!opts.names });
  }

  // ---------- Transcrire ----------
  let trStatus = null;
  let dlLastSay = -1;
  async function refreshModels() {
    trStatus = await studio.post.whisperStatus();
    const sel = $('tr-model');
    const cur = sel.value || (prefs.tr && prefs.tr.model) || 'recommande';
    sel.textContent = '';
    for (const [k, m] of Object.entries(trStatus.models)) sel.appendChild(el('option', { value: k, text: `${m.label}${m.present ? ' — téléchargé' : ''}` }));
    sel.value = cur;
    // Moyens de calcul : la carte graphique la plus puissante est choisie d'office.
    const ds = $('tr-device');
    const gpus = (trStatus.devices || []).filter((d) => d.gpu >= 0);
    const best = gpus.slice().sort((a, b) => (b.kind === 'gpu') - (a.kind === 'gpu') || (b.total || 0) - (a.total || 0))[0];
    const gName = (d) => `${d.description || d.name}${d.total ? `, ${Math.round(d.total / 1e9)} Go` : ''}${d.backend ? ` (${d.backend})` : ''}`;
    const prevDev = ds.value || (prefs.tr && prefs.tr.device) || 'auto';
    ds.textContent = '';
    ds.appendChild(el('option', { value: 'auto', text: best ? `Automatique : ${gName(best)}` : 'Automatique' }));
    for (const g of gpus) ds.appendChild(el('option', { value: String(g.gpu), text: `Carte graphique : ${gName(g)}` }));
    ds.appendChild(el('option', { value: 'cpu', text: 'Processeur seul (plus lent)' }));
    ds.value = [...ds.options].some((o) => o.value === prevDev) ? prevDev : 'auto';
    updateTrUi();
  }
  function updateTrUi() {
    if (!trStatus) return;
    const m = trStatus.models[$('tr-model').value];
    const gpus = (trStatus.devices || []).filter((d) => d.gpu >= 0);
    $('tr-engine').textContent = !trStatus.engine ? "Le moteur de transcription n'est pas présent dans cette version de l'app (il est inclus dans les versions installées)."
      : gpus.length ? `${gpus.length} carte${gpus.length > 1 ? 's' : ''} graphique${gpus.length > 1 ? 's' : ''} détectée${gpus.length > 1 ? 's' : ''} ; la plus puissante est choisie automatiquement (bien plus rapide que la durée du son). Si elle échoue, le calcul reprend tout seul sur le processeur.`
      : (trStatus.devices || []).length ? "Aucune carte graphique utilisable détectée (pilote à jour ?) : calcul sur le processeur, à peu près la durée du son avec le modèle recommandé, moins avec le rapide."
      : 'Le calcul utilisera la carte graphique si possible, sinon le processeur.';
    $('tr-model-status').textContent = m.present ? 'Modèle présent sur cet ordinateur.' : "Modèle pas encore téléchargé (une seule fois ; il reste ensuite sur l'ordinateur).";
    $('tr-download').hidden = m.present; $('tr-delete').hidden = !m.present;
    const ids = [...document.querySelectorAll('#tr-tracks input:checked')].map((c) => c.value);
    $('tr-go').disabled = !trStatus.engine || !m.present || !ids.length;
    $('tr-summary').textContent = !ids.length ? 'Cochez au moins une piste.' : `${ids.length} piste${ids.length > 1 ? 's' : ''} à transcrire. Vous pouvez fermer cette fenêtre et continuer à travailler : l'avancement est annoncé.`;
  }
  async function openTranscribe() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    const p = prefs.tr || {};
    $('tr-lang').value = p.lang || 'fr';
    $('tr-fillers').checked = p.fillers !== false;
    $('tr-replace').checked = false;
    const box = $('tr-tracks');
    box.textContent = '';
    for (const t of project.tracks.filter((x) => x.kind !== 'video' && x.included !== false)) {
      const cb = el('input', { type: 'checkbox', id: `tr-t-${t.id}`, value: t.id });
      const done = transcripts.has(t.id);
      cb.checked = !done && !T.isAnchored(t);
      cb.addEventListener('change', updateTrUi);
      box.appendChild(el('div', { class: 'field check' }, cb, el('label', { for: cb.id, text: `${t.name}${t.ad ? ' (audiodescription)' : ''}${done ? ' — déjà transcrite' : ''}` })));
    }
    await refreshModels();
    $('tr-dialog').showModal();
    $('tr-model').focus();
    announce('Transcrire. Réglages de la dernière fois repris.', 'Transcrire.');
  }
  async function downloadModel() {
    const key = $('tr-model').value;
    const m = trStatus.models[key];
    $('tr-download').disabled = true; $('tr-dl-cancel').hidden = false; $('tr-dl-prog').hidden = false; $('tr-dl-prog').value = 0;
    dlLastSay = -1;
    announce(`Téléchargement du modèle ${m.label}. L'avancement est annoncé.`);
    const r = await studio.post.whisperDownload(key);
    $('tr-download').disabled = false; $('tr-dl-cancel').hidden = true; $('tr-dl-prog').hidden = true;
    if (r.ok) { beep('done'); announce('Modèle téléchargé. Vous pouvez transcrire.'); } else announce(r.message, null, !r.canceled);
    await refreshModels();
  }
  async function runTranscribe() {
    const ids = [...document.querySelectorAll('#tr-tracks input:checked')].map((c) => c.value);
    const model = $('tr-model').value, lang = $('tr-lang').value === 'auto' ? 'auto' : $('tr-lang').value, fillers = $('tr-fillers').checked;
    const replace = $('tr-replace').checked;
    const device = $('tr-device').value || 'auto';
    prefs.tr = { model, lang: $('tr-lang').value, fillers, device }; savePrefs();
    const todo = ids.filter((id) => replace || !transcripts.has(id));
    if (!todo.length) { announce('Ces pistes sont déjà transcrites (cochez « Refaire » pour recommencer).'); return; }
    announce(`Transcription de ${todo.length} piste${todo.length > 1 ? 's' : ''} lancée. L'avancement est annoncé.`, 'Transcription lancée.');
    let n = 0;
    for (const id of todo) {
      const t = trackById(id);
      if (!t) continue;
      const r = await studio.post.transcribe({ trackId: id, rel: t.file, model, lang, prompt: fillers ? 'Euh, alors, hum, bon, euh… Voilà, donc, euh, on commence.' : '', device });
      if (!r.ok) { if (r.canceled) { announce('Transcription arrêtée.'); return; } announce(`Transcription impossible pour « ${t.name} » : ${r.message}`, null, true); continue; }
      const d = r.data;
      // Phrases inventées dans les silences : exclues des sous-titres (gardées, réactivables).
      let hid = 0;
      for (const seg of d.segments) {
        const pAvg = seg.words.length ? seg.words.reduce((s, w) => s + (w.p ?? 1), 0) / seg.words.length : 1;
        if (HALLU.test(seg.text) && pAvg < 0.6) { seg.hidden = true; seg.auto = true; hid++; }
      }
      if (hid) await studio.post.transcriptSave(id, d);
      transcripts.set(id, d);
      refreshTextSoon();
      n++;
      beep('done');
      const words = d.segments.reduce((s, x) => s + x.words.length, 0);
      announce(`« ${t.name} » transcrite : ${words} mots en ${T.say(d.seconds)}${d.device ? `, calcul : ${d.device}` : ''}${hid ? ` ; ${hid} phrase${hid > 1 ? 's' : ''} probablement inventée${hid > 1 ? 's' : ''} dans un silence, exclue${hid > 1 ? 's' : ''} des sous-titres` : ''}.`, 'Piste transcrite.');
    }
    if (n) announce(`Transcription terminée. Menu Texte › « Texte de l'épisode et sous-titres » pour relire, corriger et exporter.`);
  }
  const trSaid = new Map();
  function onTrProgress(trackId, ratio, kind, extra) {
    if (kind === 'modele') {
      $('tr-dl-prog').value = Math.round(ratio * 100);
      const step = Math.floor(ratio * 4);
      if (step !== dlLastSay && step > 0 && ratio < 1) { dlLastSay = step; announce(`Téléchargement : ${step * 25} % (${Math.round(extra.got / 1e6)} sur ${Math.round(extra.total / 1e6)} Mo).`); }
      return;
    }
    const t = trackById(trackId);
    setStatus(`Transcription${t ? ' de ' + t.name : ''} : ${Math.round(ratio * 100)} %`);
    const step = Math.floor(ratio * 4);
    if (step > 0 && ratio < 1 && trSaid.get(trackId) !== step) { trSaid.set(trackId, step); announce(`Transcription${t ? ' de ' + t.name : ''} : ${step * 25} %.`); }
  }

  // ---------- Texte de l'épisode et sous-titres ----------
  let txtItems = [];
  function renderTxt(keep) {
    const q = norm($('txt-search').value.trim());
    const all = trSegments();
    txtItems = q ? all.filter((x) => norm(x.seg.text).includes(q)) : all;
    const list = $('txt-list');
    const prev = keep || list.value;
    list.textContent = '';
    if (!txtItems.length) list.appendChild(el('option', { value: '', text: q ? 'Aucun passage ne contient ce mot.' : 'Aucune transcription.' }));
    for (const x of txtItems) list.appendChild(el('option', { value: `${x.id}|${x.si}`, text: `${T.clock(x.t)} — ${x.who} : ${x.seg.text}${x.seg.hidden ? ' (exclu des sous-titres)' : ''}${x.seg.edited ? ' (corrigé)' : ''}` }));
    if (prev && txtItems.some((x) => `${x.id}|${x.si}` === prev)) list.value = prev; else if (txtItems.length) list.selectedIndex = 0;
    syncTxtEdit();
    return txtItems.length;
  }
  const txtCur = () => txtItems.find((x) => `${x.id}|${x.si}` === $('txt-list').value);
  function syncTxtEdit() {
    const x = txtCur();
    $('txt-edit').value = x ? x.seg.text : '';
    for (const b of ['txt-apply', 'txt-goto', 'txt-play', 'txt-hide']) $(b).disabled = !x;
    $('txt-hide').textContent = x && x.seg.hidden ? 'Réintégrer dans les sous-titres' : 'Exclure des sous-titres';
  }
  function openText() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    if (!transcripts.size) { announce("Aucune piste n'est transcrite. Menu Texte › Transcrire.", null, true); openTranscribe(); return; }
    $('txt-search').value = '';
    $('txt-names').checked = !!(prefs.txt && prefs.txt.names);
    const n = renderTxt();
    const words = [...transcripts.values()].reduce((s, d) => s + d.segments.reduce((a, x) => a + (x.words || []).length, 0), 0);
    $('txt-help').textContent = `${n} passages, environ ${words} mots, ${transcripts.size} piste${transcripts.size > 1 ? 's' : ''}. Les coupes et passages insérés sont pris en compte. Les corrections sont enregistrées dans le projet.`;
    // Se placer sur le passage le plus proche de la tête de lecture.
    const near = txtItems.findIndex((x) => x.e >= playhead);
    if (near >= 0) { $('txt-list').selectedIndex = near; syncTxtEdit(); }
    $('txt-dialog').showModal();
    $('txt-list').focus();
    announce(`Texte de l'épisode : ${n} passages.`);
  }
  async function saveSeg(x, change, say) {
    const d = transcripts.get(x.id);
    Object.assign(d.segments[x.si], change);
    await studio.post.transcriptSave(x.id, d);
    renderTxt(`${x.id}|${x.si}`);
    refreshTextSoon();
    announce(say);
  }
  function photoDescriptions() {
    const out = [];
    for (const t of tracks()) {
      if (!t.photos || !t.photos.length) continue;
      const g = gaps().find((x) => x.clipId === t.id);
      const t0 = g ? T.toTimeline(g.s, project.cuts).t : 0;
      const each = g ? (g.e - g.s) / t.photos.length : 0;
      t.photos.forEach((p, i) => out.push({ t: t0 + i * each, name: p.name, desc: p.desc }));
    }
    for (const o of V().overlays || []) if (o.photoName) out.push({ t: T.toTimeline(o.s, project.cuts).t, name: o.photoName, desc: o.desc });
    return out.sort((a, b) => a.t - b.t);
  }
  async function exportText(kind) {
    const names = $('txt-names').checked;
    prefs.txt = { names }; savePrefs();
    const title = (project.exportMeta && project.exportMeta.title) || defaultTitle();
    let text, ext = kind;
    if (kind === 'txt') {
      text = ST.text(ST.words(project, trObj(), { trackIds: project.tracks.filter((t) => t.included !== false && !t.ad).map((t) => t.id), dropFillers: true }), { title });
      // Descriptions des photos insérées (à lire aussi pour l'audiodescription).
      const ph = photoDescriptions();
      if (ph.length) text += `\n\nPhotos (descriptions)\n${ph.map((x) => `[${T.clock(x.t)}] ${x.name}${x.desc ? ' : ' + x.desc : ''}`).join('\n')}\n`;
    }
    else { const cues = subtitleCues({ names }); text = kind === 'srt' ? ST.srt(cues) : ST.vtt(cues); }
    const dir = exportPrefs().dirMode === 'custom' ? exportPrefs().dir : null;
    const r = await studio.post.writeText(dir, kind === 'txt' ? `${title} - texte` : `${title} - sous-titres`, ext, text);
    if (r.ok) { beep('done'); announce(`Enregistré : ${r.file}`); } else announce('Export impossible : ' + r.message, null, true);
  }

  // Sous-titres incrustés : une image transparente par sous-titre, puis une liste pour FFmpeg.
  async function burnList(cues, t0, t1, aspect) {
    const W = aspect === '16:9' ? 1920 : 1080;
    const H = aspect === '16:9' ? 260 : 620;
    const fs = aspect === '16:9' ? 54 : 58;
    const draw = (lines) => {
      const cv = document.createElement('canvas');
      cv.width = W; cv.height = H;
      const ctx = cv.getContext('2d');
      if (lines && lines.length) {
        ctx.font = `600 ${fs}px ${FONT}`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        const lh = fs * 1.25;
        const wMax = Math.max(...lines.map((l) => ctx.measureText(l).width));
        const boxH = lines.length * lh + fs * 0.5;
        const y0 = (aspect === '16:9' ? H - fs * 0.8 : H * 0.55) - boxH;
        ctx.fillStyle = 'rgba(0,0,0,0.72)';
        roundRect(ctx, (W - wMax) / 2 - fs * 0.5, y0, wMax + fs, boxH, fs * 0.2); ctx.fill();
        ctx.fillStyle = '#ffffff';
        lines.forEach((l, i) => ctx.fillText(l, W / 2, y0 + fs * 0.25 + lh * (i + 0.5)));
      }
      return new Promise((ok) => cv.toBlob(async (b) => ok(new Uint8Array(await b.arrayBuffer())), 'image/png'));
    };
    const imgs = [await draw(null)];
    const plan = [];
    let cur = t0;
    for (const c of cues) {
      const s = Math.max(t0, c.s), e = Math.min(t1, c.e);
      if (e <= s + 0.05) continue;
      if (s > cur + 0.01) plan.push({ i: 0, d: s - cur });
      imgs.push(await draw(c.lines));
      plan.push({ i: imgs.length - 1, d: e - s });
      cur = e;
    }
    if (t1 > cur) plan.push({ i: 0, d: t1 - cur });
    return studio.post.subtitleImages(imgs, plan);
  }

  // ---------- Repérer ----------
  let findItems = [];
  const KIND_TEXT = { silence: 'Long silence', bruit: 'Bruit fort', hesitation: 'Hésitation' };
  const findLabel = (x) => `${KIND_TEXT[x.kind]} de ${T.clock(x.a)} à ${T.clock(x.b)} (${T.say(x.b - x.a, 1)})${x.who ? `, ${x.who}` : ''}${x.text ? ` : « ${x.text} »` : ''}`;
  // Niveau (dB) de chaque piste incluse sur le montage, 20 fois par seconde.
  function montageLevels(rate) {
    const tracks = visibleTracks().filter((t) => t.kind !== 'video' || t.mixAudio);
    const n = Math.ceil(duration() * rate);
    const per = [];
    for (const t of tracks) {
      const a = analyses.get(t.file);
      if (!a || !a.meta || !a.peaks) continue;
      const env = envelope(a, rate);
      const lv = new Float32Array(n).fill(-120);
      for (let i = 0; i < n; i++) {
        const S = T.toSource(i / rate, project.cuts);
        const ft = T.fileTime(t, S, gaps(), a.meta.duration);
        if (ft === null) continue;
        if ((t.silences || []).some((z) => S >= z.s && S < z.e)) continue;
        lv[i] = 20 * Math.log10((env[Math.min(env.length - 1, Math.floor(ft * rate))] || 0) + 1e-6) + (t.gainDb || 0);
      }
      per.push({ t, lv });
    }
    return { per, n };
  }
  function runFind() {
    if (!project) return;
    const RATE = 20;
    const { per, n } = montageLevels(RATE);
    if (!per.length) { announce("Les pistes sont encore en cours d'analyse ; réessayez dans un instant.", null, true); return; }
    const items = [];
    if ($('find-silence').checked) {
      const minD = +$('find-silence-min').value;
      const mix = new Float32Array(n);
      for (let i = 0; i < n; i++) mix[i] = Math.max(...per.map((p) => p.lv[i]));
      const sorted = Float32Array.from(mix).sort();
      const floor = sorted[Math.floor(sorted.length * 0.1)];
      const thr = Math.min(-30, Math.max(floor + 8, -55));
      let st = -1;
      for (let i = 0; i <= n; i++) {
        const quiet = i < n && mix[i] < thr;
        if (quiet && st < 0) st = i;
        if (!quiet && st >= 0) { if ((i - st) / RATE >= minD) items.push({ kind: 'silence', a: st / RATE, b: i / RATE }); st = -1; }
      }
    }
    if ($('find-noise').checked) {
      for (const { t, lv } of per) {
        const sorted = Float32Array.from(lv).filter((x) => x > -100).sort();
        if (!sorted.length) continue;
        const speech = sorted[Math.floor(sorted.length * 0.9)];
        const thr = Math.min(-2, speech + 9);
        let st = -1;
        for (let i = 0; i <= n; i++) {
          const loud = i < n && lv[i] > thr;
          if (loud && st < 0) st = i;
          if (!loud && st >= 0) { if ((i - st) / RATE <= 0.8) items.push({ kind: 'bruit', a: Math.max(0, (st - 1) / RATE), b: Math.min(duration(), (i + 1) / RATE), track: t.id, who: t.name }); st = -1; }
        }
      }
    }
    if ($('find-filler').checked) {
      for (const w of ST.words(project, trObj())) {
        if (!isFillerWord(w.w)) continue;
        const t = trackById(w.trackId);
        if (!t || t.included === false) continue;
        items.push({ kind: 'hesitation', a: Math.max(0, w.t - 0.04), b: Math.min(duration(), w.e + 0.06), track: w.trackId, who: t.name, text: w.w.replace(/[.,!?;:…]/g, '') });
      }
    }
    findItems = items.sort((x, y) => x.a - y.a);
    prefs.find = { silence: $('find-silence').checked, min: $('find-silence-min').value, noise: $('find-noise').checked, filler: $('find-filler').checked, keep: $('find-keep').value };
    savePrefs();
    renderFind();
    const c = (k) => findItems.filter((x) => x.kind === k).length;
    announce(`${findItems.length} passage${findItems.length > 1 ? 's' : ''} trouvé${findItems.length > 1 ? 's' : ''} : ${c('silence')} long${c('silence') > 1 ? 's' : ''} silence${c('silence') > 1 ? 's' : ''}, ${c('bruit')} bruit${c('bruit') > 1 ? 's' : ''} fort${c('bruit') > 1 ? 's' : ''}, ${c('hesitation')} hésitation${c('hesitation') > 1 ? 's' : ''}.`);
    if (findItems.length) $('find-list').focus();
  }
  function renderFind(idx) {
    const list = $('find-list');
    list.textContent = '';
    if (!findItems.length) list.appendChild(el('option', { value: '', text: 'Rien de trouvé (ou repérage pas encore lancé).' }));
    findItems.forEach((x, i) => list.appendChild(el('option', { value: String(i), text: findLabel(x) })));
    if (findItems.length) list.selectedIndex = Math.min(idx || 0, findItems.length - 1);
    const has = findItems.length > 0;
    for (const b of ['find-goto', 'find-play', 'find-mute', 'find-cut', 'find-skip', 'find-markers']) $(b).disabled = !has;
    $('find-shorten-all').disabled = !findItems.some((x) => x.kind === 'silence');
    $('find-cut-fillers').disabled = !findItems.some((x) => x.kind === 'hesitation');
    $('find-mute-noises').disabled = !findItems.some((x) => x.kind === 'bruit');
  }
  function openFind() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    const p = prefs.find || {};
    $('find-silence').checked = p.silence !== false; $('find-silence-min').value = p.min || '2';
    $('find-noise').checked = p.noise !== false; $('find-filler').checked = p.filler !== false && transcripts.size > 0;
    $('find-filler').disabled = !transcripts.size;
    $('find-keep').value = p.keep || '0.8';
    $('find-filler-help').textContent = transcripts.size ? "Les hésitations viennent de la transcription (cochez « Écrire aussi les hésitations » en transcrivant)." : "Pour les hésitations, transcrivez d'abord (menu Texte › Transcrire).";
    findItems = [];
    renderFind();
    $('find-dialog').showModal();
    $('find-run').focus();
    announce('Repérer : longs silences, bruits forts, hésitations.');
  }
  const findCur = () => findItems[+$('find-list').value];
  // Actions sur plusieurs passages en une seule étape d'annulation (de la fin vers le début).
  function applyFind(list, action, label) {
    if (!list.length) return;
    const desc = list.slice().sort((x, y) => y.a - x.a);
    commit(label, (p) => {
      for (const x of desc) {
        if (action === 'cut') p.cuts = T.addCut(p.cuts, x.a, x.b);
        else if (action === 'shorten') { const keep = +$('find-keep').value; if (x.b - x.a > keep + 0.1) p.cuts = T.addCut(p.cuts, x.a + keep / 2, x.b - keep / 2); }
        else if (action === 'mute') for (const t of p.tracks) { if (x.track ? t.id === x.track : t.included !== false) t.silences = T.addRanges(t.silences, x.a, x.b, p.cuts, { kind: 'pure' }); }
        else if (action === 'marker') p.markers.push({ id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), src: T.toSource((x.a + x.b) / 2, p.cuts), kind: 'edit' });
      }
    });
    if (action === 'cut' || action === 'shorten' || action === 'mute') {
      findItems = findItems.filter((x) => !list.includes(x));
      // Les positions changent après une coupe : on relance le repérage.
      if (action !== 'mute') runFind(); else renderFind();
    }
  }

  // ---------- Audiodescription ----------
  function toggleAd(id) {
    const t = trackById(id);
    if (!t) return;
    commit(t.ad ? `« ${t.name} » n'est plus une audiodescription` : `« ${t.name} » marquée comme audiodescription`, (p) => { const x = p.tracks.find((y) => y.id === id); x.ad = !x.ad; });
  }

  function textMenuItems() {
    const has = transcripts.size > 0;
    return [
      { id: 'transcribe', label: 'Transcrire (Whisper, sur l\'ordinateur)…' },
      { id: 'text', label: "Texte de l'épisode et sous-titres…", enabled: has },
      { id: 'find', label: 'Repérer les longs silences, bruits forts et hésitations…' },
      { type: 'separator' },
      { id: 'toggle-text-edit', label: 'Montage par le texte', checked: teOn() },
      { id: 'go-text-edit', label: 'Aller au montage par le texte (Cmd/Ctrl + Alt + K)', enabled: teOn() },
      { id: 'cut-fillers', label: 'Couper toutes les hésitations (euh, hum…)', enabled: has },
      { id: 'clip', label: 'Créer un extrait pour les réseaux (sélection)… (Cmd/Ctrl + Alt + X)' },
      { type: 'separator' },
      { id: 'export-srt', label: 'Exporter les sous-titres (.srt)', enabled: has },
      { id: 'export-txt', label: "Exporter le texte de l'épisode (.txt)", enabled: has },
      { type: 'separator' },
      { id: 'voiceover-ad', label: 'Enregistrer une audiodescription…' },
    ];
  }

  function initStep6() {
    $('tr-model').addEventListener('change', updateTrUi);
    $('tr-download').addEventListener('click', downloadModel);
    $('tr-dl-cancel').addEventListener('click', () => studio.post.whisperCancel());
    $('tr-delete').addEventListener('click', async () => {
      const key = $('tr-model').value;
      const r = await studio.post.whisperDelete(key);
      announce(r.ok ? 'Modèle supprimé de cet ordinateur.' : 'Suppression impossible : ' + r.message);
      refreshModels();
    });
    $('tr-stop').addEventListener('click', async () => { await studio.post.whisperCancel(); announce('Arrêt demandé.'); });
    $('tr-dialog').addEventListener('close', () => { if ($('tr-dialog').returnValue === 'ok') runTranscribe(); focusBody(focusLane); });
    $('txt-search').addEventListener('input', () => { const n = renderTxt(); clearTimeout(openText.t); openText.t = setTimeout(() => announce(`${n} passage${n > 1 ? 's' : ''}.`), 600); });
    $('txt-list').addEventListener('change', syncTxtEdit);
    $('txt-list').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('txt-goto').click(); } });
    $('txt-apply').addEventListener('click', () => { const x = txtCur(); const v = $('txt-edit').value.replace(/\s+/g, ' ').trim(); if (x && v && v !== x.seg.text) saveSeg(x, { text: v, edited: true }, 'Correction enregistrée.'); });
    $('txt-hide').addEventListener('click', () => { const x = txtCur(); if (x) saveSeg(x, { hidden: !x.seg.hidden, auto: false }, x.seg.hidden ? 'Passage réintégré dans les sous-titres.' : 'Passage exclu des sous-titres.'); });
    $('txt-goto').addEventListener('click', () => { const x = txtCur(); if (!x) return; $('txt-dialog').close(); setPlayhead(x.t); announce(`${sayT(x.t)}, ${x.who}.`); });
    $('txt-play').addEventListener('click', () => { const x = txtCur(); if (!x) return; setSelection('master', x.t, x.e); setPlayhead(x.t, false); startPlayback(); });
    $('txt-srt').addEventListener('click', () => exportText('srt'));
    $('txt-vtt').addEventListener('click', () => exportText('vtt'));
    $('txt-text').addEventListener('click', () => exportText('txt'));
    $('txt-dialog').addEventListener('close', () => { stopPlayback(); focusBody(focusLane); });
    $('find-run').addEventListener('click', runFind);
    $('find-list').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); $('find-goto').click(); } else if (e.key === ' ') { e.preventDefault(); $('find-play').click(); } else if (e.key === 'Delete') { e.preventDefault(); $('find-skip').click(); }
    });
    $('find-goto').addEventListener('click', () => { const x = findCur(); if (!x) return; $('find-dialog').close(); setSelection(x.track && trackById(x.track) ? x.track : 'master', x.a, x.b); setPlayhead(x.a, false); focusBody(x.track || 'master'); announce(`${findLabel(x)}, sélectionné.`); });
    $('find-play').addEventListener('click', () => { const x = findCur(); if (!x) return; setSelection('master', Math.max(0, x.a - 0.7), Math.min(duration(), x.b + 0.7)); setPlayhead(Math.max(0, x.a - 0.7), false); startPlayback(); });
    $('find-mute').addEventListener('click', () => { const x = findCur(); if (x) applyFind([x], 'mute', `Silence à la place : ${findLabel(x)}`); });
    $('find-cut').addEventListener('click', () => { const x = findCur(); if (x) applyFind([x], x.kind === 'silence' ? 'shorten' : 'cut', `${x.kind === 'silence' ? 'Silence raccourci' : 'Coupé'} : ${findLabel(x)}`); });
    $('find-skip').addEventListener('click', () => { const i = +$('find-list').value; findItems.splice(i, 1); renderFind(i); announce('Retiré de la liste.'); });
    $('find-shorten-all').addEventListener('click', () => { const l = findItems.filter((x) => x.kind === 'silence'); applyFind(l, 'shorten', `${l.length} longs silences raccourcis à ${$('find-keep').selectedOptions[0].text}`); });
    $('find-cut-fillers').addEventListener('click', () => { const l = findItems.filter((x) => x.kind === 'hesitation'); applyFind(l, 'cut', `${l.length} hésitations coupées`); });
    $('find-mute-noises').addEventListener('click', () => { const l = findItems.filter((x) => x.kind === 'bruit'); applyFind(l, 'mute', `${l.length} bruits forts remplacés par un silence`); });
    $('find-markers').addEventListener('click', () => applyFind(findItems, 'marker', `${findItems.length} marqueurs posés sur les passages repérés`));
    $('find-dialog').addEventListener('close', () => { if ($('find-dialog').returnValue !== '') focusBody(focusLane); });
    $('vx-subs').addEventListener('change', updateVideoSummary);
    studio.post.onProgress((trackId, ratio, kind, extra) => { if (kind === 'transcription' || kind === 'modele') onTrProgress(trackId, ratio, kind, extra); });
  }


  // ======================= Exporter le projet complet =======================
  let pkgDir = '';
  let pkgOut = null;
  let pkgSaid = -1;
  const sizeText = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1).replace('.', ',')} Go` : `${Math.max(1, Math.round(b / 1e6))} Mo`);
  async function updatePkg() {
    const info = await studio.post.packageInfo($('pkg-exports').checked);
    if (!info) return;
    $('pkg-summary').textContent = `${info.files} fichiers, ${sizeText(info.bytes)} à copier.${info.missing.length ? ` Introuvables (non copiés) : ${info.missing.join(', ')}.` : ''}${pkgDir ? '' : ' Choisissez le dossier de destination.'}`;
    $('pkg-go').disabled = !pkgDir;
  }
  async function openPackage() {
    if (!project) { announce("Ouvrez d'abord un projet."); return; }
    await saveNow();
    pkgDir = (prefs.pkg && prefs.pkg.dir) || '';
    $('pkg-dir').value = pkgDir || 'Aucun dossier choisi';
    $('pkg-exports').checked = !!(prefs.pkg && prefs.pkg.exports);
    $('pkg-prog').hidden = true; $('pkg-open').hidden = true; $('pkg-cancel').hidden = true;
    await updatePkg();
    $('pkg-dialog').showModal();
    (pkgDir ? $('pkg-go') : $('pkg-pick')).focus();
    announce(`Exporter le projet complet. ${$('pkg-summary').textContent}`);
  }
  async function startPackage() {
    prefs.pkg = { dir: pkgDir, exports: $('pkg-exports').checked }; savePrefs();
    await saveNow();
    $('pkg-go').disabled = true; $('pkg-cancel').hidden = false; $('pkg-prog').hidden = false; $('pkg-prog').value = 0; pkgSaid = -1;
    announce("Export du projet complet en cours. L'avancement est annoncé.");
    const r = await studio.post.packageStart(pkgDir, $('pkg-exports').checked);
    $('pkg-cancel').hidden = true; $('pkg-go').disabled = false;
    if (!r.ok) { $('pkg-summary').textContent = r.message; announce(r.message, null, !r.canceled); return; }
    pkgOut = r.dir;
    $('pkg-open').hidden = false;
    $('pkg-summary').textContent = `Projet complet créé : ${r.dir} (${r.files} fichiers, ${sizeText(r.bytes)}).`;
    beep('done');
    announce(`Projet complet créé dans ${r.dir}. Sur l'autre ordinateur : Post-production, Ouvrir un projet, puis le fichier projet.json de ce dossier.`, 'Projet complet créé.');
    $('pkg-open').focus();
  }
  function initPackage() {
    $('pkg-pick').addEventListener('click', async () => { const d = await studio.post.pickExportDir(pkgDir); if (d) { pkgDir = d; $('pkg-dir').value = d; await updatePkg(); announce('Dossier choisi : ' + d); } });
    $('pkg-exports').addEventListener('change', updatePkg);
    $('pkg-go').addEventListener('click', startPackage);
    $('pkg-cancel').addEventListener('click', () => studio.post.packageCancel());
    $('pkg-open').addEventListener('click', () => { if (pkgOut) studio.openPath(pkgOut); });
    $('pkg-dialog').addEventListener('close', () => focusBody(focusLane));
    studio.post.onProgress((id, ratio, kind) => {
      if (kind !== 'projet') return;
      $('pkg-prog').value = Math.round(ratio * 100);
      const step = Math.floor(ratio * 4);
      if (step > 0 && ratio < 1 && step !== pkgSaid) { pkgSaid = step; announce(`Export du projet : ${step * 25} %.`); }
    });
  }

  // ---------- Commandes des menus ----------
  async function menu(action) {
    if (action !== 'diagnostic') showTab('post');
    switch (action) {
      case 'open-session': await beforeSwitch(); loadResult(await studio.post.openSession()); break;
      case 'open-files': await beforeSwitch(); loadResult(await studio.post.openFiles()); break;
      case 'open-project': await beforeSwitch(); loadResult(await studio.post.openProject()); break;
      case 'recent': if (project) await closeProject(true); refreshStart(); $('post-start-title').focus(); announce('Séances et projets récents.'); break;
      case 'add-files': askAddKind(); break;
      case 'save': if (project) { const r = await saveNow(); if (r && r.ok) { beep('done'); announce('Projet enregistré.'); } } break;
      case 'save-version': if (project) await saveVersion(); break;
      case 'package': await openPackage(); break;
      case 'hidden': if (project) showHidden(); break;
      case 'close': if (project) closeProject(); break;
      case 'diagnostic': diagnostic(); break;
      case 'export-video': openVideoExport(); break;
      case 'export': openExport(); break;
      case 'export-selection': openExport({ selection: true }); break;
      case 'settings': openSettings(); break;
      case 'toggle-transport': setTransport(!prefs.transport); break;
      case 'toggle-labels': toggleLabels(); break;
      case 'toggle-text-edit': setTextEdit(!teOn()); break;
      case 'cut-fillers': cutFillers(); break;
      case 'clip': openClip(); break;
      case 'templates': openTemplates(); break;
      case 'youtube': openYouTube(); break;
      case 'smooth-cuts': toggleSmoothCuts(); break;
      case 'panel-next': cyclePanel(1); break;
      case 'panel-prev': cyclePanel(-1); break;
      case 'attach-all': Layout.attachAll(); break;
      default:
        if (action.startsWith('panel:')) { focusPanel(action.slice(6)); return; }
        if (action.startsWith('detach:')) { const id = action.slice(7); if (id === 'transport' && !prefs.transport) setTransport(true, false); if (id === 'preview' && !previewAvailable) { announce("Pas d'aperçu vidéo dans ce projet."); return; } Layout.detach(id); return; }
        if (action.startsWith('layout:')) { Layout.reset(action.slice(7)); return; }
        if (!project) { announce("Ouvrez d'abord un projet."); return; }
        runAction(action, focusLane);
    }
  }

  async function saveVersion() {
    await saveNow();
    const res = await studio.post.saveVersion(project, history);
    if (res && res.ok) {
      projectFile = res.file;
      setStatus(`Version enregistrée : ${res.file}`);
      beep('done');
      announce(`Nouvelle version enregistrée. Vous travaillez maintenant sur ${res.file.split(/[\\/]/).pop()} ; la version précédente reste intacte.`, 'Nouvelle version enregistrée.');
    }
  }

  const SHORTCUTS = [
    [`${mod} + 1 / ${mod} + 2`, 'Onglet Production / Post-production'],
    [`${mod} + O`, 'Ouvrir une séance enregistrée'],
    [`${mod} + S`, 'Enregistrer le projet'],
    [`${mod} + E`, 'Exporter le son (pistes séparées, piste fusionnée, formats, volume, chapitres…)'],
    [`${mod} + Alt + E`, 'Exporter une vidéo (découpée selon le montage, son au choix)'],
    [`${mod} + Alt + F`, 'Effets de la vidéo (flou ou fond par IA, rotation, recadrage, stabilisation, couleurs)'],
    [`${mod} + Alt + M`, 'Montage multicaméra'],
    [`${mod} + Alt + H`, 'Habillage : bandeaux, logo, transitions, fondus'],
    [`${mod} + Alt + Maj + T`, 'Bibliothèque de transitions'],
    [`${mod} + Alt + I`, 'Insérer des photos'],
    [`${mod} + Alt + U`, 'Bibliothèque de bruitages'],
    [`${mod} + Alt + N`, 'Studio de miniature'],
    [`${mod} + Alt + G`, 'Studio de générique'],
    [`${mod} + Alt + B`, 'Ajouter un bandeau de nom'],
    [`${mod} + Alt + T`, 'Insérer un carton de titre'],
    [`${mod} + Alt + P`, "Aperçu de l'image (5 secondes, avec les effets)"],
    [`${mod} + Alt + W`, "Transcrire (Whisper, sur l'ordinateur)"],
    [`${mod} + Alt + L`, "Texte de l'épisode et sous-titres (relire, corriger, chercher un mot, exporter)"],
    [`${mod} + Alt + D`, 'Repérer les longs silences, bruits forts et hésitations'],
    [`${mod} + Maj + S`, 'Enregistrer une nouvelle version'],
    [`${mod} + Z / ${isMac ? 'Cmd + Maj + Z' : 'Ctrl + Y'}`, 'Annuler / Rétablir (avec le nom de l\'action)'],
    ['Espace ou Entrée', 'Lire ou mettre en pause (la sélection si elle existe)'],
    ['J / K / L', 'Lecture arrière / pause / lecture avant (appuyer de nouveau : plus vite)'],
    ['Flèches gauche et droite', `Déplacer la tête de lecture (réglable ; Alt : 0,1 s ; ${mod} : 10 s)`],
    ['Maj + flèches, Maj + Début ou Fin', 'Étendre la sélection'],
    ['Début / Fin', 'Aller au début / à la fin'],
    ['Flèches haut et bas', 'Timeline précédente / suivante'],
    ['A / B / Échap', 'Tout sélectionner / sélectionner entre les marqueurs / effacer la sélection'],
    ['M / Maj + M', 'Poser un marqueur / un chapitre'],
    ['Page précédente / suivante', 'Marqueur précédent / suivant'],
    ['Maj + X', 'Supprimer le marqueur le plus proche'],
    ['S / Maj + S', 'Remplacer la sélection par un silence / par l\'ambiance de la pièce'],
    ['R', 'Rétablir le son de la sélection'],
    ['Suppr', 'Timeline générale : couper sur toutes les pistes ; piste : silence'],
    ['+ / − / 0 (avec Alt : toutes les timelines)', 'Zoom avant / arrière / tout afficher'],
    ['V / I', 'Forme d\'onde ou spectrogramme / exclure la piste'],
    ['P', 'Annoncer la position et la sélection'],
    ['C', 'Écouter sans les traitements (avant) / avec (après)'],
    [`${mod} + I`, 'Insérer un fichier (générique, jingle, musique…)'],
    [`${mod} + Alt + R`, 'Enregistrer une voix off'],
    ['Touche Menu ou Maj + F10', 'Menu contextuel avec toutes les options'],
  ];

  // ---------- Initialisation ----------
  async function init(config) {
    initPrefs(config.post);
    await initPanels();
    initChanges();
    initAppend();
    initTextEdit();
    initTemplates();
    initYouTube();
    initTransitions();
    initVfxLib();
    initAfxLib();
    initPhotos();
    initSfx();
    window.__postOutputId = config.outputId || '';
    window.__postMicId = config.micId || '';
    initTabs();
    $('post-open-session').addEventListener('click', () => menu('open-session'));
    $('post-open-files').addEventListener('click', () => menu('open-files'));
    $('post-open-project').addEventListener('click', () => menu('open-project'));
    initExport();
    initVideoExport();
    initVideoFx();
    initStep6();
    initPackage();
    initStep4();
    $('post-hidden-btn').addEventListener('click', showHidden);
    $('post-start-btn').addEventListener('click', () => { setPlayhead(0); announce('Début.'); });
    $('post-back').addEventListener('click', () => moveHead(-5, false));
    $('post-fwd').addEventListener('click', () => moveHead(5, false));
    $('post-end-btn').addEventListener('click', () => { setPlayhead(duration()); announce('Fin.'); });
    $('post-play').addEventListener('click', togglePlay);
    $('post-preview-source').addEventListener('change', () => setPreviewSource($('post-preview-source').value, true));
    $('post-zoom-in').addEventListener('click', () => zoom('all', 2));
    $('post-zoom-out').addEventListener('click', () => zoom('all', 0.5));
    $('post-zoom-fit').addEventListener('click', () => zoomFit('all'));
    $('post-cut').addEventListener('click', cutSelection);
    $('post-silence').addEventListener('click', () => silenceSelection('pure'));
    $('post-marker').addEventListener('click', () => addMarker('edit'));
    $('post-chapter').addEventListener('click', chapter);
    $('post-undo').addEventListener('click', undo);
    $('post-redo').addEventListener('click', redo);
    $('post-report-copy').addEventListener('click', async () => { await studio.post.copy($('post-report-text').value); announce('Rapport copié.'); });
    $('post-report-save').addEventListener('click', async () => { const r = await studio.post.saveReport($('post-report-text').value); if (r.ok) announce('Rapport enregistré : ' + r.file); });
    studio.post.onProgress((trackId, ratio) => {
      const t = trackById(trackId);
      if (!t) return;
      const a = analyses.get(t.file);
      if (a) { a.progress = ratio; renderLaneStatus(t); }
    });
    window.addEventListener('resize', () => { if (project && active) { if (!userZoomed) fitAll(); renderAll(); } });
    window.addEventListener('pagehide', () => { if (project) studio.post.save(project, history); });
    updateUndoUi();
    updateSelectionUi();
    showTab(prefs.lastTab === 'post' ? 'post' : 'production');
  }

  function setOutput(id) {
    window.__postOutputId = id || '';
    if (player && player.ctx.setSinkId) player.ctx.setSinkId(id || '').catch(() => {});
  }

  return {
    init, menu, undo, redo, showTab, setOutput, SHORTCUTS, keymap, setKey, resetKeys, runKey, FIXED_KEYS,
    isActive: () => active,
    // Pour les tests automatiques.
    _test: { addFiles, run: (a, id) => runAction(a, id), photosAdd: (list) => { for (const x of list) ph.items.push({ ...x, desc: x.desc || '', caption: x.caption || '' }); renderPhotos(); }, setPref: (k, v) => { prefs[k] = v; savePrefs(); }, appendPick, setPlayhead: (t) => setPlayhead(t, false) },
    _state: () => ({ project, playhead, sel, focusLane, history: { index: history.index, labels: history.stack.map((s) => s.label) }, analyses: [...analyses.entries()].map(([k, a]) => [k, !!(a && a.meta)]) }),
  };
})();
