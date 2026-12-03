// Pont de la fenêtre invisible de détection de la silhouette.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('seg', {
  onFrame: (cb) => ipcRenderer.on('seg:frame', (_e, f) => cb(f)),
  sendMask: (m) => ipcRenderer.send('seg:mask', m),
  ready: () => ipcRenderer.send('seg:ready'),
  error: (msg) => ipcRenderer.send('seg:error', msg),
});
