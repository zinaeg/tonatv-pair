'use strict';
/* TunaTv Windows renderer — no framework.
   Player for the user's own subscription only (Xtream Codes / M3U).
   Login, favorites, positions: localStorage on this PC only. */
(function () {

// ---------- tiny helpers ----------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const store = {
  get(k, d) { try { const v = localStorage.getItem('tunatv.' + k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem('tunatv.' + k, JSON.stringify(v)); } catch (_) {} },
  del(k) { try { localStorage.removeItem('tunatv.' + k); } catch (_) {} }
};
let toastTimer = null;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 3200);
}
function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}
// Arabic-friendly search normalisation (strip diacritics/tatweel, unify letters).
function norm(s) {
  return String(s || '').toLowerCase()
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/ـ/g, '')
    .replace(/[إأآا]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, ' ').trim();
}

// ---------- intro (3.5s overlay; app loads behind it) ----------
// Classic themes rotate the TunaTv slogans as before; a character theme
// (3.9.8) shows its name in Cinzel + its own slogan, in its colours.
// The saved theme was already applied in <head> (theme-core.js), so the
// very first frame wears it — no flash, no extra work at runtime.
const TC = window.TunaThemeCore || null;
const INTRO_SLOGANS = [
  'Your cinema. Your rules.', 'Every story starts here.',
  'Press play. Feel everything.', 'Bigger than TV.',
  'Where nights come alive.', 'One click. Endless worlds.'];
function savedThemeId() {
  const st = store.get('settings', {}) || {};
  return TC ? TC.resolve(st.theme) : 'default';
}
function fillIntro(overlay, themeId) {
  const idx = Number(store.get('introSloganIdx', 0)) || 0;
  const copy = TC ? TC.introFor(themeId, INTRO_SLOGANS, idx)
    : { name: '', slogan: INTRO_SLOGANS[((idx % 6) + 6) % 6].toUpperCase() };
  const nameEl = overlay.querySelector('#introTheme, .introTheme');
  const sloganEl = overlay.querySelector('#introSlogan, .introSlogan');
  if (nameEl) nameEl.textContent = copy.name;
  if (sloganEl) sloganEl.textContent = copy.slogan;
  return copy;
}
function dismissIntro(overlay) {
  if (!overlay || overlay.dataset.done) return;
  overlay.dataset.done = '1';
  overlay.classList.add('introDone');
  setTimeout(() => overlay.remove(), 450);
}
(function startIntro() {
  const idx = Number(store.get('introSloganIdx', 0)) || 0;
  store.set('introSloganIdx', idx + 1);
  const overlay = $('introOverlay');
  if (!overlay) return;
  fillIntro(overlay, savedThemeId());
  setTimeout(() => dismissIntro(overlay), 3500);
})();
// Settings preview: replay the current theme's intro on demand
// (click anywhere to close the preview; the launch intro is untouched).
function replayIntro() {
  const old = $('introOverlay');
  if (old) old.remove();
  const overlay = document.createElement('div');
  overlay.id = 'introOverlay';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = '<div class="introInner">' +
    '<div id="introTheme"></div>' +
    '<div class="introWord"><span>T</span><span>U</span>' +
    '<span class="introN">N</span><span>A</span><span>T</span>' +
    '<span>V</span></div><div class="introLine"></div>' +
    '<div id="introSlogan"></div></div>';
  document.body.appendChild(overlay);
  fillIntro(overlay, savedThemeId());
  overlay.addEventListener('click', () => dismissIntro(overlay));
  setTimeout(() => dismissIntro(overlay), 3500);
}

// Tuna's character outfit (3.9.8): each character theme has its own
// mascot image (Tuna in that character's outfit colours, original
// artwork, no series assets). applyOutfit() below swaps it in; classic
// themes keep the user's chosen outfit exactly as before.

// ---------- state ----------
const S = {
  mode: null,            // 'xtream' | 'm3u'
  server: '', user: '', pass: '', m3uUrl: '',
  tab: 'home', category: 'all', query: '',
  cats: { live: [], movies: [], series: [] },
  items: { live: [], movies: [], series: [] },
  loaded: { live: false, movies: false, series: false },
  gridList: [], gridShown: 0,
  detail: null,          // current detail item
  favorites: store.get('favorites', []),       // [{key,type,id,title,poster}]
  positions: store.get('positions', {}),       // key -> {pos,dur,ts,item,epLabel}
  recentLive: store.get('recentLive', []),     // recently watched channels
  playCtx: null          // {item, episodes, epIndex, live}
};
const PAGE = 120;

// ---------- network (via main-process proxy; plain fetch fallback) ----------
async function fetchText(url) {
  if (window.tunaBridge && window.tunaBridge.fetchText) {
    const r = await window.tunaBridge.fetchText(url);
    if (!r || !r.ok) throw new Error('HTTP ' + (r ? r.status : 0) + (r && r.error ? ' ' + r.error : ''));
    return r.body;
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}
async function fetchJson(url) {
  const body = await fetchText(url);
  return JSON.parse(body);
}
function api(action, extra) {
  let u = S.server + '/player_api.php?username=' + encodeURIComponent(S.user) +
          '&password=' + encodeURIComponent(S.pass);
  if (action) u += '&action=' + action;
  if (extra) u += extra;
  return u;
}
function streamUrl(type, id, ext) {
  const folder = type === 'live' ? 'live' : type === 'movies' ? 'movie' : 'series';
  return S.server + '/' + folder + '/' + encodeURIComponent(S.user) + '/' +
         encodeURIComponent(S.pass) + '/' + id + '.' + ext;
}

// ---------- item model ----------
// {key,type:'live'|'movies'|'series',id,title,poster,catId,rating,year,ext,url?,plot?,trailer?}
function itemKey(type, id) { return type + ':' + id; }
function isFav(item) { return S.favorites.some(f => f.key === item.key); }
function toggleFav(item) {
  if (isFav(item)) {
    S.favorites = S.favorites.filter(f => f.key !== item.key);
    toast('Removed from My List');
  } else {
    S.favorites.unshift({ key: item.key, type: item.type, id: item.id, title: item.title, poster: item.poster, ext: item.ext, url: item.url || '' });
    toast('⭐ Added to My List');
  }
  store.set('favorites', S.favorites);
}

// ---------- login ----------
function show(viewId) {
  if (viewId !== 'appView' && typeof stopEmbeds === 'function') stopEmbeds();
  ['loginView', 'appView', 'detailView', 'playerView', 'settingsView'].forEach(v =>
    $(v).classList.toggle('hidden', v !== viewId));
  // Lets CSS place the window drag strip / title-bar spacing per view.
  if (document.body) document.body.dataset.view = viewId;
}
function loginError(msg) {
  const e = $('loginError');
  e.textContent = msg; e.classList.toggle('hidden', !msg);
}
function cleanServer(raw) {
  let s = String(raw || '').replace(/\s+/g, '');
  if (!s) return '';
  // strip a pasted player_api.php / get.php tail (with any query string)
  s = s.replace(/\/(player_api|get)\.php(\?.*)?$/i, '');
  // repair scheme: "http:/host", "http:host", "//host" -> "http://host"
  const scheme = s.match(/^(https?):\/*(.*)$/i);
  if (scheme) s = scheme[1].toLowerCase() + '://' + scheme[2];
  else if (s.startsWith('//')) s = 'http:' + s;
  else s = 'http://' + s;
  try {
    const u = new URL(s);
    if (!u.hostname) return '';
    const path = u.pathname.replace(/\/+$/, '');
    return u.protocol + '//' + u.host + path;
  } catch (_) {
    return '';
  }
}
function friendlyNetError(err) {
  const m = String((err && err.message) || err || '');
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(m)) {
    return 'مش لاقي السيرفر — راجع عنوان السيرفر حرف حرف زي ما هو في التلفزيون، واتأكد إن النت شغال.';
  }
  if (/timeout|ETIMEDOUT|ERR_TIMED_OUT/i.test(m)) {
    return 'السيرفر بياخد وقت طويل ومش بيرد — جرّب تاني كمان شوية، واتأكد من النت.';
  }
  if (/ECONNREFUSED|ERR_CONNECTION_REFUSED/i.test(m)) {
    return 'السيرفر رفض الاتصال — راجع العنوان والبورت، أو السيرفر واقع دلوقتي.';
  }
  if (/HTTP (401|403)/.test(m)) {
    return 'السيرفر رفض الدخول — راجع اليوزرنيم والباسورد.';
  }
  if (/bad-url/.test(m)) {
    return 'عنوان السيرفر شكله غلط — اكتبه زي http://example.com:2095';
  }
  return m;
}
async function xtreamLogin(server, user, pass) {
  S.mode = 'xtream'; S.server = cleanServer(server); S.user = user.trim(); S.pass = pass;
  if (!S.server) {
    throw new Error('عنوان السيرفر شكله غلط — اكتبه زي http://example.com:2095');
  }
  let data;
  try {
    data = await fetchJson(api(''));
  } catch (err) {
    throw new Error(friendlyNetError(err));
  }
  const info = data && data.user_info;
  if (!info || String(info.auth) !== '1') {
    throw new Error('السيرفر رفض الدخول — راجع اليوزرنيم والباسورد، أو الاشتراك منتهي.');
  }
  store.set('login', { mode: 'xtream', server: S.server, user: S.user, pass: S.pass });
  if (info.exp_date) store.set('accountExp', Number(info.exp_date) || 0);
  return info;
}
async function m3uLogin(url) {
  S.mode = 'm3u'; S.m3uUrl = url.trim();
  const text = await fetchText(S.m3uUrl);
  parseM3u(text);
  if (!S.items.live.length && !S.items.movies.length && !S.items.series.length) {
    throw new Error('Playlist loaded but no entries were found.');
  }
  store.set('login', { mode: 'm3u', m3uUrl: S.m3uUrl });
}
function parseM3u(text) {
  const lines = text.split(/\r?\n/);
  const cats = { live: new Map(), movies: new Map(), series: new Map() };
  S.items = { live: [], movies: [], series: [] };
  let pending = null;
  for (const line of lines) {
    if (line.startsWith('#EXTINF')) {
      const name = line.slice(line.lastIndexOf(',') + 1).trim();
      const logo = (line.match(/tvg-logo="([^"]*)"/) || [])[1] || '';
      const group = (line.match(/group-title="([^"]*)"/) || [])[1] || 'Other';
      pending = { title: name, poster: logo, group };
    } else if (pending && /^https?:\/\//i.test(line.trim())) {
      const url = line.trim();
      const lower = url.toLowerCase();
      let type = 'live';
      if (/\.(mp4|mkv|avi|mov)(\?|$)/.test(lower) || /\/movie\//.test(lower)) type = 'movies';
      else if (/\/series\//.test(lower)) type = 'series';
      const id = S.items[type].length + 1;
      if (!cats[type].has(pending.group)) cats[type].set(pending.group, pending.group);
      S.items[type].push({
        key: itemKey(type, 'm3u' + id), type, id: 'm3u' + id,
        title: pending.title, poster: pending.poster, catId: pending.group,
        ext: (lower.match(/\.([a-z0-9]+)(\?|$)/) || [])[1] || 'm3u8', url
      });
      pending = null;
    }
  }
  for (const t of ['live', 'movies', 'series']) {
    S.cats[t] = Array.from(cats[t].keys()).map(g => ({ id: g, name: g }));
    S.loaded[t] = true;
  }
}

// ---------- catalog loading (Xtream, lazy per tab) ----------
async function loadTab(type, force) {
  if (S.mode === 'm3u') return;
  if (S.loaded[type] && !force) return;
  const catAction = { live: 'get_live_categories', movies: 'get_vod_categories', series: 'get_series_categories' }[type];
  const listAction = { live: 'get_live_streams', movies: 'get_vod_streams', series: 'get_series' }[type];
  setStatus('Loading ' + type + '…');
  const [cats, list] = await Promise.all([
    fetchJson(api(catAction)).catch(() => []),
    fetchJson(api(listAction))
  ]);
  S.cats[type] = (Array.isArray(cats) ? cats : []).map(c => ({
    id: String(c.category_id), name: c.category_name || ('Category ' + c.category_id)
  }));
  S.items[type] = (Array.isArray(list) ? list : []).map(raw => mapXtreamItem(type, raw));
  S.loaded[type] = true;
  setStatus('');
}
function mapXtreamItem(type, raw) {
  const id = type === 'series' ? raw.series_id : raw.stream_id;
  return {
    key: itemKey(type, id), type, id,
    title: raw.name || 'Untitled',
    poster: window.TunaPosterCore ? TunaPosterCore.pickPoster(raw)
      : (raw.stream_icon || raw.cover || ''),
    catId: String(raw.category_id == null ? '' : raw.category_id),
    rating: raw.rating ? String(raw.rating) : '',
    year: raw.year || (raw.releaseDate ? String(raw.releaseDate).slice(0, 4) : ''),
    ext: raw.container_extension || (type === 'live' ? 'm3u8' : 'mp4'),
    added: Number(raw.added || raw.last_modified || 0) || 0,
    plot: raw.plot || '',
    trailer: raw.youtube_trailer || ''
  };
}
function setStatus(msg) {
  const sk = $('skeleton');
  if (sk) {
    const loading = /loading/i.test(msg || '');
    sk.classList.toggle('hidden', !loading);
    if (loading && !sk.children.length) {
      for (let i = 0; i < 18; i++) {
        const d = document.createElement('div'); d.className = 'skel'; sk.appendChild(d);
      }
    }
  }
  const b = $('statusBar');
  b.textContent = msg || '';
  b.classList.toggle('hidden', !msg);
}

// ---------- overlay menu + floating categories (3.6) ----------
function openMenu() { $('sidebar').classList.add('open'); $('sideScrim').classList.remove('hidden'); }
function closeMenu() { $('sidebar').classList.remove('open'); $('sideScrim').classList.add('hidden'); }
function menuOpen() { return $('sidebar').classList.contains('open'); }
function openCats() {
  if (!['live', 'movies', 'series'].includes(S.tab) || S.query) return;
  $('catPanel').classList.remove('hidden');
}
function closeCats() { $('catPanel').classList.add('hidden'); }
function renderAccountInfo() {
  const el = $('accountInfo');
  if (!el) return;
  if (S.mode === 'xtream' && S.user) {
    const exp = Number(store.get('accountExp', 0)) || 0;
    const expTxt = exp ? new Date(exp * 1000).toLocaleDateString('en-GB') : '';
    el.innerHTML = '<b>' + esc(S.user) + '</b><br>' + esc(S.server.replace(/^https?:\/\//, '')) +
      (expTxt ? '<br>Expires / ينتهي: ' + esc(expTxt) : '');
  } else if (S.mode === 'm3u') {
    el.innerHTML = '<b>M3U playlist</b>';
  } else el.innerHTML = '';
}
document.addEventListener('DOMContentLoaded', () => {});
$('btnMenu').addEventListener('click', () => menuOpen() ? closeMenu() : openMenu());
$('sideScrim').addEventListener('click', closeMenu);
$('edgeHover').addEventListener('mouseenter', openMenu);
$('btnCats').addEventListener('click', () =>
  $('catPanel').classList.contains('hidden') ? openCats() : closeCats());
$('catPanelClose').addEventListener('click', closeCats);

// ---------- rendering ----------

// Poster URLs from the provider are plain http / hotlink-protected /
// messy (spaces, Arabic filenames, relative paths) and fail when loaded
// directly from this file:// page — that left clapper placeholders on
// almost every card. Normalise with poster-core (relative paths resolve
// against the user's own server) and route through the main-process
// image proxy (tunatv-img://), which retries with Referer / other
// scheme under a hard timeout. If the proxy still fails, the <img>
// retries once fresh, then once direct, and only then gives up to the
// clapper fallback (poster genuinely missing at the source).
function normalizedPoster(url) {
  if (!url) return '';
  if (window.TunaPosterCore) return TunaPosterCore.normalizePosterUrl(url, S.server);
  return /^https?:\/\//i.test(url) ? url : '';
}
function posterSrc(url) {
  const u = normalizedPoster(url);
  if (!u) return '';
  if (/^data:image\//i.test(u)) return u;
  return 'tunatv-img://img/?u=' + encodeURIComponent(u);
}
function posterImgHtml(url) {
  const u = normalizedPoster(url);
  if (!u) return '';
  return '<img loading="lazy" decoding="async" referrerpolicy="no-referrer" alt=""' +
    ' data-poster="' + esc(u) + '" data-stage="0" src="' +
    esc(/^data:image\//i.test(u) ? u : 'tunatv-img://img/?u=' + encodeURIComponent(u)) + '">';
}
// One delegated handler for every poster <img> (cards, What's new, detail).
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!img || img.tagName !== 'IMG' || !img.dataset || !img.dataset.poster) return;
  const u = img.dataset.poster;
  const stage = Number(img.dataset.stage || 0);
  if (stage === 0) {
    img.dataset.stage = '1';
    setTimeout(() => {
      if (img.isConnected) {
        img.src = 'tunatv-img://img/?fresh=1&u=' + encodeURIComponent(u);
      }
    }, 1200);
  } else if (stage === 1) {
    img.dataset.stage = '2';
    img.src = u; // last resort: direct (webSecurity is off for streams)
  } else {
    img.dataset.stage = '3';
    if (img.id === 'detailPoster') img.style.visibility = 'hidden';
    else img.remove(); // clapper fallback underneath shows through
  }
}, true);
document.addEventListener('load', (e) => {
  const img = e.target;
  if (img && img.tagName === 'IMG' && img.dataset && img.dataset.poster) {
    img.classList.add('posterLoaded');
    if (img.id === 'detailPoster') img.style.visibility = '';
  }
}, true);
function setDetailPoster(url) {
  const img = $('detailPoster');
  const u = normalizedPoster(url);
  img.dataset.poster = u;
  img.dataset.stage = '0';
  img.style.visibility = u ? '' : 'hidden';
  img.src = u ? posterSrc(u) : '';
}
function posterHtml(item) {
  const chip = item.type === 'live' ? '<span class="chip live">LIVE</span>'
    : item.type === 'series' ? '<span class="chip">SERIES</span>'
    : '<span class="chip">MOVIE</span>';
  const pos = S.positions[item.key];
  const bar = pos && pos.dur > 0 && pos.pos > 30 && pos.pos < pos.dur * 0.95
    ? '<div class="progressTrack"><div class="progressFill" style="width:' +
      Math.min(100, Math.round(pos.pos / pos.dur * 100)) + '%"></div></div>' : '';
  const img = posterImgHtml(item.poster);
  return '<div class="posterWrap"><div class="posterFallback">' +
    (item.type === 'live' ? '📺' : item.type === 'series' ? '🍿' : '🎬') + '</div>' +
    img + chip + '<span class="quickPlay">▶</span></div>' +
    '<div class="cardTitle" dir="auto">' + esc(item.title) + '</div>' +
    '<div class="cardMeta">' + esc([item.year, item.rating ? '★ ' + item.rating : ''].filter(Boolean).join(' · ')) + '</div>' + bar;
}
function cardEl(item) {
  const b = document.createElement('button');
  b.className = 'card';
  b.innerHTML = posterHtml(item);
  b.title = item.title;
  b.addEventListener('click', () => { if (!item._cwKey) openItem(item); });
  b.addEventListener('mouseenter', () => { setBackdrop(item.poster); schedulePreview(item, b); });
  b.addEventListener('mouseleave', () => cancelPreview(item));
  b.addEventListener('focus', () => schedulePreview(item, b));
  b.addEventListener('blur', () => cancelPreview(item));
  return b;
}
let backdropTimer = null;
function setBackdrop(url) {
  if (!url) return;
  clearTimeout(backdropTimer);
  backdropTimer = setTimeout(() => {
    $('backdrop').style.backgroundImage = 'url("' + posterSrc(url).replace(/"/g, '%22') + '")';
  }, 250);
}
function renderCategories() {
  const list = $('catList');
  list.innerHTML = '';
  const hasCats = ['live', 'movies', 'series'].includes(S.tab) && !S.query;
  $('btnCats').classList.toggle('hidden', !hasCats);
  if (!hasCats) { closeCats(); return; }
  $('catPanelTitle').textContent =
    { live: '📺 Live TV categories', movies: '🎬 Movie categories', series: '🍿 Series categories' }[S.tab];
  const all = document.createElement('button');
  all.className = 'catItem' + (S.category === 'all' ? ' active' : '');
  all.textContent = 'All';
  all.addEventListener('click', () => { S.category = 'all'; renderCategories(); renderGrid(); closeCats(); });
  list.appendChild(all);
  for (const c of S.cats[S.tab]) {
    const b = document.createElement('button');
    b.className = 'catItem' + (S.category === c.id ? ' active' : '');
    b.textContent = c.name; b.title = c.name;
    b.addEventListener('click', () => { S.category = c.id; renderCategories(); renderGrid(); closeCats(); });
    list.appendChild(b);
  }
}
function currentList() {
  if (S.query) {
    const q = norm(S.query);
    const words = q.split(' ').filter(Boolean);
    // 3.9.10: normalized titles cached on the item — re-normalizing
    // the whole catalog on every keystroke was the search stall.
    const pool = [].concat(S.items.live, S.items.movies, S.items.series);
    const out = [];
    for (const it of pool) {
      if (it._norm === undefined) it._norm = norm(it.title);
      if (words.every(w => it._norm.includes(w))) {
        out.push(it);
        if (out.length >= 600) break;
      }
    }
    return out;
  }
  if (S.tab === 'favorites') {
    return S.favorites.map(f => ({
      key: f.key, type: f.type, id: f.id, title: f.title,
      poster: f.poster, ext: f.ext, url: f.url, catId: ''
    }));
  }
  const items = S.items[S.tab] || [];
  return S.category === 'all' ? items : items.filter(it => it.catId === S.category);
}
function renderGrid() {
  stopPreview();
  $('streamWrap').classList.add('hidden');
  $('radioWrap').classList.add('hidden');
  $('podcastWrap').classList.add('hidden');
  $('twitchWrap').classList.add('hidden');
  $('youtubeWrap').classList.add('hidden');
  $('homeRows').classList.add('hidden');
  $('gridWrap').classList.remove('hidden');
  S.gridList = currentList();
  S.gridShown = 0;
  $('grid').innerHTML = '';
  $('gridTitle').textContent = S.query ? 'Results for “' + S.query + '” (' + S.gridList.length + ')'
    : S.tab === 'favorites' ? '⭐ My List'
    : { live: '📺 Live TV', movies: '🎬 Movies', series: '🍿 Series' }[S.tab] +
      ' (' + S.gridList.length + ')';
  $('emptyState').classList.toggle('hidden', S.gridList.length > 0);
  if (!S.gridList.length) $('emptyText').textContent = S.query ? 'No matches. Try another name.' : 'Nothing here yet.';
  appendGridPage();
}
function appendGridPage() {
  const grid = $('grid');
  const end = Math.min(S.gridShown + PAGE, S.gridList.length);
  const frag = document.createDocumentFragment();
  for (let i = S.gridShown; i < end; i++) frag.appendChild(cardEl(S.gridList[i]));
  grid.appendChild(frag);
  S.gridShown = end;
  $('btnMore').classList.toggle('hidden', S.gridShown >= S.gridList.length);
}
function renderHome() {
  $('streamWrap').classList.add('hidden');
  $('radioWrap').classList.add('hidden');
  $('podcastWrap').classList.add('hidden');
  $('twitchWrap').classList.add('hidden');
  $('youtubeWrap').classList.add('hidden');
  $('gridWrap').classList.add('hidden');
  $('emptyState').classList.add('hidden');
  const wrap = $('homeRows');
  wrap.classList.remove('hidden');
  wrap.innerHTML = '';

  const cwEntries = Object.entries(S.positions)
    .filter(([, p]) => p.item && p.pos > 30 && (!p.dur || p.pos < p.dur * 0.95)) // mpv saves pos without dur; never hide those
    .sort((a, b) => b[1].ts - a[1].ts).slice(0, 20);
  if (cwEntries.length) {
    const h = document.createElement('h2');
    h.className = 'rowTitle'; h.textContent = '▶ Continue Watching / كمّل مشاهدة';
    const row = document.createElement('div'); row.className = 'rowScroll';
    cwEntries.forEach(([key, p]) => {
      const it = Object.assign({}, p.item, { _cwKey: key, _epLabel: p.epLabel || '' });
      const card = cardEl(it);
      if (p.epLabel) {
        const m = card.querySelector('.cardMeta');
        if (m) m.textContent = p.epLabel + ' · ' + Math.round(p.pos / p.dur * 100) + '%';
      }
      const rm = document.createElement('button');
      rm.className = 'cwRemove'; rm.textContent = '✕'; rm.title = 'Remove / شيل';
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        delete S.positions[key]; store.set('positions', S.positions); renderHome();
      });
      card.querySelector('.posterWrap').appendChild(rm);
      card.addEventListener('click', () => resumeItem(it), true);
      row.appendChild(card);
    });
    wrap.appendChild(h); wrap.appendChild(wrapRow(row));
  }
  const heroItem = S.items.movies.find(m => m.poster) || S.items.series.find(m => m.poster);
  if (heroItem) {
    const hero = document.createElement('div');
    hero.className = 'hero';
    hero.innerHTML = '<div class="heroBg"></div><div class="heroShade"></div>' +
      '<div class="heroBody"><div class="heroKicker">FEATURED</div>' +
      '<div class="heroTitle" dir="auto"></div><div class="heroMeta"></div>' +
      '<div class="heroBtns"><button class="primaryBtn heroPlay">▶ Play</button>' +
      '<button class="ghostBtn heroInfo">More info</button></div></div>';
    hero.querySelector('.heroBg').style.backgroundImage =
      'url("' + posterSrc(heroItem.poster).replace(/"/g, '%22') + '")';
    hero.querySelector('.heroTitle').textContent = heroItem.title;
    hero.querySelector('.heroMeta').textContent =
      [heroItem.year, heroItem.rating ? '★ ' + heroItem.rating : '',
       heroItem.type === 'series' ? 'Series' : 'Movie'].filter(Boolean).join('  ·  ');
    hero.querySelector('.heroPlay').addEventListener('click', () => {
      if (heroItem.type === 'movies') play({ item: heroItem, live: false, episodes: null,
        epIndex: -1, title: heroItem.title, url: itemUrl(heroItem) });
      else openDetail(heroItem);
    });
    hero.querySelector('.heroInfo').addEventListener('click', () => openDetail(heroItem));
    wrap.appendChild(hero);
  }
  addRow(wrap, '📺 Recent Channels / آخر قنوات', S.recentLive.slice(0, 20));
  addRow(wrap, '⭐ My List', S.favorites.slice(0, 20).map(f => ({
    key: f.key, type: f.type, id: f.id, title: f.title, poster: f.poster, ext: f.ext, url: f.url, catId: ''
  })));
  addRow(wrap, '🎬 Movies', S.items.movies.slice(0, 20));
  addRow(wrap, '🍿 Series', S.items.series.slice(0, 20));
  addRow(wrap, '📺 Live TV', S.items.live.slice(0, 20));
  if (!wrap.children.length) {
    $('emptyState').classList.remove('hidden');
    $('emptyText').textContent = 'Loading your catalog…';
  }
  const first = S.items.movies[0] || S.items.series[0];
  if (first) setBackdrop(first.poster);
}

// ---------- content rows: elegant arrows, wheel, drag (3.8) ----------
// The native horizontal scrollbar (white classic bar with arrow buttons)
// is hidden in CSS; rows scroll via overlay glass arrows that never
// shift the content, shift/trackpad wheel, and pointer drag.
function wrapRow(row) {
  const wrap = document.createElement('div');
  wrap.className = 'rowWrap';
  const prev = document.createElement('button');
  prev.className = 'rowArrow rowArrowPrev';
  prev.type = 'button';
  prev.setAttribute('aria-label', 'Scroll left / شمال');
  prev.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const next = document.createElement('button');
  next.className = 'rowArrow rowArrowNext';
  next.type = 'button';
  next.setAttribute('aria-label', 'Scroll right / يمين');
  next.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const update = () => {
    const max = row.scrollWidth - row.clientWidth;
    prev.classList.toggle('rowArrowOff', max <= 4 || row.scrollLeft <= 4);
    next.classList.toggle('rowArrowOff', max <= 4 || row.scrollLeft >= max - 4);
  };
  const page = (dir) => row.scrollBy({
    left: dir * Math.max(320, Math.round(row.clientWidth * 0.82)),
    behavior: 'smooth'
  });
  prev.addEventListener('click', () => page(-1));
  next.addEventListener('click', () => page(1));
  row.addEventListener('scroll', update, { passive: true });
  // Mouse wheel: trackpad horizontal + shift+wheel scroll the row;
  // plain vertical wheel keeps scrolling the page.
  row.addEventListener('wheel', (e) => {
    const dx = e.deltaX || (e.shiftKey ? e.deltaY : 0);
    if (!dx) return;
    const max = row.scrollWidth - row.clientWidth;
    if (max <= 0) return;
    const target = Math.max(0, Math.min(max, row.scrollLeft + dx));
    if (target === row.scrollLeft) return; // at an end: let the page have it
    e.preventDefault();
    row.scrollLeft = target;
  }, { passive: false });
  // Drag to scroll; a real drag suppresses the card click that follows.
  let drag = null;
  row.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    drag = { x: e.clientX, left: row.scrollLeft, moved: false, id: e.pointerId };
  });
  row.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) > 6) {
      drag.moved = true;
      row.classList.add('rowDragging');
      try { row.setPointerCapture(e.pointerId); } catch (_) {}
    }
    if (drag.moved) row.scrollLeft = drag.left - dx;
  });
  const endDrag = (e) => {
    if (!drag || (e && e.pointerId !== undefined && e.pointerId !== drag.id)) return;
    const moved = drag.moved;
    drag = null;
    row.classList.remove('rowDragging');
    if (moved) {
      const suppress = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
      row.addEventListener('click', suppress, { capture: true, once: true });
      setTimeout(() => row.removeEventListener('click', suppress, { capture: true }), 350);
    }
  };
  row.addEventListener('pointerup', endDrag);
  row.addEventListener('pointercancel', endDrag);
  wrap.appendChild(row);
  wrap.appendChild(prev);
  wrap.appendChild(next);
  requestAnimationFrame(update);
  setTimeout(update, 350);
  return wrap;
}

function addRow(wrap, title, items) {
  if (!items.length) return;
  const h = document.createElement('h2');
  h.className = 'rowTitle'; h.textContent = title;
  const row = document.createElement('div');
  row.className = 'rowScroll';
  items.forEach(it => row.appendChild(cardEl(it)));
  wrap.appendChild(h); wrap.appendChild(wrapRow(row));
}
async function switchTab(tab) {
  closeMenu();
  S.tab = tab; S.category = 'all';
  document.querySelectorAll('.mainTab').forEach(b =>
    b.classList.toggle('active', b.dataset.tab === tab));
  renderCategories();
  try {
    if (tab === 'stream') {
      stopPreview();
      $('homeRows').classList.add('hidden');
      $('gridWrap').classList.add('hidden');
      $('radioWrap').classList.add('hidden');
      $('podcastWrap').classList.add('hidden');
      $('twitchWrap').classList.add('hidden');
      $('youtubeWrap').classList.add('hidden');
      stopEmbeds();
      $('emptyState').classList.add('hidden');
      $('streamWrap').classList.remove('hidden');
      setTimeout(() => $('streamInput').focus(), 60);
    } else if (tab === 'radio') {
      // Lazy: the station directory is fetched only when Radio is first
      // opened (then cached in memory); opening the app never pays for it.
      stopPreview();
      $('homeRows').classList.add('hidden');
      $('gridWrap').classList.add('hidden');
      $('streamWrap').classList.add('hidden');
      $('podcastWrap').classList.add('hidden');
      $('twitchWrap').classList.add('hidden');
      $('youtubeWrap').classList.add('hidden');
      stopEmbeds();
      $('emptyState').classList.add('hidden');
      $('radioWrap').classList.remove('hidden');
      R.query = '';
      renderRadioCats();
      await loadRadio(false);
    } else if (tab === 'podcasts') {
      // Lazy like Radio: iTunes/RSS load only when the tab first opens.
      stopPreview();
      $('homeRows').classList.add('hidden');
      $('gridWrap').classList.add('hidden');
      $('streamWrap').classList.add('hidden');
      $('radioWrap').classList.add('hidden');
      $('twitchWrap').classList.add('hidden');
      $('youtubeWrap').classList.add('hidden');
      stopEmbeds();
      $('emptyState').classList.add('hidden');
      $('podcastWrap').classList.remove('hidden');
      P.query = '';
      renderPodcastCats();
      await loadPodcasts(false);
    } else if (tab === 'twitch') {
      // Lazy: local cards only; no iframe/server/network until a card
      // is pressed (preview images load lazily inside this tab only).
      stopPreview();
      $('homeRows').classList.add('hidden');
      $('gridWrap').classList.add('hidden');
      $('streamWrap').classList.add('hidden');
      $('radioWrap').classList.add('hidden');
      $('podcastWrap').classList.add('hidden');
      $('youtubeWrap').classList.add('hidden');
      stopEmbed('youtube');
      $('emptyState').classList.add('hidden');
      $('twitchWrap').classList.remove('hidden');
      TW.query = '';
      renderTwitchCats();
      renderTwitch();
    } else if (tab === 'youtube') {
      stopPreview();
      $('homeRows').classList.add('hidden');
      $('gridWrap').classList.add('hidden');
      $('streamWrap').classList.add('hidden');
      $('radioWrap').classList.add('hidden');
      $('podcastWrap').classList.add('hidden');
      $('twitchWrap').classList.add('hidden');
      stopEmbed('twitch');
      $('emptyState').classList.add('hidden');
      $('youtubeWrap').classList.remove('hidden');
      renderYoutubeCats();
      renderYoutube();
    } else if (tab === 'home') {
      stopEmbeds();
      renderHome();
      // warm movies+series in background, then refresh rows once
      Promise.all([loadTab('movies'), loadTab('series'), loadTab('live')])
        .then(() => { updateWhatsNewBadge(); if (S.tab === 'home' && !S.query) renderHome(); })
        .catch(err => setStatus('Could not load catalog: ' + err.message));
    } else if (tab === 'favorites') {
      stopEmbeds();
      renderGrid();
    } else {
      stopEmbeds();
      setStatus('Loading…');
      await loadTab(tab);
      setStatus('');
      renderCategories();
      renderGrid();
      openCats();
    }
  } catch (err) {
    setStatus('Could not load: ' + err.message + ' — check your connection/server and press ↻.');
  }
  $('content').scrollTop = 0;
}

// ---------- detail ----------
function openItem(item) {
  if (item.type === 'live') {
    play({ item, live: true, episodes: null, epIndex: -1, title: item.title, url: itemUrl(item) });
    return;
  }
  openDetail(item);
}
function itemUrl(item) {
  if (item.url) return item.url;
  return streamUrl(item.type, item.id, item.ext || (item.type === 'live' ? 'm3u8' : 'mp4'));
}
async function openDetail(item) {
  S.detail = item;
  show('detailView');
  setBackdrop(item.poster);
  document.querySelector('.detailCard').style.setProperty('--detail-bg',
    item.poster ? 'url("' + posterSrc(item.poster).replace(/"/g, '%22') + '")' : 'none');
  setDetailPoster(item.poster);
  $('detailTitle').textContent = item.title;
  $('detailTitle').setAttribute('dir', 'auto');
  $('detailMeta').textContent = [item.year, item.rating ? '★ ' + item.rating : '',
    item.type === 'series' ? 'Series' : 'Movie'].filter(Boolean).join(' · ');
  $('detailPlot').textContent = item.plot || 'Loading description…';
  $('detailCredits').textContent = '';
  
  updateFavBtn();
  $('episodesWrap').classList.add('hidden');
  $('detailPlay').onclick = () => {
    if (item.type === 'series' && item._episodes && item._episodes.length) {
      playEpisode(item, resumeEpisodeIndex(item));
    } else if (item.type === 'series') {
      toast('Loading episodes…');
    } else {
      play({ item, live: false, episodes: null, epIndex: -1, title: item.title, url: itemUrl(item) });
    }
  };
  $('detailTrailer').onclick = () => openTrailer(item.trailer);
  $('detailFav').onclick = () => { toggleFav(item); updateFavBtn(); };
  $('detailBack').focus();

  if (S.mode !== 'xtream') {
    if (!item.plot) $('detailPlot').textContent = 'No description available for this title.';
    return;
  }
  try {
    if (item.type === 'movies') {
      const info = await fetchJson(api('get_vod_info', '&vod_id=' + item.id));
      const d = (info && info.info) || {};
      applyDetailInfo(item, d);
      if (info && info.movie_data && info.movie_data.container_extension) {
        item.ext = info.movie_data.container_extension;
      }
    } else if (item.type === 'series') {
      const info = await fetchJson(api('get_series_info', '&series_id=' + item.id));
      const d = (info && info.info) || {};
      applyDetailInfo(item, d);
      item._seasons = groupEpisodes(info && info.episodes);
      item._episodes = flattenEpisodes(item._seasons);
      renderSeasons(item);
    }
  } catch (err) {
    if (!item.plot) $('detailPlot').textContent = 'No description available for this title.';
  }
}
function applyDetailInfo(item, d) {
  const plot = d.plot || d.description || item.plot || '';
  item.plot = plot;
  $('detailPlot').textContent = plot || 'No description available for this title.';
  const credits = [];
  if (d.genre) credits.push(d.genre);
  if (d.releaseDate || d.releasedate) credits.push(String(d.releaseDate || d.releasedate).slice(0, 4));
  if (d.duration) credits.push(d.duration);
  if (d.cast) credits.push('Cast: ' + d.cast);
  if (d.director) credits.push('Director: ' + d.director);
  $('detailCredits').textContent = credits.join(' · ');
  const trailer = d.youtube_trailer || item.trailer || '';
  item.trailer = trailer;
  
  const infoPoster = window.TunaPosterCore ? TunaPosterCore.pickPoster(d)
    : (d.cover_big || d.movie_image || '');
  const detailImg = $('detailPoster');
  if (infoPoster && (!item.poster || detailImg.dataset.stage === '3')) {
    item.poster = infoPoster;
    setDetailPoster(item.poster);
  }
}
function updateFavBtn() {
  $('detailFav').textContent = S.detail && isFav(S.detail) ? '★ In My List' : '☆ My List';
}
function openTrailer(trailer) {
  if (!trailer) { toast('No trailer available / مفيش تريلر متاح'); return; }
  const url = /^https?:\/\//i.test(trailer)
    ? trailer : 'https://www.youtube.com/watch?v=' + encodeURIComponent(trailer);
  if (window.tunaBridge) window.tunaBridge.openExternal(url);
  else window.open(url, '_blank');
}
function groupEpisodes(episodesObj) {
  const seasons = [];
  if (!episodesObj || typeof episodesObj !== 'object') return seasons;
  const keys = Object.keys(episodesObj).sort((a, b) => Number(a) - Number(b));
  for (const k of keys) {
    const eps = (episodesObj[k] || []).slice()
      .sort((a, b) => (a.episode_num || 0) - (b.episode_num || 0));
    if (eps.length) seasons.push({ season: k, episodes: eps });
  }
  return seasons;
}
function flattenEpisodes(seasons) {
  const flat = [];
  for (const s of seasons || []) {
    for (const ep of s.episodes) flat.push({ season: s.season, ep });
  }
  return flat;
}
function epKey(item, ep) { return item.key + ':ep:' + ep.id; }
function resumeEpisodeIndex(item) {
  // furthest episode with a saved position, else first episode
  let best = 0, bestTs = 0;
  (item._episodes || []).forEach((entry, i) => {
    const p = S.positions[epKey(item, entry.ep)];
    if (p && p.ts > bestTs) { bestTs = p.ts; best = i; }
  });
  return best;
}
function renderSeasons(item) {
  const wrap = $('episodesWrap');
  if (!item._seasons || !item._seasons.length) { wrap.classList.add('hidden'); return; }
  wrap.classList.remove('hidden');
  const tabs = $('seasonTabs');
  tabs.innerHTML = '';
  item._seasons.forEach((s, idx) => {
    const b = document.createElement('button');
    b.className = 'seasonTab' + (idx === 0 ? ' active' : '');
    b.textContent = 'Season ' + s.season + ' (' + s.episodes.length + ')';
    b.addEventListener('click', () => {
      tabs.querySelectorAll('.seasonTab').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      renderEpisodes(item, s);
    });
    tabs.appendChild(b);
  });
  renderEpisodes(item, item._seasons[0]);
}
function renderEpisodes(item, season) {
  const list = $('episodeList');
  list.innerHTML = '';
  for (const ep of season.episodes) {
    const flatIdx = item._episodes.findIndex(e => e.ep.id === ep.id);
    const pos = S.positions[epKey(item, ep)];
    const b = document.createElement('button');
    b.className = 'episodeRow';
    b.innerHTML = '<span class="epNum">E' + esc(ep.episode_num || '?') + '</span>' +
      '<span class="epTitle" dir="auto">' + esc(ep.title || ('Episode ' + (ep.episode_num || ''))) + '</span>' +
      '<span class="epMeta">' + (pos && pos.dur ? Math.round(pos.pos / pos.dur * 100) + '% watched' : '▶') + '</span>';
    b.addEventListener('click', () => playEpisode(item, flatIdx));
    list.appendChild(b);
  }
}
function playEpisode(item, flatIdx) {
  const entry = (item._episodes || [])[flatIdx];
  if (!entry) { toast('No episodes available.'); return; }
  const ep = entry.ep;
  const ext = ep.container_extension || 'mp4';
  play({
    item, live: false, episodes: item._episodes, epIndex: flatIdx,
    title: item.title + ' — S' + entry.season + 'E' + (ep.episode_num || '?') +
           (ep.title ? ' · ' + ep.title : ''),
    url: S.mode === 'xtream' ? streamUrl('series', ep.id, ext) : (ep.url || ''),
    posKey: epKey(item, ep)
  });
}

async function resumeItem(item) {
  if (item.type === 'movies') {
    play({ item, live: false, episodes: null, epIndex: -1, title: item.title, url: itemUrl(item) });
  } else if (item.type === 'series') {
    await openDetail(item);
    if (item._episodes && item._episodes.length) playEpisode(item, resumeEpisodeIndex(item));
  } else openItem(item);
}

// ---------- player ----------
// 3.8: every playback either shows a picture or a clear bilingual reason.
// Loading overlay + watchdog + capped HLS retries + one fallback route
// (mpv <-> internal/HLS) replace the old silent black screen.
const video = $('video');
let hls = null;
let controlsTimer = null;
let lastSave = 0;
let watchdogTimer = null;
const PC = window.TunaPlayerCore || {
  routeFor: (url, o) => (/\.(mkv|avi|wmv|flv|ts|m2ts|mpd)(\?|$)/i.test(url) && (!o || o.mpvPref !== 'internal'))
    ? 'mpv' : ((/\.m3u8(\?|$)/i.test(url) || (o && o.live)) ? 'hls' : 'internal'),
  fallbackPlan: () => null,
  errorText: () => 'مقدرناش نشغّل الستريم ده — ارجع وجرّب عنوان تاني. / Could not play this stream — press Back and try another title.'
};
function showPlayerLoading(text) {
  const el = $('playerLoading');
  if (!el) return;
  $('playerLoadingText').textContent = text || 'بيفتح… / Loading…';
  el.classList.remove('hidden');
}
function hidePlayerLoading() {
  const el = $('playerLoading');
  if (el) el.classList.add('hidden');
}
function clearWatchdog() { clearTimeout(watchdogTimer); watchdogTimer = null; }
function armWatchdog(ctx, route) {
  clearWatchdog();
  watchdogTimer = setTimeout(() => {
    if (S.playCtx !== ctx || ctx._started) return;
    failPlayback(ctx, route, 'timeout');
  }, 20000);
}
function markStarted(ctx) {
  if (!ctx || ctx._started) return;
  ctx._started = true;
  clearWatchdog();
  hidePlayerLoading();
  $('playerError').classList.add('hidden');
}
// One fallback attempt, then a clear final message. Never silent.
function failPlayback(ctx, route, reason, detail) {
  if (S.playCtx !== ctx) return;
  clearWatchdog();
  const plan = PC.fallbackPlan(ctx.url || '', {
    live: ctx.live, failedRoute: route, tried: ctx._tried || {}
  });
  if (plan) {
    ctx.url = plan.url;
    ctx._started = false;
    toast('بنحاول بطريقة تانية… / Trying another way…');
    if (plan.route === 'mpv') playInMpv(ctx, plan.url);
    else startInternal(ctx, plan.url, plan.route);
    return;
  }
  stopHls();
  hidePlayerLoading();
  show('playerView');
  playerError(PC.errorText(reason || 'stream-error', detail || ''));
}

function play(ctx) {
  try {
    stopPreview();
    pauseRadioForVideo();
    ctx._tried = {};
    ctx._started = false;
    S.playCtx = ctx;
    if (ctx.live && ctx.item && !ctx.noSave) {
      S.recentLive = [{ key: ctx.item.key, type: 'live', id: ctx.item.id, title: ctx.item.title,
        poster: ctx.item.poster, ext: ctx.item.ext, url: ctx.item.url || '', catId: '' },
        ...S.recentLive.filter(r => r.key !== ctx.item.key)].slice(0, 20);
      store.set('recentLive', S.recentLive);
    }
    show('playerView');
    $('playerTitle').textContent = ctx.title || '';
    $('playerError').classList.add('hidden');
    $('btnPrevEp').style.display = ctx.episodes ? '' : 'none';
    $('btnNextEp').style.display = ctx.episodes ? '' : 'none';
    $('btnEpisodes').style.display = ''; // always reachable; panel explains when not a series
    $('trackPanel').classList.add('hidden');
    paintRange($('volumeBar')); paintRange($('seekBar'));
    $('seekBar').style.display = ctx.live ? 'none' : '';
    $('skipIntro').classList.add('hidden');
    showPlayerLoading('بيفتح… / Loading…');
    pokeControls(true);
    const route = PC.routeFor(ctx.url || '', { live: ctx.live, mpvPref: SETTINGS.mpvPref });
    if (route === 'mpv') playInMpv(ctx, ctx.url || '');
    else startInternal(ctx, ctx.url || '', route);
  } catch (e) {
    show('playerView');
    hidePlayerLoading();
    playerError(PC.errorText('stream-error', ''));
  }
}

function startInternal(ctx, url, route) {
  ctx._tried[route] = true;
  ctx._route = route;
  show('playerView');
  showPlayerLoading('بيفتح… / Loading…');
  stopHls();
  video.removeAttribute('src');
  video.load();
  if (route === 'hls' && window.Hls && Hls.isSupported()) {
    let netRetries = 0, mediaRetries = 0;
    hls = new Hls({ enableWorker: true, lowLatencyMode: false, maxBufferLength: 30 });
    hls.loadSource(url);
    hls.attachMedia(video);
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (!data || !data.fatal || S.playCtx !== ctx) return;
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRetries < 3) {
        netRetries++;
        setTimeout(() => { try { if (hls) hls.startLoad(); } catch (_) {} }, 800 * netRetries);
      } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
        mediaRetries++;
        try { hls.recoverMediaError(); } catch (_) { failPlayback(ctx, 'hls', 'stream-error'); }
      } else {
        failPlayback(ctx, 'hls', 'stream-error');
      }
    });
  } else {
    video.src = url;
  }
  // resume
  const key = ctx.posKey || (ctx.item && ctx.item.key);
  const saved = key ? S.positions[key] : null;
  const startAt = (!ctx.live && !ctx.noSave && saved && saved.pos > 30 && saved.dur && saved.pos < saved.dur * 0.95)
    ? saved.pos : 0;
  const onMeta = () => {
    video.removeEventListener('loadedmetadata', onMeta);
    if (startAt) { try { video.currentTime = startAt; toast('Resumed at ' + fmtTime(startAt)); } catch (_) {} }
  };
  video.addEventListener('loadedmetadata', onMeta);
  const p = video.play();
  if (p && p.catch) p.catch((err) => {
    if (err && err.name === 'NotAllowedError') {
      showPlayerLoading('اضغط ▶ للتشغيل / Press play');
      pokeControls(true);
    }
    // Other rejections surface via the error event / watchdog.
  });
  armWatchdog(ctx, route);
  pokeControls();
}

// MKV/AVI and friends play in the bundled mpv player (fullscreen, own
// controls; Q quits). The app window stays visible until the main process
// confirms mpv is alive; any failure returns here with mpv's real reason
// and one fallback attempt instead of a silent blank.
async function playInMpv(ctx, url) {
  exitPip(); // mpv has its own pop-up (P key); the video element stops here
  ctx._tried.mpv = true;
  ctx._route = 'mpv';
  const key = ctx.posKey || (ctx.item && ctx.item.key);
  const saved = key ? S.positions[key] : null;
  const startAt = (!ctx.live && saved && saved.pos > 30) ? saved.pos : 0;
  // 3.9.2 ONE player: mpv fills the screen with its single A glass bar;
  // the app stays in the background on its normal view — never the app
  // playerView with a second bar/time behind the mpv window.
  stopHls();
  video.pause();
  video.removeAttribute('src');
  video.load();
  hidePlayerLoading();
  show('appView');
  toast('▶ بيفتح المشغل… / Opening the player…');
  if (!window.tunaBridge || !window.tunaBridge.playExternal) {
    failPlayback(ctx, 'mpv', 'mpv-missing');
    return;
  }
  let r;
  try {
    r = await window.tunaBridge.playExternal({ url, title: ctx.title, startAt: ctx.noSave ? 0 : startAt });
  } catch (e) {
    failPlayback(ctx, 'mpv', 'mpv-spawn-failed');
    return;
  }
  if (S.playCtx !== ctx) return; // user already backed out
  if (r && r.ok) {
    hidePlayerLoading();
    if (r.pos > 20 && !ctx.noSave && key) {
      S.positions[key] = {
        pos: r.pos, dur: (saved && saved.dur) || 0, ts: Date.now(),
        epLabel: ctx.episodes ? ctx.title.split('—')[1]?.trim().split('·')[0].trim() : '',
        item: { key: ctx.item.key, type: ctx.item.type, id: ctx.item.id,
                title: ctx.item.title, poster: ctx.item.poster, ext: ctx.item.ext, url: ctx.item.url || '' }
      };
      store.set('positions', S.positions);
    }
    exitPlayer();
  } else {
    failPlayback(ctx, 'mpv', (r && r.error) || 'mpv-exited-early', (r && r.detail) || '');
  }
}
function stopHls() {
  if (hls) { try { hls.destroy(); } catch (_) {} hls = null; }
}
function playerError(msg) {
  clearWatchdog();
  hidePlayerLoading();
  const e = $('playerError');
  e.textContent = msg;
  e.classList.remove('hidden');
  pokeControls(true);
}
function savePosition() {
  const ctx = S.playCtx;
  if (!ctx || ctx.live || ctx.noSave || !isFinite(video.duration) || video.duration <= 0) return;
  const key = ctx.posKey || ctx.item.key;
  if (video.currentTime > 20) {
    S.positions[key] = {
      pos: video.currentTime, dur: video.duration, ts: Date.now(),
      epLabel: ctx.episodes ? ctx.title.split('—')[1]?.trim().split('·')[0].trim() : '',
      item: { key: ctx.item.key, type: ctx.item.type, id: ctx.item.id,
              title: ctx.item.title, poster: ctx.item.poster, ext: ctx.item.ext, url: ctx.item.url || '' }
    };
    store.set('positions', S.positions);
  }
}
function exitPlayer() {
  exitPip();
  clearWatchdog();
  hidePlayerLoading();
  $('trackPanel').classList.add('hidden');
  savePosition();
  stopHls();
  video.pause();
  video.removeAttribute('src');
  video.load();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  const item = S.playCtx && S.playCtx.item;
  S.playCtx = null;
  if (item && item.type === 'stream') { show('appView'); switchTab('stream'); }
  else if (item && item.type !== 'live') openDetail(item);
  else { show('appView'); if (S.tab === 'home' && !S.query) renderHome(); }
}
function stepEpisode(delta) {
  const ctx = S.playCtx;
  if (!ctx || !ctx.episodes) return;
  const next = ctx.epIndex + delta;
  if (next < 0) { toast('First episode'); return; }
  if (next >= ctx.episodes.length) { toast('Last episode 🎉'); return; }
  savePosition();
  playEpisode(ctx.item, next);
}
function pokeControls(sticky) {
  $('playerView').classList.remove('controlsHidden');
  clearTimeout(controlsTimer);
  if (!sticky) {
    controlsTimer = setTimeout(() => {
      if (!video.paused) { $('playerView').classList.add('controlsHidden'); $('trackPanel').classList.add('hidden'); }
    }, 3200);
  }
}
function paintRange(el) {
  const pct = el.max > el.min ? (el.value - el.min) / (el.max - el.min) * 100 : 0;
  el.style.setProperty('--fill', pct + '%');
}
video.addEventListener('timeupdate', () => {
  const d = video.duration, t = video.currentTime;
  const live = S.playCtx && S.playCtx.live;
  $('timeLabel').textContent = live ? '🔴 LIVE' : fmtTime(t);
  $('remainLabel').textContent = (!live && isFinite(d) && d > 0) ? '/ ' + fmtTime(d) : '';
  if (t > 0 && S.playCtx) markStarted(S.playCtx);
  if (isFinite(d) && d > 0 && document.activeElement !== $('seekBar')) {
    $('seekBar').value = Math.round(t / d * 1000);
  }
  paintRange($('seekBar'));
  // Skip Intro: visible early in non-live playback (first 3 minutes)
  const ctx = S.playCtx;
  $('skipIntro').textContent = 'Skip Intro ⏭ +' + (SETTINGS.skipSecs || 85) + 's';
  $('skipIntro').classList.toggle('hidden', !(ctx && !ctx.live && !ctx.noSave && t > 2 && t < 180));
  if (Date.now() - lastSave > 5000) { lastSave = Date.now(); savePosition(); }
});
video.addEventListener('play', () => { $('btnPlayPause').textContent = '⏸'; pokeControls(); });
video.addEventListener('playing', () => { if (S.playCtx) markStarted(S.playCtx); });
video.addEventListener('pause', () => { $('btnPlayPause').textContent = '▶'; pokeControls(true); savePosition(); });
video.addEventListener('ended', () => {
  savePosition();
  const ctx = S.playCtx;
  if (ctx && ctx.episodes && ctx.epIndex + 1 < ctx.episodes.length) {
    toast('Next episode ▶');
    stepEpisode(1);
  } else if (ctx && !ctx.live) {
    toast('🎉 خلصته! برافو عليك');
  }
});
video.addEventListener('error', () => {
  const ctx = S.playCtx;
  if (!ctx || ctx._route === 'mpv') return;
  if (hls && ctx._route === 'hls') return; // hls.js handler decides (capped retries)
  if (ctx._started) return; // mid-playback hiccup; watchdog/controls stay
  failPlayback(ctx, ctx._route || 'internal', 'stream-error');
});
function flashCenter(icon) {
  const f = $('centerFlash');
  f.textContent = icon;
  f.classList.remove('hidden');
  f.style.animation = 'none'; void f.offsetWidth; f.style.animation = '';
  clearTimeout(f._t); f._t = setTimeout(() => f.classList.add('hidden'), 560);
}
function togglePlay() {
  if (video.paused) { video.play(); flashCenter('▶'); }
  else { video.pause(); flashCenter('⏸'); }
}
$('btnPlayPause').addEventListener('click', togglePlay);
$('btnPrevEp').addEventListener('click', () => stepEpisode(-1));
$('btnNextEp').addEventListener('click', () => stepEpisode(1));
$('playerBack').addEventListener('click', exitPlayer);
$('skipIntro').addEventListener('click', () => {
  const skip = SETTINGS.skipSecs || 85;
  video.currentTime = Math.min(video.currentTime + skip, (video.duration || 0) - 1 || video.currentTime + skip);
  toast('Skipped intro ⏭');
});
$('seekBar').addEventListener('input', (e) => {
  paintRange(e.target);
  if (isFinite(video.duration) && video.duration > 0) {
    video.currentTime = Number(e.target.value) / 1000 * video.duration;
  }
});
$('volumeBar').addEventListener('input', (e) => {
  paintRange(e.target);
  video.volume = Number(e.target.value) / 100;
  video.muted = video.volume === 0;
  $('btnMute').textContent = video.muted ? '🔇' : '🔊';
});
$('btnMute').addEventListener('click', () => {
  video.muted = !video.muted;
  $('btnMute').textContent = video.muted ? '🔇' : '🔊';
});
function showTrackPanel(title, rows, emptyMsg) {
  const panel = $('trackPanel');
  panel.innerHTML = '<h4>' + esc(title) + '</h4>';
  if (!rows.length) {
    const d = document.createElement('div');
    d.className = 'trackEmpty'; d.textContent = emptyMsg;
    panel.appendChild(d);
  }
  rows.forEach(r => {
    const b = document.createElement('button');
    b.className = 'trackRow' + (r.active ? ' active' : '');
    b.innerHTML = '<span class="tick">' + (r.active ? '✓' : '') + '</span><span dir="auto"></span>';
    b.querySelector('span:last-child').textContent = r.label;
    b.addEventListener('click', () => { r.onPick(); panel.classList.add('hidden'); pokeControls(); });
    panel.appendChild(b);
  });
  panel.classList.remove('hidden');
  pokeControls(true);
}
$('btnSubs').addEventListener('click', () => {
  const tracks = Array.from(video.textTracks || []);
  const rows = [{ label: 'Off / من غير ترجمة', active: !tracks.some(t => t.mode === 'showing'),
    onPick: () => tracks.forEach(t => { t.mode = 'disabled'; }) }];
  tracks.forEach((t, i) => rows.push({
    label: t.label || t.language || ('Subtitle ' + (i + 1)),
    active: t.mode === 'showing',
    onPick: () => tracks.forEach((x, j) => { x.mode = j === i ? 'showing' : 'disabled'; })
  }));
  showTrackPanel('Subtitles / الترجمة', tracks.length ? rows : [],
    'No subtitle tracks in this stream. MKV titles open in the bundled player — press J there to switch subtitles. / مفيش ترجمة في الستريم ده.');
});
$('btnAudio').addEventListener('click', () => {
  const tracks = video.audioTracks ? Array.from(video.audioTracks) : [];
  const rows = tracks.map((t, i) => ({
    label: t.label || t.language || ('Audio ' + (i + 1)),
    active: !!t.enabled,
    onPick: () => tracks.forEach((x, j) => { x.enabled = j === i; })
  }));
  showTrackPanel('Audio / الصوتيات', rows,
    'One audio track only. MKV titles open in the bundled player — press # there to switch audio. / صوت واحد بس في الستريم ده.');
});
$('btnEpisodes').addEventListener('click', () => {
  const ctx = S.playCtx;
  if (!ctx || !ctx.episodes || !ctx.episodes.length) {
    showTrackPanel('Episodes / الحلقات', [], 'Not a series episode. / ده مش مسلسل.');
    return;
  }
  const rows = ctx.episodes.map((entry, i) => {
    const ep = entry.ep || entry;
    return {
      label: 'S' + entry.season + 'E' + (ep.episode_num || '?') + (ep.title ? ' · ' + ep.title : ''),
      active: i === ctx.epIndex,
      onPick: () => { savePosition(); playEpisode(ctx.item, i); }
    };
  });
  showTrackPanel('Episodes / الحلقات', rows, '');
});

// ---------- Pop-up / Picture-in-Picture (3.8) ----------
// Internal/HLS: native PiP — the same <video> element pops out into an
// always-on-top window the user can move/resize while browsing outside
// the app; playback and position are never interrupted, and the native
// "back" button (or our button / P key) returns it. mpv titles use
// mpv's own pop-up: P inside mpv toggles a small always-on-top window.
function pipActive() {
  return !!(document.pictureInPictureElement &&
    document.pictureInPictureElement === video);
}
function paintPipBtn() {
  const b = $('btnPip');
  if (b) b.classList.toggle('pipOn', pipActive());
}
function exitPip() {
  if (pipActive() && document.exitPictureInPicture) {
    document.exitPictureInPicture().catch(() => {});
  }
}
async function togglePip() {
  const ctx = S.playCtx;
  if (ctx && ctx._route === 'mpv') {
    toast('في المشغل المدمج دوس P للنافذة العائمة / In the bundled player press P for Pop-up');
    return;
  }
  try {
    if (pipActive()) {
      await document.exitPictureInPicture();
      return;
    }
    if (!document.pictureInPictureEnabled || !video.requestPictureInPicture ||
        video.disablePictureInPicture) {
      throw new Error('pip-unsupported');
    }
    if (video.readyState < 1) {
      toast('استنى الفيديو يفتح الأول وبعدين دوس Pop-up / Wait for the video, then press Pop-up');
      return;
    }
    await video.requestPictureInPicture();
  } catch (e) {
    // Playback keeps running in the app; only the pop-out failed.
    toast('النافذة العائمة مش متاحة للعنوان ده دلوقتي — التشغيل مكمل زي ما هو / Pop-up is not available for this title right now — playback continues');
  }
  paintPipBtn();
}
$('btnPip').addEventListener('click', togglePip);
video.addEventListener('enterpictureinpicture', () => {
  paintPipBtn();
  toast('النافذة العائمة شغالة — تقدر تتصفح برا البرنامج وهي شغالة / Pop-up on — browse anywhere while it plays');
});
video.addEventListener('leavepictureinpicture', paintPipBtn);

$('btnFullscreen').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else $('playerView').requestFullscreen().catch(() => {});
});
$('playerView').addEventListener('mousemove', () => pokeControls());
video.addEventListener('click', togglePlay);
video.addEventListener('dblclick', () => $('btnFullscreen').click());
document.addEventListener('keydown', (e) => {
  if ($('playerView').classList.contains('hidden')) {
    if (e.key === 'Escape' && !$('detailView').classList.contains('hidden')) {
      show('appView'); if (S.tab === 'home' && !S.query) renderHome();
    }
    return;
  }
  if (e.key === ' ' || e.key === 'k') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'ArrowRight') video.currentTime += 10;
  else if (e.key === 'ArrowLeft') video.currentTime -= 10;
  else if (e.key === 'ArrowUp') { video.volume = Math.min(1, video.volume + 0.1); $('volumeBar').value = video.volume * 100; }
  else if (e.key === 'ArrowDown') { video.volume = Math.max(0, video.volume - 0.1); $('volumeBar').value = video.volume * 100; }
  else if (e.key === 'f') $('btnFullscreen').click();
  else if (e.key === 'p' || e.key === 'P') togglePip();
  else if (e.key === 'm') $('btnMute').click();
  else if (e.key === 'Escape' && !document.fullscreenElement) exitPlayer();
  pokeControls();
});

// ---------- wiring ----------
$('tabXtream').addEventListener('click', () => {
  $('tabXtream').classList.add('active'); $('tabM3u').classList.remove('active');
  $('xtreamForm').classList.remove('hidden'); $('m3uForm').classList.add('hidden');
  loginError('');
});
$('tabM3u').addEventListener('click', () => {
  $('tabM3u').classList.add('active'); $('tabXtream').classList.remove('active');
  $('m3uForm').classList.remove('hidden'); $('xtreamForm').classList.add('hidden');
  loginError('');
});
async function enterApp() {
  renderAccountInfo();
  show('appView');
  S.query = ''; $('searchInput').value = '';
  await switchTab('home');
}
$('xtreamForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  loginError('');
  const btn = $('btnLogin'); btn.disabled = true; btn.textContent = 'Connecting…';
  try {
    await xtreamLogin($('inServer').value, $('inUser').value, $('inPass').value);
    toast('Welcome to TunaTv 🐾');
    await enterApp();
  } catch (err) {
    loginError(err.message || 'Login failed.');
  } finally {
    btn.disabled = false; btn.textContent = '▶ Login';
  }
});
$('m3uForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  loginError('');
  const btn = $('btnM3u'); btn.disabled = true; btn.textContent = 'Loading…';
  try {
    await m3uLogin($('inM3u').value);
    toast('Playlist loaded 🐾');
    await enterApp();
  } catch (err) {
    loginError(err.message || 'Could not load playlist.');
  } finally {
    btn.disabled = false; btn.textContent = '▶ Load playlist';
  }
});
document.querySelectorAll('.mainTab').forEach(b =>
  b.addEventListener('click', () => {
    if (!b.dataset.tab) return; // Settings / Logout have own handlers
    S.query = ''; $('searchInput').value = ''; switchTab(b.dataset.tab);
  }));
$('btnMore').addEventListener('click', appendGridPage);
$('btnRefresh').addEventListener('click', async () => {
  if (S.tab === 'twitch') { TW.previewBust = Date.now(); renderTwitch(); return; }
  if (S.tab === 'youtube') {
    if (YT.feedChannelId) loadYoutubeFeed(YT.feedChannelId, true);
    else renderYoutube();
    return;
  }
  if (S.tab === 'radio') { loadRadio(true); return; }
  if (S.tab === 'podcasts') {
    if (P.detailShow) openPodcastShow(P.detailShow, true);
    else loadPodcasts(true);
    return;
  }
  if (S.mode === 'm3u') {
    try { await m3uLogin(S.m3uUrl); toast('Playlist refreshed'); switchTab(S.tab); }
    catch (err) { setStatus('Refresh failed: ' + err.message); }
    return;
  }
  S.loaded = { live: false, movies: false, series: false };
  toast('Refreshing catalog…');
  switchTab(S.tab);
});
$('btnLogout').addEventListener('click', () => {
  stopEmbeds();
  stopRadio();
  setSleep({ mode: 'off' }, true);
  store.del('login');
  S.items = { live: [], movies: [], series: [] };
  S.cats = { live: [], movies: [], series: [] };
  S.loaded = { live: false, movies: false, series: false };
  S.pass = '';
  show('loginView');
  toast('Logged out. Your login was removed from this PC.');
});
let searchTimer = null;
$('searchInput').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    if (S.tab === 'radio') {
      // Search stays inside the picked radio category (Egypt by default).
      R.query = e.target.value.trim();
      loadRadio(false);
      return;
    }
    if (S.tab === 'podcasts') {
      // Search podcasts by name (iTunes, Egypt storefront).
      P.query = e.target.value.trim();
      renderPodcastCats();
      loadPodcasts(false);
      return;
    }
    if (S.tab === 'twitch') {
      // Local filter over known/favorite/recent cards (no keyed API).
      TW.query = e.target.value.trim();
      renderTwitch();
      return;
    }
    if (S.tab === 'youtube') {
      // Local filter over favorites/recent/feed cards; free-text web
      // search lives in the section box (official results, external).
      YT.query = e.target.value.trim();
      renderYoutube();
      return;
    }
    S.query = e.target.value.trim();
    if (S.query) {
      // 3.9.10: answer instantly from what's loaded; missing
      // catalogs load behind and re-render when they land.
      renderCategories(); renderGrid();
      const q = S.query;
      Promise.all([loadTab('live'), loadTab('movies'), loadTab('series')])
        .then(() => { if (S.query === q) renderGrid(); })
        .catch(() => {});
    } else {
      switchTab(S.tab === 'stream' ? 'stream' : S.tab);
    }
  }, 120);
});
$('detailBack').addEventListener('click', () => {
  show('appView');
  if (S.tab === 'home' && !S.query) renderHome();
  else if (S.tab === 'favorites') renderGrid();
});
$('content').addEventListener('scroll', (e) => {
  const el = e.target;
  if (!$('gridWrap').classList.contains('hidden') &&
      el.scrollTop + el.clientHeight > el.scrollHeight - 600 &&
      S.gridShown < S.gridList.length) {
    appendGridPage();
  }
});




// ---------- What's new (bell) ----------
function whatsNewItems() {
  const pool = [].concat(S.items.movies, S.items.series);
  const withAdded = pool.filter(it => it.added > 0);
  const list = (withAdded.length ? withAdded : pool).slice();
  list.sort((a, b) => (b.added || 0) - (a.added || 0));
  return list.slice(0, 30);
}
function addedLabel(sec) {
  if (!sec) return '';
  const ts = sec > 1e12 ? sec : sec * 1000;
  const days = Math.floor((Date.now() - ts) / 86400000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 30) return days + ' days ago';
  return new Date(ts).toLocaleDateString();
}
function updateWhatsNewBadge() {
  const badge = $('whatsNewBadge');
  if (!badge) return;
  const seen = Number(store.get('whatsNewSeen', 0)) || 0;
  const n = [].concat(S.items.movies, S.items.series)
    .filter(it => it.added > 0 && (it.added > 1e12 ? it.added / 1000 : it.added) > seen).length;
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.classList.toggle('hidden', !(seen > 0 && n > 0));
}
async function openWhatsNew() {
  const overlay = $('whatsNewOverlay'), list = $('whatsNewList');
  overlay.classList.remove('hidden');
  list.innerHTML = '<p class="meta">Loading your catalog…</p>';
  try { await Promise.all([loadTab('movies'), loadTab('series')]); } catch (_) {}
  const items = whatsNewItems();
  // Mark seen up to the newest addition; badge clears.
  const maxAdded = items.reduce((m, it) =>
    Math.max(m, it.added > 1e12 ? it.added / 1000 : it.added || 0), 0);
  if (maxAdded) store.set('whatsNewSeen', Math.floor(maxAdded));
  else if (!store.get('whatsNewSeen', 0))
    store.set('whatsNewSeen', Math.floor(Date.now() / 1000));
  updateWhatsNewBadge();
  list.innerHTML = '';
  if (!items.length) {
    list.innerHTML = '<p class="meta">Nothing new yet — new movies and series will show up here.</p>';
    return;
  }
  items.forEach(item => {
    const row = document.createElement('button');
    row.className = 'whatsNewRow';
    row.innerHTML =
      '<span class="whatsNewPoster">' +
        (posterImgHtml(item.poster) || (item.type === 'series' ? '🍿' : '🎬')) +
        '</span>' +
      '<span class="whatsNewBody"><span class="whatsNewTitle" dir="auto">' +
        esc(item.title) + '</span><span class="cardMeta">' +
        esc([(item.type === 'series' ? '📺 Series' : '🎬 Movie'),
             item.rating ? '★ ' + item.rating : '',
             addedLabel(item.added) || item.year].filter(Boolean).join('  ·  ')) +
        '</span></span>';
    row.addEventListener('click', () => {
      overlay.classList.add('hidden');
      openDetail(item);
    });
    list.appendChild(row);
  });
}
$('btnWhatsNew').addEventListener('click', openWhatsNew);
$('whatsNewClose').addEventListener('click', () =>
  $('whatsNewOverlay').classList.add('hidden'));
$('whatsNewOverlay').addEventListener('click', (e) => {
  if (e.target === $('whatsNewOverlay'))
    $('whatsNewOverlay').classList.add('hidden');
});

// ---------- Stream (paste a legitimate link, pick a video) ----------
let streamBusy = false;
function streamStatus(msg, isError) {
  const el = $('streamStatus');
  el.textContent = msg || '';
  el.classList.toggle('hidden', !msg);
  el.classList.toggle('streamError', !!isError);
}
function showStreamResults(videos, notes) {
  const wrap = $('streamResults');
  wrap.innerHTML = '';
  videos.forEach((v, i) => {
    const row = document.createElement('button');
    row.className = 'streamRow';
    const name = v.title || ('Video ' + (i + 1));
    row.innerHTML = '<span class="streamPlay">▶</span>' +
      '<span class="streamBody"><span class="streamName" dir="auto">' +
      esc(name) + '</span><span class="cardMeta">' +
      esc([v.kind, v.source, v.host].filter(Boolean).join('  ·  ')) +
      '</span></span>';
    row.addEventListener('click', () => playStreamVideo(v, name));
    wrap.appendChild(row);
  });
  // Links that yielded nothing stay visible, marked with the reason, so a
  // long list never silently drops one (e.g. a deleted Dailymotion video).
  (notes || []).forEach((n) => {
    const row = document.createElement('div');
    row.className = 'streamRow streamFailRow';
    row.innerHTML = '<span class="streamFailIcon">⚠</span>' +
      '<span class="streamBody"><span class="streamName" dir="auto">' +
      esc(n.label) + '</span><span class="cardMeta streamFailMsg" dir="auto">' +
      esc(n.message) + '</span></span>';
    wrap.appendChild(row);
  });
}
function playStreamVideo(v, name) {
  const SC = window.TunaStreamCore;
  let host = '';
  try { host = new URL(v.url).hostname; } catch (_) {}
  if (!host || (SC && SC.isBlockedHost(host))) {
    streamStatus('That link points to a private/local address and was blocked.', true);
    return;
  }
  const isHls = /\.m3u8($|\?)/i.test(v.url);
  play({
    item: { key: 'stream:' + v.url, type: 'stream', id: v.url,
            title: name, poster: '', ext: '', url: v.url },
    live: isHls, noSave: true, episodes: null, epIndex: -1,
    title: name, url: v.url
  });
}
// Resolve ONE link to { videos, error } — never throws, so one bad link in
// a pasted list cannot stop the rest.
async function resolveOneStreamLink(SC, url) {
  if (!SC.looksLikeUrl(url))
    return { videos: [], error: "That doesn't look like a link. Paste a full https:// link." };
  let host = '';
  try { host = new URL(url).hostname; } catch (_) {}
  if (SC.isBlockedHost(host))
    return { videos: [], error: 'Private/local addresses are blocked.' };
  if (SC.isDirectVideo(url)) {
    const t = SC.fileTitleOf(url) || SC.hostOf(url);
    return { videos: [{ url, title: t, kind: SC.kindOf(url),
                         source: 'Direct link', host: SC.hostOf(url) }], error: '' };
  }
  if (!window.tunaBridge || !tunaBridge.streamFetch)
    return { videos: [], error: 'Stream fetch is unavailable in this build.' };
  const fetchError = (r) => r && r.error === 'blocked-host'
    ? 'That link points to a private/local address and was blocked.'
    : r && r.error === 'timeout'
      ? 'The site took too long to answer. Try again or paste a direct video link.'
      : 'Could not open that link (' + ((r && (r.error || ('HTTP ' + r.status))) || 'error') +
        '). Try a direct video link instead.';
  try {
    const dmId = SC.dailymotionId ? SC.dailymotionId(url) : '';
    if (dmId) {
      const r = await tunaBridge.streamFetch(SC.dailymotionMetadataUrl(dmId));
      // Deleted/private videos answer with an HTTP error status but a JSON
      // body that names the reason — parse it either way.
      if (r && r.body) {
        const parsed = SC.parseDailymotionMetadata(r.body);
        if (parsed.videos.length || parsed.error) return parsed;
      }
      return { videos: [], error: fetchError(r) };
    }
    const r = await tunaBridge.streamFetch(url);
    if (!r || !r.ok) return { videos: [], error: fetchError(r) };
    if (r.direct) {
      const finalUrl = r.finalUrl || url;
      const t = SC.fileTitleOf(finalUrl) || SC.hostOf(finalUrl);
      return { videos: [{ url: finalUrl, title: t,
        kind: /mpegurl/.test(r.contentType || '') ? 'HLS stream'
            : /dash/.test(r.contentType || '') ? 'DASH stream' : SC.kindOf(finalUrl),
        source: 'Direct link', host: SC.hostOf(finalUrl) }], error: '' };
    }
    const found = SC.extractVideosFromHtml(r.body || '', r.finalUrl || url);
    if (!found.length)
      return { videos: [], error: 'No videos found in that link. The page may be protected ' +
        '(DRM/login) or need its own player. Try a direct video link (mp4/m3u8).' };
    return { videos: found, error: '' };
  } catch (err) {
    return { videos: [], error: 'Could not open that link. Check it and try again, or paste a direct video link.' };
  }
}
// Accepts one link or a whole list (one per line, or separated by spaces /
// commas): every link is resolved and all videos land in one pick list,
// shown as they arrive. A link with no video is marked, never fatal.
async function resolveStreamLink(raw) {
  if (streamBusy) return;
  const SC = window.TunaStreamCore;
  const all = SC.splitLinkList ? SC.splitLinkList(raw) : [SC.normalize(raw)].filter(Boolean);
  if (!all.length) {
    streamStatus("That doesn't look like a link. Paste a full https:// link.", true);
    return;
  }
  const maxLinks = SC.MAX_LINKS || 50;
  const links = all.slice(0, maxLinks);
  const extra = all.length - links.length;
  streamBusy = true;
  $('streamResults').innerHTML = '';
  const slots = links.map(() => null);
  let done = 0;
  const render = (finished) => {
    const videos = [], notes = [];
    let failed = 0;
    slots.forEach((slot, i) => {
      if (!slot) return;
      if (slot.videos.length) videos.push(...slot.videos);
      else {
        failed++;
        if (links.length > 1)
          notes.push({ label: links[i].length > 80 ? links[i].slice(0, 80) + '…' : links[i],
                       message: slot.error || 'No videos found in that link.' });
      }
    });
    if (extra > 0 && finished)
      notes.push({ label: '+' + extra + ' more link' + (extra === 1 ? '' : 's'),
                   message: 'Only the first ' + maxLinks + ' links were checked.' });
    showStreamResults(videos, notes);
    if (!finished) {
      streamStatus('⏳ Checking ' + links.length + ' link' + (links.length === 1 ? '' : 's') +
        '… (' + done + '/' + links.length + ')' +
        (videos.length ? ' — ' + videos.length + ' found so far:' : ''));
    } else if (videos.length) {
      streamStatus('🎬 Found ' + videos.length +
        (videos.length === 1 ? ' video' : ' videos') +
        (links.length > 1 ? ' from ' + links.length + ' links' : '') +
        ' — pick one to play:' +
        (failed ? ' (' + failed + ' link' + (failed === 1 ? '' : 's') +
                  ' had no video — marked below.)' : ''));
    } else if (links.length === 1) {
      streamStatus(slots[0].error || 'No videos found in that link.', true);
    } else {
      streamStatus('No videos found in those links — each one is marked below.', true);
    }
  };
  render(false);
  try {
    let next = 0;
    const worker = async () => {
      while (next < links.length) {
        const i = next++;
        slots[i] = await resolveOneStreamLink(SC, links[i]);
        done++;
        render(done === links.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, links.length) }, worker));
  } finally { streamBusy = false; }
}
$('streamForm').addEventListener('submit', (e) => {
  e.preventDefault();
  resolveStreamLink($('streamInput').value);
});
// The box is a textarea (a list is one link per line), so plain Enter adds
// a line; Ctrl/Cmd+Enter runs the search.
$('streamInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    resolveStreamLink($('streamInput').value);
  }
});
$('btnStreamPaste').addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text && text.trim()) { $('streamInput').value = text.trim(); $('streamInput').focus(); }
    else toast('Clipboard is empty.');
  } catch (_) { toast('Clipboard is empty.'); }
});

// ---------- Radio (3.9.6): radio-browser.info, Egypt/Arabic first ----------
// Separate <audio> element + Player-A glass bar, fully independent of the
// video player: switching tabs, opening detail/settings, or minimizing
// the window never stops it (main.js disables background throttling).
// Directory loads lazily on first opening the tab, pages server-side
// (60 at a time), and caches per category+search for 10 minutes.
const RC = window.TunaRadioCore || null;
const radioAudio = $('radioAudio');
const R = {
  category: 'egypt', query: '', stations: [], offset: 0, hasMore: false,
  loading: false, reqSeq: 0, cache: new Map(),
  favorites: store.get('radioFavorites', []),
  mirror: store.get('radioMirror', 'de1'),
  current: null, list: [], hls: null, watchdog: null, failed: false,
  volume: Math.min(100, Math.max(0, Number(store.get('radioVolume', 100)) || 0))
};
const RADIO_CACHE_MS = 10 * 60 * 1000;

function radioStatus(msg, isError) {
  const el = $('radioStatus');
  el.textContent = msg || '';
  el.classList.toggle('hidden', !msg);
  el.classList.toggle('streamError', !!isError);
}
function radioCacheKey() { return R.category + '|' + norm(R.query); }

function renderRadioCats() {
  const wrap = $('radioCats');
  wrap.innerHTML = '';
  if (!RC) return;
  RC.CATEGORIES.forEach((c) => {
    const b = document.createElement('button');
    b.className = 'radioCat' + (R.category === c.id ? ' active' : '');
    b.textContent = c.label;
    b.addEventListener('click', () => {
      if (R.category === c.id) return;
      R.category = c.id;
      renderRadioCats();
      loadRadio(false);
      $('content').scrollTop = 0;
    });
    wrap.appendChild(b);
  });
}

async function loadRadio(force) {
  if (!RC) {
    radioStatus('الراديو مش متاح في النسخة دي / Radio is unavailable in this build.', true);
    return;
  }
  if (R.category === 'favorites') {
    // Local only: no directory request, works offline, instant.
    const q = norm(R.query);
    R.stations = R.favorites.filter((st) =>
      !q || norm(st.name + ' ' + (st.tags || []).join(' ')).includes(q));
    R.offset = R.stations.length; R.hasMore = false;
    radioStatus(R.stations.length ? '' :
      (R.query ? 'مفيش محطة مفضلة بالاسم ده / No favorite matches that name.'
               : 'لسه معندكش محطات مفضلة — دوس ☆ على أي محطة وهتتحفظ هنا / No radio favorites yet — tap ☆ on any station.'));
    renderRadio();
    return;
  }
  const key = radioCacheKey();
  const hit = R.cache.get(key);
  if (!force && hit && Date.now() - hit.ts < RADIO_CACHE_MS) {
    R.stations = hit.stations; R.offset = hit.offset; R.hasMore = hit.hasMore;
    radioStatus('');
    renderRadio();
    return;
  }
  const seq = ++R.reqSeq;
  R.loading = true;
  radioStatus('بيجيب المحطات… / Loading stations…');
  try {
    const page = await RC.fetchStations(radioFetchJson, {
      category: R.category, query: R.query, offset: 0,
      limit: RC.PAGE_SIZE, mirror: R.mirror
    });
    if (seq !== R.reqSeq) return; // a newer category/search superseded us
    R.mirror = page.mirror; store.set('radioMirror', R.mirror);
    R.stations = page.stations;
    R.offset = RC.PAGE_SIZE; R.hasMore = page.hasMore;
    R.cache.set(key, { stations: R.stations, offset: R.offset,
                       hasMore: R.hasMore, ts: Date.now() });
    radioStatus(R.stations.length ? '' :
      'مفيش محطات لقيناها هنا — جرّب تصنيف أو اسم تاني / No stations found here — try another category or name.');
    renderRadio();
  } catch (_) {
    if (seq !== R.reqSeq) return;
    radioStatus('معرفناش نوصل لدليل المحطات — اتأكد من النت ودوس ↻ / Could not reach the station directory — check your connection and press ↻.', true);
    if (!R.stations.length) renderRadio();
  } finally {
    if (seq === R.reqSeq) R.loading = false;
  }
}

async function loadMoreRadio() {
  if (!RC || R.loading || !R.hasMore || R.category === 'favorites') return;
  const seq = ++R.reqSeq;
  R.loading = true;
  $('btnRadioMore').disabled = true;
  try {
    const page = await RC.fetchStations(radioFetchJson, {
      category: R.category, query: R.query, offset: R.offset,
      limit: RC.PAGE_SIZE, mirror: R.mirror
    });
    if (seq !== R.reqSeq) return;
    R.mirror = page.mirror; store.set('radioMirror', R.mirror);
    const seen = new Set(R.stations.map((st) => st.uuid));
    page.stations.forEach((st) => { if (!seen.has(st.uuid)) R.stations.push(st); });
    R.offset += RC.PAGE_SIZE; R.hasMore = page.hasMore;
    R.cache.set(radioCacheKey(), { stations: R.stations, offset: R.offset,
                                   hasMore: R.hasMore, ts: Date.now() });
    renderRadio();
  } catch (_) {
    if (seq === R.reqSeq)
      radioStatus('معرفناش نجيب المزيد دلوقتي — جرّب تاني / Could not load more right now — try again.', true);
  } finally {
    if (seq === R.reqSeq) { R.loading = false; $('btnRadioMore').disabled = false; }
  }
}

// Directory fetch through the main process (descriptive User-Agent, no
// CORS), with a renderer-side 12s cap so a hung mirror fails over fast
// instead of waiting out the main process's 60s catalog timeout.
function radioFetchJson(url) {
  let timer = null;
  return Promise.race([
    fetchJson(url),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('radio-timeout')), 12000);
      if (timer && timer.unref) timer.unref();
    })
  ]).finally(() => clearTimeout(timer));
}

function renderRadio() {
  const grid = $('radioGrid');
  grid.innerHTML = '';
  const frag = document.createDocumentFragment();
  R.stations.forEach((st) => frag.appendChild(radioCardEl(st)));
  grid.appendChild(frag);
  $('btnRadioMore').classList.toggle('hidden', !R.hasMore);
}
function radioCardEl(st) {
  const card = document.createElement('div');
  const isCurrent = R.current && R.current.uuid === st.uuid;
  card.className = 'radioCard' + (isCurrent ? ' current' : '') +
    (isCurrent && !radioAudio.paused ? ' playing' : '');
  card.dataset.uuid = st.uuid;
  const main = document.createElement('button');
  main.className = 'radioCardMain';
  main.title = st.name;
  main.innerHTML =
    '<span class="radioThumb"><span class="radioThumbFallback">📻</span>' +
      posterImgHtml(st.favicon) +
      '<span class="chip live">LIVE</span>' +
      '<span class="quickPlay">' + (isCurrent && !radioAudio.paused ? '⏸' : '▶') + '</span></span>' +
    '<span class="cardTitle" dir="auto">' + esc(st.name) + '</span>' +
    '<span class="cardMeta" dir="auto">' + esc(RC.stationMeta(st)) + '</span>' +
    (st.tags && st.tags.length
      ? '<span class="radioTags" dir="auto">' +
        st.tags.map((t) => '<span class="radioTag">' + esc(t) + '</span>').join('') +
        '</span>' : '');
  main.addEventListener('click', () => {
    if (R.current && R.current.uuid === st.uuid) toggleRadio();
    else playRadio(st, R.stations);
  });
  const fav = document.createElement('button');
  fav.className = 'radioFavBtn' + (RC.isFavorite(R.favorites, st.uuid) ? ' on' : '');
  fav.dataset.radioFav = st.uuid;
  fav.textContent = RC.isFavorite(R.favorites, st.uuid) ? '★' : '☆';
  fav.title = 'Favorite / مفضلة';
  fav.addEventListener('click', (e) => { e.stopPropagation(); toggleRadioFav(st); });
  card.appendChild(main);
  card.appendChild(fav);
  return card;
}
function paintRadioCards() {
  document.querySelectorAll('.radioCard').forEach((card) => {
    const isCurrent = R.current && card.dataset.uuid === R.current.uuid;
    card.classList.toggle('current', !!isCurrent);
    card.classList.toggle('playing', !!isCurrent && !radioAudio.paused);
    const qp = card.querySelector('.quickPlay');
    if (qp) qp.textContent = isCurrent && !radioAudio.paused ? '⏸' : '▶';
  });
}
function toggleRadioFav(st) {
  const r = RC.toggleFavorite(R.favorites, st);
  R.favorites = r.list;
  store.set('radioFavorites', R.favorites);
  toast(r.added ? '⭐ اتحفظت في مفضلة الراديو / Saved to radio favorites'
                : 'اتشالت من مفضلة الراديو / Removed from radio favorites');
  document.querySelectorAll('[data-radio-fav]').forEach((b) => {
    if (b.dataset.radioFav === st.uuid) {
      b.textContent = r.added ? '★' : '☆';
      b.classList.toggle('on', r.added);
    }
  });
  paintRadioBar();
  if (R.category === 'favorites' && S.tab === 'radio') loadRadio(false);
}

// --- radio playback: background-proof, independent of the video player ---
function stopRadioHls() {
  if (R.hls) { try { R.hls.destroy(); } catch (_) {} R.hls = null; }
}
function playRadio(st, list) {
  if (!st || !st.url) return;
  stopPreview();
  if (!video.paused) video.pause(); // never two audios at once
  if (P.currentEp) { // switching from a podcast episode: keep its place
    savePodcastProgress(false);
    P.currentShow = null; P.currentEp = null; P.epList = [];
    clearTimeout(P.watchdog);
    paintEpisodeRows();
  }
  R.current = st;
  R.list = (list && list.length) ? list.slice() : [st];
  R.failed = false;
  stopRadioHls();
  radioAudio.pause();
  radioAudio.removeAttribute('src');
  radioAudio.load();
  applyAudioVolume();
  if (st.hls && window.Hls && Hls.isSupported()) {
    R.hls = new Hls({ enableWorker: true, maxBufferLength: 30 });
    R.hls.loadSource(st.url);
    R.hls.attachMedia(radioAudio);
    R.hls.on(Hls.Events.ERROR, (_e, data) => {
      if (data && data.fatal && R.current === st) radioFailed();
    });
  } else {
    radioAudio.src = st.url;
  }
  $('radioBar').classList.remove('hidden');
  document.body.classList.add('radioOn');
  paintRadioBar('loading');
  if (S.tab === 'radio') paintRadioCards();
  const p = radioAudio.play();
  if (p && p.catch) p.catch(() => { if (R.current === st) paintRadioBar(); });
  clearTimeout(R.watchdog);
  R.watchdog = setTimeout(() => {
    if (R.current === st && radioAudio.paused) radioFailed();
  }, 20000);
  if (R.watchdog && R.watchdog.unref) R.watchdog.unref();
  // Count the play for the community ranking; fire-and-forget.
  try { fetchText(RC.clickUrl(R.mirror, st.uuid)).catch(() => {}); } catch (_) {}
  setRadioMediaSession(st);
}
function toggleRadio() {
  if (P.currentEp) { togglePodcast(); return; }
  if (!R.current) return;
  if (radioAudio.paused) {
    if (R.failed || (!radioAudio.src && !R.hls)) { playRadio(R.current, R.list); return; }
    if (!video.paused) video.pause();
    paintRadioBar('loading');
    const p = radioAudio.play();
    if (p && p.catch) p.catch(() => paintRadioBar());
  } else {
    radioAudio.pause();
  }
}
function pauseRadioForVideo() {
  if (P.currentEp && !radioAudio.paused) {
    savePodcastProgress(false);
    radioAudio.pause();
  }
  if (R.current && !radioAudio.paused) radioAudio.pause();
}
function stopRadio() {
  clearTimeout(R.watchdog);
  clearTimeout(P.watchdog);
  if (P.currentEp) savePodcastProgress(false);
  if (SLEEP.plan.mode === 'episode') setSleep({ mode: 'off' }, true);
  stopRadioHls();
  try { radioAudio.pause(); radioAudio.removeAttribute('src'); radioAudio.load(); } catch (_) {}
  R.current = null; R.list = []; R.failed = false;
  P.currentShow = null; P.currentEp = null; P.epList = []; P.failed = false;
  paintEpisodeRows();
  $('radioBar').classList.add('hidden');
  document.body.classList.remove('radioOn');
  if (S.tab === 'radio') paintRadioCards();
}
function stepRadio(delta) {
  if (P.currentEp) { stepPodcast(delta); return; }
  if (!R.current || !R.list.length) return;
  const i = R.list.findIndex((st) => st.uuid === R.current.uuid);
  const next = R.list[((i < 0 ? 0 : i + delta) % R.list.length + R.list.length) % R.list.length];
  if (next && next.uuid !== R.current.uuid) playRadio(next, R.list);
}
function radioFailed() {
  if (!R.current) return;
  clearTimeout(R.watchdog);
  R.failed = true;
  try { radioAudio.pause(); } catch (_) {}
  paintRadioBar('error');
  toast('المحطة دي مش بترد دلوقتي — دوس ▶ تاني أو اختار محطة غيرها / This station is not responding — press ▶ to retry or pick another.');
  if (S.tab === 'radio') paintRadioCards();
}
function paintRadioBar(state) {
  if (P.currentEp) { paintPodcastBar(state); return; }
  const st = R.current;
  if (!st) return;
  $('podcastSeekRow').classList.add('hidden');
  document.querySelectorAll('.podcastOnly')
    .forEach((b) => b.classList.add('hidden'));
  $('radioFav').title = 'Favorite / مفضلة';
  $('radioBarName').textContent = st.name;
  $('radioBarMeta').textContent = state === 'loading'
    ? 'بيفتح… / Loading…'
    : state === 'error'
      ? 'مش بترد — ▶ للمحاولة تاني / Not responding — ▶ to retry'
      : ('🔴 LIVE' + (RC.stationMeta(st) ? ' · ' + RC.stationMeta(st) : ''));
  const img = $('radioBarImg');
  const src = st.favicon ? posterSrc(st.favicon) : '';
  if (img.dataset.src !== src) {
    img.dataset.src = src;
    img.style.visibility = src ? '' : 'hidden';
    img.onerror = () => { img.style.visibility = 'hidden'; };
    img.onload = () => { img.style.visibility = ''; };
    img.src = src;
  }
  $('radioPlayPause').textContent = radioAudio.paused ? '▶' : '⏸';
  $('radioBar').classList.toggle('playing', !radioAudio.paused);
  const fav = RC.isFavorite(R.favorites, st.uuid);
  $('radioFav').textContent = fav ? '★' : '☆';
  $('radioFav').classList.toggle('on', fav);
  $('radioMute').textContent = radioAudio.muted || R.volume === 0 ? '🔇' : '🔊';
  const vol = $('radioVolume');
  vol.value = R.volume; paintRange(vol);
}
function setRadioMediaSession(st) {
  try {
    if (!navigator.mediaSession || typeof MediaMetadata === 'undefined') return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: st.name, artist: 'TunaTv Radio',
      album: st.country || 'Radio',
      artwork: st.favicon ? [{ src: st.favicon }] : []
    });
    navigator.mediaSession.setActionHandler('play', toggleRadio);
    navigator.mediaSession.setActionHandler('pause', toggleRadio);
    navigator.mediaSession.setActionHandler('previoustrack', () => stepRadio(-1));
    navigator.mediaSession.setActionHandler('nexttrack', () => stepRadio(1));
    navigator.mediaSession.setActionHandler('stop', stopRadio);
  } catch (_) {}
}
radioAudio.addEventListener('playing', () => {
  clearTimeout(R.watchdog); R.failed = false;
  clearTimeout(P.watchdog); P.failed = false;
  paintRadioBar();
  if (S.tab === 'radio') paintRadioCards();
  paintEpisodeRows();
});
radioAudio.addEventListener('pause', () => {
  if (P.currentEp && !radioAudio.ended) savePodcastProgress(false);
  paintRadioBar();
  if (S.tab === 'radio') paintRadioCards();
  paintEpisodeRows();
});
radioAudio.addEventListener('error', () => {
  if (P.currentEp && radioAudio.src) podcastFailed();
  else if (R.current && (radioAudio.src || R.hls)) radioFailed();
});
$('radioPlayPause').addEventListener('click', toggleRadio);
$('radioPrev').addEventListener('click', () => stepRadio(-1));
$('radioNext').addEventListener('click', () => stepRadio(1));
$('radioStop').addEventListener('click', stopRadio);
$('radioFav').addEventListener('click', () => {
  if (P.currentShow) toggleSubscribe(P.currentShow);
  else if (R.current) toggleRadioFav(R.current);
});
$('radioMute').addEventListener('click', () => {
  radioAudio.muted = !radioAudio.muted;
  paintRadioBar();
});
$('radioVolume').addEventListener('input', (e) => {
  R.volume = Number(e.target.value);
  applyAudioVolume();
  radioAudio.muted = R.volume === 0;
  store.set('radioVolume', R.volume);
  paintRange(e.target);
  $('radioMute').textContent = radioAudio.muted ? '🔇' : '🔊';
});
$('btnRadioMore').addEventListener('click', loadMoreRadio);
$('setClearRadioFav').addEventListener('click', () => {
  if (!confirm('Clear radio favorites? / نمسح مفضلة الراديو؟')) return;
  R.favorites = []; store.set('radioFavorites', []);
  paintRadioBar();
  if (S.tab === 'radio') loadRadio(false);
  toast('Cleared / اتمسح');
});


// ---------- Podcasts & audio stories (3.9.7) ------------------------------
// Discovery: Apple's free iTunes Search API (Arabic/stories first, Egypt
// storefront). Episodes: the publisher's own public RSS feed. Playback
// reuses the SAME <audio> element + Player-A glass bar as Radio (seek,
// ±15/30s, speed and smart-sleep controls appear in podcast mode only),
// so there is never two audios at once and Radio is untouched in its mode.
// Subscriptions, resume positions, teams and alert state are localStorage
// on this POD only. Nothing loads until the tab is opened; shelves cache
// 30 min, feeds 15 min.
const POD = window.TunaPodcastCore || null;
const AC = window.TunaAlertsCore || null;
const P = {
  category: 'stories', query: '', shows: [], cache: new Map(), feeds: new Map(),
  loading: false, reqSeq: 0,
  detailShow: null, episodes: [], epShown: 0,
  currentShow: null, currentEp: null, epList: [],
  speed: Number(store.get('podcastSpeed', 1)) || 1,
  watchdog: null, failed: false, lastSave: 0, seeking: false,
  pendingResume: 0, pendingGuid: ''
};
let podcastSubs = (store.get('podcastSubs', []) || [])
  .filter((s) => s && s.id && s.feedUrl);
let podcastProgress = store.get('podcastProgress', {}) || {};
const ALERT = {
  settings: Object.assign({ episodes: true, lead: 30 },
    store.get('alertSettings', {})),
  teams: (store.get('followedTeams', []) || [])
    .filter((t) => t && t.id && t.name),
  notified: store.get('notifiedAlerts', []) || [],
  nextMatches: store.get('teamNextMatches', {}),
  checking: false, lastPodCheck: 0, lastMatchCheck: 0
};
if ([0, 15, 30, 60].indexOf(Number(ALERT.settings.lead)) < 0)
  ALERT.settings.lead = 30;
else ALERT.settings.lead = Number(ALERT.settings.lead);
ALERT.settings.episodes = ALERT.settings.episodes !== false;
const PODCAST_CACHE_MS = 30 * 60 * 1000;
const FEED_CACHE_MS = 15 * 60 * 1000;
const EP_PAGE = 40;

function podcastStatus(msg, isError) {
  const el = $('podcastStatus');
  el.textContent = msg || '';
  el.classList.toggle('hidden', !msg);
  el.classList.toggle('streamError', !!isError);
}
function fetchTextT(url, ms) {
  let timer = null;
  return Promise.race([
    fetchText(url),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), ms || 20000);
      if (timer && timer.unref) timer.unref();
    })
  ]).finally(() => clearTimeout(timer));
}
function saveSubs() { store.set('podcastSubs', podcastSubs); }
function saveProgress() { store.set('podcastProgress', podcastProgress); }
function saveAlertState() {
  store.set('alertSettings', ALERT.settings);
  store.set('followedTeams', ALERT.teams);
  store.set('notifiedAlerts', ALERT.notified);
  store.set('teamNextMatches', ALERT.nextMatches);
}

function renderPodcastCats() {
  const wrap = $('podcastCats');
  wrap.innerHTML = '';
  if (!POD) return;
  POD.CATEGORIES.forEach((c) => {
    const b = document.createElement('button');
    b.className = 'radioCat' + (P.category === c.id && !P.query ? ' active' : '');
    b.textContent = c.label;
    b.addEventListener('click', () => {
      P.category = c.id; P.query = ''; $('searchInput').value = '';
      closePodcastDetail();
      renderPodcastCats();
      loadPodcasts(false);
      $('content').scrollTop = 0;
    });
    wrap.appendChild(b);
  });
}

async function loadPodcasts(force) {
  if (!POD) {
    podcastStatus('البودكاست مش متاح في النسخة دي / Podcasts unavailable in this build.', true);
    return;
  }
  closePodcastDetail();
  if (P.category === 'subscribed' && !P.query) {
    // Local only: instant, works offline.
    P.shows = podcastSubs.slice();
    podcastStatus(P.shows.length ? '' :
      'لسه مشتركتش في أي برنامج — دوس 🔔 على أي برنامج وهيتحفظ هنا وتوصلك تنبيهات حلقاته الجديدة / No subscriptions yet — tap 🔔 on any show.');
    renderPodcasts();
    return;
  }
  const key = P.category + '|' + norm(P.query);
  const hit = P.cache.get(key);
  if (!force && hit && Date.now() - hit.ts < PODCAST_CACHE_MS) {
    P.shows = hit.shows;
    podcastStatus(P.shows.length ? '' : podcastEmptyText());
    renderPodcasts();
    return;
  }
  const seq = ++P.reqSeq;
  P.loading = true;
  podcastStatus('بيجيب البرامج… / Loading shows…');
  try {
    const page = await POD.fetchShows(radioFetchJson, {
      category: P.category, query: P.query, limit: POD.PAGE_SIZE
    });
    if (seq !== P.reqSeq) return;
    P.shows = page.shows;
    P.cache.set(key, { shows: P.shows, ts: Date.now() });
    podcastStatus(P.shows.length ? '' : podcastEmptyText());
    renderPodcasts();
  } catch (_) {
    if (seq !== P.reqSeq) return;
    podcastStatus('معرفناش نوصل لدليل البودكاست — اتأكد من النت ودوس ↻ / Could not reach the podcast directory — check your connection and press ↻.', true);
    if (!P.shows.length) renderPodcasts();
  } finally {
    if (seq === P.reqSeq) P.loading = false;
  }
}
function podcastEmptyText() {
  return P.query
    ? 'مفيش برنامج بالاسم ده — جرّب كلمة تانية / No show by that name — try another word.'
    : 'مفيش برامج هنا دلوقتي — جرّب تصنيف تاني / Nothing here right now — try another category.';
}

function renderPodcasts() {
  const grid = $('podcastGrid');
  grid.innerHTML = '';
  const frag = document.createDocumentFragment();
  P.shows.forEach((show) => frag.appendChild(podcastCardEl(show)));
  grid.appendChild(frag);
}
function podcastCardEl(show) {
  const card = document.createElement('div');
  card.className = 'podcastCard';
  const main = document.createElement('button');
  main.className = 'podcastCardMain';
  main.title = show.title;
  main.innerHTML =
    '<span class="radioThumb"><span class="radioThumbFallback">🎙️</span>' +
      posterImgHtml(show.artwork) +
      '<span class="quickPlay">▶</span></span>' +
    '<span class="cardTitle" dir="auto">' + esc(show.title) + '</span>' +
    '<span class="cardMeta" dir="auto">' + esc(POD.showMeta(show)) + '</span>';
  main.addEventListener('click', () => openPodcastShow(show));
  const sub = document.createElement('button');
  const on = POD.isSubscribed(podcastSubs, show.id);
  sub.className = 'podcastSubBtnCard' + (on ? ' on' : '');
  sub.dataset.podcastSub = show.id;
  sub.textContent = on ? '✓ مشترك' : '🔔 اشترك';
  sub.title = on ? 'مشترك — دوس للإلغاء / Subscribed' : 'اشترك وتنبيهات الحلقات الجديدة / Subscribe';
  sub.addEventListener('click', (e) => { e.stopPropagation(); toggleSubscribe(show); });
  card.appendChild(main);
  card.appendChild(sub);
  return card;
}
function paintSubscribeButtons() {
  document.querySelectorAll('[data-podcast-sub]').forEach((b) => {
    const on = POD.isSubscribed(podcastSubs, b.dataset.podcastSub);
    b.textContent = on ? '✓ مشترك' : '🔔 اشترك';
    b.classList.toggle('on', on);
  });
  if (P.detailShow) {
    const on = POD.isSubscribed(podcastSubs, P.detailShow.id);
    $('podcastSubscribe').textContent = on
      ? '✓ مشترك — إلغاء الاشتراك / Subscribed'
      : '🔔 اشترك / Subscribe';
  }
  if (P.currentShow) paintPodcastBar();
}

function toggleSubscribe(show) {
  if (!POD || !show) return;
  // Watermark from already-loaded episodes so the backlog never notifies.
  let watermark = null;
  const cached = P.feeds.get(show.feedUrl);
  if (cached && cached.episodes.length) watermark = POD.watermarkOf(cached.episodes);
  else if (P.detailShow && P.detailShow.id === show.id && P.episodes.length)
    watermark = POD.watermarkOf(P.episodes);
  const r = POD.toggleSubscription(podcastSubs, show, watermark);
  podcastSubs = r.list;
  saveSubs();
  toast(r.added
    ? '🔔 اشتركت في «' + show.title + '» — هننبهك بالحلقات الجديدة'
    : 'اتلغى الاشتراك في «' + show.title + '»');
  paintSubscribeButtons();
  if (P.category === 'subscribed' && S.tab === 'podcasts' && !P.detailShow)
    loadPodcasts(false);
  if (r.added && !watermark) {
    // One light feed read to set the seen-watermark; failure just means
    // the first background check sets it instead (still no backlog spam).
    fetchFeed(show).then((feed) => {
      const sub = podcastSubs.find((s) => s.id === show.id);
      if (sub && !sub.lastGuid && feed.episodes.length) {
        const w = POD.watermarkOf(feed.episodes);
        sub.lastGuid = w.guid; sub.lastPubTs = w.pubTs;
        saveSubs();
      }
    }).catch(() => {});
  }
}

// --- show detail + episodes ---------------------------------------------
async function fetchFeed(show, force) {
  const hit = P.feeds.get(show.feedUrl);
  if (!force && hit && Date.now() - hit.ts < FEED_CACHE_MS) return hit;
  const xml = await fetchTextT(show.feedUrl, 20000);
  const parsed = POD.parseFeed(xml, { limit: POD.MAX_EPISODES });
  const entry = { title: parsed.title, artwork: parsed.artwork,
                  episodes: parsed.episodes, ts: Date.now() };
  P.feeds.set(show.feedUrl, entry);
  return entry;
}
async function openPodcastShow(show, force) {
  if (!POD || !show) return;
  P.detailShow = show;
  P.episodes = []; P.epShown = 0;
  $('podcastGrid').classList.add('hidden');
  $('podcastDetail').classList.remove('hidden');
  $('podcastShowTitle').textContent = show.title;
  $('podcastShowMeta').textContent = POD.showMeta(show);
  $('podcastHeadImg').innerHTML = posterImgHtml(show.artwork);
  $('podcastEpisodeList').innerHTML = '';
  $('btnEpisodesMore').classList.add('hidden');
  paintSubscribeButtons();
  renderSleepPanel();
  podcastStatus('بيجيب الحلقات… / Loading episodes…');
  $('content').scrollTop = 0;
  try {
    const feed = await fetchFeed(show, force);
    if (P.detailShow !== show) return;
    P.episodes = feed.episodes;
    if (feed.artwork && !show.artwork) {
      show.artwork = feed.artwork;
      $('podcastHeadImg').innerHTML = posterImgHtml(show.artwork);
    }
    // Looking at the list = seen: advance the alert watermark.
    const sub = podcastSubs.find((s) => s.id === show.id);
    if (sub && feed.episodes.length) {
      const w = POD.watermarkOf(feed.episodes);
      sub.lastGuid = w.guid; sub.lastPubTs = w.pubTs;
      saveSubs();
    }
    podcastStatus(feed.episodes.length ? '' :
      'البرنامج ده معندوش حلقات صوتية في الـRSS بتاعه دلوقتي / No audio episodes in this feed right now.');
    renderPodcastEpisodes(false);
  } catch (_) {
    if (P.detailShow !== show) return;
    podcastStatus('معرفناش نجيب حلقات البرنامج ده — اتأكد من النت وجرّب تاني / Could not load this show\'s episodes — check your connection and retry.', true);
  }
}
function closePodcastDetail() {
  P.detailShow = null;
  const d = $('podcastDetail');
  if (d) d.classList.add('hidden');
  const g = $('podcastGrid');
  if (g) g.classList.remove('hidden');
}
$('podcastBack').addEventListener('click', () => {
  closePodcastDetail();
  podcastStatus('');
  if (P.category === 'subscribed' && !P.query) loadPodcasts(false);
  else renderPodcasts();
});
function epDateLabel(ep) {
  if (!ep.pubTs) return '';
  try {
    return new Date(ep.pubTs).toLocaleDateString('ar-EG-u-nu-latn',
      { day: 'numeric', month: 'short', year: 'numeric' });
  } catch (_) { return new Date(ep.pubTs).toLocaleDateString('en-GB'); }
}
function renderPodcastEpisodes(append) {
  const list = $('podcastEpisodeList');
  if (!append) { list.innerHTML = ''; P.epShown = 0; }
  const end = Math.min(P.epShown + EP_PAGE, P.episodes.length);
  const frag = document.createDocumentFragment();
  for (let i = P.epShown; i < end; i++)
    frag.appendChild(episodeRowEl(P.detailShow, P.episodes[i], P.episodes));
  list.appendChild(frag);
  P.epShown = end;
  $('btnEpisodesMore').classList.toggle('hidden', P.epShown >= P.episodes.length);
}
$('btnEpisodesMore').addEventListener('click', () => renderPodcastEpisodes(true));
function episodeRowEl(show, ep, epList) {
  const key = POD.episodeKey(show.id, ep);
  const prog = podcastProgress[key];
  const resume = POD.resumePos(podcastProgress, key);
  const isCurrent = P.currentEp && P.currentShow &&
    P.currentShow.id === show.id && P.currentEp.guid === ep.guid;
  const row = document.createElement('button');
  row.className = 'episodeRow' + (isCurrent ? ' current' : '');
  row.dataset.epGuid = ep.guid;
  const dur = ep.duration || (prog && prog.dur) || 0;
  const pct = prog && prog.dur > 0 && !prog.finished
    ? Math.min(100, Math.round(prog.pos / prog.dur * 100)) : 0;
  row.innerHTML =
    '<span class="episodePlay">' + (isCurrent && !radioAudio.paused ? '⏸' : '▶') + '</span>' +
    '<span class="episodeBody">' +
      '<span class="episodeTitle" dir="auto">' + esc(ep.title) + '</span>' +
      (ep.description
        ? '<span class="episodeDesc" dir="auto">' + esc(ep.description) + '</span>' : '') +
      '<span class="episodeMeta">' + esc([epDateLabel(ep),
          dur ? fmtTime(dur) : ''].filter(Boolean).join(' · ')) +
        (prog && prog.finished ? ' · <span class="epDone">✓ سمعتها / Played</span>'
          : resume ? ' · <span class="epResume">▶ كمّل من ' + fmtTime(resume) + '</span>'
          : '') + '</span>' +
      (pct ? '<span class="episodeProgress"><span class="episodeProgressFill" style="width:' +
        pct + '%"></span></span>' : '') +
    '</span>';
  row.addEventListener('click', () => {
    if (isCurrent) togglePodcast();
    else playPodcast(show, ep, epList);
  });
  return row;
}
function paintEpisodeRows() {
  if (!P.detailShow || $('podcastDetail').classList.contains('hidden')) return;
  document.querySelectorAll('.episodeRow').forEach((row) => {
    const isCurrent = P.currentEp && P.currentShow &&
      P.currentShow.id === P.detailShow.id &&
      row.dataset.epGuid === P.currentEp.guid;
    row.classList.toggle('current', !!isCurrent);
    const icon = row.querySelector('.episodePlay');
    if (icon) icon.textContent = isCurrent && !radioAudio.paused ? '⏸' : '▶';
  });
}
$('podcastSubscribe').addEventListener('click', () => {
  if (P.detailShow) toggleSubscribe(P.detailShow);
});

// --- podcast playback (shared audio element + Player-A bar) -------------
function savePodcastProgress(finished) {
  if (!POD || !P.currentShow || !P.currentEp) return;
  const key = POD.episodeKey(P.currentShow.id, P.currentEp);
  podcastProgress = POD.recordProgress(podcastProgress, key, {
    pos: radioAudio.currentTime || 0,
    dur: isFinite(radioAudio.duration) ? radioAudio.duration
      : (P.currentEp.duration || 0),
    finished: !!finished,
    showId: P.currentShow.id, title: P.currentEp.title
  });
  saveProgress();
}
function playPodcast(show, ep, epList) {
  if (!show || !ep || !ep.url) return;
  stopPreview();
  if (!video.paused) video.pause(); // never two audios at once
  if (P.currentEp && (P.currentEp.guid !== ep.guid ||
      !P.currentShow || P.currentShow.id !== show.id))
    savePodcastProgress(false);
  stopRadioHls();
  clearTimeout(R.watchdog);
  R.current = null; R.list = []; R.failed = false;
  P.currentShow = show; P.currentEp = ep;
  P.epList = (epList && epList.length) ? epList.slice() : [ep];
  P.failed = false;
  const key = POD.episodeKey(show.id, ep);
  P.pendingResume = POD.resumePos(podcastProgress, key);
  P.pendingGuid = ep.guid;
  radioAudio.pause();
  radioAudio.removeAttribute('src');
  radioAudio.load();
  radioAudio.src = ep.url;
  radioAudio.playbackRate = P.speed;
  applyAudioVolume();
  $('radioBar').classList.remove('hidden');
  document.body.classList.add('radioOn');
  paintPodcastBar('loading');
  paintEpisodeRows();
  if (S.tab === 'radio') paintRadioCards();
  const p = radioAudio.play();
  if (p && p.catch) p.catch(() => { if (P.currentEp === ep) paintPodcastBar(); });
  clearTimeout(P.watchdog);
  P.watchdog = setTimeout(() => {
    if (P.currentEp === ep && radioAudio.paused && radioAudio.readyState < 3)
      podcastFailed();
  }, 25000);
  if (P.watchdog && P.watchdog.unref) P.watchdog.unref();
  setPodcastMediaSession(show, ep);
}
function togglePodcast() {
  if (!P.currentEp) return;
  if (radioAudio.paused) {
    if (P.failed || !radioAudio.src) {
      playPodcast(P.currentShow, P.currentEp, P.epList); return;
    }
    if (!video.paused) video.pause();
    paintPodcastBar('loading');
    const p = radioAudio.play();
    if (p && p.catch) p.catch(() => paintPodcastBar());
  } else {
    radioAudio.pause(); // pause handler saves the resume position
  }
}
// Feed order is newest-first: the NEXT episode chronologically is the
// one ABOVE in the list (index-1) — story series play in order.
function stepPodcast(delta) {
  if (!P.currentEp || !P.epList.length) return;
  const i = P.epList.findIndex((e) => e.guid === P.currentEp.guid);
  const next = P.epList[i - delta];
  if (next) playPodcast(P.currentShow, next, P.epList);
  else toast(delta > 0 ? 'دي أحدث حلقة / This is the newest episode'
                       : 'دي أول حلقة / This is the first episode');
}
function podcastFailed() {
  if (!P.currentEp) return;
  clearTimeout(P.watchdog);
  P.failed = true;
  savePodcastProgress(false);
  try { radioAudio.pause(); } catch (_) {}
  paintPodcastBar('error');
  toast('الحلقة دي مش بترد دلوقتي — دوس ▶ تاني أو اختار حلقة غيرها / This episode is not responding — press ▶ to retry or pick another.');
  paintEpisodeRows();
}
function paintPodcastBar(state) {
  const show = P.currentShow, ep = P.currentEp;
  if (!show || !ep) return;
  $('podcastSeekRow').classList.remove('hidden');
  document.querySelectorAll('.podcastOnly')
    .forEach((b) => b.classList.remove('hidden'));
  $('radioBarName').textContent = ep.title;
  $('radioBarMeta').textContent = state === 'loading'
    ? 'بيفتح… / Loading…'
    : state === 'error'
      ? 'مش بترد — ▶ للمحاولة تاني / Not responding — ▶ to retry'
      : '🎙️ ' + show.title;
  const img = $('radioBarImg');
  const art = ep.artwork || show.artwork || '';
  const src = art ? posterSrc(art) : '';
  if (img.dataset.src !== src) {
    img.dataset.src = src;
    img.style.visibility = src ? '' : 'hidden';
    img.onerror = () => { img.style.visibility = 'hidden'; };
    img.onload = () => { img.style.visibility = ''; };
    img.src = src;
  }
  $('radioPlayPause').textContent = radioAudio.paused ? '▶' : '⏸';
  $('radioBar').classList.toggle('playing', !radioAudio.paused);
  const sub = POD.isSubscribed(podcastSubs, show.id);
  $('radioFav').textContent = sub ? '★' : '☆';
  $('radioFav').classList.toggle('on', sub);
  $('radioFav').title = sub ? 'مشترك / Subscribed' : 'اشترك / Subscribe';
  $('radioMute').textContent = radioAudio.muted || R.volume === 0 ? '🔇' : '🔊';
  const vol = $('radioVolume');
  vol.value = R.volume; paintRange(vol);
  $('podcastSpeed').textContent = P.speed + '×';
  paintSleepButtons();
  paintPodcastSeek();
}
function paintPodcastSeek() {
  if (!P.currentEp) return;
  const d = radioAudio.duration, t = radioAudio.currentTime || 0;
  const known = isFinite(d) && d > 0;
  $('podcastTime').textContent = fmtTime(t);
  $('podcastRemain').textContent = known ? '-' + fmtTime(Math.max(0, d - t)) : '';
  if (known && !P.seeking) $('podcastSeek').value = Math.round(t / d * 1000);
  paintRange($('podcastSeek'));
}
function setPodcastMediaSession(show, ep) {
  try {
    if (!navigator.mediaSession || typeof MediaMetadata === 'undefined') return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: ep.title, artist: show.title, album: 'TunaTv Podcasts',
      artwork: (ep.artwork || show.artwork)
        ? [{ src: ep.artwork || show.artwork }] : []
    });
    navigator.mediaSession.setActionHandler('play', togglePodcast);
    navigator.mediaSession.setActionHandler('pause', togglePodcast);
    navigator.mediaSession.setActionHandler('previoustrack', () => stepPodcast(-1));
    navigator.mediaSession.setActionHandler('nexttrack', () => stepPodcast(1));
    navigator.mediaSession.setActionHandler('seekbackward', () => seekPodcastBy(-15));
    navigator.mediaSession.setActionHandler('seekforward', () => seekPodcastBy(30));
    navigator.mediaSession.setActionHandler('stop', stopRadio);
  } catch (_) {}
}
function seekPodcastBy(delta) {
  if (!P.currentEp) return;
  const d = radioAudio.duration;
  let t = (radioAudio.currentTime || 0) + delta;
  t = Math.max(0, isFinite(d) && d > 0 ? Math.min(d - 1, t) : t);
  try { radioAudio.currentTime = t; } catch (_) {}
  paintPodcastSeek();
}
$('podcastBack15').addEventListener('click', () => seekPodcastBy(-15));
$('podcastFwd30').addEventListener('click', () => seekPodcastBy(30));
$('podcastSpeed').addEventListener('click', () => {
  const steps = [1, 1.25, 1.5, 2, 0.75];
  P.speed = steps[(steps.indexOf(P.speed) + 1) % steps.length];
  store.set('podcastSpeed', P.speed);
  radioAudio.playbackRate = P.speed;
  $('podcastSpeed').textContent = P.speed + '×';
  toast('السرعة / Speed: ' + P.speed + '×');
});
$('podcastSeek').addEventListener('input', (e) => {
  P.seeking = true;
  const d = radioAudio.duration;
  if (isFinite(d) && d > 0)
    $('podcastTime').textContent = fmtTime(Number(e.target.value) / 1000 * d);
  paintRange(e.target);
});
$('podcastSeek').addEventListener('change', (e) => {
  const d = radioAudio.duration;
  if (isFinite(d) && d > 0) {
    try { radioAudio.currentTime = Number(e.target.value) / 1000 * d; } catch (_) {}
    savePodcastProgress(false);
  }
  P.seeking = false;
  paintPodcastSeek();
});
radioAudio.addEventListener('loadedmetadata', () => {
  if (!P.currentEp) return;
  if (P.pendingResume > 0 && P.pendingGuid === P.currentEp.guid) {
    try {
      radioAudio.currentTime = P.pendingResume;
      toast('▶ كمّلنا من ' + fmtTime(P.pendingResume) + ' / Resumed');
    } catch (_) {}
  }
  P.pendingResume = 0; P.pendingGuid = '';
  paintPodcastSeek();
});
radioAudio.addEventListener('timeupdate', () => {
  if (!P.currentEp) return;
  paintPodcastSeek();
  if (Date.now() - P.lastSave > 5000) {
    P.lastSave = Date.now();
    savePodcastProgress(false);
  }
});
radioAudio.addEventListener('ended', () => {
  if (!P.currentEp) return;
  savePodcastProgress(true);
  paintEpisodeRows();
  if (SLEEP.plan.mode === 'episode') {
    doSleepStop('💤 خلصت الحلقة — نوم هادي / Episode finished — sleep well');
    return;
  }
  const i = P.epList.findIndex((e) => e.guid === P.currentEp.guid);
  const next = P.epList[i - 1]; // next chronologically (newer in feed)
  if (next) {
    toast('▶ الحلقة اللي بعدها / Next episode');
    playPodcast(P.currentShow, next, P.epList);
  } else {
    paintPodcastBar();
    toast('خلصت أحدث حلقة / That was the newest episode');
  }
});
if (window.addEventListener)
  window.addEventListener('beforeunload', () => savePodcastProgress(false));

// ---------- Smart sleep (3.9.7): episode / minutes / clock, with fade ---
// One manager for podcast + radio + internal video. Volume fades over
// the last 30s (alerts-core fadeFactor); the user's own volume setting
// is never overwritten — the fade is a multiplier on top of it.
const SLEEP = {
  plan: { mode: 'off', minutes: 30, clock: '' },
  deadline: 0, timer: null, fade: 1, videoBase: null
};
function applyAudioVolume() {
  radioAudio.volume = Math.max(0, Math.min(1, (R.volume / 100) * SLEEP.fade));
}
function applyVideoVolume() {
  if (SLEEP.videoBase == null) return;
  video.volume = Math.max(0, Math.min(1, SLEEP.videoBase * SLEEP.fade));
}
function setSleep(plan, quiet) {
  if (!AC) return; // alerts-core always ships; guard keeps boot resilient
  SLEEP.plan = AC.normalizeSleepPlan(plan);
  SLEEP.deadline = AC.sleepDeadlineMs(SLEEP.plan, Date.now());
  SLEEP.fade = 1;
  applyAudioVolume(); applyVideoVolume(); // restore any previous fade first
  clearInterval(SLEEP.timer); SLEEP.timer = null;
  if (SLEEP.plan.mode !== 'off') {
    SLEEP.videoBase = video.volume;
    SLEEP.timer = setInterval(sleepTick, 500);
    if (SLEEP.timer && SLEEP.timer.unref) SLEEP.timer.unref();
    if (!quiet) toast(sleepToastText());
  } else {
    SLEEP.videoBase = null;
    if (!quiet) toast('🌙 وضع النوم مقفول / Sleep timer off');
  }
  paintSleepButtons();
  renderSleepPanel();
}
function sleepToastText() {
  const p = SLEEP.plan;
  if (p.mode === 'episode')
    return '🌙 هنوقف بعد الحلقة دي، والصوت هيوطى بالتدريج في آخرها';
  if (p.mode === 'minutes')
    return '🌙 هنوقف بعد ' + p.minutes + ' دقيقة، والصوت هيوطى بالتدريج قبلها';
  if (p.mode === 'clock')
    return '🌙 هنوقف الساعة ' + p.clock + '، والصوت هيوطى بالتدريج قبلها';
  return '';
}
function sleepRemainingMs() {
  const p = SLEEP.plan;
  if (p.mode === 'minutes' || p.mode === 'clock')
    return SLEEP.deadline - Date.now();
  if (p.mode === 'episode') {
    if (P.currentEp && !radioAudio.paused &&
        isFinite(radioAudio.duration) && radioAudio.duration > 0)
      return (radioAudio.duration - radioAudio.currentTime) * 1000;
    if (!video.paused && isFinite(video.duration) && video.duration > 0 &&
        !(S.playCtx && S.playCtx.live))
      return (video.duration - video.currentTime) * 1000;
    return Infinity; // waiting for an episode to play
  }
  return Infinity;
}
function sleepTick() {
  if (SLEEP.plan.mode === 'off') return;
  const remaining = sleepRemainingMs();
  if (remaining <= 0) {
    doSleepStop('💤 وضع النوم — وقفنا التشغيل / Sleep timer — paused');
    return;
  }
  const fade = AC.fadeFactor(remaining, AC.FADE_MS);
  if (Math.abs(fade - SLEEP.fade) > 0.01) {
    SLEEP.fade = fade;
    applyAudioVolume(); applyVideoVolume();
  }
  paintSleepStatus();
}
function doSleepStop(msg) {
  if (P.currentEp) savePodcastProgress(false);
  try { radioAudio.pause(); } catch (_) {}
  try { video.pause(); } catch (_) {}
  SLEEP.plan = { mode: 'off', minutes: 30, clock: '' };
  SLEEP.deadline = 0; SLEEP.fade = 1;
  clearInterval(SLEEP.timer); SLEEP.timer = null;
  applyAudioVolume(); applyVideoVolume();
  SLEEP.videoBase = null;
  if (msg) toast(msg);
  paintSleepButtons();
  renderSleepPanel();
  if (P.currentEp) paintPodcastBar(); else if (R.current) paintRadioBar();
}
function paintSleepButtons() {
  if (!AC) return;
  const label = AC.sleepLabel(SLEEP.plan);
  const bar = $('podcastSleepBar');
  if (bar) {
    bar.textContent = label;
    bar.classList.toggle('armed', SLEEP.plan.mode !== 'off');
  }
  const detailBtn = $('podcastSleepBtn');
  if (detailBtn) detailBtn.textContent =
    SLEEP.plan.mode === 'off' ? '🌙 نوم ذكي' : label + ' — نوم ذكي';
  const videoBtn = $('btnSleep');
  if (videoBtn) videoBtn.textContent =
    SLEEP.plan.mode === 'minutes' ? '🌙' + SLEEP.plan.minutes : label;
}
function paintSleepStatus() {
  const el = $('sleepStatus');
  if (!el || $('sleepPanel').classList.contains('hidden')) return;
  if (SLEEP.plan.mode === 'off') { el.textContent = ''; return; }
  const remaining = sleepRemainingMs();
  el.textContent = sleepToastText() +
    (isFinite(remaining) && remaining > 0
      ? ' — فاضل ' + fmtTime(Math.ceil(remaining / 1000)) : '');
}
function renderSleepPanel() {
  const wrap = $('sleepOptions');
  if (!wrap || !AC) return;
  const options = [
    { label: 'مقفول / Off', plan: { mode: 'off' } },
    { label: 'بعد الحلقة / End of episode', plan: { mode: 'episode' } },
    { label: '15 دقيقة', plan: { mode: 'minutes', minutes: 15 } },
    { label: '30 دقيقة', plan: { mode: 'minutes', minutes: 30 } },
    { label: '45 دقيقة', plan: { mode: 'minutes', minutes: 45 } },
    { label: '60 دقيقة', plan: { mode: 'minutes', minutes: 60 } }
  ];
  wrap.innerHTML = '';
  options.forEach((o) => {
    const b = document.createElement('button');
    const active = SLEEP.plan.mode === o.plan.mode &&
      (o.plan.mode !== 'minutes' || SLEEP.plan.minutes === o.plan.minutes);
    b.className = 'chipBtn' + (active ? ' active' : '');
    b.textContent = o.label;
    b.addEventListener('click', () => setSleep(o.plan));
    wrap.appendChild(b);
  });
  paintSleepStatus();
}
$('podcastSleepBtn').addEventListener('click', () => {
  $('sleepPanel').classList.toggle('hidden');
  renderSleepPanel();
});
$('sleepCustomApply').addEventListener('click', () => {
  const mins = Math.max(1, Math.min(600,
    parseInt($('sleepCustomMins').value, 10) || 20));
  $('sleepCustomMins').value = mins;
  setSleep({ mode: 'minutes', minutes: mins });
});
$('sleepClockApply').addEventListener('click', () => {
  const clock = $('sleepClock').value;
  if (!clock) { toast('اختار الساعة الأول / Pick a time first'); return; }
  setSleep({ mode: 'clock', clock });
});
$('podcastSleepBar').addEventListener('click', () => {
  // Quick cycle from the bar; clock/custom minutes live in the detail panel.
  const cycle = [{ mode: 'off' }, { mode: 'episode' },
    { mode: 'minutes', minutes: 15 }, { mode: 'minutes', minutes: 30 },
    { mode: 'minutes', minutes: 45 }, { mode: 'minutes', minutes: 60 }];
  const cur = cycle.findIndex((p) => p.mode === SLEEP.plan.mode &&
    (p.mode !== 'minutes' || p.minutes === SLEEP.plan.minutes));
  setSleep(cycle[(cur + 1) % cycle.length]);
});

// ---------- Notifications: new episodes + matches (3.9.7) ---------------
// Light background check: first run 90s after opening (never slows the
// start), then every 15 min; podcast feeds at most every 30 min, matches
// every 15 min, always sequential, and only when the user actually
// subscribed / followed something. Every alert fires exactly once
// (alerts-core de-dupe keys, persisted).
async function notifyUser(title, body, id) {
  if (window.tunaBridge && tunaBridge.notify) {
    try {
      const r = await tunaBridge.notify({ title, body, id: id || '' });
      if (r && r.ok) return true;
    } catch (_) {}
  }
  toast(title + (body ? ' — ' + body : ''));
  return false;
}
async function checkPodcastAlerts(force) {
  if (!POD || !ALERT.settings.episodes || !podcastSubs.length) return;
  if (!force && Date.now() - ALERT.lastPodCheck < 30 * 60 * 1000) return;
  ALERT.lastPodCheck = Date.now();
  let changed = false;
  for (const sub of podcastSubs.slice(0, 50)) {
    try {
      const feed = await fetchFeed(sub, true);
      if (!feed.episodes.length) continue;
      if (!sub.lastGuid && !sub.lastPubTs) {
        const w = POD.watermarkOf(feed.episodes);
        sub.lastGuid = w.guid; sub.lastPubTs = w.pubTs;
        changed = true;
        continue; // backlog never notifies
      }
      const fresh = POD.newEpisodes(sub, feed.episodes);
      if (fresh.length) {
        const newest = fresh[0];
        const key = AC.episodeAlertKey(sub.id, newest.guid);
        if (!AC.hasNotified(ALERT.notified, key)) {
          await notifyUser('🎙️ حلقة جديدة — ' + sub.title,
            newest.title, 'podcast:' + sub.id);
        }
        fresh.forEach((ep) => {
          ALERT.notified = AC.rememberNotified(
            ALERT.notified, AC.episodeAlertKey(sub.id, ep.guid));
        });
        const w = POD.watermarkOf(feed.episodes);
        sub.lastGuid = w.guid; sub.lastPubTs = w.pubTs;
        changed = true;
      }
    } catch (_) { /* one dead feed never blocks the rest */ }
  }
  if (changed) { saveSubs(); saveAlertState(); }
}
async function checkMatchAlerts(force) {
  if (!AC || !ALERT.settings.lead || !ALERT.teams.length) return;
  if (!force && Date.now() - ALERT.lastMatchCheck < 15 * 60 * 1000) return;
  ALERT.lastMatchCheck = Date.now();
  let changed = false;
  for (const team of ALERT.teams) {
    try {
      const data = await radioFetchJson(AC.teamNextEventsUrl(team.id));
      const events = AC.normalizeEvents(data && data.events);
      ALERT.nextMatches[team.id] = AC.nextMatch(events, Date.now());
      changed = true;
      const due = AC.dueMatchAlerts(events, Date.now(),
        ALERT.settings.lead, ALERT.notified);
      for (const ev of due) {
        const mins = Math.max(0, Math.round((ev.ts - Date.now()) / 60000));
        await notifyUser('⚽ ' + team.name + ' هيلعب ' +
          (mins > 0 ? 'كمان ' + mins + ' دقيقة' : 'دلوقتي'),
          ev.title + (ev.league ? ' · ' + ev.league : ''),
          'match:' + team.id);
        ALERT.notified = AC.rememberNotified(
          ALERT.notified, AC.matchAlertKey(ev.id, ALERT.settings.lead));
      }
    } catch (_) { /* free API hiccup: try again next cycle */ }
  }
  if (changed) { saveAlertState(); renderMyTeams(); }
}
async function runAlertChecks(force) {
  if (ALERT.checking) return;
  ALERT.checking = true;
  try {
    await checkPodcastAlerts(force);
    await checkMatchAlerts(force);
  } finally { ALERT.checking = false; }
}
const alertFirstTimer = setTimeout(() => runAlertChecks(false), 90000);
const alertTimer = setInterval(() => runAlertChecks(false), 15 * 60 * 1000);
// unref is a no-op in Electron; it only keeps Node test processes exitable.
[alertFirstTimer, alertTimer].forEach((t) => { if (t && t.unref) t.unref(); });
if (window.tunaBridge && tunaBridge.onNotifyClick) {
  tunaBridge.onNotifyClick((d) => {
    const id = String((d && d.id) || '');
    if (!S.mode) return; // not logged in: main already focused the window
    if (id.startsWith('podcast:')) {
      const sub = podcastSubs.find((s) => s.id === id.slice(8));
      show('appView');
      switchTab('podcasts').then(() => { if (sub) openPodcastShow(sub); });
    } else if (id.startsWith('match:')) {
      openSettings();
    }
  });
}

// --- Settings: notification toggles + my teams ---------------------------
function teamStatus(msg, isError) {
  const el = $('teamStatus');
  el.textContent = msg || '';
  el.classList.toggle('hidden', !msg);
  el.classList.toggle('streamError', !!isError);
}
function teamRowEl(team, actionLabel, onAction) {
  const row = document.createElement('div');
  row.className = 'teamRow';
  const next = ALERT.nextMatches[team.id];
  row.innerHTML =
    '<span class="teamBadge">⚽' + posterImgHtml(team.badge) + '</span>' +
    '<span class="teamBody"><span class="teamName" dir="auto">' +
      esc(team.name) + '</span>' +
      '<span class="cardMeta" dir="auto">' +
        esc([team.league, team.country].filter(Boolean).join(' · ')) + '</span>' +
      (next && actionLabel === 'remove'
        ? '<span class="teamNext">الماتش الجاي: ' + esc(next.title) + ' — ' +
          esc(new Date(next.ts).toLocaleString('ar-EG-u-nu-latn',
            { weekday: 'short', day: 'numeric', month: 'short',
              hour: 'numeric', minute: '2-digit' })) + '</span>'
        : '') +
    '</span>';
  const btn = document.createElement('button');
  btn.className = 'ghostBtn' + (actionLabel === 'remove' ? ' danger' : '');
  btn.textContent = actionLabel === 'remove' ? 'شيل / Remove' : '🔔 تابع / Follow';
  btn.addEventListener('click', onAction);
  row.appendChild(btn);
  return row;
}
function renderMyTeams() {
  const wrap = $('myTeams');
  if (!wrap) return;
  wrap.innerHTML = '';
  if (!ALERT.teams.length) {
    wrap.innerHTML = '<p class="meta">لسه مفيش فرق متابَعة — دوّر على فريقك ودوس «تابع» وهننبهك قبل ماتشاته / No teams followed yet.</p>';
    return;
  }
  ALERT.teams.forEach((team) => {
    wrap.appendChild(teamRowEl(team, 'remove', () => {
      const r = AC.toggleTeam(ALERT.teams, team);
      ALERT.teams = r.list;
      delete ALERT.nextMatches[team.id];
      saveAlertState();
      renderMyTeams();
      toast('اتشال ' + team.name + ' من فرقك');
    }));
  });
}
async function searchTeams() {
  const q = $('teamSearchInput').value.trim();
  if (!q) { teamStatus('اكتب اسم الفريق الأول / Type a team name first', true); return; }
  teamStatus('بيدوّر على الفرق… / Searching teams…');
  $('teamResults').innerHTML = '';
  try {
    const data = await radioFetchJson(AC.teamSearchUrl(q));
    const teams = AC.normalizeTeams(data && data.teams);
    if (!teams.length) {
      teamStatus('مفيش فريق بالاسم ده في TheSportsDB — جرّب الاسم بالإنجليزي (Al Ahly / Zamalek / Arsenal) / No team by that name — try the English name.', true);
      return;
    }
    teamStatus('');
    teams.forEach((team) => {
      $('teamResults').appendChild(teamRowEl(team, 'follow', () => {
        if (AC.isFollowed(ALERT.teams, team.id)) {
          toast(team.name + ' في فرقك أصلاً ✓');
          return;
        }
        const r = AC.toggleTeam(ALERT.teams, team);
        ALERT.teams = r.list;
        saveAlertState();
        renderMyTeams();
        toast('⚽ بتتابع ' + team.name + ' — هننبهك قبل الماتش بـ' +
          (ALERT.settings.lead || 30) + ' دقيقة');
        ALERT.lastMatchCheck = 0;
        runAlertChecks(true);
      }));
    });
  } catch (_) {
    teamStatus('معرفناش نوصل لـTheSportsDB دلوقتي — اتأكد من النت وجرّب تاني / Could not reach TheSportsDB — check your connection and retry.', true);
  }
}
$('teamSearchBtn').addEventListener('click', searchTeams);
$('teamSearchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); searchTeams(); }
});
$('setNotifyEpisodes').addEventListener('change', (e) => {
  ALERT.settings.episodes = e.target.value === 'on';
  saveAlertState();
  toast(ALERT.settings.episodes
    ? '🔔 تنبيهات الحلقات شغّالة' : 'تنبيهات الحلقات مقفولة');
  if (ALERT.settings.episodes) { ALERT.lastPodCheck = 0; runAlertChecks(true); }
});
$('setNotifyLead').addEventListener('change', (e) => {
  ALERT.settings.lead = Number(e.target.value) || 0;
  saveAlertState();
  toast(ALERT.settings.lead
    ? '⚽ تنبيه الماتش قبلها بـ' + ALERT.settings.lead + ' دقيقة'
    : 'تنبيهات الماتشات مقفولة');
  if (ALERT.settings.lead) { ALERT.lastMatchCheck = 0; runAlertChecks(true); }
});
$('setNotifyTest').addEventListener('click', async () => {
  const ok = await notifyUser('🔔 TunaTv',
    'ده تنبيه تجريبي — التنبيهات شغّالة ✓ / Test notification', 'test');
  if (ok) toast('اتبعت التنبيه التجريبي ✓');
});
$('setClearPodcast').addEventListener('click', () => {
  if (!confirm('Clear podcast subscriptions and episode positions? / نمسح اشتراكات البودكاست ومواضع الحلقات؟')) return;
  podcastSubs = []; podcastProgress = {};
  ALERT.notified = ALERT.notified.filter((k) => !k.startsWith('ep|'));
  saveSubs(); saveProgress(); saveAlertState();
  paintSubscribeButtons();
  if (S.tab === 'podcasts') loadPodcasts(false);
  toast('Cleared / اتمسح');
});



// ---------- Twitch / YouTube official embeds (3.9.8) ------------------
// Official embedded players ONLY (player.twitch.tv iframe, YouTube
// IFrame player): ads, login/age/region limits and DRM stay as each
// service serves them — no stream extraction, ad blocking or download.
// No API key: Twitch = known-channel cards + open-by-name; YouTube =
// paste a video/playlist link (official oEmbed title) or a UC channel
// link (official RSS latest videos); free-text search opens YouTube's
// official results in the system browser because YouTube blocks
// framing that page. Lazy: zero network/iframe/server at app open and
// on tab open (local cards; Twitch previews lazy-load in-tab only) —
// the loopback embed host (main process) starts on first play, because
// file:// is refused by both players (parent mismatch / Error 153).
const EMB = window.TunaEmbedCore || null;
const TW = {
  category: 'all', query: '', previewBust: 0, current: null,
  favorites: store.get('twitchFavorites', []),
  recent: store.get('twitchRecent', [])
};
const YT = {
  category: 'all', query: '', current: null, externalUrl: '',
  feed: [], feedTitle: '', feedChannelId: '',
  favorites: store.get('youtubeFavorites', []),
  recent: store.get('youtubeRecent', [])
};
let embedHostBase = '';

function embedStatus(service, msg, isError) {
  const el = $(service + 'Status');
  el.textContent = msg || '';
  el.classList.toggle('hidden', !msg);
  el.classList.toggle('streamError', !!isError);
}
async function ensureEmbedHost() {
  if (embedHostBase) return embedHostBase;
  if (!window.tunaBridge || !window.tunaBridge.embedHost)
    throw new Error('embed-host-unavailable');
  const r = await window.tunaBridge.embedHost();
  if (!r || !r.ok || !r.base) throw new Error('embed-host-unavailable');
  embedHostBase = r.base;
  return embedHostBase;
}
// Removing the iframe is what actually stops playback + network; called
// on tab switch, view switch (show), logout and the Close button, so an
// embed never keeps playing hidden behind another screen.
function stopEmbed(service) {
  try {
    const wrap = $(service + 'FrameWrap');
    if (wrap) wrap.innerHTML = '';
    const panel = $(service + 'Player');
    if (panel) panel.classList.add('hidden');
    if (service === 'twitch') TW.current = null;
    if (service === 'youtube') YT.current = null;
    document.querySelectorAll('#' + service + 'Grid .embedCard.current')
      .forEach((c) => c.classList.remove('current'));
  } catch (_) {}
}
function stopEmbeds() { stopEmbed('twitch'); stopEmbed('youtube'); }
function pauseAudioForEmbed() {
  // One sound at a time: radio/podcast pauses (its pause listener saves
  // the podcast position), the official player takes over.
  try { if (radioAudio && !radioAudio.paused) radioAudio.pause(); } catch (_) {}
}
async function mountEmbed(service, query) {
  const base = await ensureEmbedHost();
  const wrap = $(service + 'FrameWrap');
  wrap.innerHTML = '';
  const frame = document.createElement('iframe');
  frame.src = base + '/embed?' + query;
  frame.title = service === 'twitch' ? 'Twitch player' : 'YouTube player';
  frame.setAttribute('allow',
    'autoplay; fullscreen; picture-in-picture; encrypted-media');
  frame.setAttribute('allowfullscreen', '');
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  wrap.appendChild(frame);
  $(service + 'Player').classList.remove('hidden');
  $(service + 'Player').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function paintEmbedFavButtons() {
  if (!EMB) return;
  document.querySelectorAll('[data-twitch-fav]').forEach((b) => {
    const on = EMB.isFavorite(TW.favorites, b.dataset.twitchFav);
    b.textContent = on ? '★' : '☆';
    b.classList.toggle('on', on);
  });
  document.querySelectorAll('[data-youtube-fav]').forEach((b) => {
    const on = EMB.isFavorite(YT.favorites, b.dataset.youtubeFav);
    b.textContent = on ? '★' : '☆';
    b.classList.toggle('on', on);
  });
  const tf = $('twitchPlayerFav');
  if (tf) {
    const on = !!(TW.current && EMB.isFavorite(TW.favorites, TW.current.key));
    tf.textContent = on ? '★' : '☆';
    tf.classList.toggle('on', on);
  }
  const yf = $('youtubePlayerFav');
  if (yf) {
    const on = !!(YT.current && EMB.isFavorite(YT.favorites, YT.current.key));
    yf.textContent = on ? '★' : '☆';
    yf.classList.toggle('on', on);
  }
}
function toggleEmbedFavorite(service, item) {
  if (!EMB || !item) return;
  const state = service === 'twitch' ? TW : YT;
  const r = EMB.toggleFavorite(state.favorites, item, 60);
  state.favorites = r.list;
  store.set(service + 'Favorites', state.favorites);
  toast(r.added ? '⭐ اتحفظت في المفضلة / Saved to favorites'
                : 'اتشالت من المفضلة / Removed from favorites');
  paintEmbedFavButtons();
  if (S.tab === service &&
      (state.category === 'favorites' || state.category === 'all'))
    (service === 'twitch' ? renderTwitch : renderYoutube)();
}

// --- Twitch cards / player ---
function renderTwitchCats() {
  const wrap = $('twitchCats');
  wrap.innerHTML = '';
  if (!EMB) return;
  EMB.TWITCH_CATEGORIES.forEach((c) => {
    const b = document.createElement('button');
    b.className = 'radioCat' + (TW.category === c.id ? ' active' : '');
    b.textContent = c.label;
    b.addEventListener('click', () => {
      if (TW.category === c.id) return;
      TW.category = c.id;
      renderTwitchCats();
      renderTwitch();
      $('content').scrollTop = 0;
    });
    wrap.appendChild(b);
  });
}
function twitchList() {
  if (!EMB) return [];
  let list;
  if (TW.category === 'favorites') list = TW.favorites.slice();
  else if (TW.category === 'recent') list = TW.recent.slice();
  else {
    const seen = {};
    list = [];
    TW.favorites.concat(TW.recent,
      EMB.TWITCH_CHANNELS.map((c) => EMB.twitchItem(c)))
      .forEach((ch) => {
        if (seen[ch.login]) return;
        seen[ch.login] = 1;
        if (TW.category === 'all' || (ch.cats || []).includes(TW.category))
          list.push(ch);
      });
  }
  const q = norm(TW.query);
  return q ? list.filter((ch) =>
    norm(ch.name + ' ' + ch.login).includes(q)) : list;
}
function renderTwitch() {
  const grid = $('twitchGrid');
  grid.innerHTML = '';
  if (!EMB) {
    embedStatus('twitch',
      'Twitch مش متاح في النسخة دي / Twitch is unavailable in this build.', true);
    return;
  }
  const list = twitchList();
  embedStatus('twitch', list.length ? '' :
    TW.category === 'favorites'
      ? 'لسه معندكش قنوات Twitch مفضلة — دوس ☆ على أي قناة / No Twitch favorites yet — tap ☆ on any channel.'
      : TW.category === 'recent'
        ? 'لسه مفتحتش أي قناة Twitch / No recent Twitch channels yet.'
        : 'مفيش قناة بالاسم ده في الكروت — اكتب اسمها فوق وافتحها على طول / Not in the cards — type its name above to open it.');
  const frag = document.createDocumentFragment();
  list.forEach((ch) => frag.appendChild(twitchCardEl(ch)));
  grid.appendChild(frag);
  paintEmbedFavButtons();
}
function twitchCardEl(ch) {
  const item = EMB.twitchItem(ch);
  const isCurrent = !!(TW.current && TW.current.login === ch.login);
  const card = document.createElement('div');
  card.className = 'embedCard' + (isCurrent ? ' current' : '');
  const main = document.createElement('button');
  main.className = 'embedCardMain';
  main.innerHTML =
    '<span class="embedThumb"><span class="embedThumbFallback">' +
      esc((ch.name || ch.login).charAt(0).toUpperCase()) + '</span>' +
      '<span class="chip">TWITCH</span>' +
      '<span class="quickPlay">▶</span></span>' +
    '<span class="cardTitle" dir="auto">' + esc(ch.name || ch.login) + '</span>' +
    '<span class="cardMeta">twitch.tv/' + esc(ch.login) + '</span>';
  const preview = EMB.twitchPreviewUrl(ch.login);
  if (preview) {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.src = preview + (TW.previewBust ? '?t=' + TW.previewBust : '');
    img.addEventListener('load', () => img.classList.add('posterLoaded'));
    img.addEventListener('error', () => img.remove());
    main.querySelector('.embedThumb').appendChild(img);
  }
  main.addEventListener('click', () => playTwitch(item));
  const fav = document.createElement('button');
  fav.className = 'radioFavBtn';
  fav.dataset.twitchFav = item.key;
  fav.title = 'Favorite / مفضلة';
  fav.textContent = '☆';
  fav.addEventListener('click', () => toggleEmbedFavorite('twitch', item));
  card.appendChild(main);
  card.appendChild(fav);
  return card;
}
async function playTwitch(item) {
  if (!EMB || !item) return;
  TW.current = item;
  TW.recent = EMB.pushRecent(TW.recent, item, 30);
  store.set('twitchRecent', TW.recent);
  pauseAudioForEmbed();
  $('twitchPlayerTitle').textContent =
    (item.name || item.login) + ' · twitch.tv/' + item.login;
  embedStatus('twitch', 'بيفتح مشغّل Twitch الرسمي… / Opening the official Twitch player…');
  renderTwitch();
  try {
    await mountEmbed('twitch',
      'service=twitch&channel=' + encodeURIComponent(item.login));
    embedStatus('twitch', '');
  } catch (_) {
    embedStatus('twitch',
      'معرفناش نفتح المشغّل المدمج — جرّب زرار ↗ Twitch لفتح القناة رسمياً / Could not start the embedded player — use ↗ Twitch to open the channel officially.', true);
    $('twitchPlayer').classList.remove('hidden');
  }
  paintEmbedFavButtons();
}
$('twitchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!EMB) return;
  const login = EMB.normalizeTwitchLogin($('twitchInput').value);
  if (!login) {
    embedStatus('twitch',
      'اكتب اسم قناة Twitch صح أو لينكها (حروف وأرقام و_ بس) / Type a valid Twitch channel name or link.', true);
    return;
  }
  const known = EMB.TWITCH_CHANNELS.find((c) => c.login === login);
  playTwitch(EMB.twitchItem(known || { login, name: login, cats: [] }));
});
$('twitchPlayerClose').addEventListener('click', () => stopEmbed('twitch'));
$('twitchPlayerFav').addEventListener('click', () =>
  toggleEmbedFavorite('twitch', TW.current));
$('twitchPlayerExternal').addEventListener('click', () => {
  if (EMB && TW.current && window.tunaBridge)
    window.tunaBridge.openExternal(EMB.twitchChannelUrl(TW.current.login));
});

// --- YouTube cards / player ---
function renderYoutubeCats() {
  const wrap = $('youtubeCats');
  wrap.innerHTML = '';
  if (!EMB) return;
  const cats = [
    { id: 'all', label: 'الكل / All' },
    { id: 'favorites', label: '⭐ مفضلتي / My YouTube' },
    { id: 'recent', label: '🕘 آخر فيديوهات / Recent' }
  ];
  if (YT.feed.length)
    cats.push({ id: 'feed', label: '📺 ' + (YT.feedTitle || 'Channel') });
  cats.forEach((c) => {
    const b = document.createElement('button');
    b.className = 'radioCat' + (YT.category === c.id ? ' active' : '');
    b.textContent = c.label;
    b.addEventListener('click', () => {
      if (YT.category === c.id) return;
      YT.category = c.id;
      renderYoutubeCats();
      renderYoutube();
      $('content').scrollTop = 0;
    });
    wrap.appendChild(b);
  });
}
function youtubeList() {
  let list;
  if (YT.category === 'favorites') list = YT.favorites.slice();
  else if (YT.category === 'recent') list = YT.recent.slice();
  else if (YT.category === 'feed') list = YT.feed.slice();
  else {
    const seen = {};
    list = [];
    YT.favorites.concat(YT.recent, YT.feed).forEach((it) => {
      if (!it || seen[it.key]) return;
      seen[it.key] = 1;
      list.push(it);
    });
  }
  const q = norm(YT.query);
  return q ? list.filter((it) =>
    norm(it.title + ' ' + (it.author || '')).includes(q)) : list;
}
function renderYoutube() {
  const grid = $('youtubeGrid');
  grid.innerHTML = '';
  if (!EMB) {
    embedStatus('youtube',
      'YouTube مش متاح في النسخة دي / YouTube is unavailable in this build.', true);
    return;
  }
  const list = youtubeList();
  const title = $('youtubeGridTitle');
  const heading = YT.category === 'feed' && YT.feedTitle
    ? '📺 أحدث فيديوهات ' + YT.feedTitle + ' / Latest from ' + YT.feedTitle
    : '';
  title.textContent = heading;
  title.classList.toggle('hidden', !heading);
  if (!list.length && !YT.externalUrl)
    embedStatus('youtube', YT.category === 'favorites'
      ? 'لسه معندكش فيديوهات YouTube مفضلة — الصق لينك فيديو فوق ودوس ☆ / No YouTube favorites yet — paste a video link above and tap ☆.'
      : 'الصق لينك فيديو أو بلاي ليست فوق وهيشتغل هنا، أو ابحث بالكلام / Paste a video or playlist link above to play it here, or search by words.');
  else if (list.length) embedStatus('youtube', '');
  const frag = document.createDocumentFragment();
  list.forEach((it) => frag.appendChild(youtubeCardEl(it)));
  grid.appendChild(frag);
  paintEmbedFavButtons();
}
function youtubeCardEl(it) {
  const isCurrent = !!(YT.current && YT.current.key === it.key);
  const card = document.createElement('div');
  card.className = 'embedCard' + (isCurrent ? ' current' : '');
  const main = document.createElement('button');
  main.className = 'embedCardMain';
  main.innerHTML =
    '<span class="embedThumb"><span class="embedThumbFallback">▶</span>' +
      '<span class="chip">YOUTUBE</span>' +
      '<span class="quickPlay">▶</span></span>' +
    '<span class="cardTitle" dir="auto">' + esc(it.title) + '</span>' +
    (it.author
      ? '<span class="cardMeta" dir="auto">' + esc(it.author) + '</span>' : '');
  if (it.thumb) {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.src = it.thumb;
    img.addEventListener('load', () => img.classList.add('posterLoaded'));
    img.addEventListener('error', () => img.remove());
    main.querySelector('.embedThumb').appendChild(img);
  }
  main.addEventListener('click', () => playYoutube(it));
  const fav = document.createElement('button');
  fav.className = 'radioFavBtn';
  fav.dataset.youtubeFav = it.key;
  fav.title = 'Favorite / مفضلة';
  fav.textContent = '☆';
  fav.addEventListener('click', () => toggleEmbedFavorite('youtube', it));
  card.appendChild(main);
  card.appendChild(fav);
  return card;
}
async function playYoutube(item) {
  if (!EMB || !item) return;
  YT.current = item;
  YT.recent = EMB.pushRecent(YT.recent, item, 30);
  store.set('youtubeRecent', YT.recent);
  pauseAudioForEmbed();
  $('youtubePlayerTitle').textContent = item.title || 'YouTube';
  embedStatus('youtube', 'بيفتح مشغّل YouTube الرسمي… / Opening the official YouTube player…');
  renderYoutube();
  try {
    const q = new URLSearchParams({ service: 'youtube' });
    if (item.videoId) q.set('v', item.videoId);
    if (item.listId) q.set('list', item.listId);
    await mountEmbed('youtube', q.toString());
    embedStatus('youtube', '');
  } catch (_) {
    embedStatus('youtube',
      'معرفناش نفتح المشغّل المدمج — جرّب زرار ↗ YouTube لفتح الفيديو رسمياً / Could not start the embedded player — use ↗ YouTube to open it officially.', true);
    $('youtubePlayer').classList.remove('hidden');
  }
  paintEmbedFavButtons();
}
async function loadYoutubeFeed(channelId) {
  if (!EMB) return;
  embedStatus('youtube', 'بيجيب أحدث فيديوهات القناة من RSS الرسمي… / Loading the channel’s latest videos…');
  try {
    const xml = await fetchTextT(EMB.youtubeFeedUrl(channelId), 20000);
    const feed = EMB.parseYoutubeFeed(xml);
    if (!feed.videos.length) throw new Error('empty-feed');
    YT.feed = feed.videos;
    YT.feedTitle = feed.channelTitle || 'YouTube channel';
    YT.feedChannelId = channelId;
    YT.category = 'feed';
    YT.externalUrl = '';
    $('youtubeExternal').classList.add('hidden');
    embedStatus('youtube', '');
    renderYoutubeCats();
    renderYoutube();
  } catch (_) {
    embedStatus('youtube',
      'معرفناش نجيب فيديوهات القناة دي — اتأكد إن اللينك فيه UC… والنت شغال / Could not load this channel — check the UC… link and your connection.', true);
  }
}
function youtubeExternalOffer(url, msg) {
  YT.externalUrl = url;
  $('youtubeExternal').classList.toggle('hidden', !url);
  embedStatus('youtube', msg);
}
$('youtubeExternal').addEventListener('click', () => {
  if (YT.externalUrl && window.tunaBridge)
    window.tunaBridge.openExternal(YT.externalUrl);
});
$('youtubeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!EMB) return;
  const found = EMB.classifyYoutubeInput($('youtubeInput').value);
  if (found.kind === 'empty') return;
  if (found.kind === 'video') {
    YT.externalUrl = '';
    $('youtubeExternal').classList.add('hidden');
    embedStatus('youtube', 'بيجيب عنوان الفيديو من YouTube… / Fetching the video title…');
    let item = null;
    try {
      const data = await radioFetchJson(EMB.youtubeOembedUrl(found.videoId));
      item = EMB.parseOembed(data, found.videoId);
    } catch (_) { item = null; }
    if (!item) {
      // oEmbed refuses private/embedding-disabled videos (and plain
      // network failures look the same): still try the official
      // player, which reports the real reason itself.
      item = { key: 'v:' + found.videoId, videoId: found.videoId,
        listId: found.listId || '', title: 'YouTube · ' + found.videoId,
        author: '', thumb: EMB.youtubeThumbUrl(found.videoId) };
      toast('معرفناش نجيب العنوان (ممكن الفيديو خاص أو التضمين مقفول) — بنجرّب المشغّل الرسمي');
    } else if (found.listId) {
      item = Object.assign({}, item, { listId: found.listId });
    }
    playYoutube(item);
    return;
  }
  if (found.kind === 'playlist') {
    YT.externalUrl = '';
    $('youtubeExternal').classList.add('hidden');
    playYoutube(EMB.playlistItem(found.listId));
    return;
  }
  if (found.kind === 'channel') { loadYoutubeFeed(found.channelId); return; }
  if (found.kind === 'handle') {
    youtubeExternalOffer(EMB.youtubeHandleUrl(found.handle),
      'تحويل @' + found.handle + ' لقناة محتاج مفتاح YouTube API، فافتح القناة رسمياً من الزرار تحت، أو الصق لينك فيديو/قناة فيه UC… وهيشتغل هنا. / Resolving a handle needs a YouTube API key — open the channel officially below, or paste a video / UC… channel link to play here.');
    return;
  }
  youtubeExternalOffer(EMB.youtubeSearchUrl(found.query),
    'يوتيوب بيمنع تضمين صفحة نتائج البحث، فالنتائج الرسمية هتفتح في متصفحك من الزرار تحت — انسخ لينك الفيديو اللي يعجبك والصقه هنا وهيشتغل جوه التطبيق. / YouTube blocks framing its results page, so official results open in your browser — copy a video link back here to play it in the app.');
});
$('youtubePlayerClose').addEventListener('click', () => stopEmbed('youtube'));
$('youtubePlayerFav').addEventListener('click', () =>
  toggleEmbedFavorite('youtube', YT.current));
$('youtubePlayerExternal').addEventListener('click', () => {
  if (EMB && YT.current && window.tunaBridge)
    window.tunaBridge.openExternal(EMB.youtubeWatchUrl(YT.current));
});
$('setClearEmbed').addEventListener('click', () => {
  if (!confirm('Clear Twitch & YouTube favorites and recent? / نمسح مفضلة وآخر Twitch وYouTube؟')) return;
  TW.favorites = []; TW.recent = []; YT.favorites = []; YT.recent = [];
  store.set('twitchFavorites', []); store.set('twitchRecent', []);
  store.set('youtubeFavorites', []); store.set('youtubeRecent', []);
  paintEmbedFavButtons();
  if (S.tab === 'twitch') renderTwitch();
  if (S.tab === 'youtube') renderYoutube();
  toast('Cleared / اتمسح');
});


// ---------- Live channel preview (conservative: one muted player) ----------
// Fixed 16:9 box, object-fit:cover (no stretch). Starts only after the
// pointer/focus rests 900ms on a Live card; stops on leave/blur/tab/play.
let previewTimer = null, previewHls = null, previewKey = null;
function schedulePreview(item) {
  if (!item || item.type !== 'live' || S.playCtx) return;
  if (!$('playerView').classList.contains('hidden')) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => startPreview(item), 900);
}
function cancelPreview(item) {
  clearTimeout(previewTimer);
  if (!item || previewKey === item.key) stopPreview();
}
function startPreview(item) {
  const url = itemUrl(item);
  const ext = ((url.split('?')[0].match(/\.([a-z0-9]+)$/i) || [])[1] || '').toLowerCase();
  if (['mkv', 'avi', 'wmv', 'flv', 'ts', 'm2ts', 'mpd'].includes(ext)) return;
  stopPreview();
  previewKey = item.key;
  const box = $('channelPreview'), pv = $('previewVideo');
  $('previewLabel').textContent = '📺 ' + item.title;
  box.classList.remove('hidden');
  pv.muted = true;
  if ((ext === 'm3u8' || !ext) && window.Hls && Hls.isSupported()) {
    previewHls = new Hls({ enableWorker: true, maxBufferLength: 10,
                           capLevelToPlayerSize: true });
    previewHls.loadSource(url);
    previewHls.attachMedia(pv);
    previewHls.on(Hls.Events.ERROR, (_e, d) => { if (d && d.fatal) stopPreview(); });
  } else {
    pv.src = url;
  }
  pv.play().catch(() => {});
}
function stopPreview() {
  clearTimeout(previewTimer);
  previewKey = null;
  if (previewHls) { try { previewHls.destroy(); } catch (_) {} previewHls = null; }
  const pv = $('previewVideo'), box = $('channelPreview');
  if (pv) { try { pv.pause(); pv.removeAttribute('src'); pv.load(); } catch (_) {} }
  if (box) box.classList.add('hidden');
}
$('content').addEventListener('scroll', () => stopPreview(), { passive: true });

// ---------- settings ----------
const SETTINGS = Object.assign(
  { mpvPref: 'mpv', skipSecs: 85, theme: 'default', outfit: 'auto' },
  store.get('settings', {}));
function saveSettings() { store.set('settings', SETTINGS); }
// Themes live in theme-core.js (classic six unchanged + four character
// themes). Applying one only sets CSS variables + data-theme: instant,
// saved immediately, and the intro/mascot outfit follow the same vars.
const THEMES = TC ? TC.THEMES : {
  default: { label: '⭐ Default', group: 'classic',
    a: '#E50914', d: '#C40818', l: '#FF4655' }
};
function applyTheme() {
  if (TC) {
    const before = SETTINGS.theme;
    SETTINGS.theme = TC.applyTo(document.documentElement, SETTINGS.theme);
    // Migrate a saved choice whose theme no longer exists (or any
    // unknown id) to the default theme and persist it once, so the
    // stored setting itself is clean from the first launch on.
    if (SETTINGS.theme !== before) saveSettings();
    return;
  }
  if (!THEMES[SETTINGS.theme]) { SETTINGS.theme = 'default'; saveSettings(); }
  const t = THEMES[SETTINGS.theme] || THEMES.default;
  const r = document.documentElement.style;
  r.setProperty('--accent', t.a); r.setProperty('--accent-dark', t.d);
  r.setProperty('--accent-light', t.l);
}
function pickTheme(k) {
  SETTINGS.theme = TC ? TC.resolve(k) : k;
  saveSettings();       // saved instantly, survives restart
  applyTheme();         // CSS variables only — no reload, no repaint cost
  applyOutfit();        // Tuna wears this theme's outfit (or classic outfit)
  openSettings();       // refresh selected states + note
  replayIntro();        // show this theme's intro + slogan right away
}
function renderThemePickers() {
  const classicEl = $('setThemes'), aotEl = $('setAotThemes');
  const note = $('themeNote');
  if (classicEl) {
    classicEl.innerHTML = '';
    (TC ? TC.CLASSIC_IDS : Object.keys(THEMES)).forEach((k) => {
      const t = THEMES[k];
      const b = document.createElement('button');
      b.className = 'chipBtn' + (k === SETTINGS.theme ? ' active' : '');
      b.innerHTML = '<span class="swatch" style="background:linear-gradient(' +
        '135deg,' + t.a + ',' + t.l + ')"></span>' +
        '<span class="themeName">' + esc(t.label) + '</span>';
      b.addEventListener('click', () => pickTheme(k));
      classicEl.appendChild(b);
    });
  }
  if (aotEl && TC) {
    aotEl.innerHTML = '';
    TC.AOT_IDS.forEach((k) => {
      const t = THEMES[k];
      const card = document.createElement('button');
      card.className = 'aotCard' + (k === SETTINGS.theme ? ' active' : '');
      card.dataset.theme = k;
      card.style.setProperty('--card-accent', t.a);
      card.title = t.label + ' / ' + t.labelAr + ' — ' + t.slogan;
      card.innerHTML = '<span class="cardGlow"></span>' +
        '<span class="mascotWrap"><img src="' + t.mascot + '" alt="" ' +
        'loading="lazy"></span>' +
        '<span class="themeName">' + esc(t.label) + '</span>' +
        '<span class="cardAr">' + esc(t.labelAr) + '</span>' +
        '<span class="cardSlogan">' + esc(t.slogan) + '</span>';
      card.addEventListener('click', () => pickTheme(k));
      aotEl.appendChild(card);
    });
  }
  if (note) {
    const t = THEMES[SETTINGS.theme] || THEMES.default;
    note.textContent = (t.group === 'aot')
      ? 'الثيم الحالي: ' + t.labelAr + ' — ' + t.slogan +
        ' الاختيار محفوظ وبيتطبق فوراً، والانترو الجاي باسمه وسلوجانه.'
      : 'الثيم الحالي كلاسيك — اختار شخصية من فوق وتونة هتلبس أوتفيتها ' +
        'والانترو هيبقى باسمها وسلوجانها. الاختيار محفوظ وبيتطبق فوراً.';
  }
}
const OUTFITS = {
  auto:    { label: '🐾 Auto',    img: null },
  classic: { label: '🐱 Classic', img: '../assets/tuna.png' },
  ramadan: { label: '🌙 Ramadan', img: '../assets/tuna-ramadan.png' },
  winter:  { label: '❄ Winter',  img: '../assets/tuna-winter.png' },
  summer:  { label: '☀ Summer',  img: '../assets/tuna-summer.png' },
  movie:   { label: '🎬 Movie',   img: '../assets/tuna-movie.png' }
};
function autoOutfitImg() {
  const now = new Date();
  const ramadanWindows = [['2026-02-18','2026-03-19'],['2027-02-08','2027-03-08'],['2028-01-28','2028-02-25']];
  const inRamadan = ramadanWindows.some(([a, b]) =>
    now >= new Date(a + 'T00:00:00') && now <= new Date(b + 'T23:59:59'));
  return inRamadan ? '../assets/tuna-ramadan.png' : '../assets/tuna.png';
}
function applyOutfit() {
  const theme = THEMES[SETTINGS.theme];
  const o = OUTFITS[SETTINGS.outfit] || OUTFITS.auto;
  const img = (theme && theme.mascot) || o.img || autoOutfitImg();
  $('loginCat').src = img; $('railCat').src = img;
  const brandCat = $('brandCat'); if (brandCat) brandCat.src = img;
}
function chipRow(el, options, current, onPick) {
  el.innerHTML = '';
  Object.keys(options).forEach((k) => {
    const b = document.createElement('button');
    b.className = 'chipBtn' + (k === current ? ' active' : '');
    b.textContent = options[k].label;
    b.addEventListener('click', () => { onPick(k); });
    el.appendChild(b);
  });
}
function maskUser(u) {
  u = String(u || '');
  return u.length <= 2 ? (u ? '••' : '—') : u.slice(0, 2) + '•••' + u.slice(-1);
}
function openSettings() {
  let host = '—';
  try { host = S.server ? new URL(S.server).host : (S.mode === 'm3u' ? 'M3U playlist' : '—'); } catch (_) {}
  $('setServer').textContent = host;
  $('setUser').textContent = S.mode === 'm3u' ? '—' : maskUser(S.user);
  $('setMpvPref').value = SETTINGS.mpvPref;
  $('setSkipSecs').value = SETTINGS.skipSecs;
  renderThemePickers();
  chipRow($('setOutfits'), OUTFITS, SETTINGS.outfit, (k) => {
    SETTINGS.outfit = k; saveSettings(); applyOutfit(); openSettings();
  });
  $('setNotifyEpisodes').value = ALERT.settings.episodes ? 'on' : 'off';
  $('setNotifyLead').value = String(ALERT.settings.lead || 0);
  renderMyTeams();
  if (ALERT.teams.length &&
      Date.now() - ALERT.lastMatchCheck > 15 * 60 * 1000)
    runAlertChecks(false); // refresh next-match lines, throttled inside
  show('settingsView');
}
$('btnSettings').addEventListener('click', openSettings);
const previewIntroBtn = $('setPreviewIntro');
if (previewIntroBtn) previewIntroBtn.addEventListener('click', replayIntro);
$('settingsBack').addEventListener('click', () => show('appView'));
$('setMpvPref').addEventListener('change', (e) => {
  SETTINGS.mpvPref = e.target.value; saveSettings(); toast('Saved / اتحفظ');
});
$('setSkipSecs').addEventListener('change', (e) => {
  SETTINGS.skipSecs = Math.min(300, Math.max(5, parseInt(e.target.value, 10) || 85));
  e.target.value = SETTINGS.skipSecs; saveSettings(); toast('Saved / اتحفظ');
});
$('setRefresh').addEventListener('click', () => { show('appView'); $('btnRefresh').click(); });
$('setLogout').addEventListener('click', () => $('btnLogout').click());
$('setClearPos').addEventListener('click', () => {
  if (!confirm('Clear Continue Watching positions? / نمسح كمّل مشاهدة؟')) return;
  S.positions = {}; store.set('positions', {}); toast('Cleared / اتمسح');
});
$('setClearFav').addEventListener('click', () => {
  if (!confirm('Clear all favorites? / نمسح المفضلة كلها؟')) return;
  S.favorites = []; store.set('favorites', []); toast('Cleared / اتمسح');
});
applyTheme();
applyOutfit();

// ---------- in-app updates ----------
let lastUpdateInfo = null;
function setUpdateStatus(text) { const el = $('updateStatus'); if (el) el.textContent = text; }
function showUpdateDialog(info) {
  lastUpdateInfo = info;
  $('updateText').textContent = 'TunaTv ' + info.version + (info.notes ? ' — ' + info.notes : '');
  $('updateError').classList.add('hidden');
  $('updateManual').classList.add('hidden');
  $('updateProgressWrap').classList.add('hidden');
  $('updateNow').disabled = false;
  $('updateNow').textContent = 'حدّث دلوقتي';
  $('updateOverlay').classList.remove('hidden');
  $('updateNow').focus();
}
async function checkForUpdates(manual) {
  if (!window.tunaBridge || !tunaBridge.checkUpdate) return;
  if (manual) setUpdateStatus('Updates / التحديثات: بيدوّر…');
  try {
    const r = await tunaBridge.checkUpdate();
    if (r && r.ok && r.available) {
      setUpdateStatus('Updates / التحديثات: فيه نسخة ' + r.version + ' جديدة ⬇');
      showUpdateDialog(r);
    } else if (r && r.ok) {
      setUpdateStatus('Updates / التحديثات: إنت على أحدث نسخة (' + r.current + ') ✓');
      if (manual) toast('إنت على أحدث نسخة ✓');
    } else {
      setUpdateStatus('Updates / التحديثات: معرفناش نتحقق دلوقتي');
      if (manual) toast('معرفناش نتحقق من التحديثات، جرّب تاني');
    }
  } catch (_) {
    setUpdateStatus('Updates / التحديثات: معرفناش نتحقق دلوقتي');
    if (manual) toast('معرفناش نتحقق من التحديثات، جرّب تاني');
  }
}
$('setCheckUpdate').addEventListener('click', () => checkForUpdates(true));
$('updateLater').addEventListener('click', () => $('updateOverlay').classList.add('hidden'));
$('updateManual').addEventListener('click', () => {
  if (lastUpdateInfo && lastUpdateInfo.url) tunaBridge.openExternal(lastUpdateInfo.url);
});
if (window.tunaBridge && tunaBridge.onUpdateProgress) {
  tunaBridge.onUpdateProgress((d) => {
    $('updateProgressWrap').classList.remove('hidden');
    $('updateBarFill').style.width = (d.pct || 0) + '%';
    $('updateProgressText').textContent = d.phase === 'install'
      ? 'بيثبّت التحديث وهيفتح تاني…' : 'بينزّل التحديث… ' + (d.pct || 0) + '%';
  });
}
// Clear Arabic reason for every update failure code (apply-time and
// helper-recorded). No silent failure: the user always sees what happened.
function updateErrorText(code) {
  const map = {
    'hash-missing': 'التحديث وقف قبل ما يبدأ: ملف التحديث مفيهوش بصمة تحقق (sha256)، فمش هنستبدل أي حاجة. نزّل يدوي من اللينك.',
    'hash-mismatch': 'التحديث وقف: بصمة الملف اللي اتنزّل (sha256) مش مطابقة، فمستبدلناش أي حاجة والنسخة الحالية زي ما هي. جرّب تاني أو نزّل يدوي.',
    'truncated-download': 'التنزيل مكملش (الملف ناقص)، فمستبدلناش أي حاجة. جرّب تاني.',
    'bad-download': 'الملف اللي اتنزّل مش سليم، فمستبدلناش أي حاجة. جرّب تاني أو نزّل يدوي.',
    'not-portable': 'التحديث التلقائي مش متاح لطريقة التشغيل دي. نزّل النسخة الجديدة يدوي من اللينك وحطها مكان القديمة.',
    'target-missing': 'ملقيناش ملف البرنامج الأصلي عشان نحدّثه. نزّل يدوي من اللينك.',
    'target-dir-not-writable': 'مجلد البرنامج مش قابل للكتابة، فمش هنقدر نستبدل الملف. انقل البرنامج لمجلد عادي (زي سطح المكتب) وجرّب تاني، أو نزّل يدوي.',
    'helper-spawn-failed': 'مساعد التحديث مقدرش يشتغل، فالبرنامج فضل مفتوح زي ما هو ومحصلش أي تغيير. جرّب تاني أو نزّل يدوي.',
    'app-did-not-close': 'البرنامج مقفلش بالكامل فالتحديث وقف، ورجعنا فتحنا النسخة الحالية زي ما هي.',
    'target-locked': 'ملف البرنامج فضل مقفول فمعرفناش نستبدله، ورجعنا فتحنا النسخة الحالية زي ما هي. جرّب تاني.',
    'swap-failed': 'استبدال الملف فشل، فرجعنا النسخة القديمة وفتحناها زي ما هي.',
    'verify-after-swap': 'النسخة الجديدة معدّتش التحقق بعد الاستبدال، فرجعنا النسخة القديمة وفتحناها.',
    'new-version-exited': 'النسخة الجديدة فتحت وقفلت على طول، فرجعنا النسخة القديمة وفتحناها زي ما هي.',
    'still-old-version': 'التحديث اتسجل إنه خلص بس اللي فتحت هي النسخة القديمة. جرّب التحديث تاني أو نزّل يدوي.',
    'helper-did-not-finish': 'التحديث اللي فات مكملش، وإنت لسه على النسخة الحالية زي ما هي. جرّب تاني أو نزّل يدوي.',
    'already-updating': 'فيه تحديث شغال أصلاً، استنى يخلص.',
    'installer-spawn-failed': 'مثبّت التحديث مقدرش يشتغل، فالبرنامج فضل زي ما هو ومحصلش أي تغيير. نزّل يدوي من اللينك.',
    'no-update': 'مفيش تحديث جاهز دلوقتي.'
  };
  if (map[code]) return map[code];
  if (code && code.indexOf('http-') === 0)
    return 'التنزيل فشل من السيرفر (' + code + ')، ومحصلش أي تغيير. جرّب تاني.';
  return 'التحديث التلقائي مقدرش يكمل' + (code ? ' (' + code + ')' : '') +
    '. النسخة الحالية زي ما هي. جرّب تاني، أو نزّل يدوي من اللينك.';
}
$('updateNow').addEventListener('click', async () => {
  $('updateNow').disabled = true;
  $('updateError').classList.add('hidden');
  $('updateProgressWrap').classList.remove('hidden');
  const r = await tunaBridge.applyUpdate();
  if (r && r.ok) return; // app quits, helper swaps exe and relaunches
  $('updateNow').disabled = false;
  $('updateNow').textContent = 'جرّب تاني';
  $('updateProgressWrap').classList.add('hidden');
  const err = $('updateError');
  err.textContent = updateErrorText(r && r.error) + (r && r.logPath ? ' (لوج التحديث: ' + r.logPath + ')' : '');
  err.classList.remove('hidden');
  if (r && r.url) { lastUpdateInfo.url = r.url; $('updateManual').classList.remove('hidden'); }
});
// After an update relaunch, confirm what actually opened: new version
// confirms itself (backup then deleted by main), old version reports the
// recorded failure instead of staying old silently.
async function reportUpdateResult() {
  if (!window.tunaBridge || !tunaBridge.getUpdateResult) return;
  try {
    const r = await tunaBridge.getUpdateResult();
    if (!r || r.action === 'none') return;
    if (r.action === 'confirm-success') {
      toast('اتحدّثت لـ ' + (r.toVersion || r.current) + ' ✓');
      setUpdateStatus('Updates / التحديثات: إنت على أحدث نسخة (' + r.current + ') ✓');
    } else if (r.action === 'report-failure') {
      toast(updateErrorText(r.error));
      setUpdateStatus('Updates / التحديثات: التحديث اللي فات فشل — ' + updateErrorText(r.error));
    }
  } catch (_) {}
}
setTimeout(reportUpdateResult, 1500);
// Delayed, non-blocking startup check (never slows opening).
setTimeout(() => checkForUpdates(false), 4000);



// Sleep timer (parity with TV): cycles Off/15/30/45/60 through the
// smart-sleep manager (3.9.7), so the volume fades out gently instead
// of cutting. End-of-episode / clock-time plans live in Podcasts.
$('btnSleep').addEventListener('click', () => {
  const steps = [0, 15, 30, 45, 60];
  const cur = SLEEP.plan.mode === 'minutes' ? SLEEP.plan.minutes : 0;
  const next = steps[(steps.indexOf(cur) + 1) % steps.length];
  setSleep(next ? { mode: 'minutes', minutes: next } : { mode: 'off' });
});

// ---------- boot: restore saved login ----------
(async function boot() {
  const saved = store.get('login', null);
  if (saved && saved.mode === 'xtream' && saved.server) {
    $('inServer').value = saved.server;
    $('inUser').value = saved.user || '';
    try {
      await xtreamLogin(saved.server, saved.user, saved.pass);
      await enterApp();
      return;
    } catch (_) {
      loginError('Saved login could not connect. Check it and press Login.');
    }
  } else if (saved && saved.mode === 'm3u' && saved.m3uUrl) {
    $('inM3u').value = saved.m3uUrl;
    try {
      await m3uLogin(saved.m3uUrl);
      await enterApp();
      return;
    } catch (_) {
      loginError('Saved playlist could not load. Check the URL and press Load.');
    }
  }
  show('loginView');
})();

})();

