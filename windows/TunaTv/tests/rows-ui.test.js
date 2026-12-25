'use strict';
// 3.8 renderer simulation for the screenshot fixes: poster <img> retry
// stages, content-row arrows/wheel/drag with the native horizontal bar
// hidden, the integrated charcoal title bar, and Pop-up/PiP enter/exit/
// failure. No browser exists here: DOM/CSS simulation, and the user's
// Windows device remains the visual proof.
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
    this.scrollLeft = 0; this.scrollTop = 0;
    this.scrollWidth = 2000; this.clientWidth = 800;
    this.clientHeight = 600; this.scrollHeight = 2000;
    this.isConnected = true;
    this.tagName = 'DIV';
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
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  remove() {
    this.isConnected = false;
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((x) => x !== this);
    }
  }
  focus() {}
  click() { this.dispatch('click', { preventDefault() {}, stopPropagation() {}, target: this }); }
  setAttribute(k, v) { this['attr_' + k] = v; }
  addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); }
  removeEventListener(t, fn) {
    this._listeners[t] = (this._listeners[t] || []).filter((f) => f !== fn);
  }
  dispatch(t, ev) {
    ev = ev || { preventDefault() {}, stopPropagation() {}, target: this };
    if (!ev.target) ev.target = this;
    (this._listeners[t] || []).slice().forEach((fn) => fn(ev));
    return ev;
  }
  querySelector(sel) { return this._qs[sel] || (this._qs[sel] = new El()); }
  querySelectorAll() { return []; }
  scrollBy(o) { this.scrollLeft += (o && o.left) || 0; this.dispatch('scroll'); }
  setPointerCapture() {}
  requestFullscreen() { this._fsRequested = true; return Promise.resolve(); }
}

function boot(playlist, bridgeExtra) {
  const els = {};
  const docListeners = {};
  const document = {
    body: new El('body'),
    getElementById(id) {
      if (!els[id]) {
        els[id] = new El(id);
        if (id === 'video' || id === 'previewVideo') {
          const v = els[id];
          v.tagName = 'VIDEO';
          v.paused = true; v.duration = NaN; v.currentTime = 0; v.volume = 1;
          v.muted = false; v.textTracks = []; v.readyState = 4;
          v.play = function () { this.paused = false; this.dispatch('play'); return Promise.resolve(); };
          v.pause = function () { this.paused = true; this.dispatch('pause'); };
          v.load = function () {};
          v.removeAttribute = function () {};
        }
        if (id === 'seekBar') { els[id].min = 0; els[id].max = 1000; els[id].value = 0; }
        if (id === 'volumeBar') { els[id].min = 0; els[id].max = 100; els[id].value = 100; }
        if (id.endsWith('View') || id === 'playerLoading' || id === 'playerError') els[id]._classes.add('hidden');
      }
      return els[id];
    },
    createElement(tag) { const e = new El(); e.tagName = String(tag || 'div').toUpperCase(); return e; },
    createDocumentFragment() { return new El(); },
    querySelectorAll() { return []; },
    querySelector() { return new El(); },
    addEventListener(t, fn) { (docListeners[t] = docListeners[t] || []).push(fn); },
    documentElement: new El(),
    fullscreenElement: null,
    pictureInPictureElement: null,
    pictureInPictureEnabled: true,
    exitPictureInPicture() {
      document.pictureInPictureElement = null;
      els.video.dispatch('leavepictureinpicture');
      return Promise.resolve();
    },
    exitFullscreen() { return Promise.resolve(); },
    activeElement: null
  };
  const store = new Map();
  store.set('tunatv.login', JSON.stringify({ mode: 'm3u', m3uUrl: 'http://list.example.com/x.m3u' }));
  class Hls {
    constructor() { this._h = {}; }
    loadSource() {} attachMedia() {} on(ev, fn) { this._h[ev] = fn; }
    destroy() {} startLoad() {} recoverMediaError() {}
    static isSupported() { return true; }
  }
  Hls.Events = { ERROR: 'hlsError' };
  Hls.ErrorTypes = { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError', OTHER_ERROR: 'otherError' };
  const bridge = Object.assign({
    playExternal: async () => ({ ok: true, pos: 0 }),
    fetchText: async () => ({ ok: true, status: 200, body: playlist }),
    streamFetch: async () => ({ ok: false, status: 0 }),
    checkUpdate: async () => ({ ok: true, available: false, current: '3.8' }),
    getUpdateResult: async () => ({ action: 'none' }),
    onUpdateProgress() {},
    version: '3.8'
  }, bridgeExtra || {});
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    queueMicrotask, URL, Promise, Date, Math, JSON,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    document,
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
  return { els, document, docListeners, sandbox };
}

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

function playlist() {
  let out = '#EXTM3U\n';
  for (let i = 1; i <= 12; i++) {
    out += '#EXTINF:-1 tvg-logo="http://cdn.example.com/posters/فيلم ' + i + '.jpg" group-title="Movies",Movie ' + i + '\n';
    out += 'http://cdn.example.com/movie/' + i + '.mp4\n';
  }
  return out;
}

function findRows(el, acc) {
  acc = acc || [];
  if (el._classes && el._classes.has('rowWrap')) acc.push(el);
  (el.children || []).forEach((c) => findRows(c, acc));
  return acc;
}

test('UI: home rows get glass arrows; wheel, drag and arrows scroll them', async () => {
  const env = boot(playlist());
  await tick(60);
  const wraps = findRows(env.document.getElementById('homeRows'));
  assert.ok(wraps.length >= 1, 'at least one wrapped content row');
  const wrap = wraps[0];
  const row = wrap.children.find((c) => c._classes.has('rowScroll'));
  const prev = wrap.children.find((c) => c._classes.has('rowArrowPrev'));
  const next = wrap.children.find((c) => c._classes.has('rowArrowNext'));
  assert.ok(row && prev && next, 'row + prev/next arrows');
  assert.ok(row.children.length >= 10, 'cards inside the row');
  // At the start: prev hidden, next available.
  assert.equal(prev._classes.has('rowArrowOff'), true);
  assert.equal(next._classes.has('rowArrowOff'), false);
  // Arrow click pages the row without moving content layout.
  next.click();
  assert.ok(row.scrollLeft > 300, 'next arrow scrolls right: ' + row.scrollLeft);
  assert.equal(prev._classes.has('rowArrowOff'), false, 'prev appears after scrolling');
  // Shift+wheel scrolls horizontally; plain wheel is left to the page.
  let prevented = false;
  row.dispatch('wheel', { deltaX: 0, deltaY: 120, shiftKey: true, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  const afterShift = row.scrollLeft;
  row.dispatch('wheel', { deltaX: 0, deltaY: 120, shiftKey: false, preventDefault() { prevented = 'plain'; } });
  assert.equal(row.scrollLeft, afterShift, 'plain vertical wheel does not hijack the row');
  // Drag to scroll, and the following click is suppressed.
  const before = row.scrollLeft;
  row.dispatch('pointerdown', { button: 0, clientX: 500, pointerId: 1 });
  row.dispatch('pointermove', { clientX: 380, pointerId: 1 });
  assert.equal(row.scrollLeft, before + 120, 'drag moves the row');
  assert.equal(row._classes.has('rowDragging'), true);
  row.dispatch('pointerup', { pointerId: 1 });
  assert.equal(row._classes.has('rowDragging'), false);
  let clickStopped = false;
  row.dispatch('click', { preventDefault() {}, stopPropagation() { clickStopped = true; } });
  assert.equal(clickStopped, true, 'click after a drag does not open a card');
});

test('UI: poster img retries proxy-fresh, then direct, then clapper', async () => {
  const env = boot(playlist());
  await tick(60);
  const wraps = findRows(env.document.getElementById('homeRows'));
  const card = wraps[0].children[0].children[0];
  // Card HTML carries a normalised, proxied poster with retry data.
  assert.match(card.innerHTML, /data-poster="http:\/\/cdn\.example\.com\/posters\/%D9%81%D9%8A%D9%84%D9%85%201\.jpg"/);
  assert.match(card.innerHTML, /src="tunatv-img:\/\/img\/\?u=/);
  assert.doesNotMatch(card.innerHTML, /onerror=/, 'no one-shot inline onerror anymore');
  // Drive the delegated error handler through its stages.
  const img = new El(); img.tagName = 'IMG';
  img.dataset.poster = 'http://cdn.example.com/posters/x.jpg';
  img.dataset.stage = '0';
  img.src = 'tunatv-img://img/?u=x';
  const fireError = () => env.docListeners.error.forEach((fn) => fn({ target: img }));
  fireError();
  assert.equal(img.dataset.stage, '1');
  await tick(1300);
  assert.match(img.src, /fresh=1/, 'first retry is a fresh proxy attempt');
  fireError();
  assert.equal(img.dataset.stage, '2');
  assert.equal(img.src, 'http://cdn.example.com/posters/x.jpg', 'second retry is direct');
  fireError();
  assert.equal(img.dataset.stage, '3');
  assert.equal(img.isConnected, false, 'only then does the clapper fallback show');
});

test('UI: Pop-up/PiP enter, exit, and failure keeps playing', async () => {
  const env = boot(playlist());
  await tick(60);
  const { document } = env;
  const video = document.getElementById('video');
  // Play a movie from the row (internal MP4 route).
  const wraps = findRows(document.getElementById('homeRows'));
  wraps[0].children[0].children[0].click(); // opens detail
  await tick(30);
  const dp = document.getElementById('detailPlay');
  if (dp.onclick) dp.onclick(); else dp.click();
  await tick(30);
  assert.equal(video.paused, false);
  video.currentTime = 123;
  let pipCalls = 0;
  video.requestPictureInPicture = function () {
    pipCalls++;
    document.pictureInPictureElement = video;
    video.dispatch('enterpictureinpicture');
    return Promise.resolve({});
  };
  document.getElementById('btnPip').click();
  await tick(10);
  assert.equal(pipCalls, 1);
  assert.equal(document.pictureInPictureElement, video, 'video popped out');
  assert.equal(video.currentTime, 123, 'position untouched by pop-out');
  assert.equal(video.paused, false, 'playback never interrupted');
  assert.equal(document.getElementById('btnPip')._classes.has('pipOn'), true);
  // Same button returns it to the app.
  document.getElementById('btnPip').click();
  await tick(10);
  assert.equal(document.pictureInPictureElement, null, 'returned to the app');
  assert.equal(document.getElementById('btnPip')._classes.has('pipOn'), false);
  // Failure: clear toast, playback continues.
  video.requestPictureInPicture = function () {
    return Promise.reject(new Error('NotSupportedError'));
  };
  document.getElementById('btnPip').click();
  await tick(10);
  assert.match(document.getElementById('toast').textContent, /Pop-up is not available/);
  assert.match(document.getElementById('toast').textContent, /النافذة العائمة/);
  assert.equal(video.paused, false);
  // Back exits PiP first (no orphan floating window).
  video.requestPictureInPicture = function () {
    document.pictureInPictureElement = video;
    return Promise.resolve({});
  };
  document.getElementById('btnPip').click();
  await tick(10);
  assert.equal(document.pictureInPictureElement, video);
  document.getElementById('playerBack').click();
  await tick(10);
  assert.equal(document.pictureInPictureElement, null);
});

test('CSS/main: no white bar, themed title bar, row arrows, PiP button', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  // Horizontal native bar hidden everywhere it could appear.
  assert.match(css, /html,body\{overflow-x:hidden\}/);
  assert.match(css, /\.rowScroll::-webkit-scrollbar\{display:none/);
  assert.match(css, /::-webkit-scrollbar-button\{display:none/);
  assert.match(css, /\.rowArrow\{[^}]*position:absolute/);
  assert.match(css, /\.rowWrap:hover \.rowArrow/);
  // Integrated charcoal title bar: native caption buttons, themed.
  assert.match(main, /titleBarStyle: 'hidden'/);
  assert.match(main, /titleBarOverlay: \{ color: '#171218', symbolColor: '#F7F0F4', height: 54 \}/);
  assert.match(css, /--titlebar-h:54px/);
  assert.match(css, /#topbar\{[^}]*-webkit-app-region:drag/);
  assert.match(css, /#topbar button,#topbar input,#topbar a\{-webkit-app-region:no-drag\}/);
  assert.match(css, /#topbar\{[^}]*padding:6px 158px 6px 18px/,
    'header reserves room for native caption buttons');
  assert.match(css, /#topbar\{[^}]*background:linear-gradient\(180deg,#1D161E/);
  assert.match(html, /id="windowDrag"/);
  assert.match(html, /poster-core\.js/);
  // PiP button in the glass bar.
  assert.match(html, /id="btnPip"/);
  assert.match(css, /#btnPip\.pipOn\{background:var\(--accent\)/);
});
