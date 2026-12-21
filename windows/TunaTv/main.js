// TunaTv for Windows — Electron main process.
// Player for the user's own subscription only. No bundled channels/playlists.
// Credentials live in the renderer's localStorage on this PC only; they are
// never written to code, logs, or any server other than the user's own
// Xtream server (sent only as part of the API/stream URLs the user entered).
const { app, BrowserWindow, ipcMain, shell, net, session, protocol } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const VERSION = '2.7';

// Process identity: Task Manager / Alt-Tab show "TunaTv", not "Electron".
app.setName('TunaTv');
if (process.platform === 'win32') app.setAppUserModelId('com.abdelrahman.tunatv');

// Poster image proxy scheme. Provider poster URLs are plain http and often
// hotlink-protected; loading them directly from a file:// page fails, which
// left placeholder icons in the grid. The renderer rewrites poster URLs to
// tunatv-img://img/?u=<encoded original> and we fetch them here through the
// main process (no CORS, browser-like headers), with a small memory cache
// and capped concurrency so scrolling stays smooth.
protocol.registerSchemesAsPrivileged([
  { scheme: 'tunatv-img', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);
const imgCache = new Map(); // url -> {type, buf}
let imgCacheBytes = 0;
const IMG_CACHE_MAX = 48 * 1024 * 1024;
let imgInFlight = 0;
const imgWaiters = [];
function imgSlot() {
  if (imgInFlight < 8) { imgInFlight++; return Promise.resolve(); }
  return new Promise((res) => imgWaiters.push(res));
}
function imgRelease() {
  const next = imgWaiters.shift();
  if (next) next(); else imgInFlight--;
}
async function fetchPoster(url) {
  const hit = imgCache.get(url);
  if (hit) { imgCache.delete(url); imgCache.set(url, hit); return hit; }
  await imgSlot();
  try {
    const again = imgCache.get(url);
    if (again) return again;
    const resp = await net.fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TunaTv/' + VERSION,
        'Accept': 'image/avif,image/webp,image/png,image/jpeg,*/*'
      }
    });
    if (!resp.ok) throw new Error('http-' + resp.status);
    const buf = Buffer.from(await resp.arrayBuffer());
    if (!buf.length || buf.length > 8 * 1024 * 1024) throw new Error('bad-image');
    const type = resp.headers.get('content-type') || 'image/jpeg';
    const entry = { type: type.split(';')[0], buf };
    imgCache.set(url, entry);
    imgCacheBytes += buf.length;
    while (imgCacheBytes > IMG_CACHE_MAX && imgCache.size > 1) {
      const k = imgCache.keys().next().value;
      imgCacheBytes -= imgCache.get(k).buf.length;
      imgCache.delete(k);
    }
    return entry;
  } finally { imgRelease(); }
}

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


// --- Bundled mpv for MKV/AVI/WMV/FLV ---------------------------------------
// Chromium cannot decode most MKV/AVI, so those titles play in the bundled
// mpv.exe (extraResources/mpv, downloaded by the build workflow). The stream
// URL (which contains the user's credentials) is passed only as an argument
// to the local mpv process, exactly like any desktop player; it is never
// logged or sent anywhere else. Position is read back from mpv's
// watch-later file on exit so Continue Watching keeps working.
function mpvPath() {
  const candidates = [
    path.join(process.resourcesPath || '', 'mpv', 'mpv.exe'),
    path.join(__dirname, 'mpv', 'mpv.exe')
  ];
  return candidates.find((p) => { try { return fs.existsSync(p); } catch (_) { return false; } }) || null;
}
ipcMain.handle('play-external', async (_event, opts) => {
  const url = opts && opts.url;
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return { ok: false, error: 'bad-url' };
  const exe = mpvPath();
  if (!exe) return { ok: false, error: 'mpv-missing' };
  const title = String((opts && opts.title) || 'TunaTv').slice(0, 200);
  const startAt = Math.max(0, Math.floor(Number(opts && opts.startAt) || 0));
  const watchDir = path.join(app.getPath('userData'), 'mpv-watch-later');
  try { fs.mkdirSync(watchDir, { recursive: true }); } catch (_) {}
  const before = new Set();
  try { fs.readdirSync(watchDir).forEach((f) => before.add(f)); } catch (_) {}
  const args = [
    '--title=' + title,
    '--force-media-title=' + title,
    '--save-position-on-quit',
    '--watch-later-directory=' + watchDir,
    '--osc=yes',
    '--input-default-bindings=yes',
    '--fullscreen'
  ];
  if (startAt > 0) args.push('--start=' + startAt);
  args.push('--', url);
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, args, { windowsHide: false, stdio: 'ignore' });
    } catch (e) {
      resolve({ ok: false, error: String(e && e.message || e) });
      return;
    }
    child.on('error', (e) => resolve({ ok: false, error: String(e && e.message || e) }));
    child.on('close', (code) => {
      let pos = 0;
      try {
        const files = fs.readdirSync(watchDir)
          .map((f) => ({ f, t: fs.statSync(path.join(watchDir, f)).mtimeMs }))
          .sort((a, b) => b.t - a.t);
        if (files.length) {
          const text = fs.readFileSync(path.join(watchDir, files[0].f), 'utf8');
          const m = text.match(/^start=([0-9.]+)/m);
          if (m) pos = parseFloat(m[1]) || 0;
        }
      } catch (_) {}
      resolve({ ok: code === 0 || pos > 0, code, pos });
    });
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
  protocol.handle('tunatv-img', async (request) => {
    try {
      const u = new URL(request.url).searchParams.get('u') || '';
      if (!/^https?:\/\//i.test(u)) return new Response('', { status: 400 });
      const { type, buf } = await fetchPoster(u);
      return new Response(buf, { status: 200, headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' } });
    } catch (_) {
      return new Response('', { status: 502 });
    }
  });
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
