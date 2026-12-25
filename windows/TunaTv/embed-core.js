// Pure Twitch / YouTube embed logic (3.9.8): OFFICIAL embedded players
// only — Twitch's player.twitch.tv iframe and YouTube's IFrame player
// (youtube-nocookie.com/embed). Ads, login walls, age/region limits and
// DRM stay exactly as each service serves them; nothing here extracts a
// stream, blocks an ad, downloads, or bypasses a restriction.
//
// No API key exists for either service, so there is no keyed search or
// live-status feed (Twitch Helix and YouTube Data API both need one).
// Honest no-key surfaces only:
//  - Twitch: curated well-known channel cards + category chips (local
//    filter) + open-by-name/link in the official player. Live status is
//    NOT known locally; the card preview is Twitch's own public preview
//    image and the official player itself says live/offline.
//  - YouTube: paste a video/playlist link (title/thumb via YouTube's
//    official oEmbed endpoint, no key), a channel id / feed URL (latest
//    videos via YouTube's official public RSS feed), favorites + recent
//    cards. Free-text search cannot be framed (youtube.com/results sends
//    X-Frame-Options: SAMEORIGIN and the old listType=search embed is
//    gone), so it opens the official results page in the system browser.
// Nothing loads until the user opens the tab / presses play (lazy).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TunaEmbedCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- Twitch ----------
  // Category chips are a LOCAL filter over the curated cards below;
  // Twitch category browsing needs the keyed API, so no fake directory.
  var TWITCH_CATEGORIES = [
    { id: 'all', label: 'الكل / All' },
    { id: 'favorites', label: '⭐ مفضلتي / My Twitch' },
    { id: 'recent', label: '🕘 آخر قنوات / Recent' },
    { id: 'esports', label: '🏆 Esports' },
    { id: 'fps', label: '🎯 FPS' },
    { id: 'variety', label: '🎮 Variety' },
    { id: 'chatting', label: '💬 Just Chatting' },
    { id: 'sports', label: '⚽ Sports' },
    { id: 'music', label: '🎵 Music' }
  ];

  // Well-known public channels (login + display name only). This is a
  // starting shelf, not a live directory: whether a channel is live
  // right now is decided by the official player when opened.
  var TWITCH_CHANNELS = [
    { login: 'kaicenat', name: 'Kai Cenat', cats: ['chatting', 'variety'] },
    { login: 'ibai', name: 'Ibai', cats: ['chatting', 'variety'] },
    { login: 'xqc', name: 'xQc', cats: ['variety', 'chatting'] },
    { login: 'shroud', name: 'shroud', cats: ['fps'] },
    { login: 'pokimane', name: 'Pokimane', cats: ['variety', 'chatting'] },
    { login: 'valkyrae', name: 'Valkyrae', cats: ['variety', 'chatting'] },
    { login: 'hasanabi', name: 'HasanAbi', cats: ['chatting'] },
    { login: 'gaules', name: 'Gaules', cats: ['esports', 'fps'] },
    { login: 'tarik', name: 'tarik', cats: ['fps', 'esports'] },
    { login: 'summit1g', name: 'summit1g', cats: ['fps', 'variety'] },
    { login: 'loltyler1', name: 'loltyler1', cats: ['variety', 'esports'] },
    { login: 'sodapoppin', name: 'sodapoppin', cats: ['variety', 'chatting'] },
    { login: 'lirik', name: 'LIRIK', cats: ['variety'] },
    { login: 'thegrefg', name: 'TheGrefg', cats: ['variety', 'esports'] },
    { login: 'auronplay', name: 'AuronPlay', cats: ['variety', 'chatting'] },
    { login: 'eslcs', name: 'ESL Counter-Strike', cats: ['esports', 'fps'] },
    { login: 'riotgames', name: 'Riot Games', cats: ['esports'] },
    { login: 'valorant', name: 'VALORANT', cats: ['esports', 'fps'] },
    { login: 'fortnite', name: 'Fortnite', cats: ['esports', 'variety'] },
    { login: 'rocketleague', name: 'Rocket League', cats: ['esports', 'sports'] },
    { login: 'chess', name: 'Chess', cats: ['sports', 'variety'] },
    { login: 'monstercat', name: 'Monstercat', cats: ['music'] },
    { login: 'lofigirl', name: 'Lofi Girl', cats: ['music'] },
    { login: 'twitch', name: 'Twitch', cats: ['chatting'] }
  ];

  // Twitch site paths that are not channel logins.
  var TWITCH_RESERVED = {
    directory: 1, videos: 1, settings: 1, login: 1, signup: 1,
    search: 1, following: 1, subscriptions: 1, wallet: 1, drops: 1,
    downloads: 1, p: 1, popout: 1, embed: 1, clips: 1, prime: 1,
    turbo: 1, jobs: 1, about: 1, legal: 1, friends: 1, messages: 1
  };

  function validTwitchLogin(login) {
    return /^[a-z0-9][a-z0-9_]{2,24}$/.test(String(login || '')) &&
      !TWITCH_RESERVED[login];
  }

  // "shroud" / "@shroud" / "twitch.tv/shroud" / full channel URL -> login.
  function normalizeTwitchLogin(input) {
    var s = String(input || '').trim();
    if (!s) return '';
    var m = s.match(/(?:^|\/\/|\.)twitch\.tv\/([A-Za-z0-9_]+)/i) ||
      s.match(/^@?([A-Za-z0-9_]+)$/);
    if (!m) return '';
    var login = m[1].toLowerCase();
    return validTwitchLogin(login) ? login : '';
  }

  // Twitch's own public live-preview image (their CDN). Offline or
  // unknown channels simply fail to load and the card keeps its themed
  // fallback — the preview is never presented as a live guarantee.
  function twitchPreviewUrl(login) {
    return validTwitchLogin(login)
      ? 'https://static-cdn.jtvnw.net/previews-ttv/live_user_' +
        login + '-440x248.jpg'
      : '';
  }

  function twitchChannelUrl(login) {
    return validTwitchLogin(login) ? 'https://www.twitch.tv/' + login : '';
  }

  // Official embed. `parent` MUST be the hostname of the page framing
  // the player (Twitch refuses otherwise); our embed host page is served
  // from http://localhost by the main process, hence parent=localhost
  // (127.0.0.1 listed too, Twitch allows repeated parent params).
  function twitchEmbedUrl(login) {
    if (!validTwitchLogin(login)) return '';
    return 'https://player.twitch.tv/?channel=' + encodeURIComponent(login) +
      '&parent=localhost&parent=127.0.0.1&autoplay=true&muted=false';
  }

  // ---------- YouTube ----------
  var YT_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
  var YT_CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
  var YT_LIST_ID = /^[A-Za-z0-9_-]{10,64}$/;

  function validVideoId(id) { return YT_VIDEO_ID.test(String(id || '')); }
  function validChannelId(id) { return YT_CHANNEL_ID.test(String(id || '')); }
  function validListId(id) { return YT_LIST_ID.test(String(id || '')); }

  // Classify what the user typed/pasted into the YouTube box:
  //  {kind:'video', videoId, listId}   watch / youtu.be / shorts / live /
  //                                    embed link or a bare 11-char id
  //  {kind:'playlist', listId}         playlist link (no video)
  //  {kind:'channel', channelId}       UC… id, /channel/UC… or feed URL
  //  {kind:'handle', handle}           @handle (needs the keyed API to
  //                                    resolve; opened officially instead)
  //  {kind:'search', query}            anything else = free-text search
  function classifyYoutubeInput(input) {
    var s = String(input || '').trim();
    if (!s) return { kind: 'empty' };
    if (validVideoId(s)) return { kind: 'video', videoId: s, listId: '' };
    if (validChannelId(s)) return { kind: 'channel', channelId: s };
    if (/^@[A-Za-z0-9._-]{3,30}$/.test(s))
      return { kind: 'handle', handle: s.slice(1) };
    var url = null;
    try { url = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); }
    catch (_) { url = null; }
    if (url && /(^|\.)youtube\.com$/i.test(url.hostname) ||
        url && /(^|\.)youtube-nocookie\.com$/i.test(url.hostname) ||
        url && /^youtu\.be$/i.test(url.hostname)) {
      var parts = url.pathname.split('/').filter(Boolean);
      var v = url.searchParams.get('v') || '';
      var list = url.searchParams.get('list') || '';
      if (!validListId(list)) list = '';
      if (/^youtu\.be$/i.test(url.hostname) && validVideoId(parts[0]))
        return { kind: 'video', videoId: parts[0], listId: list };
      if (validVideoId(v)) return { kind: 'video', videoId: v, listId: list };
      if ((parts[0] === 'shorts' || parts[0] === 'live' ||
           parts[0] === 'embed' || parts[0] === 'v') &&
          validVideoId(parts[1]))
        return { kind: 'video', videoId: parts[1], listId: list };
      if (parts[0] === 'channel' && validChannelId(parts[1]))
        return { kind: 'channel', channelId: parts[1] };
      if (parts[0] === 'feeds' &&
          validChannelId(url.searchParams.get('channel_id') || ''))
        return { kind: 'channel',
          channelId: url.searchParams.get('channel_id') };
      if (parts[0] && parts[0].charAt(0) === '@' &&
          /^[A-Za-z0-9._-]{3,30}$/.test(parts[0].slice(1)))
        return { kind: 'handle', handle: parts[0].slice(1) };
      if (list) return { kind: 'playlist', listId: list };
      var q = url.searchParams.get('search_query') || '';
      if (q) return { kind: 'search', query: q };
      return { kind: 'search', query: s };
    }
    return { kind: 'search', query: s };
  }

  // Official IFrame player (privacy-enhanced host). `origin` is the
  // embed host page origin (http://localhost:<port>) so YouTube can
  // identify the embedder — a file:// page sends no usable Referer and
  // the player answers Error 153.
  function youtubeEmbedUrl(item, origin) {
    item = item || {};
    var base = 'https://www.youtube-nocookie.com/embed/';
    var path = '';
    if (validVideoId(item.videoId)) path = item.videoId;
    else if (validListId(item.listId)) path = 'videoseries';
    else return '';
    var p = new URLSearchParams();
    p.set('autoplay', '1');
    p.set('rel', '0');
    if (validListId(item.listId)) p.set('list', item.listId);
    if (origin) p.set('origin', origin);
    return base + path + '?' + p.toString();
  }

  function youtubeWatchUrl(item) {
    item = item || {};
    if (validVideoId(item.videoId))
      return 'https://www.youtube.com/watch?v=' + item.videoId +
        (validListId(item.listId) ? '&list=' + item.listId : '');
    if (validListId(item.listId))
      return 'https://www.youtube.com/playlist?list=' + item.listId;
    return '';
  }

  // Official results page. Framing it is blocked by YouTube itself
  // (X-Frame-Options: SAMEORIGIN), so the app opens it in the system
  // browser and says so — never a scraped/proxied copy.
  function youtubeSearchUrl(query) {
    var q = String(query || '').trim();
    return q ? 'https://www.youtube.com/results?search_query=' +
      encodeURIComponent(q) : '';
  }

  function youtubeHandleUrl(handle) {
    return /^[A-Za-z0-9._-]{3,30}$/.test(String(handle || ''))
      ? 'https://www.youtube.com/@' + handle : '';
  }

  // Official oEmbed (no key): title/author/thumbnail for one video.
  // A private or embedding-disabled video answers an error there, which
  // the UI reports honestly instead of faking a card.
  function youtubeOembedUrl(videoId) {
    return validVideoId(videoId)
      ? 'https://www.youtube.com/oembed?url=' +
        encodeURIComponent('https://www.youtube.com/watch?v=' + videoId) +
        '&format=json'
      : '';
  }
  function parseOembed(data, videoId) {
    if (!data || typeof data !== 'object' || !validVideoId(videoId))
      return null;
    var title = cleanText(data.title, 160);
    if (!title) return null;
    return {
      key: 'v:' + videoId, videoId: videoId, listId: '',
      title: title,
      author: cleanText(data.author_name, 80),
      thumb: /^https:\/\//i.test(String(data.thumbnail_url || ''))
        ? String(data.thumbnail_url) : youtubeThumbUrl(videoId)
    };
  }
  function youtubeThumbUrl(videoId) {
    return validVideoId(videoId)
      ? 'https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg' : '';
  }

  // Official public channel RSS (no key): latest uploads of a channel.
  function youtubeFeedUrl(channelId) {
    return validChannelId(channelId)
      ? 'https://www.youtube.com/feeds/videos.xml?channel_id=' + channelId
      : '';
  }
  function decodeEntities(s) {
    return String(s == null ? '' : s)
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) {
        return String.fromCodePoint(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function (_, d) {
        return String.fromCodePoint(parseInt(d, 10)); })
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }
  function cleanText(s, max) {
    s = decodeEntities(s).replace(/\s+/g, ' ').trim();
    return max && s.length > max ? s.slice(0, max).trim() + '…' : s;
  }
  function tagText(xml, tag) {
    var m = String(xml || '').match(
      new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>'));
    return m ? cleanText(m[1].replace(/<!\[CDATA\[|\]\]>/g, ''), 200) : '';
  }
  function parseYoutubeFeed(xml) {
    var text = String(xml || '');
    var head = text.split('<entry>')[0] || '';
    var channelTitle = tagText(head, 'title');
    var videos = [];
    var entries = text.split('<entry>').slice(1);
    for (var i = 0; i < entries.length && videos.length < 30; i++) {
      var e = entries[i];
      var id = tagText(e, 'yt:videoId');
      if (!validVideoId(id)) continue;
      var thumbM = e.match(/<media:thumbnail[^>]*\burl="([^"]+)"/);
      videos.push({
        key: 'v:' + id, videoId: id, listId: '',
        title: tagText(e, 'title') || id,
        author: tagText(e, 'name') || channelTitle,
        published: tagText(e, 'published'),
        thumb: thumbM && /^https:\/\//i.test(decodeEntities(thumbM[1]))
          ? decodeEntities(thumbM[1]) : youtubeThumbUrl(id)
      });
    }
    return { channelTitle: channelTitle, videos: videos };
  }

  // ---------- favorites / recent (localStorage, renderer-owned) -------
  function isFavorite(list, key) {
    return (list || []).some(function (f) { return f && f.key === key; });
  }
  // Returns a NEW list (newest first) + whether the item is now saved.
  function toggleFavorite(list, item, cap) {
    var out = (list || []).slice();
    if (!item || !item.key) return { list: out, added: false };
    if (isFavorite(out, item.key))
      return { list: out.filter(function (f) { return f.key !== item.key; }),
        added: false };
    out.unshift(item);
    return { list: out.slice(0, cap || 60), added: true };
  }
  function pushRecent(list, item, cap) {
    if (!item || !item.key) return (list || []).slice();
    var out = (list || []).filter(function (f) {
      return f && f.key !== item.key; });
    out.unshift(item);
    return out.slice(0, cap || 30);
  }
  function twitchItem(ch) {
    return { key: 't:' + ch.login, login: ch.login,
      name: ch.name || ch.login, cats: ch.cats || [] };
  }
  function playlistItem(listId) {
    return { key: 'p:' + listId, videoId: '', listId: listId,
      title: 'قائمة تشغيل يوتيوب / YouTube playlist', author: '', thumb: '' };
  }

  // ---------- embed host page (served by main on http://localhost) ----
  // The app UI itself is file://, which Twitch (parent mismatch) and
  // YouTube (Error 153, no Referer) both refuse. So the official player
  // iframe lives in this one tiny page served over loopback HTTP by the
  // main process (embed-host.js), started lazily on first play and
  // bound to 127.0.0.1/::1 only. The app frames that page; the page
  // frames the official player. Nothing else is served.
  function parseEmbedRequest(urlString) {
    var u;
    try { u = new URL(String(urlString || ''), 'http://localhost'); }
    catch (_) { return null; }
    if (u.pathname !== '/embed') return null;
    var service = u.searchParams.get('service') || '';
    if (service === 'twitch') {
      var login = (u.searchParams.get('channel') || '').toLowerCase();
      return validTwitchLogin(login)
        ? { service: 'twitch', login: login } : null;
    }
    if (service === 'youtube') {
      var videoId = u.searchParams.get('v') || '';
      var listId = u.searchParams.get('list') || '';
      if (!validVideoId(videoId)) videoId = '';
      if (!validListId(listId)) listId = '';
      return (videoId || listId)
        ? { service: 'youtube', videoId: videoId, listId: listId } : null;
    }
    return null;
  }

  function hostPageHtml(req, origin) {
    if (!req) return '';
    var src = req.service === 'twitch'
      ? twitchEmbedUrl(req.login)
      : youtubeEmbedUrl(req, origin || '');
    if (!src) return '';
    var title = req.service === 'twitch' ? 'Twitch player' : 'YouTube player';
    // src is built only from regex-validated ids above; encode the one
    // attribute anyway. referrerpolicy keeps the loopback origin as the
    // Referer YouTube requires; allow/allowfullscreen pass autoplay,
    // fullscreen, PiP and encrypted-media (DRM) through untouched.
    return '<!DOCTYPE html><html><head><meta charset="utf-8">' +
      '<meta name="referrer" content="strict-origin-when-cross-origin">' +
      '<title>' + title + '</title>' +
      '<style>html,body{margin:0;padding:0;height:100%;background:#000}' +
      'iframe{border:0;width:100%;height:100%;display:block}</style>' +
      '</head><body>' +
      '<iframe src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') +
      '" title="' + title + '"' +
      ' allow="autoplay; fullscreen; picture-in-picture; encrypted-media"' +
      ' allowfullscreen referrerpolicy="strict-origin-when-cross-origin">' +
      '</iframe></body></html>';
  }

  return {
    TWITCH_CATEGORIES: TWITCH_CATEGORIES,
    TWITCH_CHANNELS: TWITCH_CHANNELS,
    validTwitchLogin: validTwitchLogin,
    normalizeTwitchLogin: normalizeTwitchLogin,
    twitchPreviewUrl: twitchPreviewUrl,
    twitchChannelUrl: twitchChannelUrl,
    twitchEmbedUrl: twitchEmbedUrl,
    validVideoId: validVideoId, validChannelId: validChannelId,
    validListId: validListId,
    classifyYoutubeInput: classifyYoutubeInput,
    youtubeEmbedUrl: youtubeEmbedUrl,
    youtubeWatchUrl: youtubeWatchUrl,
    youtubeSearchUrl: youtubeSearchUrl,
    youtubeHandleUrl: youtubeHandleUrl,
    youtubeOembedUrl: youtubeOembedUrl,
    parseOembed: parseOembed,
    youtubeThumbUrl: youtubeThumbUrl,
    youtubeFeedUrl: youtubeFeedUrl,
    parseYoutubeFeed: parseYoutubeFeed,
    decodeEntities: decodeEntities, cleanText: cleanText,
    isFavorite: isFavorite, toggleFavorite: toggleFavorite,
    pushRecent: pushRecent, twitchItem: twitchItem,
    playlistItem: playlistItem,
    parseEmbedRequest: parseEmbedRequest,
    hostPageHtml: hostPageHtml
  };
});
