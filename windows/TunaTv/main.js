// TunaTv for Windows — Electron main process.
// Player for the user's own subscription only. No bundled channels/playlists.
// Credentials live in the renderer's localStorage on this PC only; they are
// never written to code, logs, or any server other than the user's own
// Xtream server (sent only as part of the API/stream URLs the user entered).
const { app, BrowserWindow, ipcMain, shell, net, session, protocol } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const os = require('os');
const crypto = require('crypto');
const updateCore = require('./update-core');
const streamCore = require('./stream-core');
const playerCore = require('./player-core');
const posterCore = require('./poster-core');
let autoUpdater = null;
try { autoUpdater = require('electron-updater').autoUpdater; } catch (_) {}
const dns = require('dns').promises;

const VERSION = '3.9';

// Process identity: Task Manager / Alt-Tab show "TunaTv", not "Electron".
app.setName('TunaTv');
if (process.platform === 'win32') app.setAppUserModelId('com.abdelrahman.tunatv');

// Poster image proxy scheme. Provider poster URLs are plain http, often
// hotlink-protected, and frequently messy (spaces/Arabic filenames,
// relative paths, bad https certificates, HTML error pages with HTTP
// 200). Loading them directly from a file:// page left clapper
// placeholders across the grid — only the rare clean URL loaded. The
// renderer rewrites poster URLs to tunatv-img://img/?u=<encoded> and we
// fetch them here (no CORS) via poster-core: normalised URL, real
// browser UA, hard per-attempt timeout (a dead host must never hold a
// concurrency slot hostage — that alone froze the whole grid), Referer
// and http<->https retries, magic-byte image validation. Memory cache +
// in-flight dedupe + short negative cache keep scrolling smooth; the
// renderer may pass &fresh=1 on its one delayed retry to skip the
// negative cache.
protocol.registerSchemesAsPrivileged([
  { scheme: 'tunatv-img', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);
const imgCache = new Map(); // url -> {type, buf}
let imgCacheBytes = 0;
const IMG_CACHE_MAX = 48 * 1024 * 1024;
const imgInFlightReqs = new Map(); // url -> Promise (dedupe card+backdrop+hero)
const imgNegative = new Map(); // url -> timestamp of last failure
const IMG_NEGATIVE_MS = 45000;
let imgInFlight = 0;
const imgWaiters = [];
function imgSlot() {
  if (imgInFlight < 10) { imgInFlight++; return Promise.resolve(); }
  return new Promise((res) => imgWaiters.push(res));
}
function imgRelease() {
  const next = imgWaiters.shift();
  if (next) next(); else imgInFlight--;
}
async function fetchPoster(rawUrl, fresh) {
  const url = posterCore.normalizePosterUrl(rawUrl);
  if (!url || url.startsWith('data:')) throw new Error('bad-poster-url');
  const hit = imgCache.get(url);
  if (hit) { imgCache.delete(url); imgCache.set(url, hit); return hit; }
  if (!fresh) {
    const failedAt = imgNegative.get(url);
    if (failedAt && Date.now() - failedAt < IMG_NEGATIVE_MS) {
      throw new Error('poster-recently-failed');
    }
  }
  const pending = imgInFlightReqs.get(url);
  if (pending) return pending;
  const task = (async () => {
    await imgSlot();
    try {
      const again = imgCache.get(url);
      if (again) return again;
      const { type, buf } = await posterCore.fetchPosterWith(
        (u, init) => net.fetch(u, init), url, { timeoutMs: 9000 });
      const entry = { type, buf: Buffer.from(buf) };
      imgCache.set(url, entry);
      imgNegative.delete(url);
      imgCacheBytes += entry.buf.length;
      while (imgCacheBytes > IMG_CACHE_MAX && imgCache.size > 1) {
        const k = imgCache.keys().next().value;
        imgCacheBytes -= imgCache.get(k).buf.length;
        imgCache.delete(k);
      }
      return entry;
    } catch (err) {
      imgNegative.set(url, Date.now());
      if (imgNegative.size > 2000) imgNegative.clear();
      throw err;
    } finally { imgRelease(); }
  })();
  imgInFlightReqs.set(url, task);
  try { return await task; }
  finally { imgInFlightReqs.delete(url); }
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
    // Integrated themed title bar (3.8): the grey Windows caption bar is
    // gone; the app header IS the title bar (drag region in CSS) and the
    // native minimize/maximize/close buttons stay native — same drag,
    // snap layouts, maximize/restore behaviour — just charcoal with
    // light symbols to match the theme. Height must match --titlebar-h
    // in styles.css. Window hide/show (mpv) and the update quit flow are
    // untouched: this only changes how the caption is drawn.
    ...(process.platform === 'win32' ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#171218', symbolColor: '#F7F0F4', height: 54 }
    } : {}),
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



// --- Stream page fetch (user-pasted legitimate link) ----------------------
// Fetches ONE page the user pasted so the renderer can list exposed videos
// for manual picking. SSRF-guarded: literal private/local hosts rejected,
// DNS answers checked, every redirect re-validated, 12s timeout, 1.5MB cap.
// Direct video responses are reported without downloading the media.
// (Residual: DNS TOCTOU between check and connect cannot be pinned via
// Electron net; the guard still blocks literal/resolved private targets.)
async function assertPublicHost(hostname) {
  if (streamCore.isBlockedHost(hostname)) throw new Error('blocked-host');
  let addrs;
  try { addrs = await dns.lookup(hostname, { all: true, verbatim: true }); }
  catch (_) { throw new Error('dns-failed'); }
  if (!addrs.length || addrs.some((a) => streamCore.isBlockedHost(a.address)))
    throw new Error('blocked-host');
}
function streamFetchOnce(url) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    let request;
    try { request = net.request({ method: 'GET', url, redirect: 'manual' }); }
    catch (e) { done({ ok: false, error: String(e && e.message || e) }); return; }
    request.setHeader('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TunaTv/' + VERSION);
    request.setHeader('Accept', 'text/html,application/xhtml+xml,*/*;q=0.8');
    const chunks = []; let total = 0;
    const MAX = 1536 * 1024;
    const timer = setTimeout(() => {
      try { request.abort(); } catch (_) {}
      done({ ok: false, error: 'timeout' });
    }, 12000);
    request.on('response', (response) => {
      const status = response.statusCode;
      const type = String(response.headers['content-type'] || '').toLowerCase();
      const location = response.headers.location;
      if (status >= 300 && status < 400 && location) {
        clearTimeout(timer);
        try { request.abort(); } catch (_) {}
        done({ ok: true, redirect: Array.isArray(location) ? location[0] : location, status });
        return;
      }
      if (type.startsWith('video/') || type.includes('mpegurl') || type.includes('dash+xml')) {
        clearTimeout(timer);
        try { request.abort(); } catch (_) {}
        done({ ok: true, direct: true, status, contentType: type, finalUrl: url });
        return;
      }
      response.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX) { // keep what we have; extractor scans the head
          clearTimeout(timer);
          try { request.abort(); } catch (_) {}
          done({ ok: true, status, contentType: type, finalUrl: url,
                 body: Buffer.concat(chunks).toString('utf8') });
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        clearTimeout(timer);
        done({ ok: status >= 200 && status < 300, status, contentType: type,
               finalUrl: url, body: Buffer.concat(chunks).toString('utf8'),
               error: status >= 200 && status < 300 ? '' : 'http-' + status });
      });
      response.on('error', (err) => {
        clearTimeout(timer);
        done({ ok: false, status, error: String(err && err.message || err) });
      });
    });
    request.on('error', (err) => {
      clearTimeout(timer);
      done({ ok: false, error: String(err && err.message || err) });
    });
    request.end();
  });
}
ipcMain.handle('stream-fetch', async (_event, rawUrl) => {
  let url = String(rawUrl || '');
  for (let hop = 0; hop <= 5; hop++) {
    let u;
    try { u = new URL(url); } catch (_) { return { ok: false, error: 'bad-url' }; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:')
      return { ok: false, error: 'bad-url' };
    if (u.username || u.password) return { ok: false, error: 'blocked-host' };
    try { await assertPublicHost(u.hostname); }
    catch (e) { return { ok: false, error: e.message }; }
    const r = await streamFetchOnce(u.href);
    if (r.redirect) {
      try { url = new URL(r.redirect, u.href).href; }
      catch (_) { return { ok: false, error: 'bad-redirect' }; }
      continue;
    }
    return r;
  }
  return { ok: false, error: 'too-many-redirects' };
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
  const watchDir = path.join(app.getPath('userData'), 'mpv-watch-later');
  try { fs.mkdirSync(watchDir, { recursive: true }); } catch (_) {}
  // Snapshot watch-later files so a stale position from an older title can
  // never make a failed session look successful.
  const before = new Map();
  try {
    fs.readdirSync(watchDir).forEach((f) => {
      try { before.set(f, fs.statSync(path.join(watchDir, f)).mtimeMs); } catch (_) {}
    });
  } catch (_) {}
  const readPos = () => {
    let best = null;
    for (const f of fs.readdirSync(watchDir)) {
      const t = fs.statSync(path.join(watchDir, f)).mtimeMs;
      if (before.has(f) && before.get(f) >= t) continue;
      if (!best || t > best.t) best = { f, t };
    }
    if (!best) return 0;
    const text = fs.readFileSync(path.join(watchDir, best.f), 'utf8');
    const m = text.match(/^start=([0-9.]+)/m);
    return m ? parseFloat(m[1]) || 0 : 0;
  };
  // Pop-up helper (P inside mpv toggles a small always-on-top window).
  let scriptPath = '';
  try {
    scriptPath = path.join(app.getPath('userData'), 'tunatv-popout.lua');
    fs.writeFileSync(scriptPath, playerCore.MPV_POPOUT_LUA);
  } catch (_) { scriptPath = ''; }
  const popout = !!(opts && opts.popout);
  const args = playerCore.buildMpvArgs({
    url, title: opts && opts.title, startAt: opts && opts.startAt, watchDir,
    popout, scriptPath
  });
  // The app window is hidden only after mpv has stayed alive past the grace
  // period (see player-core); early death keeps the app visible and returns
  // mpv's own (credential-redacted) reason for the UI to show.
  return playerCore.runMpvSession({
    spawn: (e, a) => spawn(e, a, { windowsHide: false, stdio: ['ignore', 'ignore', 'pipe'] }),
    // Pop-up start keeps the app visible beside the floating mpv window;
    // fullscreen start hides it only after mpv proves alive (player-core).
    win: popout ? null
      : (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
    readPos
  }, { exe, args, url });
});


// --- In-app self-update (portable exe) -------------------------------------
// Manifest lives on the public GitHub Pages site next to the Android update
// manifest: {version, url, notes, sha256}. The sha256 of the new exe is
// MANDATORY: without it, or on any hash mismatch, the update stops before
// anything is replaced and the user is told why (manual link offered).
//
// Install flow: download to temp while hashing -> verify (MZ, size, sha256)
// -> pre-flight (target is the portable exe the user opens, its folder is
// writable) -> write a detached PowerShell helper + a pending state file in
// userData -> only quit once the helper is confirmed spawned. The helper
// waits for this process AND for the portable stub to release the exe,
// stages + re-verifies the new exe next to the target, swaps by rename
// keeping "<exe>.tunatv-old" as backup, relaunches, and records the outcome
// in userData/update-state.json. On any failure it restores/relaunches the
// OLD exe and records the failure; the relaunched app reports it on startup
// (see get-update-result). The backup is deleted only after the new version
// itself confirms on startup that it is the version that opened.
// Login/settings live in userData, untouched by the swap.
const UPDATE_MANIFEST_URL = 'https://zinaeg.github.io/tonatv-pair/windows-version.json';
let pendingUpdate = null;
let applyInFlight = false;

function updateStatePath() {
  return path.join(app.getPath('userData'), 'update-state.json');
}
function updateLogPath() {
  return path.join(app.getPath('userData'), 'update-helper.log');
}

// 3.9+: installed (NSIS) builds update through electron-updater, the
// battle-tested mechanism: it downloads the new installer, verifies it,
// quits, runs the installer silently and relaunches. The old portable
// self-swap via a detached PowerShell helper failed on the user's real
// Windows twice (helper did not survive/relaunch), so portable builds
// now only point at the one-time installer download.
function isInstalledBuild() {
  return app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE && !!autoUpdater;
}
function setupAutoUpdater() {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.setFeedURL({
    provider: 'generic',
    url: 'https://github.com/zinaeg/tonatv-pair/releases/download/windows-latest/'
  });
}

ipcMain.handle('check-update', async () => {
  try {
    const resp = await net.fetch(UPDATE_MANIFEST_URL + '?t=' + Date.now(), {
      headers: { 'User-Agent': 'TunaTv/' + VERSION + ' (Windows)' }
    });
    if (!resp.ok) return { ok: false, current: VERSION, error: 'http-' + resp.status };
    const manifest = updateCore.parseManifest(await resp.json());
    if (!manifest) return { ok: false, current: VERSION, error: 'bad-manifest' };
    let available = updateCore.isUpdateAvailable(VERSION, manifest);
    if (available && isInstalledBuild()) {
      setupAutoUpdater();
      const r = await autoUpdater.checkForUpdates();
      const v = r && r.updateInfo && r.updateInfo.version;
      available = !!v && updateCore.compareVersions(v, VERSION) > 0;
      if (available) manifest.version = String(v).replace(/\.0$/, '');
    }
    pendingUpdate = available ? manifest : null;
    return { ok: true, current: VERSION, available, version: manifest.version, notes: manifest.notes, url: manifest.url };
  } catch (e) {
    return { ok: false, current: VERSION, error: String(e && e.message || e) };
  }
});

// Startup verdict on the last update attempt. The renderer calls this once
// after opening and shows the result; cleanup (backup + state) happens here
// only when the verdict says so, and the backup is never deleted while it
// might be the only copy of the exe.
ipcMain.handle('get-update-result', async () => {
  let state = null;
  try { state = JSON.parse(fs.readFileSync(updateStatePath(), 'utf8')); } catch (_) {}
  const verdict = updateCore.decideStartupUpdate(state, VERSION, Date.now());
  if (verdict.action === 'none') return { action: 'none' };
  try {
    const backup = state && String(state.backup || '');
    const target = state && String(state.target || '');
    // Only ever delete our own backup next to the recorded target, and
    // only while the target exe itself exists.
    if (verdict.cleanupBackup && backup && target &&
        backup === target + '.tunatv-old' && fs.existsSync(target)) {
      try { fs.unlinkSync(backup); } catch (_) {}
    }
    if (verdict.clearState) { try { fs.unlinkSync(updateStatePath()); } catch (_) {} }
  } catch (_) {}
  return {
    action: verdict.action,
    error: verdict.error || '',
    toVersion: verdict.toVersion || '',
    current: VERSION
  };
});

ipcMain.handle('apply-update', async (event) => {
  const send = (pct, phase) => {
    try { event.sender.send('update-progress', { pct, phase }); } catch (_) {}
  };
  if (!pendingUpdate) return { ok: false, error: 'no-update' };
  if (applyInFlight) return { ok: false, error: 'already-updating', url: pendingUpdate.url };
  if (isInstalledBuild()) {
    applyInFlight = true;
    try {
      setupAutoUpdater();
      const onProgress = (p) => send(Math.min(99, Math.floor(p.percent || 0)), 'download');
      autoUpdater.on('download-progress', onProgress);
      send(0, 'download');
      await autoUpdater.downloadUpdate();
      autoUpdater.removeListener('download-progress', onProgress);
      send(100, 'install');
      // Silent NSIS install + relaunch, handled by electron-updater.
      setTimeout(() => autoUpdater.quitAndInstall(true, true), 400);
      return { ok: true };
    } catch (e) {
      applyInFlight = false;
      return { ok: false, error: String(e && e.message || e), url: pendingUpdate.url };
    }
  }
  // Hash is mandatory: refuse before downloading anything.
  if (!updateCore.isValidSha256(pendingUpdate.sha256 || ''))
    return { ok: false, error: 'hash-missing', url: pendingUpdate.url };
  // The file to replace is the portable exe the user opens, never the
  // extracted copy in %TEMP% (the stub deletes that on exit).
  const resolved = updateCore.resolveUpdateTarget(process.env, process.execPath, app.isPackaged);
  if (!resolved.ok) return { ok: false, error: resolved.error, url: pendingUpdate.url };
  const target = resolved.target;
  // Pre-flight while the app is still open, so failures are a clear dialog
  // with the manual link, not a closed app: target exists and its folder
  // accepts the staging/backup files the helper will create there.
  try {
    if (!fs.statSync(target).isFile()) throw new Error('target-missing');
  } catch (_) {
    return { ok: false, error: 'target-missing', url: pendingUpdate.url };
  }
  const probe = target + '.tunatv-probe-' + process.pid;
  try {
    fs.writeFileSync(probe, 'tunatv');
    fs.unlinkSync(probe);
  } catch (_) {
    try { fs.unlinkSync(probe); } catch (_) {}
    return { ok: false, error: 'target-dir-not-writable', url: pendingUpdate.url };
  }

  applyInFlight = true;
  let quitScheduled = false;
  const tmpExe = path.join(os.tmpdir(),
    'TunaTv-update-' + pendingUpdate.version + '-' + process.pid + '-' + Date.now() + '.exe');
  try {
    send(0, 'download');
    const resp = await net.fetch(pendingUpdate.url, {
      headers: { 'User-Agent': 'TunaTv/' + VERSION + ' (Windows)' }
    });
    if (!resp.ok || !resp.body)
      return { ok: false, error: 'http-' + resp.status, url: pendingUpdate.url };
    const total = Number(resp.headers.get('content-length')) || 0;
    const reader = resp.body.getReader();
    const out = fs.createWriteStream(tmpExe);
    const hash = crypto.createHash('sha256');
    let received = 0;
    let head = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      if (received === 0) head = buf.slice(0, 2).toString('latin1');
      received += buf.length;
      hash.update(buf);
      await new Promise((res, rej) => out.write(buf, (e) => e ? rej(e) : res()));
      if (total) send(Math.min(99, Math.floor(received * 100 / total)), 'download');
    }
    await new Promise((res, rej) => out.end((e) => e ? rej(e) : res()));
    const verdict = updateCore.verifyDownload({
      size: received,
      expectedSize: total,
      sha256: hash.digest('hex'),
      expectedSha256: pendingUpdate.sha256,
      head
    });
    if (!verdict.ok) {
      try { fs.unlinkSync(tmpExe); } catch (_) {}
      return { ok: false, error: verdict.error, url: pendingUpdate.url };
    }
    send(100, 'install');
    // Record the pending attempt first: if the helper somehow never runs,
    // the next startup still detects and reports the unfinished update.
    try { fs.mkdirSync(app.getPath('userData'), { recursive: true }); } catch (_) {}
    fs.writeFileSync(updateStatePath(), JSON.stringify({
      state: 'pending',
      error: '',
      fromVersion: VERSION,
      toVersion: pendingUpdate.version,
      target,
      backup: target + '.tunatv-old',
      startedAtMs: Date.now()
    }), 'utf8');
    const helper = path.join(os.tmpdir(),
      'tunatv-update-helper-' + process.pid + '-' + Date.now() + '.ps1');
    const script = updateCore.buildHelperScript({
      src: tmpExe,
      dst: target,
      logPath: updateLogPath(),
      statePath: updateStatePath(),
      pid: process.pid,
      expectedSize: received,
      expectedSha256: pendingUpdate.sha256,
      fromVersion: VERSION,
      toVersion: pendingUpdate.version
    });
    // UTF-8 BOM as belt-and-braces (script is pure ASCII; paths are
    // base64 inside it), so PowerShell 5.1 can never mis-decode it.
    fs.writeFileSync(helper, '\ufeff' + script, 'utf8');
    // Quit ONLY after the helper is confirmed running. If PowerShell
    // cannot start, the app stays open and the user gets a clear error
    // instead of a closed app that never comes back.
    const spawned = await new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };
      let child;
      try {
        child = spawn('powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', helper],
          { detached: true, stdio: 'ignore', windowsHide: true });
      } catch (_) { done(false); return; }
      child.once('spawn', () => { child.unref(); done(true); });
      child.once('error', () => done(false));
      setTimeout(() => done(false), 10000);
    });
    if (!spawned) {
      try { fs.unlinkSync(helper); } catch (_) {}
      try { fs.unlinkSync(tmpExe); } catch (_) {}
      try { fs.unlinkSync(updateStatePath()); } catch (_) {}
      return { ok: false, error: 'helper-spawn-failed', url: pendingUpdate.url };
    }
    quitScheduled = true;
    setTimeout(() => app.quit(), 400);
    return { ok: true };
  } catch (e) {
    try { fs.unlinkSync(tmpExe); } catch (_) {}
    return { ok: false, error: String(e && e.message || e), url: pendingUpdate.url };
  } finally {
    if (!quitScheduled) applyInFlight = false;
  }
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
      const params = new URL(request.url).searchParams;
      const u = params.get('u') || '';
      if (!/^https?:\/\//i.test(u)) return new Response('', { status: 400 });
      const { type, buf } = await fetchPoster(u, params.get('fresh') === '1');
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
