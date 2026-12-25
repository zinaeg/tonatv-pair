// Pure Radio logic (3.9.6): station directory from the free, community-run
// radio-browser.info API (no key, no account). Egypt/Arabic first by
// default. Nothing is fetched until the user opens the Radio tab (the
// renderer calls fetchStations lazily), results are paged server-side
// (limit/offset) so a huge directory never lands in memory at once, and
// broken stations are hidden by the API itself (hidebroken=true).
// Playback uses url_resolved; playing a station pings /json/url/{uuid}
// once so the community click ranking stays honest (1 count/IP/day).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TunaRadioCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Public mirrors of the same directory. The renderer remembers the last
  // mirror that answered and only walks this list when one fails, so the
  // common case is exactly one request.
  var MIRRORS = ['de1', 'de2', 'nl1', 'at1'];
  var PAGE_SIZE = 60;

  // «حكايات ودراما»: Arab Mix Drama is practically the only Arabic radio-
  // drama station in the directory (Egypt, Arabic, tag radiodrama, public
  // zeno.fm stream, directory-checked working), and name searches for
  // قصص/حكايات/مسلسلات return nothing there. So both Arab Mix Drama
  // streams are pinned first (public directory streams, still playable
  // even if a directory query comes back empty), followed by live API
  // searches for Arabic drama/radiodrama stations as they appear.
  var PINNED_DRAMA = [
    { stationuuid: '30a739aa-0ef2-484c-a45a-4be7fbcb9603',
      name: 'Arab Mix Drama',
      url_resolved: 'https://stream.zeno.fm/egynebf171zuv.acc',
      tags: 'radio drama,radiodrama,حكايات,قصص,دراما إذاعية',
      country: 'Egypt', countrycode: 'EG', language: 'arabic',
      codec: 'MP3', bitrate: 128, hls: 0, lastcheckok: 1 },
    { stationuuid: 'pinned:arab-mix-drama-256',
      name: 'Arab Mix Drama 256',
      url_resolved: 'https://stream.zeno.fm/opiql9xeo7etv',
      tags: 'drama,حكايات,قصص,دراما إذاعية',
      country: 'Egypt', countrycode: 'EG', language: 'arabic',
      codec: 'MP3', bitrate: 128, hls: 0, lastcheckok: 1 }
  ];

  // Categories are API filters, not local data. 'favorites' is local-only
  // (saved stations, playable without any directory request).
  var CATEGORIES = [
    { id: 'egypt', label: '🇪🇬 مصر / Egypt', params: { countrycode: 'EG' } },
    { id: 'arabic', label: '🕌 عربي / Arabic', params: { language: 'arabic' } },
    { id: 'drama', label: '🎭 حكايات ودراما / Stories & Drama',
      pinned: PINNED_DRAMA,
      queries: [
        { language: 'arabic', tag: 'radiodrama' },
        { language: 'arabic', tag: 'radio drama' },
        { language: 'arabic', tag: 'drama' }
      ] },
    { id: 'favorites', label: '⭐ مفضلتي / My Radio', params: null },
    { id: 'quran', label: '📿 قرآن / Quran', params: { tag: 'quran' } },
    { id: 'news', label: '📰 أخبار / News', params: { tag: 'news' } },
    { id: 'music', label: '🎵 موسيقى / Music', params: { tag: 'music' } },
    { id: 'pop', label: '🎤 بوب / Pop', params: { tag: 'pop' } },
    { id: 'classic', label: '🎻 كلاسيك / Classical', params: { tag: 'classical' } },
    { id: 'jazz', label: '🎷 جاز / Jazz', params: { tag: 'jazz' } },
    { id: 'talk', label: '💬 حوار / Talk', params: { tag: 'talk' } },
    { id: 'sports', label: '⚽ رياضة / Sports', params: { tag: 'sports' } },
    { id: 'top', label: '🔥 الأشهر / Top', params: {} }
  ];

  function categoryById(id) {
    for (var i = 0; i < CATEGORIES.length; i++)
      if (CATEGORIES[i].id === id) return CATEGORIES[i];
    return CATEGORIES[0];
  }

  function mirrorBase(mirror) {
    var m = MIRRORS.indexOf(mirror) >= 0 ? mirror : MIRRORS[0];
    return 'https://' + m + '.api.radio-browser.info/json';
  }

  // Ordered mirrors to try: the remembered one first, then the rest.
  function mirrorOrder(preferred) {
    var out = [];
    if (MIRRORS.indexOf(preferred) >= 0) out.push(preferred);
    MIRRORS.forEach(function (m) { if (out.indexOf(m) < 0) out.push(m); });
    return out;
  }

  // Build one /stations/search URL. opts: {category, query, offset, limit}
  // A free-text query searches by name inside the category filter, so
  // "مصر + نجوم" stays Egyptian instead of searching the whole world.
  function buildSearchUrl(mirror, opts) {
    opts = opts || {};
    var cat = categoryById(opts.category || 'egypt');
    var p = new URLSearchParams();
    var params = opts.params || cat.params || {};
    Object.keys(params).forEach(function (k) { p.set(k, params[k]); });
    if (params.tag) p.set('tagExact', 'true');
    var q = String(opts.query || '').trim();
    if (q) p.set('name', q);
    p.set('order', 'clickcount');
    p.set('reverse', 'true');
    p.set('hidebroken', 'true');
    p.set('limit', String(Math.max(1, Math.min(200, opts.limit || PAGE_SIZE))));
    p.set('offset', String(Math.max(0, opts.offset || 0)));
    return mirrorBase(mirror) + '/stations/search?' + p.toString();
  }

  function clickUrl(mirror, uuid) {
    return mirrorBase(mirror) + '/url/' + encodeURIComponent(String(uuid || ''));
  }

  function cleanText(s, max) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return max && s.length > max ? s.slice(0, max).trim() + '…' : s;
  }

  // One API row -> the small shape the UI + favorites storage keep.
  // Returns null for anything unplayable (no name, no http(s) stream,
  // or a station the directory's own checker last found broken).
  function normalizeStation(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var url = String(raw.url_resolved || raw.url || '').trim();
    var name = cleanText(raw.name, 90);
    if (!name || !/^https?:\/\//i.test(url)) return null;
    if (raw.lastcheckok === 0 || raw.lastcheckok === '0') return null;
    var tags = String(raw.tags || '').split(',')
      .map(function (t) { return cleanText(t, 24); })
      .filter(Boolean).slice(0, 4);
    return {
      uuid: String(raw.stationuuid || raw.uuid || url),
      name: name,
      url: url,
      favicon: /^https?:\/\//i.test(String(raw.favicon || ''))
        ? String(raw.favicon).trim() : '',
      tags: tags,
      country: cleanText(raw.country, 40),
      countrycode: cleanText(raw.countrycode, 2).toUpperCase(),
      language: cleanText(raw.language, 40),
      codec: cleanText(raw.codec, 12).toUpperCase(),
      bitrate: Math.max(0, parseInt(raw.bitrate, 10) || 0),
      votes: Math.max(0, parseInt(raw.votes, 10) || 0),
      clickcount: Math.max(0, parseInt(raw.clickcount, 10) || 0),
      hls: raw.hls === 1 || raw.hls === '1' || /\.m3u8($|\?)/i.test(url)
    };
  }

  // Normalise + dedupe (same uuid, or same stream under two names).
  function normalizeStations(list) {
    var out = [], seenUuid = {}, seenUrl = {};
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      var st = normalizeStation(raw);
      if (!st || seenUuid[st.uuid] || seenUrl[st.url]) return;
      seenUuid[st.uuid] = true; seenUrl[st.url] = true;
      out.push(st);
    });
    return out;
  }

  function matchesQuery(raw, query) {
    var q = String(query || '').trim().toLowerCase();
    if (!q) return true;
    return (String(raw.name || '') + ' ' + String(raw.tags || ''))
      .toLowerCase().indexOf(q) >= 0;
  }

  // Fetch one page, walking mirrors only on failure. fetchJson(url) must
  // resolve to parsed JSON (the renderer routes it through the main
  // process, which sends the descriptive TunaTv User-Agent the API asks
  // for). Resolves {stations, mirror, hasMore}; rejects only if every
  // mirror failed, with the last error attached.
  function fetchStations(fetchJson, opts) {
    opts = opts || {};
    var limit = Math.max(1, Math.min(200, opts.limit || PAGE_SIZE));
    var mirrors = mirrorOrder(opts.mirror);
    var lastErr = null;
    function attempt(i) {
      if (i >= mirrors.length) {
        var e = lastErr || new Error('radio-unreachable');
        e.code = 'radio-unreachable';
        return Promise.reject(e);
      }
      var cat = categoryById(opts.category || 'egypt');
      var querySets = cat.queries || [null];
      var urls = querySets.map(function (params) {
        return buildSearchUrl(mirrors[i], {
          category: opts.category, query: opts.query,
          offset: cat.queries ? 0 : (opts.offset || 0),
          limit: limit, params: params || undefined
        });
      });
      return Promise.all(urls.map(function (url) {
        return Promise.resolve().then(function () { return fetchJson(url); });
      }))
        .then(function (pages) {
          var raw = [];
          pages.forEach(function (data) {
            if (!Array.isArray(data)) throw new Error('radio-bad-response');
            raw = raw.concat(data);
          });
          // Pinned stations lead the list (deduped against API rows by
          // uuid/stream URL); a name search filters them like any other.
          var pinned = (cat.pinned || []).filter(function (st) {
            return matchesQuery(st, opts.query);
          });
          return {
            stations: normalizeStations(pinned.concat(raw)),
            mirror: mirrors[i],
            // A full raw page means there is (probably) a next page;
            // dedupe/broken filtering must not fake an early end.
            // Merged multi-query categories are one complete list.
            hasMore: !cat.queries && raw.length >= limit
          };
        })
        .catch(function (err) { lastErr = err; return attempt(i + 1); });
    }
    return attempt(0);
  }

  // --- favorites (persisted by the renderer in localStorage) -----------
  function isFavorite(favorites, uuid) {
    return (favorites || []).some(function (f) { return f && f.uuid === uuid; });
  }
  // Returns a NEW list (newest first) + whether the station is now saved.
  function toggleFavorite(favorites, station) {
    var list = (favorites || []).slice();
    if (!station || !station.uuid) return { list: list, added: false };
    if (isFavorite(list, station.uuid)) {
      return {
        list: list.filter(function (f) { return f.uuid !== station.uuid; }),
        added: false
      };
    }
    list.unshift({
      uuid: station.uuid, name: station.name, url: station.url,
      favicon: station.favicon || '', tags: station.tags || [],
      country: station.country || '', countrycode: station.countrycode || '',
      language: station.language || '', codec: station.codec || '',
      bitrate: station.bitrate || 0, hls: !!station.hls
    });
    return { list: list.slice(0, 200), added: true };
  }

  function stationMeta(st) {
    if (!st) return '';
    return [st.country, st.language,
      st.bitrate ? st.bitrate + ' kbps' : '',
      st.codec && st.codec !== 'UNKNOWN' ? st.codec : '']
      .filter(Boolean).join(' · ');
  }

  return {
    MIRRORS: MIRRORS, PAGE_SIZE: PAGE_SIZE, CATEGORIES: CATEGORIES,
    categoryById: categoryById, mirrorBase: mirrorBase,
    mirrorOrder: mirrorOrder, buildSearchUrl: buildSearchUrl,
    clickUrl: clickUrl, normalizeStation: normalizeStation,
    normalizeStations: normalizeStations, fetchStations: fetchStations,
    isFavorite: isFavorite, toggleFavorite: toggleFavorite,
    PINNED_DRAMA: PINNED_DRAMA, matchesQuery: matchesQuery,
    stationMeta: stationMeta
  };
});
