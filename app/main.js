// Processus principal de l'app « À contre clichés Studio ».
'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const {
  app, BrowserWindow, Menu, ipcMain, dialog, shell, clipboard, session, safeStorage, systemPreferences, nativeTheme,
  powerSaveBlocker, powerMonitor, screen,
} = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const { Config } = require('./lib/config');
const { RecordingSession, denoiseFiles, repairInterrupted } = require('./lib/session');
const cloudflare = require('./lib/cloudflare');
const updater = require('./lib/updater');

// Dossier des réglages : on garde celui des premières versions (nom sans « s »)
// pour que le changement de nom de l'app ne fasse pas perdre la configuration.
app.setPath('userData', path.join(app.getPath('appData'), 'A contre cliche Studio'));

let bundle;
try { bundle = require('./generated/worker-bundle.cjs'); } catch (e) { bundle = null; }

const isMac = process.platform === 'darwin';
let win = null;
let config = null;
let recSession = null;
let isRecording = false;
let quitting = false;
let sleepBlocker = null;
let metricsTimer = null;
let hangTimer = null;
let recovered = [];
let postApi = null;
let currentTab = 'production';
let undoLabels = { undo: null, redo: null }; // enregistrements sauvés après un plantage (fenêtre ou ordinateur)

// ---------- Journal (diagnostic des problèmes pendant les longues séances) ----------
function logPath() { return path.join(app.getPath('userData'), 'journal.txt'); }

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  try {
    const p = logPath();
    try { if (fs.statSync(p).size > 2 * 1024 * 1024) fs.renameSync(p, p.replace(/\.txt$/, '-ancien.txt')); } catch (e) { /* pas encore de journal */ }
    fs.appendFileSync(p, line);
  } catch (e) { /* journal facultatif */ }
  if (recSession) { try { fs.appendFileSync(path.join(recSession.dir, 'journal.txt'), line); } catch (e) { /* ignore */ } }
}

// Mémoire et processeur de chaque partie de l'app, une fois par minute pendant l'enregistrement.
function logMetrics() {
  try {
    const byType = {};
    for (const m of app.getAppMetrics()) {
      const t = byType[m.type] || (byType[m.type] = { mem: 0, cpu: 0 });
      t.mem += (m.memory && m.memory.workingSetSize) || 0;
      t.cpu += (m.cpu && m.cpu.percentCPUUsage) || 0;
    }
    const parts = Object.entries(byType).map(([t, v]) => `${t} ${Math.round(v.mem / 1024)} Mo ${v.cpu.toFixed(0)} %`);
    log(`mesures : ${parts.join(' ; ')} ; mémoire libre ${Math.round(os.freemem() / 1048576)} Mo / ${Math.round(os.totalmem() / 1048576)} Mo`);
  } catch (e) { log('mesures impossibles : ' + e.message); }
}

function recordingStarted() {
  if (sleepBlocker === null) sleepBlocker = powerSaveBlocker.start('prevent-display-sleep');
  clearInterval(metricsTimer);
  metricsTimer = setInterval(logMetrics, 60000);
  log(`enregistrement démarré (version ${app.getVersion()}, ${process.platform} ${os.release()}, ${os.cpus()[0] && os.cpus()[0].model})`);
  logMetrics();
}

function recordingEnded(reason) {
  if (sleepBlocker !== null) { try { powerSaveBlocker.stop(sleepBlocker); } catch (e) { /* ignore */ } sleepBlocker = null; }
  clearInterval(metricsTimer);
  metricsTimer = null;
  log('enregistrement arrêté : ' + reason);
}

// La fenêtre a planté ou ne répond plus : on termine proprement les fichiers déjà écrits
// (le son est écrit au fil de l'eau par ce processus, il est donc conservé), puis on la relance.
function recoverRecording(reason) {
  clearTimeout(hangTimer);
  hangTimer = null;
  if (recSession) {
    const s = recSession;
    let raw = [];
    try { raw = s.finish(); } catch (e) { log('finalisation impossible : ' + e.message); }
    recordingEnded('fenêtre relancée (' + reason + ')');
    recSession = null;
    isRecording = false;
    recovered.push({ dir: s.dir, raw, kind: 'window' });
  }
  if (win && !win.isDestroyed()) {
    log('relance de la fenêtre');
    win.webContents.reload();
  }
}

const SIZES = {
  small: [960, 640],
  medium: [1280, 820],
  large: [1600, 1000],
};

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

function menuAction(action) {
  const fn = () => send('menu', action);
  fn.action = action;
  return fn;
}

// Actions de l'onglet Post-production : l'onglet s'affiche d'abord si besoin.
function postAction(action) {
  const fn = () => send('menu', 'post:' + action);
  fn.action = 'post:' + action;
  return fn;
}

// Raccourcis des menus, personnalisables (Aide › Personnaliser les raccourcis).
const DEFAULT_ACCELERATORS = {};
function acc(action, def) {
  DEFAULT_ACCELERATORS[action] = def;
  const custom = config ? config.get('shortcuts', {}) : {};
  if (custom && Object.prototype.hasOwnProperty.call(custom, action)) return custom[action] || undefined;
  return def;
}
// Toutes les commandes des menus (pour « Rechercher une fonction » et la liste des raccourcis).
let menuCommands = [];
function collectCommands(template) {
  const out = [];
  const walk = (items, path) => {
    for (const it of items || []) {
      if (it.submenu) walk(it.submenu, path.concat(it.label));
      else if (it.click && it.click.action && it.label) out.push({ action: it.click.action, label: it.label, menu: path.join(' › '), accelerator: it.accelerator || '', defaultAccelerator: DEFAULT_ACCELERATORS[it.click.action] || '' });
    }
  };
  walk(template, []);
  const seen = new Set();
  return out.filter((c) => (seen.has(c.action) ? false : seen.add(c.action)));
}

function buildMenu() {
  const template = [];
  if (isMac) {
    template.push({
      label: 'À contre clichés Studio',
      submenu: [
        { role: 'about', label: 'À propos de À contre clichés Studio' },
        { label: 'Rechercher les mises à jour…', click: () => checkForUpdates(true) },
        { type: 'separator' },
        { label: 'Réglages…', accelerator: acc('settings', 'Cmd+,'), click: menuAction('settings') },
        { type: 'separator' },
        { role: 'hide', label: 'Masquer' },
        { role: 'hideOthers', label: 'Masquer les autres' },
        { role: 'unhide', label: 'Tout afficher' },
        { type: 'separator' },
        { role: 'quit', label: 'Quitter' },
      ],
    });
  }
  template.push({
    label: 'Fichier',
    submenu: [
      { label: "Générer un nouveau lien d'invitation", accelerator: acc('new-link', 'CmdOrCtrl+Shift+L'), click: menuAction('new-link') },
      { label: "Copier le lien d'invitation", accelerator: acc('copy-link', 'CmdOrCtrl+Shift+C'), click: menuAction('copy-link') },
      { type: 'separator' },
      { label: "Démarrer ou arrêter l'enregistrement", accelerator: acc('toggle-record', 'CmdOrCtrl+Shift+R'), click: menuAction('toggle-record') },
      { label: "Mettre en pause ou reprendre l'enregistrement", accelerator: acc('toggle-pause', 'CmdOrCtrl+Shift+P'), click: menuAction('toggle-pause') },
      { label: 'Verrouiller ou déverrouiller le canal', accelerator: acc('toggle-lock', 'CmdOrCtrl+Shift+K'), click: menuAction('toggle-lock') },
      { label: 'Couper ou réactiver mon micro', accelerator: acc('toggle-mute', 'CmdOrCtrl+Shift+M'), click: menuAction('toggle-mute') },
      { label: 'Annoncer l\'état actuel', accelerator: acc('announce-state', 'CmdOrCtrl+Shift+E'), click: menuAction('announce-state') },
      { label: 'Aller au champ de message', accelerator: acc('chat', 'CmdOrCtrl+Shift+T'), click: menuAction('chat') },
      { type: 'separator' },
      { label: 'Ouvrir le dossier des enregistrements', accelerator: acc('open-folder', 'CmdOrCtrl+Shift+O'), click: menuAction('open-folder') },
      { type: 'separator' },
      { label: 'Post-production : ouvrir une séance enregistrée…', accelerator: acc('post:open-session', 'CmdOrCtrl+O'), click: postAction('open-session') },
      { label: 'Post-production : ouvrir des fichiers audio ou vidéo…', click: postAction('open-files') },
      { label: 'Post-production : ouvrir un projet…', click: postAction('open-project') },
      { label: 'Post-production : projets récents…', click: postAction('recent') },
      { label: 'Post-production : ajouter des fichiers audio ou vidéo au projet…', click: postAction('add-files') },
      { label: "Post-production : modèles d'épisode (habillage habituel)…", click: postAction('templates') },
      { label: 'Post-production : publier sur YouTube…', accelerator: acc('post:youtube', 'CmdOrCtrl+Alt+Y'), click: postAction('youtube') },
      { label: 'Post-production : ajouter une séance ou des fichiers à la suite…', accelerator: acc('post:append', 'CmdOrCtrl+Shift+I'), click: postAction('append') },
      { label: 'Post-production : enregistrer le projet', accelerator: acc('post:save', 'CmdOrCtrl+S'), click: postAction('save') },
      { label: 'Post-production : enregistrer une nouvelle version…', accelerator: acc('post:save-version', 'CmdOrCtrl+Shift+S'), click: postAction('save-version') },
      { label: 'Post-production : exporter le projet complet (pour un autre ordinateur)…', click: postAction('package') },
      { label: 'Post-production : exporter…', accelerator: acc('post:export', 'CmdOrCtrl+E'), click: postAction('export') },
      { label: 'Post-production : exporter la sélection…', click: postAction('export-selection') },
      { label: 'Post-production : exporter une vidéo…', accelerator: acc('post:export-video', 'CmdOrCtrl+Alt+E'), click: postAction('export-video') },
      { label: 'Post-production : insérer un fichier (générique, jingle, musique)…', accelerator: acc('post:insert', 'CmdOrCtrl+I'), click: postAction('insert') },
      { label: 'Post-production : bibliothèque de génériques…', click: postAction('library') },
      { label: 'Post-production : enregistrer une voix off…', accelerator: acc('post:voiceover', 'CmdOrCtrl+Alt+R'), click: postAction('voiceover') },
      { label: 'Post-production : pistes masquées…', click: postAction('hidden') },
      { label: 'Post-production : fermer le projet', click: postAction('close') },
      ...(isMac ? [] : [
        { type: 'separator' },
        { label: 'Réglages…', accelerator: acc('settings', 'Ctrl+,'), click: menuAction('settings') },
        { type: 'separator' },
        { role: 'quit', label: 'Quitter' },
      ]),
    ],
  });
  template.push({
    label: 'Édition',
    submenu: [
      // Dans l'onglet Post-production, annule la dernière action de montage (son nom est affiché) ;
      // dans un champ de texte, annule la saisie.
      { label: undoLabels.undo ? `Annuler : ${undoLabels.undo}` : 'Annuler', accelerator: acc('undo', 'CmdOrCtrl+Z'), click: menuAction('undo') },
      { label: undoLabels.redo ? `Rétablir : ${undoLabels.redo}` : 'Rétablir', accelerator: isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y', click: menuAction('redo') },
      { type: 'separator' },
      { role: 'cut', label: 'Couper' },
      { role: 'copy', label: 'Copier' },
      { role: 'paste', label: 'Coller' },
      { role: 'selectAll', label: 'Tout sélectionner' },
      { type: 'separator' },
      { label: 'Montage : couper la sélection sur toutes les pistes (Suppr. sur la timeline générale)', click: postAction('cut') },
      { label: 'Montage : remplacer la sélection par un silence (S)', click: postAction('silence') },
      { label: "Montage : remplacer la sélection par l'ambiance de la pièce", click: postAction('silence-tone') },
      { label: 'Montage : rétablir le son de la sélection', click: postAction('unsilence') },
      { label: 'Montage : intensité du filtre anti-bruit sur la sélection…', click: postAction('denoise-zone') },
      { label: 'Montage : traitements de la piste…', click: postAction('fx') },
      { label: 'Montage : synchroniser ou décaler la piste…', click: postAction('sync') },
      { label: 'Montage : écouter sans les traitements (avant) (C)', click: postAction('compare') },
      { type: 'separator' },
      { label: 'Montage : poser un marqueur (M)', click: postAction('marker') },
      { label: 'Montage : poser un chapitre (Maj + M)', click: postAction('chapter') },
      { label: 'Montage : sélectionner entre les marqueurs (B)', click: postAction('select-markers') },
      { label: 'Montage : sélectionner toute la timeline (A)', click: postAction('select-all') },
      { type: 'separator' },
      { label: 'Liste des modifications (coupes, insertions)…', accelerator: acc('post:changes', 'CmdOrCtrl+Alt+Shift+L'), click: postAction('changes') },
      { label: 'Aller à la modification suivante (] sur une timeline)', click: postAction('next-change') },
      { label: 'Aller à la modification précédente ([ sur une timeline)', click: postAction('prev-change') },
    ],
  });
  template.push({
    label: 'Vidéo',
    submenu: [
      { label: 'Effets de la vidéo (flou ou fond, retouches)…', accelerator: acc('post:vfx', 'CmdOrCtrl+Alt+F'), click: postAction('vfx') },
      { label: 'Montage multicaméra…', accelerator: acc('post:multicam', 'CmdOrCtrl+Alt+M'), click: postAction('multicam') },
      { label: 'Montrer tout le monde (grille) à partir de la tête de lecture', click: postAction('shot-grid') },
      { label: 'Retirer le changement de plan le plus proche', click: postAction('shot-remove') },
      { label: "Coupes adoucies (saut d'image presque invisible) : activer ou désactiver", click: postAction('smooth-cuts') },
      { label: 'Bibliothèque de transitions (aussi dans le menu Effets)…', click: postAction('transitions') },
      { label: 'Insérer des photos…', accelerator: acc('post:photos', 'CmdOrCtrl+Alt+I'), click: postAction('photos') },
      { label: 'Bibliothèque de bruitages…', accelerator: acc('post:sfx', 'CmdOrCtrl+Alt+U'), click: postAction('sfx') },
      { type: 'separator' },
      { label: 'Habillage (bandeaux, logo, transitions, fondus)…', accelerator: acc('post:dress', 'CmdOrCtrl+Alt+H'), click: postAction('dress') },
      { label: 'Ajouter un bandeau de nom…', accelerator: acc('post:add-banner', 'CmdOrCtrl+Alt+B'), click: postAction('add-banner') },
      { label: "Ajouter une image à l'écran…", click: postAction('add-image') },
      { label: "Ajouter une image dans l'image…", click: postAction('add-pip') },
      { label: 'Insérer un carton de titre…', accelerator: acc('post:card', 'CmdOrCtrl+Alt+T'), click: postAction('card') },
      { label: 'Insérer un générique de fin…', click: postAction('credits') },
      { label: 'Ralenti ou accéléré sur la sélection…', click: postAction('speed') },
      { type: 'separator' },
      { label: 'Aperçu avec les effets (5 à 30 secondes)…', accelerator: acc('post:video-preview', 'CmdOrCtrl+Alt+P'), click: postAction('video-preview') },
      { label: 'Studio de miniature (YouTube, Shorts, TikTok, Instagram)…', accelerator: acc('post:thumb-studio', 'CmdOrCtrl+Alt+N'), click: postAction('thumb-studio') },
      { label: 'Studio de générique (animé, musique, bruitages)…', accelerator: acc('post:credits-studio', 'CmdOrCtrl+Alt+G'), click: postAction('credits-studio') },
      { label: 'Miniature YouTube rapide…', click: postAction('thumbnail') },
      { label: 'Créer un audiogramme…', click: postAction('audiogram') },
      { label: 'Exporter une vidéo…', click: postAction('export-video') },
    ],
  });
  // Effets : trois familles bien séparées (transitions, effets vidéo, effets audio).
  template.push({
    label: 'Effets',
    submenu: [
      { label: 'Transitions', submenu: [
        { label: 'Bibliothèque de transitions…', accelerator: acc('post:transitions', 'CmdOrCtrl+Alt+Shift+T'), click: postAction('transitions') },
      ] },
      { type: 'separator' },
      { label: 'Effets vidéo', submenu: [
        { label: "Bibliothèque d'effets vidéo (couleurs, styles, 3D, éléments animés)…", accelerator: acc('post:vfx-lib', 'CmdOrCtrl+Alt+Shift+V'), click: postAction('vfx-lib') },
        { label: 'Effets vidéo déjà posés…', click: postAction('vfx-posed') },
      ] },
      { type: 'separator' },
      { label: 'Effets audio', submenu: [
        { label: "Bibliothèque d'effets audio (voix, écho, réverbération…)…", accelerator: acc('post:afx-lib', 'CmdOrCtrl+Alt+Shift+A'), click: postAction('afx-lib') },
        { label: 'Effets audio déjà posés…', click: postAction('afx-posed') },
      ] },
    ],
  });
  template.push({
    label: 'Texte',
    submenu: [
      { label: "Transcrire (Whisper, sur l'ordinateur)…", accelerator: acc('post:transcribe', 'CmdOrCtrl+Alt+W'), click: postAction('transcribe') },
      { label: "Texte de l'épisode et sous-titres…", accelerator: acc('post:text', 'CmdOrCtrl+Alt+L'), click: postAction('text') },
      { label: 'Repérer les longs silences, bruits forts et hésitations…', accelerator: acc('post:find', 'CmdOrCtrl+Alt+D'), click: postAction('find') },
      { type: 'separator' },
      { label: 'Montage par le texte : activer ou désactiver', click: postAction('toggle-text-edit') },
      { label: 'Aller au montage par le texte', accelerator: acc('post:text-edit', 'CmdOrCtrl+Alt+K'), click: postAction('panel:text') },
      { label: 'Couper toutes les hésitations (euh, hum…)', click: postAction('cut-fillers') },
      { label: 'Créer un extrait pour les réseaux (sélection)…', accelerator: acc('post:clip', 'CmdOrCtrl+Alt+X'), click: postAction('clip') },
      { type: 'separator' },
      { label: 'Exporter les sous-titres (.srt)', click: postAction('export-srt') },
      { label: "Exporter le texte de l'épisode (.txt)", click: postAction('export-txt') },
      { type: 'separator' },
      { label: 'Enregistrer une audiodescription…', click: postAction('voiceover-ad') },
    ],
  });
  template.push({
    label: 'Affichage',
    submenu: [
      { label: 'Production', type: 'radio', checked: currentTab === 'production', accelerator: acc('tab:production', 'CmdOrCtrl+1'), click: menuAction('tab:production') },
      { label: 'Post-production', type: 'radio', checked: currentTab === 'post', accelerator: acc('tab:post', 'CmdOrCtrl+2'), click: menuAction('tab:post') },
      { type: 'separator' },
      { label: 'Post-production : réglages (affichage, boutons, annonces)…', accelerator: acc('post:settings', 'CmdOrCtrl+Alt+,'), click: postAction('settings') },
      { label: 'Post-production : afficher ou masquer la barre de lecture', accelerator: acc('post:toggle-transport', 'CmdOrCtrl+Alt+J'), click: postAction('toggle-transport') },
      { label: 'Post-production : boutons en icônes seules ou icônes et texte', click: postAction('toggle-labels') },
      { label: 'Post-production : ajuster toutes les timelines à la fenêtre', accelerator: acc('post:fit-heights', 'CmdOrCtrl+Alt+0'), click: postAction('fit-heights') },
      { label: 'Post-production : timelines compactes (nom dans une colonne étroite)', click: postAction('toggle-compact') },
      { type: 'separator' },
      { label: 'Petite fenêtre', click: () => setSize('small') },
      { label: 'Fenêtre moyenne', click: () => setSize('medium') },
      { label: 'Grande fenêtre', click: () => setSize('large') },
      { type: 'separator' },
      { role: 'togglefullscreen', label: 'Plein écran' },
      { type: 'separator' },
      {
        label: 'Thème',
        submenu: [
          ['system', 'Automatique (comme le système)'],
          ['light', 'Clair'],
          ['dark', 'Sombre'],
        ].map(([value, label]) => ({
          label,
          type: 'radio',
          checked: currentTheme() === value,
          click: () => applyTheme(value, true),
        })),
      },
      { type: 'separator' },
      { role: 'zoomIn', label: 'Agrandir le texte' },
      { role: 'zoomOut', label: 'Réduire le texte' },
      { role: 'resetZoom', label: 'Taille du texte normale' },
    ],
  });
  template.push({
    label: 'Fenêtre',
    submenu: [
      { role: 'minimize', label: 'Réduire' },
      ...(isMac ? [{ role: 'zoom', label: 'Agrandir' }] : []),
      { role: 'close', label: 'Fermer' },
      { type: 'separator' },
      { label: 'Panneau suivant', accelerator: acc('post:panel-next', 'F6'), click: postAction('panel-next') },
      { label: 'Panneau précédent', accelerator: acc('post:panel-prev', 'Shift+F6'), click: postAction('panel-prev') },
      { label: 'Aller au panneau', submenu: [['transport', 'Barre de lecture'], ['timelines', 'Timelines'], ['preview', 'Aperçu vidéo'], ['exports', 'Exports']].map(([id, l]) => ({ label: l, click: postAction('panel:' + id) })) },
      { label: 'Détacher un panneau dans une fenêtre (autre écran)', submenu: [['transport', 'Barre de lecture'], ['timelines', 'Timelines'], ['preview', 'Aperçu vidéo'], ['exports', 'Exports']].map(([id, l]) => ({ label: l, click: postAction('detach:' + id) })) },
      { label: 'Rattacher tous les panneaux à la fenêtre principale', click: postAction('attach-all') },
      { type: 'separator' },
      { label: 'Disposition : montage (d\'origine)', click: postAction('layout:montage') },
      { label: 'Disposition : son (grandes timelines)', click: postAction('layout:son') },
      { label: 'Disposition : vidéo (grand aperçu)', click: postAction('layout:video') },
      { label: "Revenir à la disposition d'origine", click: postAction('layout:montage') },
    ],
  });
  template.push({
    label: 'Aide',
    submenu: [
      { label: "Manuel d'utilisation", click: menuAction('manual') },
      { label: 'Aide sur cet élément', accelerator: acc('help-context', 'F1'), click: menuAction('help-context') },
      { label: 'Chef assistant : poser une question…', accelerator: acc('assistant', 'CmdOrCtrl+Shift+A'), click: menuAction('assistant') },
      { label: 'Rechercher une fonction…', accelerator: acc('command-search', 'CmdOrCtrl+Shift+F'), click: menuAction('command-search') },
      { label: 'Nouveautés de cette version', click: menuAction('notes') },
      { type: 'separator' },
      { label: 'Liste des raccourcis clavier', click: menuAction('shortcuts') },
      { label: 'Personnaliser les raccourcis…', click: menuAction('shortcuts-edit') },
      { type: 'separator' },
      { label: 'Rechercher les mises à jour…', click: () => checkForUpdates(true) },
      { label: 'Rapport de diagnostic de la post-production…', click: postAction('diagnostic') },
      { label: 'Licences des logiciels libres inclus (FFmpeg…)', click: () => showLicenses() },
      { label: "Afficher le journal de l'app", click: () => { log('journal ouvert'); shell.showItemInFolder(logPath()); } },
      { label: `Version installée : ${app.getVersion()}`, enabled: false },
    ],
  });
  menuCommands = collectCommands(template);
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- Thème clair / sombre ----------
const THEMES = ['system', 'light', 'dark'];
const THEME_NAMES = { system: 'automatique, comme le système', light: 'clair', dark: 'sombre' };

function currentTheme() {
  const t = config && config.get('theme', 'system');
  return THEMES.includes(t) ? t : 'system';
}

// Le thème choisi s'applique à la fenêtre (via prefers-color-scheme), aux menus et aux boîtes de dialogue.
function applyTheme(value, fromMenu) {
  if (!THEMES.includes(value)) return currentTheme();
  nativeTheme.themeSource = value;
  config.set({ theme: value });
  buildMenu();
  if (fromMenu) send('menu', 'theme:' + value);
  return value;
}

function setSize(preset) {
  if (!win) return;
  if (win.isFullScreen()) win.setFullScreen(false);
  if (win.isMaximized()) win.unmaximize();
  const [w, h] = SIZES[preset];
  win.setSize(w, h, true);
  win.center();
}

// ---------- Écrans : position de la fenêtre retenue par configuration d'écrans ----------
function displayList() {
  return screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor, primary: d.id === screen.getPrimaryDisplay().id }));
}
function displayKey() {
  const l = displayList();
  return l.length <= 1 ? 'single' : 'multi:' + l.map((d) => `${d.bounds.width}x${d.bounds.height}@${d.bounds.x},${d.bounds.y}`).sort().join('|');
}
function onScreen(b) {
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    const ix = Math.max(0, Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x));
    const iy = Math.max(0, Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y));
    return ix * iy >= b.width * b.height * 0.5 && b.y >= a.y - 10 && b.y < a.y + a.height - 40;
  });
}
function savedBounds() {
  const all = (config && config.get('windowBounds', {})) || {};
  const b = all[displayKey()];
  return b && onScreen(b) ? b : null;
}
let boundsTimer = null;
function rememberBounds() {
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    const all = { ...(config.get('windowBounds', {}) || {}) };
    all[displayKey()] = { ...win.getNormalBounds(), maximized: win.isMaximized() };
    config.set({ windowBounds: all });
  }, 800);
}
// Écran débranché ou changé : la fenêtre principale revient toujours sur un écran présent,
// et la fenêtre l'annonce aux panneaux détachés (ils reviennent si leur écran manque).
function onDisplaysChanged() {
  clearTimeout(onDisplaysChanged.t);
  onDisplaysChanged.t = setTimeout(() => {
    if (win && !win.isDestroyed()) {
      const b = savedBounds();
      if (b) { win.setBounds(b); if (b.maximized) win.maximize(); } else if (!onScreen(win.getBounds())) { win.setSize(SIZES.medium[0], SIZES.medium[1]); win.center(); }
      log(`écrans : ${displayList().length} (${displayKey()})`);
      send('displays-changed', displayList());
    }
  }, 600);
}

function createWindow() {
  const sb = savedBounds();
  win = new BrowserWindow({
    width: sb ? sb.width : SIZES.medium[0],
    height: sb ? sb.height : SIZES.medium[1],
    ...(sb ? { x: sb.x, y: sb.y } : {}),
    minWidth: 760,
    minHeight: 540,
    title: 'À contre clichés Studio',
    backgroundColor: '#161514',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => { if (sb && sb.maximized) win.maximize(); win.show(); });
  for (const ev of ['move', 'resize', 'maximize', 'unmaximize']) win.on(ev, rememberBounds);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    // Panneaux de la post-production détachés dans leur propre fenêtre (autre écran).
    if (url === 'about:blank' && /^acc-panel-[a-z]+$/.test(frameName)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          minWidth: 320, minHeight: 120, autoHideMenuBar: true, backgroundColor: '#161514', title: 'À contre clichés Studio',
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, spellcheck: false },
        },
      };
    }
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child) => {
    child.webContents.on('will-navigate', (e) => e.preventDefault());
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('render-process-gone', (_e, details) => {
    log(`fenêtre arrêtée : ${details.reason} (code ${details.exitCode})`);
    if (details.reason !== 'clean-exit' && !quitting) recoverRecording(details.reason);
  });
  win.webContents.on('unresponsive', () => {
    log('la fenêtre ne répond plus');
    clearTimeout(hangTimer);
    // Bloquée plus de 30 s : on la relance pour sauver l'enregistrement.
    hangTimer = setTimeout(() => {
      log('fenêtre bloquée depuis 30 s : relance forcée');
      try { win.webContents.forcefullyCrashRenderer(); } catch (e) { recoverRecording('blocage'); }
    }, 30000);
  });
  win.webContents.on('responsive', () => {
    if (hangTimer) { clearTimeout(hangTimer); hangTimer = null; log('la fenêtre répond de nouveau'); }
  });
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) log('erreur dans la fenêtre : ' + String(message).slice(0, 300));
  });
  win.on('close', async (e) => {
    if (!isRecording && !quitting && postApi && postApi.exportBusy()) {
      e.preventDefault();
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['Annuler les exports et quitter', 'Continuer les exports'],
        defaultId: 1,
        cancelId: 1,
        message: 'Un export est en cours.',
        detail: 'Si vous quittez maintenant, les exports en cours seront annulés (le montage, lui, est déjà enregistré).',
      });
      if (response === 0) { postApi.cancelAllExports(); quitting = true; app.quit(); }
      return;
    }
    if (!isRecording || quitting) return;
    e.preventDefault();
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ["Arrêter l'enregistrement et quitter", 'Annuler'],
      defaultId: 1,
      cancelId: 1,
      message: 'Un enregistrement est en cours.',
      detail: "Si vous quittez, l'enregistrement sera arrêté et les fichiers seront enregistrés.",
    });
    if (response === 0) send('menu', 'stop-and-quit');
  });
  win.on('closed', () => { win = null; });
}

// FFmpeg est distribué sous licence GPL : son texte de licence est fourni avec l'app.
function showLicenses() {
  const p = path.join(path.dirname(require.resolve('ffmpeg-static')), 'ffmpeg.LICENSE').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
  dialog.showMessageBox(win, {
    type: 'info',
    message: 'Logiciels libres inclus',
    detail: "À contre clichés Studio utilise notamment FFmpeg (https://ffmpeg.org), sous licence GNU GPL version 3, pour encoder les fichiers exportés, RNNoise (licence BSD) pour le filtre anti-bruit, MediaPipe Selfie Segmentation (licence Apache 2.0) pour détecter la personne à l'image, whisper.cpp (licence MIT) avec les modèles Whisper d'OpenAI (licence MIT) pour la transcription, three.js et opentype.js (licence MIT) pour les titres en 3D, les icônes Lucide (licence ISC) et des polices libres (SIL OFL). Le code source de FFmpeg est disponible sur https://ffmpeg.org/download.html. Le bouton ci-dessous ouvre le texte complet de la licence.",
    buttons: ['Ouvrir le texte de la licence', 'Fermer'],
    defaultId: 1,
  }).then((r) => { if (r.response === 0) shell.openPath(p); });
}

// ---------- Mises à jour ----------
let updateBusy = false;

async function checkForUpdates(interactive) {
  if (updateBusy) return;
  updateBusy = true;
  const current = app.getVersion();
  const info = (type, message, detail) => dialog.showMessageBox(win, { type, message, detail, buttons: ['OK'] });
  try {
    const rel = await updater.latestRelease();
    if (!rel || !updater.isNewer(rel.version, current)) {
      if (interactive) await info('info', 'Vous avez la dernière version.', `Version installée : ${current}.`);
      return;
    }
    if (!interactive) {
      send('update:status', { kind: 'available', version: rel.version });
      return;
    }
    if (!rel.url) {
      await info('info', `La version ${rel.version} existe, mais pas encore pour cet ordinateur.`, 'Réessayez dans quelques minutes.');
      return;
    }
    if (isRecording) {
      await info('warning', "Un enregistrement est en cours.", "Arrêtez l'enregistrement avant d'installer la mise à jour.");
      return;
    }
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['Télécharger et installer', 'Plus tard'],
      defaultId: 0,
      cancelId: 1,
      message: `La version ${rel.version} est disponible.`,
      detail: `Version installée : ${current}. L'app va télécharger la mise à jour (environ ${Math.max(1, Math.round(rel.size / 1e6))} Mo), puis se fermer et se rouvrir toute seule. Vos réglages et vos enregistrements sont conservés.`,
    });
    if (response !== 0) return;
    send('update:status', { kind: 'downloading', version: rel.version });
    const file = await updater.download(rel, app.getPath('downloads'), (ratio) => {
      send('update:status', { kind: 'progress', percent: Math.round(ratio * 100) });
    });
    const plan = await updater.prepareInstall(file);
    if (plan.manual) {
      await shell.openPath(file);
      await info('info', 'Mise à jour téléchargée.', `Le fichier ${path.basename(file)} est ouvert. Quittez l'app, glissez la nouvelle version dans le dossier Applications en remplaçant l'ancienne, puis relancez-la.`);
      return;
    }
    send('update:status', { kind: 'installing', version: rel.version });
    await new Promise((r) => setTimeout(r, 2500));
    plan.launch();
    quitting = true;
    app.quit();
  } catch (err) {
    if (interactive) await info('error', 'Impossible de mettre à jour.', String((err && err.message) || err));
  } finally {
    updateBusy = false;
  }
}

// ---------- Échanges avec la fenêtre ----------
function registerIpc() {
  ipcMain.handle('config:get', () => config.publicView());
  ipcMain.handle('app:displays', () => displayList());
  ipcMain.handle('app:focusMain', () => { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.focus(); } return true; });
  ipcMain.handle('app:commands', () => menuCommands);
  ipcMain.handle('app:setShortcut', (_e, action, accel) => {
    const all = { ...config.get('shortcuts', {}) };
    if (accel === null) delete all[action]; else all[action] = String(accel || '');
    // Une combinaison ne sert qu'à une commande : l'autre la perd.
    if (accel) for (const c of menuCommands) if (c.action !== action && c.accelerator === accel) all[c.action] = '';
    config.set({ shortcuts: all });
    buildMenu();
    log(`raccourci : ${action} = ${accel === null ? "d'origine" : accel || 'aucun'}`);
    return menuCommands;
  });
  ipcMain.handle('app:resetShortcuts', () => { config.set({ shortcuts: {} }); buildMenu(); log("raccourcis remis d'origine"); return menuCommands; });

  ipcMain.handle('config:set', (_e, values) => {
    const allowed = ['hostName', 'recordingsDir', 'volume', 'micId', 'outputId', 'camId', 'post', 'notesSeen', 'autoLock'];
    const clean = {};
    for (const k of allowed) if (values && k in values) clean[k] = values[k];
    config.set(clean);
    return config.publicView();
  });

  ipcMain.handle('session:credentials', () => ({
    workerUrl: config.get('workerUrl', ''),
    hostKey: config.get('hostKey', ''),
    roomId: config.get('roomId', ''),
    hostName: config.get('hostName', 'Justine'),
  }));

  ipcMain.handle('room:new', () => {
    const roomId = crypto.randomBytes(16).toString('base64url');
    config.set({ roomId });
    return roomId;
  });

  ipcMain.handle('cloudflare:deploy', async (_e, form) => {
    if (!bundle) throw new Error('Service introuvable dans cette version de l\'app.');
    const values = {
      accountId: form.accountId,
      apiToken: form.apiToken || config.get('apiToken', ''),
      turnKeyId: form.turnKeyId,
      turnApiToken: form.turnKeyId ? (form.turnApiToken || config.get('turnApiToken', '')) : '',
      staticServer: form.removeStatic ? '' : (form.staticServer || ''),
      staticUser: form.removeStatic ? '' : (form.staticUser || ''),
      staticPass: form.removeStatic ? '' : (form.staticPass || (form.staticServer ? config.get('staticPass', '') : '')),
    };
    try {
      const res = await cloudflare.deploy({ ...values, hostKey: config.get('hostKey', '') }, bundle, (step) => send('cloudflare:step', step));
      config.set({
        accountId: values.accountId.trim(),
        apiToken: values.apiToken.trim(),
        turnKeyId: values.turnKeyId.trim(),
        turnApiToken: values.turnApiToken.trim(),
        turnUrl: '',
        staticServer: values.staticServer.trim(),
        staticUser: values.staticUser.trim(),
        staticPass: values.staticPass.trim(),
        hostKey: res.hostKey,
        workerUrl: res.workerUrl,
        hostName: form.hostName || config.get('hostName', 'Justine'),
        roomId: config.get('roomId', '') || crypto.randomBytes(16).toString('base64url'),
      });
      return { ok: true, ready: res.ready, workerUrl: res.workerUrl };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  });

  // Met le service à jour automatiquement si l'app contient une version plus récente.
  ipcMain.handle('cloudflare:check', async () => {
    const workerUrl = config.get('workerUrl', '');
    if (!workerUrl || !bundle) return { ok: false };
    const version = await cloudflare.remoteVersion(workerUrl);
    if (version === bundle.version) return { ok: true, updated: false };
    if (!config.get('apiToken', '')) return { ok: version !== null, updated: false, outdated: true };
    try {
      await cloudflare.deploy({
        accountId: config.get('accountId', ''),
        apiToken: config.get('apiToken', ''),
        turnKeyId: config.get('turnKeyId', ''),
        turnApiToken: config.get('turnApiToken', ''),
        staticServer: config.get('staticServer', ''),
        staticUser: config.get('staticUser', ''),
        staticPass: config.get('staticPass', ''),
        hostKey: config.get('hostKey', ''),
      }, bundle, () => {});
      return { ok: true, updated: true };
    } catch (err) {
      return { ok: version !== null, updated: false, message: err.message };
    }
  });

  ipcMain.handle('clipboard:write', (_e, text) => { clipboard.writeText(String(text)); return true; });

  ipcMain.handle('dialog:chooseDir', async (_e, current) => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Choisir le dossier des enregistrements',
      defaultPath: current || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('shell:openPath', async (_e, p) => {
    const target = p || config.publicView().recordingsDir;
    require('node:fs').mkdirSync(target, { recursive: true });
    return shell.openPath(target);
  });

  // ---- Enregistrement ----
  ipcMain.handle('rec:start', (_e, { sampleRate }) => {
    recSession = new RecordingSession(config.publicView().recordingsDir, sampleRate || 48000);
    isRecording = true;
    recordingStarted();
    return { dir: recSession.dir };
  });

  ipcMain.handle('rec:openAudio', (_e, key, displayName) => {
    if (!recSession) return null;
    return recSession.openAudio(key, displayName);
  });

  ipcMain.on('rec:audio', (_e, key, offset, samples) => {
    if (recSession) recSession.writeAudio(key, offset, samples instanceof Float32Array ? samples : new Float32Array(samples));
  });

  ipcMain.handle('rec:openFile', (_e, suffix, ext, name) => (recSession ? recSession.openFile(suffix, ext, name) : null));

  ipcMain.on('rec:file', (_e, id, data) => { if (recSession) recSession.appendFile(id, data); });

  ipcMain.handle('rec:closeFile', (_e, id) => { if (recSession) recSession.closeFile(id); });

  ipcMain.handle('rec:stop', (_e, totalFrames) => {
    if (!recSession) return null;
    const s = recSession;
    const raw = s.finish(totalFrames);
    recordingEnded('normal');
    // Vidéos écrites en direct (MKV) : la durée est inscrite après coup, sans réencodage,
    // pour que le montage et tous les logiciels la connaissent.
    const vids = [...s.files.values()].map((f) => f.path).filter((f) => /\.(mkv|webm)$/i.test(f));
    (async () => { const media = require('./lib/post/media'); for (const f of vids) { const ok = await media.fixDurationAsync(f); if (ok) log(`durée inscrite dans ${path.basename(f)}`); } })();
    recSession = null;
    isRecording = false;
    return { dir: s.dir, raw };
  });

  ipcMain.handle('rec:denoise', async (_e, raw) => {
    try {
      const files = await denoiseFiles(raw, (p) => send('rec:progress', p));
      return { ok: true, files };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  });

  ipcMain.handle('rec:recovered', () => recovered.splice(0));
  ipcMain.on('log', (_e, message) => log(String(message).slice(0, 500)));

  ipcMain.handle('app:quit', () => { quitting = true; app.quit(); });
  ipcMain.handle('theme:set', (_e, value) => ({ theme: applyTheme(value, false), name: THEME_NAMES[value] }));

  ipcMain.handle('update:check', () => checkForUpdates(true));
  ipcMain.handle('app:version', () => app.getVersion());
}

// ---------- Démarrage ----------
// Détection de la silhouette (flou, fond, recadrage) : fichiers servis par un protocole interne ;
// si la carte graphique est indisponible, le moteur graphique logiciel prend le relais.
const segmenter = require('./lib/post/segmenter');
segmenter.registerScheme();
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  app.whenReady().then(async () => {
    app.on('child-process-gone', (_e, d) => log(`processus ${d.type} arrêté : ${d.reason} (code ${d.exitCode})`));
    for (const ev of ['suspend', 'resume', 'lock-screen', 'unlock-screen']) powerMonitor.on(ev, () => log('système : ' + ev));
    app.setAboutPanelOptions({
      applicationName: 'À contre clichés Studio',
      applicationVersion: app.getVersion(),
      copyright: 'Logiciel libre et gratuit pour le podcast À contre clichés',
    });
    config = new Config(app, safeStorage);
    segmenter.handleScheme();
    nativeTheme.themeSource = currentTheme();
    try {
      for (const r of repairInterrupted(config.publicView().recordingsDir)) {
        log(`séance interrompue réparée : ${r.dir} (${Math.round(r.seconds)} s)`);
        recovered.push({ ...r, kind: 'computer' });
      }
    } catch (e) { log('réparation impossible : ' + e.message); }
    const allowed = new Set(['media', 'clipboard-sanitized-write', 'fullscreen', 'speaker-selection']);
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)));
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
    if (isMac) {
      try { await systemPreferences.askForMediaAccess('microphone'); } catch (e) { /* ignore */ }
      try { await systemPreferences.askForMediaAccess('camera'); } catch (e) { /* ignore */ }
    }
    buildMenu();
    registerIpc();
    postApi = require('./lib/post/ipc').setup({
      getWin: () => win,
      config,
      log,
      app,
      onUndoLabels: (labels) => { undoLabels = labels || { undo: null, redo: null }; buildMenu(); },
      onTab: (tab) => { if (tab !== currentTab) { currentTab = tab; buildMenu(); } },
    });
    createWindow();
    for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, onDisplaysChanged);
    // Vérification discrète au démarrage (versions installées uniquement).
    if (app.isPackaged) setTimeout(() => checkForUpdates(false), 8000);
  });

  app.on('window-all-closed', () => app.quit());
}
