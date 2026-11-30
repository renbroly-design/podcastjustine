// Processus principal de l'app « À contre clichés Studio ».
'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const {
  app, BrowserWindow, Menu, ipcMain, dialog, shell, clipboard, session, safeStorage, systemPreferences, nativeTheme,
} = require('electron');
const { Config } = require('./lib/config');
const { RecordingSession, denoiseFiles } = require('./lib/session');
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

const SIZES = {
  small: [960, 640],
  medium: [1280, 820],
  large: [1600, 1000],
};

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

function menuAction(action) {
  return () => send('menu', action);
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
        { label: 'Réglages…', accelerator: 'Cmd+,', click: menuAction('settings') },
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
      { label: "Générer un nouveau lien d'invitation", accelerator: 'CmdOrCtrl+Shift+L', click: menuAction('new-link') },
      { label: "Copier le lien d'invitation", accelerator: 'CmdOrCtrl+Shift+C', click: menuAction('copy-link') },
      { type: 'separator' },
      { label: "Démarrer ou arrêter l'enregistrement", accelerator: 'CmdOrCtrl+Shift+R', click: menuAction('toggle-record') },
      { label: "Mettre en pause ou reprendre l'enregistrement", accelerator: 'CmdOrCtrl+Shift+P', click: menuAction('toggle-pause') },
      { label: 'Couper ou réactiver mon micro', accelerator: 'CmdOrCtrl+Shift+M', click: menuAction('toggle-mute') },
      { label: 'Annoncer l\'état actuel', accelerator: 'CmdOrCtrl+Shift+E', click: menuAction('announce-state') },
      { label: 'Aller au champ de message', accelerator: 'CmdOrCtrl+Shift+T', click: menuAction('chat') },
      { type: 'separator' },
      { label: 'Ouvrir le dossier des enregistrements', accelerator: 'CmdOrCtrl+Shift+O', click: menuAction('open-folder') },
      ...(isMac ? [] : [
        { type: 'separator' },
        { label: 'Réglages…', accelerator: 'Ctrl+,', click: menuAction('settings') },
        { type: 'separator' },
        { role: 'quit', label: 'Quitter' },
      ]),
    ],
  });
  template.push({
    label: 'Édition',
    submenu: [
      { role: 'undo', label: 'Annuler' },
      { role: 'redo', label: 'Rétablir' },
      { type: 'separator' },
      { role: 'cut', label: 'Couper' },
      { role: 'copy', label: 'Copier' },
      { role: 'paste', label: 'Coller' },
      { role: 'selectAll', label: 'Tout sélectionner' },
    ],
  });
  template.push({
    label: 'Affichage',
    submenu: [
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
    ],
  });
  template.push({
    label: 'Aide',
    submenu: [
      { label: 'Liste des raccourcis clavier', click: menuAction('shortcuts') },
      { type: 'separator' },
      { label: 'Rechercher les mises à jour…', click: () => checkForUpdates(true) },
      { label: `Version installée : ${app.getVersion()}`, enabled: false },
    ],
  });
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

function createWindow() {
  win = new BrowserWindow({
    width: SIZES.medium[0],
    height: SIZES.medium[1],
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
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', async (e) => {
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

  ipcMain.handle('config:set', (_e, values) => {
    const allowed = ['hostName', 'recordingsDir', 'volume', 'micId', 'outputId', 'camId'];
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

  ipcMain.handle('app:quit', () => { quitting = true; app.quit(); });
  ipcMain.handle('theme:set', (_e, value) => ({ theme: applyTheme(value, false), name: THEME_NAMES[value] }));

  ipcMain.handle('update:check', () => checkForUpdates(true));
  ipcMain.handle('app:version', () => app.getVersion());
}

// ---------- Démarrage ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  app.whenReady().then(async () => {
    app.setAboutPanelOptions({
      applicationName: 'À contre clichés Studio',
      applicationVersion: app.getVersion(),
      copyright: 'Logiciel libre et gratuit pour le podcast À contre clichés',
    });
    config = new Config(app, safeStorage);
    nativeTheme.themeSource = currentTheme();
    const allowed = new Set(['media', 'clipboard-sanitized-write', 'fullscreen', 'speaker-selection']);
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)));
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
    if (isMac) {
      try { await systemPreferences.askForMediaAccess('microphone'); } catch (e) { /* ignore */ }
      try { await systemPreferences.askForMediaAccess('camera'); } catch (e) { /* ignore */ }
    }
    buildMenu();
    registerIpc();
    createWindow();
    // Vérification discrète au démarrage (versions installées uniquement).
    if (app.isPackaged) setTimeout(() => checkForUpdates(false), 8000);
  });

  app.on('window-all-closed', () => app.quit());
}
