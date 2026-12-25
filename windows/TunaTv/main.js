// TunaTv for Windows — Electron main process.
// Player for the user's own subscription only. No bundled channels/playlists.
// Credentials live in the renderer's localStorage on this PC only; they are
// never written to code, logs, or any server other than the user's own
// Xtream server (sent only as part of the API/stream URLs the user entered).
const { app, BrowserWindow, ipcMain, shell, net, session, protocol, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const os = require('os');
const crypto = require('crypto');
const updateCore = require('./update-core');
const streamCore = require('./stream-core');
const playerCore = require('./player-core');
const posterCore = require('./poster-core');
const dns = require('dns').promises;
const { createEmbedHost } = require('./embed-host');

const VERSION = '3.9.10';

// Process identity: Task Manager / Alt-Tab show "TunaTv", not "Electron".
app.setName('TunaTv');
// 3.9.5 recovery: isolated clean profile. The 3.9.4 install left the
// shared userData/lock in a state where even the old portable would
// not open. Old data is NOT deleted; it stays in the old folder.
try { app.setPath('userData', path.join(app.getPath('appData'), 'TunaTv-clean')); } catch (_) {}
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


// --- Update helper mode (3.9) -------------------------------------------
// The detached PowerShell helper failed on the user's real Windows twice:
// the app closed and never came back. Root cause class: a hidden .ps1 in
// %TEMP% spawned as a child of the portable extraction is exactly what
// antivirus / execution policy / portable-stub process-tree cleanup kill
// silently, and our 18/18 simulation never tested process survival.
// Replacement: a copy of THIS app in userData, launched via cmd "start"
// (independent process, no PowerShell, no script file), swaps the exe and
// relaunches it. Args travel as one base64 JSON token (Arabic paths safe).
const helperArg = process.argv.find((a) => a.startsWith('--tunatv-update-helper='));
if (helperArg) {
  try { app.setPath('userData', path.join(os.tmpdir(), 'tunatv-update-helper-profile')); } catch (_) {}
  (async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let cfg = {};
    try { cfg = JSON.parse(Buffer.from(helperArg.split('=')[1], 'base64').toString('utf8')); } catch (_) {}
    const dst = String(cfg.dst || ''), src = String(cfg.src || '');
    const backup = dst + '.tunatv-old', staging = dst + '.tunatv-new';
    const log = (m) => { try { fs.appendFileSync(cfg.logPath, new Date().toISOString() + ' ' + m + '\n'); } catch (_) {} };
    const writeState = (state, error) => { try { fs.writeFileSync(cfg.statePath, JSON.stringify({ state, error: error || '', fromVersion: cfg.fromVersion, toVersion: cfg.toVersion, target: dst, backup, at: new Date().toISOString() })); } catch (_) {} };
    const shaOf = (f) => new Promise((res, rej) => { const h = crypto.createHash('sha256'); const st = fs.createReadStream(f); st.on('data', (c) => h.update(c)); st.on('end', () => res(h.digest('hex'))); st.on('error', rej); });
    const launch = (f) => spawn('cmd.exe', ['/c', 'start', '', f], { detached: true, stdio: 'ignore', windowsHide: true });
    let swapped = false;
    try {
      log('app-copy helper start ' + cfg.fromVersion + ' -> ' + cfg.toVersion + ' dst=' + dst);
      const pidDeadline = Date.now() + 120000;
      while (Date.now() < pidDeadline) {
        try { process.kill(Number(cfg.pid), 0); } catch (_) { break; }
        await sleep(500);
      }
      if ((await shaOf(src)) !== String(cfg.expectedSha256).toLowerCase()) throw new Error('hash-mismatch');
      try { fs.unlinkSync(staging); } catch (_) {}
      fs.copyFileSync(src, staging);
      if ((await shaOf(staging)) !== String(cfg.expectedSha256).toLowerCase()) throw new Error('hash-mismatch');
      const unlockDeadline = Date.now() + 180000;
      let unlocked = false;
      while (Date.now() < unlockDeadline) {
        try { const fd = fs.openSync(dst, 'r+'); fs.closeSync(fd); unlocked = true; break; }
        catch (_) { await sleep(500); }
      }
      if (!unlocked) throw new Error('target-locked');
      try { fs.unlinkSync(backup); } catch (_) {}
      fs.renameSync(dst, backup);
      try { fs.renameSync(staging, dst); } catch (e) { try { fs.renameSync(backup, dst); } catch (_) {} throw new Error('swap-failed'); }
      swapped = true;
      if ((await shaOf(dst)) !== String(cfg.expectedSha256).toLowerCase()) {
        try { fs.unlinkSync(dst); fs.renameSync(backup, dst); } catch (_) {}
        swapped = false; throw new Error('verify-after-swap');
      }
      writeState('swapped', '');
      const child = launch(dst); child.unref();
      log('new exe launched');
      try { fs.unlinkSync(src); } catch (_) {}
    } catch (e) {
      const code = String(e && e.message || e);
      log('helper failed: ' + code);
      if (!fs.existsSync(dst) && fs.existsSync(backup)) { try { fs.renameSync(backup, dst); } catch (_) {} }
      if (!swapped) writeState('failed', code);
      try { fs.unlinkSync(staging); } catch (_) {}
      try { if (fs.existsSync(dst)) { const c = launch(dst); c.unref(); } } catch (_) {}
    }
    log('helper done');
    app.exit(0);
  })();
}

let mainWindow = null;

// 3.9.5 recovery: NO single-instance lock. A hidden zombie process
// from the old portable/NSIS install held the lock, so every new
// launch quit instantly and the app 'did not open at all'.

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
    show: true,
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
      allowRunningInsecureContent: true,
      // Radio (3.9.6) must keep playing while the window is minimized or
      // behind other apps; Chromium's default background throttling can
      // stall timers/media in a hidden renderer.
      backgroundThrottling: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  setTimeout(() => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show(); }, 3000);

  // External links (e.g. YouTube trailer) open in the system browser.
  // 3.9.9: popups/navigation attempts from inside the official
  // Twitch/YouTube embeds must NOT leave TunaTv automatically
  // (same bug as Android 3.9: playback kicked the user out to the
  // platform app/browser and back to a fresh start). Embed-host
  // popups are denied silently; explicit ↗ buttons use the
  // openExternal bridge instead.
  const isEmbedHost = (url) => {
    try {
      const h = new URL(url).hostname.toLowerCase();
      return h === 'player.twitch.tv' || h.endsWith('.twitch.tv')
        || h === 'youtube.com' || h.endsWith('.youtube.com')
        || h.endsWith('.youtube-nocookie.com')
        || h === 'accounts.google.com';
    } catch (_) { return false; }
  };
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !isEmbedHost(url))
      shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url) && !isEmbedHost(url))
        shell.openExternal(url);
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
  // Single-player helper: A glass bar inside mpv + P pop-up toggle.
  let scriptPath = '';
  try {
    scriptPath = path.join(app.getPath('userData'), 'tunatv-player.lua');
    fs.writeFileSync(scriptPath, playerCore.MPV_PLAYER_LUA);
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
    // User directive (3.9): the app stays in the background during
    // playback, never hidden. mpv plays in front; closing it returns
    // focus to the app that was there all along.
    win: (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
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
  return path.join(app.getPath('userData'), 'update.log');
}


ipcMain.handle('check-update', async () => {
  try {
    const resp = await net.fetch(UPDATE_MANIFEST_URL + '?t=' + Date.now(), {
      headers: { 'User-Agent': 'TunaTv/' + VERSION + ' (Windows)' }
    });
    if (!resp.ok) return { ok: false, current: VERSION, error: 'http-' + resp.status };
    const manifest = updateCore.parseManifest(await resp.json());
    if (!manifest) return { ok: false, current: VERSION, error: 'bad-manifest' };
    const available = updateCore.isUpdateAvailable(VERSION, manifest);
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
  // Hash is mandatory: refuse before downloading anything.
  if (!updateCore.isValidSha256(pendingUpdate.sha256 || ''))
    return { ok: false, error: 'hash-missing', url: pendingUpdate.url };
  applyInFlight = true;
  let quitScheduled = false;
  const updatesDir = path.join(app.getPath('userData'), 'updates');
  try { fs.mkdirSync(updatesDir, { recursive: true }); } catch (_) {}
  const tmpExe = path.join(updatesDir,
    'TunaTv-portable-' + pendingUpdate.version + '-' + process.pid + '-' + Date.now() + '.exe');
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
      target: tmpExe,
      backup: '',
      startedAtMs: Date.now()
    }), 'utf8');
    // 3.9.4: ONE simple mechanism. The release file is the NSIS
    // per-user installer (it was always an installer, just misnamed
    // "portable", and electron-updater died on the missing latest.yml,
    // killing the whole update check). Download -> hash-verify ->
    // launch the installer silently with --force-run -> quit. NSIS
    // replaces the installed app in its fixed folder and relaunches
    // it; userData (login/settings/Continue Watching) is untouched.
    // Every phase is logged to userData/update.log so any failure
    // has a clear reason the user can send.
    const logLine = (m) => { try { fs.appendFileSync(updateLogPath(), new Date().toISOString() + ' ' + m + '\n'); } catch (_) {} };
    logLine('update ' + VERSION + ' -> ' + pendingUpdate.version + ' installer=' + tmpExe);
    const spawned = await new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };
      let child;
      try {
        child = spawn(tmpExe, [],
          { detached: true, stdio: 'ignore', windowsHide: true });
      } catch (e) { logLine('installer spawn threw: ' + String(e && e.message || e)); done(false); return; }
      child.once('spawn', () => { child.unref(); logLine('installer spawned pid=' + child.pid); done(true); });
      child.once('error', (e) => { logLine('installer spawn error: ' + String(e && e.message || e)); done(false); });
      setTimeout(() => done(false), 10000);
    });
    if (!spawned) {
      try { fs.unlinkSync(updateStatePath()); } catch (_) {}
      return { ok: false, error: 'installer-spawn-failed', url: pendingUpdate.url, logPath: updateLogPath() };
    }
    quitScheduled = true;
    setTimeout(() => app.quit(), 400);
    return { ok: true };
  } catch (e) {
    try { fs.unlinkSync(tmpExe); } catch (_) {}
    return { ok: false, error: String(e && e.message || e), url: pendingUpdate.url, logPath: updateLogPath() };
  } finally {
    if (!quitScheduled) applyInFlight = false;
  }
});

// --- Windows notifications (3.9.7) ----------------------------------------
// New podcast episodes + match alerts, decided by the renderer (which owns
// subscriptions/teams and the light background check). The main process
// only shows the toast: title/body are length-capped plain text, the icon
// is the app icon, and a click brings TunaTv forward and tells the
// renderer which alert it was so it can open the right place. The
// AppUserModelId set above is what lets Windows attribute the toast.
ipcMain.handle('notify', async (_event, opts) => {
  try {
    if (!Notification.isSupported()) return { ok: false, error: 'unsupported' };
    const title = String((opts && opts.title) || '').slice(0, 120).trim();
    const body = String((opts && opts.body) || '').slice(0, 300).trim();
    if (!title) return { ok: false, error: 'bad-title' };
    const id = String((opts && opts.id) || '').slice(0, 200);
    const n = new Notification({
      title, body,
      icon: path.join(__dirname, 'assets', 'icon.png')
    });
    n.on('click', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        try { mainWindow.webContents.send('notify-clicked', { id }); } catch (_) {}
      }
    });
    n.show();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
});

// Twitch / YouTube official embeds (3.9.8): the loopback embed host
// starts LAZILY on the first play click (zero cost at app open), binds
// 127.0.0.1/::1 only on a random port, and serves one fixed page that
// frames the official player (file:// is refused by both services).
// See embed-host.js / embed-core.js. Closed when the window closes.
const embedHost = createEmbedHost();
ipcMain.handle('embed-host', async () => {
  try { return { ok: true, base: await embedHost.ensure() }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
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
  embedHost.close();
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => embedHost.close());
