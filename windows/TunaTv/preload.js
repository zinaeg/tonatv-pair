// Bridge between renderer and main. Exposes only two narrow functions;
// the renderer has no Node access (nodeIntegration off, contextIsolation on).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tunaBridge', {
  // Fetch a URL through the main process (no CORS). Returns {ok,status,body}.
  fetchText: (url) => ipcRenderer.invoke('net-fetch', url),
  streamFetch: (url) => ipcRenderer.invoke('stream-fetch', url),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  playExternal: (opts) => ipcRenderer.invoke('play-external', opts),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  applyUpdate: () => ipcRenderer.invoke('apply-update'),
  getUpdateResult: () => ipcRenderer.invoke('get-update-result'),
  onUpdateProgress: (cb) => ipcRenderer.on('update-progress', (_e, d) => cb(d)),
  embedHost: () => ipcRenderer.invoke('embed-host'),
  notify: (opts) => ipcRenderer.invoke('notify', opts),
  onNotifyClick: (cb) => ipcRenderer.on('notify-clicked', (_e, d) => cb(d)),
  version: '3.9.10'
});
