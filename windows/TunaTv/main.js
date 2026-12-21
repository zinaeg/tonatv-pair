// TunaTv for Windows — Electron main process.
// Player for the user's own subscription only. No bundled channels/playlists.
// Credentials live in the renderer's localStorage on this PC only; they are
// never written to code, logs, or any server other than the user's own
// Xtream server (sent only as part of the API/stream URLs the user entered).
const { app, BrowserWindow, ipcMain, shell, net, session } = require('electron');
const path = require('path');

const VERSION = '2.6';

let mainWindow = null;

// Single instance: second launch focuses the existing window.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#131013',
    title: 'TunaTv ' + VERSION,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // IPTV servers are usually plain http and send no CORS headers.
      // The renderer only ever loads local files bundled with the app;
      // remote content is limited to the user's own server (API + media).
      // Disabling webSecurity lets http streams play and avoids CORS blocks.
      webSecurity: false,
      allowRunningInsecureContent: true
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());

  // External links (e.g. YouTube trailer) open in the system browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

// --- API proxy -------------------------------------------------------------
// Xtream player_api.php endpoints rarely send CORS headers, so API calls go
// through the main process (Electron net module = no CORS, follows redirects).
// Only http/https URLs the renderer builds from the user's own login are
// fetched; the response body is returned as text. Nothing is logged.
ipcMain.handle('net-fetch', async (_event, url) => {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    return { ok: false, status: 0, body: '', error: 'bad-url' };
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    let request;
    try {
      request = net.request({ method: 'GET', url, redirect: 'follow' });
    } catch (e) {
      done({ ok: false, status: 0, body: '', error: String(e && e.message || e) });
      return;
    }
    request.setHeader('User-Agent', 'TunaTv/' + VERSION + ' (Windows)');
    const chunks = [];
    let total = 0;
    const MAX = 64 * 1024 * 1024; // catalogs can be big; cap at 64 MB
    const timer = setTimeout(() => {
      try { request.abort(); } catch (_) {}
      done({ ok: false, status: 0, body: '', error: 'timeout' });
    }, 60000);
    request.on('response', (response) => {
      response.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX) {
          clearTimeout(timer);
          try { request.abort(); } catch (_) {}
          done({ ok: false, status: response.statusCode, body: '', error: 'too-large' });
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        clearTimeout(timer);
        done({
          ok: response.statusCode >= 200 && response.statusCode < 300,
          status: response.statusCode,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
      response.on('error', (err) => {
        clearTimeout(timer);
        done({ ok: false, status: response.statusCode || 0, body: '', error: String(err && err.message || err) });
      });
    });
    request.on('error', (err) => {
      clearTimeout(timer);
      done({ ok: false, status: 0, body: '', error: String(err && err.message || err) });
    });
    request.end();
  });
});

ipcMain.handle('open-external', async (_event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
    return true;
  }
  return false;
});

app.whenReady().then(() => {
  // Belt and braces for stream segments: allow cross-origin media reads.
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = Object.assign({}, details.responseHeaders);
    headers['Access-Control-Allow-Origin'] = ['*'];
    callback({ responseHeaders: headers });
  });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
