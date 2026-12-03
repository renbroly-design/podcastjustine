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
  post: {
    sessions: () => ipcRenderer.invoke('post:sessions'),
    recent: () => ipcRenderer.invoke('post:recent'),
    openSession: (dir) => ipcRenderer.invoke('post:openSession', dir),
    openProject: (file) => ipcRenderer.invoke('post:openProject', file),
    openFiles: (files) => ipcRenderer.invoke('post:openFiles', files),
    addFiles: (files) => ipcRenderer.invoke('post:addFiles', files),
    readBytes: (file) => ipcRenderer.invoke('post:readBytes', file),
    wavOpen: (rel, rate) => ipcRenderer.invoke('post:wavOpen', rel, rate),
    wavWrite: (id, samples) => ipcRenderer.invoke('post:wavWrite', id, samples),
    wavClose: (id) => ipcRenderer.invoke('post:wavClose', id),
    save: (project, history) => ipcRenderer.invoke('post:save', project, history),
    saveVersion: (project, history) => ipcRenderer.invoke('post:saveVersion', project, history),
    close: () => ipcRenderer.invoke('post:close'),
    analyze: (trackId, file) => ipcRenderer.invoke('post:analyze', trackId, file),
    render: (req) => ipcRenderer.invoke('post:render', req),
    context: (items) => ipcRenderer.invoke('post:context', items),
    log: (message) => ipcRenderer.send('post:log', message),
    undoLabels: (labels) => ipcRenderer.send('post:undoLabels', labels),
    tab: (tab) => ipcRenderer.send('post:tab', tab),
    diagnostic: (summary) => ipcRenderer.invoke('post:diagnostic', summary),
    saveReport: (text) => ipcRenderer.invoke('post:saveReport', text),
    copy: (text) => ipcRenderer.invoke('post:copy', text),
    onProgress: (cb) => on('post:progress', cb),
    exportStart: (req) => ipcRenderer.invoke('post:exportStart', req),
    exportCancel: (id) => ipcRenderer.invoke('post:exportCancel', id),
    exportDefaultDir: () => ipcRenderer.invoke('post:exportDefaultDir'),
    pickExportDir: (cur) => ipcRenderer.invoke('post:pickExportDir', cur),
    pickCover: () => ipcRenderer.invoke('post:pickCover'),
    onExportStatus: (cb) => on('post:exportStatus', cb),
  },
  quit: () => ipcRenderer.invoke('app:quit'),
  checkUpdates: () => ipcRenderer.invoke('update:check'),
  setTheme: (value) => ipcRenderer.invoke('theme:set', value),
  version: () => ipcRenderer.invoke('app:version'),
  onUpdateStatus: (cb) => on('update:status', cb),
  onMenu: (cb) => on('menu', cb),
  onDeployStep: (cb) => on('cloudflare:step', cb),
  onDenoiseProgress: (cb) => on('rec:progress', cb),
});
