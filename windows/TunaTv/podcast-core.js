// Pure Podcast / audio-stories logic (3.9.7): discovery through Apple's
// free, keyless iTunes Search API (media=podcast; every result carries the
// show's public RSS feedUrl) and playback from that RSS feed itself — the
// publisher's own enclosure URLs, nothing bundled, nothing pirated.
// Arabic / stories first by default (Egypt storefront). Nothing is fetched
// until the user opens the Podcasts tab; category presets merge a few
// Arabic search terms and dedupe, results are cached by the renderer, and
// episode lists are capped so a huge feed never lands in memory at once.
// Subscriptions + per-episode resume positions are local-only shapes here;
// the renderer persists them in localStorage on this PC.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TunaPodcastCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SEARCH_BASE = 'https://itunes.apple.com/search';
  var PAGE_SIZE = 50;          // iTunes limit per term (API max 200)
  var MAX_EPISODES = 120;      // parsed per feed, newest first as published
  var MAX_SUBSCRIPTIONS = 200;
  var MAX_PROGRESS = 300;      // remembered episode positions

  // Categories are iTunes search-term presets, not local data.
  // 'subscribed' is local-only (saved shows, no request). Arabic terms on
  // the EG storefront surface Arabic/Egyptian shows first; the English
  // audio-drama shelf uses the US storefront where those shows live.
  var CATEGORIES = [
    { id: 'stories', label: '🎭 حكايات وروايات / Stories',
      country: 'EG', terms: ['حكايات', 'قصص صوتية', 'روايات صوتية'] },
    { id: 'subscribed', label: '🔔 اشتراكاتي / Subscribed', terms: null },
    { id: 'arabic', label: '🇪🇬 عربي ومصري / Arabic',
      country: 'EG', terms: ['بودكاست عربي', 'بودكاست مصري', 'حكاوي'] },
    { id: 'kids', label: '🌙 حكايات قبل النوم / Bedtime',
      country: 'EG', terms: ['حكايات قبل النوم', 'قصص أطفال'] },
    { id: 'history', label: '📜 تاريخ / History',
      country: 'EG', terms: ['تاريخ مصر', 'بودكاست تاريخ'] },
    { id: 'comedy', label: '😂 كوميدي / Comedy',
      country: 'EG', terms: ['بودكاست كوميدي', 'ضحك'] },
    { id: 'crime', label: '🕵️ جرائم حقيقية / True Crime',
      country: 'EG', terms: ['جرائم حقيقية', 'true crime'] },
    { id: 'english', label: '🌍 English Stories',
      country: 'US', terms: ['audio drama', 'storytelling'] }
  ];

  function categoryById(id) {
    for (var i = 0; i < CATEGORIES.length; i++)
      if (CATEGORIES[i].id === id) return CATEGORIES[i];
    return CATEGORIES[0];
  }

  // One iTunes Search URL. opts: {term, country, limit}
  function buildSearchUrl(opts) {
    opts = opts || {};
    var p = new URLSearchParams();
    p.set('term', String(opts.term || '').trim());
    p.set('media', 'podcast');
    p.set('entity', 'podcast');
    p.set('country', /^[A-Za-z]{2}$/.test(String(opts.country || ''))
      ? String(opts.country).toUpperCase() : 'EG');
    p.set('limit', String(Math.max(1, Math.min(200, opts.limit || PAGE_SIZE))));
    p.set('explicit', 'Yes');
    return SEARCH_BASE + '?' + p.toString();
  }

  function cleanText(s, max) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return max && s.length > max ? s.slice(0, max).trim() + '…' : s;
  }
  function httpUrl(s) {
    s = String(s == null ? '' : s).trim();
    return /^https?:\/\//i.test(s) ? s : '';
  }

  // One iTunes result -> the small shape the UI + subscriptions keep.
  // Returns null without a playable public RSS feed (feedUrl is the whole
  // point: episodes come from the publisher's feed, not from Apple).
  function normalizeShow(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var feedUrl = httpUrl(raw.feedUrl);
    var title = cleanText(raw.collectionName || raw.trackName, 120);
    if (!feedUrl || !title) return null;
    var id = String(raw.collectionId || raw.trackId || feedUrl);
    return {
      id: id,
      title: title,
      author: cleanText(raw.artistName, 80),
      feedUrl: feedUrl,
      artwork: httpUrl(raw.artworkUrl600 || raw.artworkUrl100 || ''),
      genre: cleanText(raw.primaryGenreName, 40),
      episodeCount: Math.max(0, parseInt(raw.trackCount, 10) || 0),
      releaseDate: cleanText(raw.releaseDate, 40)
    };
  }

  // Normalise + dedupe (same show id, or same feed under two listings).
  function normalizeShows(list) {
    var out = [], seenId = {}, seenFeed = {};
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      var show = normalizeShow(raw);
      if (!show || seenId[show.id] || seenFeed[show.feedUrl]) return;
      seenId[show.id] = true; seenFeed[show.feedUrl] = true;
      out.push(show);
    });
    return out;
  }

  // Fetch shows for a category preset (or one free-text search term).
  // fetchJson(url) must resolve to parsed JSON (renderer routes it through
  // the main process). A free-text query is ONE Egypt-storefront search;
  // a preset merges its terms and dedupes. One failing term never kills
  // the shelf: it resolves with whatever answered, rejects only if every
  // request failed. (Apple asks for ~20 calls/min; the renderer caches
  // shelves for 30 minutes and only loads on opening the tab.)
  function fetchShows(fetchJson, opts) {
    opts = opts || {};
    var query = String(opts.query || '').trim();
    var cat = categoryById(opts.category || 'stories');
    var terms = query ? [query] : (cat.terms || []);
    var country = query ? 'EG' : (cat.country || 'EG');
    if (!terms.length) return Promise.resolve({ shows: [] });
    var urls = terms.map(function (term) {
      return buildSearchUrl({ term: term, country: country, limit: opts.limit });
    });
    var failures = 0, lastErr = null;
    return Promise.all(urls.map(function (url) {
      return Promise.resolve().then(function () { return fetchJson(url); })
        .then(function (data) {
          if (!data || !Array.isArray(data.results))
            throw new Error('podcast-bad-response');
          return data.results;
        })
        .catch(function (err) { failures++; lastErr = err; return []; });
    })).then(function (pages) {
      if (failures >= urls.length) {
        var e = lastErr || new Error('podcast-unreachable');
        e.code = 'podcast-unreachable';
        throw e;
      }
      var raw = [];
      pages.forEach(function (rows) { raw = raw.concat(rows); });
      return { shows: normalizeShows(raw) };
    });
  }

  // --- RSS feed parsing (pure string work: no DOMParser, testable) -----
  function decodeEntities(s) {
    return String(s == null ? '' : s)
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) {
        try { return String.fromCodePoint(parseInt(h, 16)); } catch (_) { return ''; }
      })
      .replace(/&#(\d+);/g, function (_, d) {
        try { return String.fromCodePoint(parseInt(d, 10)); } catch (_) { return ''; }
      })
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&');
  }
  function stripHtml(s, max) {
    return cleanText(decodeEntities(s).replace(/<[^>]*>/g, ' '), max);
  }
  // Inner text of the first <tag>…</tag> (namespaces included, e.g.
  // itunes:duration). CDATA survives; entities are decoded by callers.
  function tagText(block, tag) {
    var re = new RegExp('<' + tag.replace(':', '\\:') +
      '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag.replace(':', '\\:') + '\\s*>', 'i');
    var m = String(block || '').match(re);
    return m ? m[1] : '';
  }
  // Attribute of the first <tag … attr="…">, either quote style/order.
  function tagAttr(block, tag, attr) {
    var re = new RegExp('<' + tag.replace(':', '\\:') + '\\b[^>]*>', 'i');
    var m = String(block || '').match(re);
    if (!m) return '';
    var a = m[0].match(new RegExp('\\b' + attr + '\\s*=\\s*"([^"]*)"', 'i')) ||
            m[0].match(new RegExp("\\b" + attr + "\\s*=\\s*'([^']*)'", 'i'));
    return a ? decodeEntities(a[1]).trim() : '';
  }

  // itunes:duration: "3723", "62:03" or "1:02:03" -> seconds (0 unknown).
  function parseDuration(s) {
    s = String(s == null ? '' : s).trim();
    if (!s) return 0;
    if (/^\d+(\.\d+)?$/.test(s)) return Math.floor(parseFloat(s));
    var parts = s.split(':').map(function (x) { return parseInt(x, 10); });
    if (parts.some(function (x) { return isNaN(x) || x < 0; })) return 0;
    return parts.reduce(function (acc, x) { return acc * 60 + x; }, 0);
  }

  function episodeKey(showId, ep) {
    return String(showId || '') + '|' + String((ep && (ep.guid || ep.url)) || '');
  }

  // Parse a publisher RSS feed -> {title, artwork, episodes:[…]}.
  // Episodes keep feed order (newest first in practice), audio enclosures
  // only, capped at MAX_EPISODES. Anything unplayable is skipped, never
  // invented. Throws {code:'podcast-bad-feed'} when there is no channel.
  function parseFeed(xml, opts) {
    opts = opts || {};
    var text = String(xml == null ? '' : xml);
    if (!/<(rss|feed|channel)\b/i.test(text)) {
      var e = new Error('podcast-bad-feed'); e.code = 'podcast-bad-feed';
      throw e;
    }
    var limit = Math.max(1, Math.min(500, opts.limit || MAX_EPISODES));
    var head = text.split(/<item\b/i)[0];
    var title = stripHtml(tagText(head, 'title'), 120);
    var artwork = httpUrl(tagAttr(head, 'itunes:image', 'href')) ||
                  httpUrl(stripHtml(tagText(tagText(head, 'image'), 'url')));
    var episodes = [], seen = {};
    // RSS <item> and Atom <entry> (a few publishers serve Atom).
    var blocks = text.split(/<(?:item|entry)\b[^>]*>/i).slice(1);
    for (var i = 0; i < blocks.length && episodes.length < limit; i++) {
      var block = blocks[i].split(/<\/(?:item|entry)\s*>/i)[0];
      var url = httpUrl(tagAttr(block, 'enclosure', 'url'));
      var type = tagAttr(block, 'enclosure', 'type').toLowerCase();
      if (!url) { // Atom: <link rel="enclosure" href="…" type="audio/…"/>
        var links = block.match(/<link\b[^>]*>/gi) || [];
        for (var j = 0; j < links.length; j++) {
          if (/rel\s*=\s*["']enclosure["']/i.test(links[j])) {
            url = httpUrl(tagAttr(links[j], 'link', 'href'));
            type = tagAttr(links[j], 'link', 'type').toLowerCase();
            break;
          }
        }
      }
      if (!url) continue;
      // Audio only: skip video enclosures; unknown type passes only when
      // the URL itself looks like an audio file.
      var looksAudio = /\.(mp3|m4a|aac|ogg|opus|wav)($|\?)/i.test(url);
      if (type && type.indexOf('audio/') !== 0 && !looksAudio) continue;
      if (!type && !looksAudio) continue;
      var epTitle = stripHtml(tagText(block, 'title'), 160) || 'Episode';
      var guid = stripHtml(tagText(block, 'guid')) ||
        stripHtml(tagText(block, 'id')) || url;
      if (seen[guid]) continue;
      seen[guid] = true;
      var pub = stripHtml(tagText(block, 'pubDate')) ||
        stripHtml(tagText(block, 'published')) ||
        stripHtml(tagText(block, 'updated'));
      var pubTs = pub ? Date.parse(pub) : NaN;
      episodes.push({
        guid: guid,
        title: epTitle,
        url: url,
        pubDate: pub,
        pubTs: isNaN(pubTs) ? 0 : pubTs,
        duration: parseDuration(stripHtml(tagText(block, 'itunes:duration'))),
        description: stripHtml(
          tagText(block, 'itunes:summary') || tagText(block, 'description'), 240),
        artwork: httpUrl(tagAttr(block, 'itunes:image', 'href'))
      });
    }
    return { title: title, artwork: artwork, episodes: episodes };
  }

  // --- subscriptions (persisted by the renderer in localStorage) -------
  function isSubscribed(subs, showId) {
    return (subs || []).some(function (s) { return s && s.id === showId; });
  }
  // Returns a NEW list (newest first) + whether the show is now followed.
  // lastGuid/lastPubTs are the "already seen" watermark for new-episode
  // alerts: set from the newest episode at subscribe time so the backlog
  // never notifies; the checker advances it as new episodes appear.
  function toggleSubscription(subs, show, watermark) {
    var list = (subs || []).slice();
    if (!show || !show.id || !show.feedUrl) return { list: list, added: false };
    if (isSubscribed(list, show.id)) {
      return {
        list: list.filter(function (s) { return s.id !== show.id; }),
        added: false
      };
    }
    list.unshift({
      id: show.id, title: show.title, author: show.author || '',
      feedUrl: show.feedUrl, artwork: show.artwork || '',
      genre: show.genre || '', episodeCount: show.episodeCount || 0,
      lastGuid: (watermark && watermark.guid) || '',
      lastPubTs: (watermark && watermark.pubTs) || 0,
      subscribedAt: Date.now()
    });
    return { list: list.slice(0, MAX_SUBSCRIPTIONS), added: true };
  }

  // Episodes newer than a subscription watermark (for alerts). With a
  // guid watermark, everything above it in feed order is new; if the guid
  // rotated out of the feed, fall back to publish time. No watermark yet
  // (just subscribed, feed never read) -> nothing is "new".
  function newEpisodes(sub, episodes) {
    var eps = Array.isArray(episodes) ? episodes : [];
    if (!sub || (!sub.lastGuid && !sub.lastPubTs)) return [];
    if (sub.lastGuid) {
      var idx = -1;
      for (var i = 0; i < eps.length; i++)
        if (eps[i].guid === sub.lastGuid) { idx = i; break; }
      if (idx >= 0) return eps.slice(0, idx);
    }
    if (sub.lastPubTs)
      return eps.filter(function (ep) { return ep.pubTs > sub.lastPubTs; });
    return [];
  }
  // Watermark to store after reading a feed (newest episode seen).
  function watermarkOf(episodes) {
    var eps = Array.isArray(episodes) ? episodes : [];
    if (!eps.length) return { guid: '', pubTs: 0 };
    var newest = eps[0];
    eps.forEach(function (ep) { if (ep.pubTs > newest.pubTs) newest = ep; });
    return { guid: eps[0].guid || '', pubTs: newest.pubTs || 0 };
  }

  // --- resume positions --------------------------------------------------
  // progress: {episodeKey: {pos, dur, ts, finished, showId, title}}
  // Returns a NEW pruned map. Near the end (>=95% or last 20s) counts as
  // finished so a replay starts from zero; a few seconds in is not worth
  // remembering as a resume point (but the entry stays for "played" state
  // only once it is meaningful).
  function recordProgress(progress, key, entry) {
    var map = Object.assign({}, progress || {});
    if (!key || !entry) return map;
    var pos = Math.max(0, Number(entry.pos) || 0);
    var dur = Math.max(0, Number(entry.dur) || 0);
    var finished = !!entry.finished ||
      (dur > 0 && (pos >= dur * 0.95 || dur - pos <= 20));
    if (!finished && pos < 10) { delete map[key]; return map; }
    map[key] = {
      pos: finished ? 0 : Math.floor(pos),
      dur: Math.floor(dur),
      ts: Number(entry.ts) || Date.now(),
      finished: finished,
      showId: String(entry.showId || ''),
      title: cleanText(entry.title, 160)
    };
    var keys = Object.keys(map);
    if (keys.length > MAX_PROGRESS) {
      keys.sort(function (a, b) { return (map[a].ts || 0) - (map[b].ts || 0); });
      keys.slice(0, keys.length - MAX_PROGRESS)
        .forEach(function (k) { delete map[k]; });
    }
    return map;
  }
  // Where playback should start for an episode (0 = from the beginning).
  function resumePos(progress, key) {
    var e = progress && progress[key];
    if (!e || e.finished) return 0;
    var pos = Number(e.pos) || 0, dur = Number(e.dur) || 0;
    if (pos < 10) return 0;
    if (dur > 0 && (pos >= dur * 0.95 || dur - pos <= 20)) return 0;
    return Math.floor(pos);
  }

  function showMeta(show) {
    if (!show) return '';
    return [show.author, show.genre,
      show.episodeCount ? show.episodeCount + ' حلقة' : '']
      .filter(Boolean).join(' · ');
  }

  return {
    CATEGORIES: CATEGORIES, PAGE_SIZE: PAGE_SIZE,
    MAX_EPISODES: MAX_EPISODES, MAX_SUBSCRIPTIONS: MAX_SUBSCRIPTIONS,
    MAX_PROGRESS: MAX_PROGRESS,
    categoryById: categoryById, buildSearchUrl: buildSearchUrl,
    normalizeShow: normalizeShow, normalizeShows: normalizeShows,
    fetchShows: fetchShows, parseFeed: parseFeed,
    parseDuration: parseDuration, decodeEntities: decodeEntities,
    episodeKey: episodeKey,
    isSubscribed: isSubscribed, toggleSubscription: toggleSubscription,
    newEpisodes: newEpisodes, watermarkOf: watermarkOf,
    recordProgress: recordProgress, resumePos: resumePos,
    showMeta: showMeta
  };
});
