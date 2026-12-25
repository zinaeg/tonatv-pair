'use strict';
// Renderer simulation: loads the real stream-core + player-core + app.js in
// a minimal DOM stub and drives playback through the Stream UI (direct
// public-style links), then presses the player-A glass-bar buttons for real.
// No browser exists in this environment, so this is DOM/CSS verification,
// not a screenshot; the user's Windows device remains the visual proof.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

class El {
  constructor(id) {
    this.id = id || '';
    this.children = [];
    this.dataset = {};
    this.style = { setProperty() {} };
    this._classes = new Set();
    this._listeners = {};
    this._qs = {};
    this.textContent = '';
    this.value = '';
    this.min = 0; this.max = 100;
    this.offsetWidth = 100;
    const self = this;
    this.classList = {
      add: (...c) => c.forEach((x) => self._classes.add(x)),
      remove: (...c) => c.forEach((x) => self._classes.delete(x)),
      toggle: (c, force) => {
        if (force === undefined) force = !self._classes.has(c);
        if (force) self._classes.add(c); else self._classes.delete(c);
        return force;
      },
      contains: (c) => self._classes.has(c)
    };
  }
  set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get className() { return [...this._classes].join(' '); }
  set innerHTML(v) { this._html = v; if (!v) this.children = []; }
  get innerHTML() { return this._html || ''; }
  appendChild(c) { this.children.push(c); return c; }
  remove() {}
  focus() {}
  click() { this.dispatch('click', { preventDefault() {} }); }
  addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); }
  removeEventListener(t, fn) {
    this._listeners[t] = (this._listeners[t] || []).filter((f) => f !== fn);
  }
  dispatch(t, ev) {
    (this._listeners[t] || []).slice().forEach((fn) => fn(ev || { preventDefault() {}, target: this }));
  }
  querySelector(sel) { return this._qs[sel] || (this._qs[sel] = new El()); }
  querySelectorAll() { return []; }
  requestFullscreen() { this._fsRequested = true; return Promise.resolve(); }
}

function makeVideo(el) {
  el.paused = true;
  el.duration = NaN;
  el.currentTime = 0;
  el.volume = 1;
  el.muted = false;
  el.textTracks = [];
  el.play = function () {
    this.paused = false;
    this.dispatch('play');
    return Promise.resolve(); // tests dispatch 'playing' explicitly
  };
  el.pause = function () { this.paused = true; this.dispatch('pause'); };
  el.load = function () {};
  el.removeAttribute = function () {};
  return el;
}

function boot(bridge) {
  const els = {};
  const document = {
    getElementById(id) {
      if (!els[id]) {
        els[id] = new El(id);
        if (id === 'video' || id === 'previewVideo') makeVideo(els[id]);
        if (id === 'seekBar') { els[id].min = 0; els[id].max = 1000; els[id].value = 0; }
        if (id === 'volumeBar') { els[id].min = 0; els[id].max = 100; els[id].value = 100; }
        if (id.endsWith('View') || id === 'playerLoading' || id === 'playerError') els[id]._classes.add('hidden');
      }
      return els[id];
    },
    createElement() { return new El(); },
    querySelectorAll() { return []; },
    querySelector() { return new El(); },
    addEventListener() {},
    documentElement: new El(),
    fullscreenElement: null,
    exitFullscreen() { return Promise.resolve(); },
    activeElement: null,
    body: new El()
  };
  const store = new Map();
  const hlsInstances = [];
  class Hls {
    constructor() { this._h = {}; hlsInstances.push(this); }
    loadSource(u) { this.url = u; }
    attachMedia() {}
    on(ev, fn) { this._h[ev] = fn; }
    destroy() { this.destroyed = true; }
    startLoad() { this.startLoadCalls = (this.startLoadCalls || 0) + 1; }
    recoverMediaError() { this.recoverCalls = (this.recoverCalls || 0) + 1; }
    static isSupported() { return true; }
  }
  Hls.Events = { ERROR: 'hlsError' };
  Hls.ErrorTypes = { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError', OTHER_ERROR: 'otherError' };

  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    queueMicrotask, URL, Promise, Date, Math, JSON,
    document,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    navigator: { clipboard: { readText: async () => '' } },
    confirm: () => true,
    fetch: async () => { throw new Error('no network in tests'); },
    Hls,
    tunaBridge: bridge
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  for (const f of ['theme-core.js', 'stream-core.js', 'player-core.js', 'poster-core.js', 'radio-core.js', 'podcast-core.js', 'alerts-core.js', 'src/app.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
  }
  return { els, document, hlsInstances, sandbox };
}

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

async function playViaStream(env, url) {
  const { els, document } = env;
  document.getElementById('streamInput').value = url;
  document.getElementById('streamForm').dispatch('submit', { preventDefault() {} });
  await tick(30);
  const rows = document.getElementById('streamResults').children;
  assert.ok(rows.length >= 1, 'stream result row for ' + url);
  rows[0].click();
  await tick(30);
}

function baseBridge(playExternal) {
  return {
    playExternal,
    fetchText: async () => ({ ok: false, status: 0 }),
    streamFetch: async () => ({ ok: false, status: 0 }),
    checkUpdate: async () => ({ ok: true, available: false, current: '3.8' }),
    getUpdateResult: async () => ({ action: 'none' }),
    onUpdateProgress() {},
    version: '3.8'
  };
}

test('UI: MP4 plays internally, loading clears, glass-bar buttons work', async () => {
  const env = boot(baseBridge(async () => ({ ok: true, pos: 0 })));
  const { els, document } = env;
  await playViaStream(env, 'https://cdn.example.com/movie.mp4');
  const video = document.getElementById('video');
  video.dispatch('playing');
  assert.equal(video.src, 'https://cdn.example.com/movie.mp4');
  assert.equal(document.getElementById('playerView').classList.contains('hidden'), false);
  assert.equal(document.getElementById('playerLoading').classList.contains('hidden'), true,
    'loading overlay clears once playing');
  assert.equal(video.paused, false);

  // Play/pause button actually toggles
  document.getElementById('btnPlayPause').click();
  assert.equal(video.paused, true);
  document.getElementById('btnPlayPause').click();
  assert.equal(video.paused, false);

  // Current / total time + seek
  video.duration = 600; video.currentTime = 61;
  video.dispatch('timeupdate');
  assert.equal(document.getElementById('timeLabel').textContent, '1:01');
  assert.equal(document.getElementById('remainLabel').textContent, '/ 10:00');
  const seek = document.getElementById('seekBar');
  seek.value = 500;
  seek.dispatch('input', { target: seek });
  assert.equal(video.currentTime, 300);

  // Volume + mute
  const vol = document.getElementById('volumeBar');
  vol.value = 40;
  vol.dispatch('input', { target: vol });
  assert.equal(video.volume, 0.4);
  document.getElementById('btnMute').click();
  assert.equal(video.muted, true);
  document.getElementById('btnMute').click();
  assert.equal(video.muted, false);

  // CC / audio / episodes panels open with real content
  document.getElementById('btnSubs').click();
  assert.equal(document.getElementById('trackPanel').classList.contains('hidden'), false);
  document.getElementById('btnAudio').click();
  assert.equal(document.getElementById('trackPanel').classList.contains('hidden'), false);
  document.getElementById('btnEpisodes').click();
  assert.equal(document.getElementById('trackPanel').classList.contains('hidden'), false);

  // Sleep timer cycles and labels itself
  document.getElementById('btnSleep').click();
  assert.match(document.getElementById('btnSleep').textContent, /15/);
  document.getElementById('btnSleep').click();
  document.getElementById('btnSleep').click();
  document.getElementById('btnSleep').click();
  document.getElementById('btnSleep').click();
  assert.equal(document.getElementById('btnSleep').textContent, '🌙');

  // Fullscreen requests fullscreen on the player view
  document.getElementById('btnFullscreen').click();
  assert.equal(document.getElementById('playerView')._fsRequested, true);

  // Auto-hide: controls visible now, hidden after idle, back on mousemove
  document.getElementById('playerView').dispatch('mousemove');
  assert.equal(document.getElementById('playerView').classList.contains('controlsHidden'), false);
  await tick(3400);
  assert.equal(document.getElementById('playerView').classList.contains('controlsHidden'), true,
    'glass bar auto-hides so it never permanently covers the picture');
  document.getElementById('playerView').dispatch('mousemove');
  assert.equal(document.getElementById('playerView').classList.contains('controlsHidden'), false,
    'glass bar returns on mouse move');

  // Back exits the player
  document.getElementById('playerBack').click();
  assert.equal(document.getElementById('playerView').classList.contains('hidden'), true);
});

test('UI: MKV goes to mpv; mpv early death falls back internally, never blank', async () => {
  let mpvCalls = 0;
  const env = boot(baseBridge(async () => {
    mpvCalls++;
    return { ok: false, error: 'mpv-exited-early', detail: 'Failed to open [stream]' };
  }));
  const { document } = env;
  await playViaStream(env, 'https://cdn.example.com/movie.mkv');
  assert.equal(mpvCalls, 1);
  const video = document.getElementById('video');
  assert.equal(video.src, 'https://cdn.example.com/movie.mkv',
    'fallback: internal player attempt after mpv failure');
  assert.equal(video.paused, false);
});

test('UI: MKV mpv success returns to UI; total failure shows bilingual reason', async () => {
  let duringMpv = null;
  const okEnv = boot(baseBridge(async () => {
    duringMpv = {
      playerHidden: okEnv.document.getElementById('playerView').classList.contains('hidden'),
      appHidden: okEnv.document.getElementById('appView').classList.contains('hidden')
    };
    return { ok: true, pos: 0 };
  }));
  await playViaStream(okEnv, 'https://cdn.example.com/movie.mkv');
  assert.deepEqual(duringMpv, { playerHidden: true, appHidden: false },
    'during mpv: app in background, NO second app player/bar behind mpv');
  assert.equal(okEnv.document.getElementById('playerView').classList.contains('hidden'), true,
    'after mpv closes normally the app UI is back');

  // mpv fails AND internal fails -> clear message, controls visible
  const env = boot(baseBridge(async () => ({ ok: false, error: 'mpv-missing' })));
  const { document } = env;
  await playViaStream(env, 'https://cdn.example.com/movie.mkv');
  const video = document.getElementById('video');
  video.paused = true;
  video.dispatch('error');
  await tick(20);
  const err = document.getElementById('playerError');
  assert.equal(err.classList.contains('hidden'), false, 'error is shown, not a blank screen');
  assert.match(err.textContent, /[\u0600-\u06FF]/);
  assert.match(err.textContent, /Could not play|bundled player/);
  assert.equal(document.getElementById('playerLoading').classList.contains('hidden'), true);
});

test('UI: HLS fatal network errors are capped, then fallback/message', async () => {
  const env = boot(baseBridge(async () => ({ ok: false, error: 'mpv-exited-early' })));
  const { document, hlsInstances } = env;
  await playViaStream(env, 'https://cdn.example.com/live.m3u8');
  assert.equal(hlsInstances.length, 1);
  const hls = hlsInstances[0];
  assert.equal(hls.url, 'https://cdn.example.com/live.m3u8');
  // 4 fatal network errors: 3 capped retries, 4th gives up -> mpv fallback
  // (bridge fails) -> HLS twin already tried -> final bilingual message.
  for (let i = 0; i < 4; i++) {
    hls._h.hlsError(null, { fatal: true, type: 'networkError', details: 'manifestLoadError' });
    await tick(20);
  }
  await tick(50);
  const err = document.getElementById('playerError');
  assert.equal(err.classList.contains('hidden'), false,
    'dead HLS ends in a message, not an infinite retry black screen');
});

test('CSS: player A floating glass bar, red seek, auto-hide rules', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(css, /#playerControls\{[^}]*left:22px;right:22px;bottom:20px;border-radius:22px/);
  assert.match(css, /#playerControls\{[^}]*backdrop-filter:blur\(18px\)/);
  assert.match(css, /#playerControls\{[^}]*background:rgba\(var\(--bg-rgb\),\.52\)/);
  assert.match(css, /controlsHidden #playerControls\{opacity:0;[^}]*pointer-events:none\}/);
  assert.match(css, /#seekBar::-webkit-slider-runnable-track\{[^}]*var\(--accent\)/);
  assert.match(css, /#playerLoading\{/);
  assert.match(html, /id="playerLoading"/);
  assert.match(html, /player-core\.js/);
  assert.ok(html.includes('TunaTv ' + JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version));
  for (const id of ['btnPlayPause', 'btnSubs', 'btnAudio', 'btnEpisodes', 'btnSleep', 'btnFullscreen', 'seekBar', 'timeLabel', 'remainLabel']) {
    assert.ok(html.includes('id="' + id + '"'), id + ' present');
  }
});
