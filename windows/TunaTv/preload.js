// Bridge between renderer and main. Exposes only two narrow functions;
// the renderer has no Node access (nodeIntegration off, contextIsolation on).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tunaBridge', {
  // Fetch a URL through the main process (no CORS). Returns {ok,status,body}.
  fetchText: (url) => ipcRenderer.invoke('net-fetch', url),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  version: '2.6'
});
