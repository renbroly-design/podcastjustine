// Pont sécurisé entre la fenêtre et le processus principal.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

function on(channel, cb) {
  const listener = (_e, ...args) => cb(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('studio', {
  platform: process.platform,
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (values) => ipcRenderer.invoke('config:set', values),
  credentials: () => ipcRenderer.invoke('session:credentials'),
  newRoom: () => ipcRenderer.invoke('room:new'),
  deploy: (form) => ipcRenderer.invoke('cloudflare:deploy', form),
  checkService: () => ipcRenderer.invoke('cloudflare:check'),
  copy: (text) => ipcRenderer.invoke('clipboard:write', text),
  chooseDir: (current) => ipcRenderer.invoke('dialog:chooseDir', current),
  openPath: (p) => ipcRenderer.invoke('shell:openPath', p),
  rec: {
    start: (opts) => ipcRenderer.invoke('rec:start', opts),
    openAudio: (key, name) => ipcRenderer.invoke('rec:openAudio', key, name),
    audio: (key, offset, samples) => ipcRenderer.send('rec:audio', key, offset, samples),
    openFile: (suffix, ext, name) => ipcRenderer.invoke('rec:openFile', suffix, ext, name),
    file: (id, data) => ipcRenderer.send('rec:file', id, data),
    closeFile: (id) => ipcRenderer.invoke('rec:closeFile', id),
    stop: (totalFrames) => ipcRenderer.invoke('rec:stop', totalFrames),
    denoise: (raw) => ipcRenderer.invoke('rec:denoise', raw),
    recovered: () => ipcRenderer.invoke('rec:recovered'),
  },
  log: (message) => ipcRenderer.send('log', message),
  quit: () => ipcRenderer.invoke('app:quit'),
  checkUpdates: () => ipcRenderer.invoke('update:check'),
  setTheme: (value) => ipcRenderer.invoke('theme:set', value),
  version: () => ipcRenderer.invoke('app:version'),
  onUpdateStatus: (cb) => on('update:status', cb),
  onMenu: (cb) => on('menu', cb),
  onDeployStep: (cb) => on('cloudflare:step', cb),
  onDenoiseProgress: (cb) => on('rec:progress', cb),
});
