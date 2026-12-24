// Pure "Stream" link logic (parity with Android LinkVideo): a direct
// video/stream URL becomes one result; a page URL is scanned for plainly
// exposed videos (og:video, twitter:player:stream, <video>/<source> src,
// visible m3u8/mpd/mp4/webm/mkv links) and the user picks — nothing
// auto-plays, nothing is saved, no DRM/login bypass of any kind.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TunaStreamCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var MAX_RESULTS = 50;
  var MAX_LINKS = 50;
  var DIRECT_EXTS = ['.m3u8', '.mpd', '.mp4', '.m4v', '.mkv', '.webm',
    '.mov', '.avi', '.ts', '.flv', '.3gp', '.wmv', '.mpg', '.mpeg'];

  function normalize(raw) {
    var s = String(raw == null ? '' : raw).trim();
    while (s.length > 1 && '"\'<('.indexOf(s[0]) >= 0) s = s.slice(1).trim();
    while (s.length > 1 && '"\'>)'.indexOf(s[s.length - 1]) >= 0) s = s.slice(0, -1).trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    return s;
  }
  function looksLikeUrl(s) {
    if (!s || /\s/.test(s)) return false;
    try {
      var u = new URL(s);
      return (u.protocol === 'http:' || u.protocol === 'https:') &&
        !!u.hostname && u.hostname.indexOf('.') > 0;
    } catch (_) { return false; }
  }
  function pathOf(url) {
    try { return new URL(url).pathname.toLowerCase(); }
    catch (_) { return String(url || '').toLowerCase().split(/[?#]/)[0]; }
  }
  function isDirectVideo(url) {
    var p = pathOf(url);
    return DIRECT_EXTS.some(function (e) { return p.endsWith(e); });
  }
  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch (_) { return ''; }
  }
  function kindOf(url) {
    var p = pathOf(url);
    if (p.endsWith('.m3u8')) return 'HLS stream';
    if (p.endsWith('.mpd')) return 'DASH stream';
    for (var i = 0; i < DIRECT_EXTS.length; i++)
      if (p.endsWith(DIRECT_EXTS[i]))
        return DIRECT_EXTS[i].slice(1).toUpperCase() + ' video';
    return 'Video';
  }
  function clip(t) { return t.length > 90 ? t.slice(0, 90).trim() + '…' : t; }
  function fileTitleOf(url) {
    try {
      var name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
      var dot = name.lastIndexOf('.');
      if (dot > 0) name = name.slice(0, dot);
      name = name.replace(/[-_+.]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (name.length < 3 || /^[0-9a-fA-F ]+$/.test(name)) return '';
      return clip(name);
    } catch (_) { return ''; }
  }
  function unescapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/\\\//g, '/')
      .replace(/\\u0026/gi, '&').replace(/\\u003d/gi, '=')
      .replace(/&amp;/g, '&').replace(/&#38;/g, '&')
      .replace(/&quot;/g, '"').replace(/&#34;/g, '"')
      .replace(/&#39;/g, "'").replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .trim();
  }
  function resolve(candidate, baseUrl) {
    var c = unescapeHtml(candidate);
    if (!c || /^(data|blob|javascript):/i.test(c)) return '';
    try {
      var u = new URL(c, baseUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.href;
    } catch (_) { return ''; }
  }
  function kindFromMime(mime) {
    var m = String(mime || '').toLowerCase();
    if (m.indexOf('mpegurl') >= 0) return 'HLS stream';
    if (m.indexOf('dash+xml') >= 0) return 'DASH stream';
    if (m.indexOf('video/') === 0) {
      var sub = m.slice(6).split(/[;/]/)[0].trim();
      if (sub) return sub.toUpperCase() + ' video';
    }
    return '';
  }
  var ATTR_RE = /\b(property|name|content|src|href|title|aria-label|data-title|type)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  function attrsOf(tag) {
    var out = {}, m;
    ATTR_RE.lastIndex = 0;
    while ((m = ATTR_RE.exec(tag))) {
      var k = m[1].toLowerCase();
      if (!(k in out)) out[k] = m[2] != null ? m[2] : m[3];
    }
    return out;
  }
  function extractTitle(html) {
    var m = String(html || '').match(/<meta\b[^>]*(?:property|name)\s*=\s*["']og:title["'][^>]*?content\s*=\s*(?:"([^"]*)"|'([^']*)')/i) ||
            String(html || '').match(/<meta\b[^>]*content\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*(?:property|name)\s*=\s*["']og:title["']/i);
    if (m) { var t = unescapeHtml(m[1] != null ? m[1] : m[2]); if (t) return clip(t); }
    m = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (m) {
      t = unescapeHtml(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      if (t) return clip(t);
    }
    return '';
  }
  function extractVideosFromHtml(html, baseUrl) {
    var out = [], seen = {};
    if (!html) return out;
    var pageTitle = extractTitle(html);
    function add(candidate, requireDirect, title, kindHint, source) {
      if (out.length >= MAX_RESULTS) return;
      var r = resolve(candidate, baseUrl);
      if (!r || seen[r]) return;
      if (requireDirect && !isDirectVideo(r)) return;
      seen[r] = true;
      var t = clip(unescapeHtml(title || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      if (!t) t = fileTitleOf(r);
      out.push({ url: r, title: t, kind: kindHint || kindOf(r),
                 source: source, host: hostOf(r) });
    }
    var og = [], twitter = [], ogKind = '', m;
    var metaRe = /<meta\b[^>]*>/gi;
    while ((m = metaRe.exec(html))) {
      var a = attrsOf(m[0]);
      var key = String(a.property || a.name || '').toLowerCase();
      var content = a.content || '';
      if (!content) continue;
      if (key === 'og:video:type') ogKind = kindFromMime(content);
      else if (key === 'og:video:secure_url' || key === 'og:video:url' || key === 'og:video') og.push(content);
      else if (key === 'twitter:player:stream') twitter.push(content);
    }
    og.forEach(function (c) { add(c, false, pageTitle, ogKind, 'Page preview'); });
    twitter.forEach(function (c) { add(c, false, pageTitle, '', 'Page preview'); });
    var vsRe = /<(video|source)\b[^>]*>/gi;
    while ((m = vsRe.exec(html))) {
      var v = attrsOf(m[0]);
      if (v.src) add(v.src, false, v.title || v['aria-label'] || v['data-title'] || '',
                     kindFromMime(v.type), 'Page player');
    }
    var bareRe = /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mpd|mp4|m4v|mkv|webm|mov)(?:\?[^\s"'<>\\]*)?/gi;
    var flat = unescapeHtml(html);
    while ((m = bareRe.exec(flat)) && out.length < MAX_RESULTS)
      add(m[0], true, '', '', 'Page link');
    return out;
  }
  // Split a pasted list of links: one per line, or separated by spaces,
  // commas or semicolons. A comma inside a URL query is kept unless it
  // clearly starts the next link (comma right before a scheme/domain).
  // Returns normalized, de-duplicated links in paste order.
  function splitLinkList(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return [];
    s = s.replace(/[,;،](?=\s*(?:https?:\/\/|www\.|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[\/,;]|$)))/gi, '\n');
    var out = [], seen = {};
    s.split(/[\s;،]+/).forEach(function (part) {
      var link = normalize(part.replace(/,+$/, ''));
      if (!link || seen[link]) return;
      seen[link] = true;
      out.push(link);
    });
    return out;
  }
  // --- Dailymotion -----------------------------------------------------
  // Recognizes dailymotion.com/video/<id> (optional _slug), /embed/video/<id>,
  // dai.ly/<id> and ?video=<id> on Dailymotion domains. The public player
  // metadata endpoint then exposes the same HLS manifest the embed player
  // uses; deleted/private/password videos get a specific message instead —
  // no DRM/login bypass of any kind.
  function dailymotionId(url) {
    var u;
    try { u = new URL(normalize(url)); } catch (_) { return ''; }
    var host = u.hostname.toLowerCase().replace(/\.$/, '');
    var isDm = host === 'dailymotion.com' || host.endsWith('.dailymotion.com');
    var isShort = host === 'dai.ly' || host === 'www.dai.ly';
    if (!isDm && !isShort) return '';
    var m;
    if (isDm) {
      m = u.pathname.match(/^\/(?:embed\/)?video\/([A-Za-z0-9]+)(?:_.*)?\/?$/);
      if (m) return m[1];
      var q = u.searchParams.get('video') || '';
      m = q.match(/^([A-Za-z0-9]+)(?:_.*)?$/);
      if (m) return m[1];
      return '';
    }
    m = u.pathname.match(/^\/([A-Za-z0-9]+)(?:_.*)?\/?$/);
    return m ? m[1] : '';
  }
  function dailymotionMetadataUrl(id) {
    return 'https://www.dailymotion.com/player/metadata/video/' +
      encodeURIComponent(String(id || ''));
  }
  function parseDailymotionMetadata(text) {
    var data = text;
    if (typeof text === 'string') {
      try { data = JSON.parse(text); } catch (_) { data = null; }
    }
    if (!data || typeof data !== 'object')
      return { videos: [], error: 'Could not read this Dailymotion video. ' +
        'Try again, or paste a direct video link. / ' +
        'مقدرناش نقرا بيانات الفيديو من Dailymotion، جرّب تاني.' };
    var title = clip(unescapeHtml(data.title || '').replace(/\s+/g, ' ').trim());
    var videos = [], seen = {};
    function addQuality(label, entry) {
      var url = '', type = '';
      if (typeof entry === 'string') url = entry;
      else if (entry && typeof entry === 'object') {
        url = entry.url || entry.href || '';
        type = entry.type || '';
      }
      url = resolve(url, 'https://www.dailymotion.com/');
      if (!url || seen[url] || videos.length >= MAX_RESULTS) return;
      seen[url] = true;
      var t = title || 'Dailymotion video';
      if (label && label !== 'auto') t += ' — ' + label + 'p';
      videos.push({ url: url, title: t,
        kind: kindFromMime(type) || kindOf(url),
        source: 'Dailymotion', host: hostOf(url) });
    }
    var qualities = (data.qualities && typeof data.qualities === 'object')
      ? data.qualities : {};
    var labels = Object.keys(qualities).sort(function (a, b) {
      if (a === 'auto') return -1;
      if (b === 'auto') return 1;
      var na = parseInt(a, 10), nb = parseInt(b, 10);
      if (!isNaN(na) && !isNaN(nb)) return nb - na;
      if (!isNaN(na)) return -1;
      if (!isNaN(nb)) return 1;
      return 0;
    });
    labels.forEach(function (label) {
      var list = qualities[label];
      if (!Array.isArray(list)) list = [list];
      // One entry per quality (the first usable URL) keeps the pick list clean.
      for (var i = 0; i < list.length; i++) {
        var before = videos.length;
        addQuality(label, list[i]);
        if (videos.length > before) break;
      }
    });
    if (!videos.length && data.stream_hls_url)
      addQuality('auto', { url: data.stream_hls_url, type: 'application/x-mpegURL' });
    if (videos.length) return { videos: videos, error: '' };
    var err = (data.error && typeof data.error === 'object') ? data.error : {};
    var code = String(err.code || data.code || '');
    var msg = String(err.message || err.title ||
      (typeof data.error === 'string' ? data.error : '') || '');
    var status = Number(err.status_code || err.status || data.status_code || 0);
    var hay = (code + ' ' + msg).toLowerCase();
    if (code === 'DM002' || status === 410 ||
        /deleted|removed|no longer available/.test(hay))
      return { videos: [], error: 'This Dailymotion video has been deleted ' +
        'and is no longer available. / الفيديو ده على Dailymotion اتحذف ولم يعد متاحاً.' };
    if (data.private || data.is_private || data.password_protected ||
        data.password || /private|password|protected/.test(hay))
      return { videos: [], error: 'This Dailymotion video is private or ' +
        'password-protected, so it cannot be listed here. / ' +
        'الفيديو ده خاص أو محمي بكلمة سر، فمش هيظهر هنا.' };
    if (/geo|country|region|blocked in|not available in/.test(hay))
      return { videos: [], error: 'This Dailymotion video is not available ' +
        'in your region. / الفيديو ده مش متاح في منطقتك.' };
    if (/login|sign in|age|adult|verify/.test(hay))
      return { videos: [], error: 'This Dailymotion video needs a login or ' +
        'age check on Dailymotion itself, so it cannot be listed here. / ' +
        'الفيديو ده محتاج تسجيل دخول أو تحقق من السن على Dailymotion نفسه.' };
    if (msg)
      return { videos: [], error: 'Dailymotion could not provide this video (' +
        clip(msg) + '). / Dailymotion مقدرش يعرض الفيديو ده.' };
    return { videos: [], error: 'No playable video was found for this ' +
      'Dailymotion link. It may be private or protected. / ' +
      'مفيش فيديو قابل للتشغيل في لينك Dailymotion ده، ممكن يكون خاص أو محمي.' };
  }
  // SSRF guard (literal host / resolved IP): loopback, private, link-local
  // (incl. cloud metadata 169.254.169.254), CGNAT, multicast, reserved,
  // IPv6 loopback/ULA/link-local, *.local / *.internal / localhost.
  function isBlockedHost(host) {
    var h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!h) return true;
    if (h === 'localhost' || h.endsWith('.localhost') ||
        h.endsWith('.local') || h.endsWith('.internal') ||
        h.endsWith('.home.arpa')) return true;
    if (h.indexOf(':') >= 0) { // IPv6 literal
      if (h === '::1' || h === '::') return true;
      if (/^fe[89ab]/.test(h)) return true;          // fe80::/10 link-local
      if (/^f[cd]/.test(h)) return true;             // fc00::/7 unique-local
      if (/^ff/.test(h)) return true;                // multicast
      var mapped = h.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
      if (mapped) return isBlockedHost(mapped[1]);
      return false;
    }
    var parts = h.split('.');
    if (parts.length === 4 && parts.every(function (p) { return /^\d+$/.test(p); })) {
      var n = parts.map(Number);
      if (n.some(function (x) { return x > 255; })) return true;
      var a = n[0], b = n[1];
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 169 && b === 254) return true;       // link-local / metadata
      if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
      if (a === 192 && b === 0) return true;
      if (a === 198 && (b === 18 || b === 19)) return true;
      if (a >= 224) return true;                     // multicast / reserved
      return false;
    }
    // Bare integer / hex IP forms (e.g. 2130706433, 0x7f000001)
    if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/.test(h)) return true;
    return false;
  }
  return { MAX_RESULTS: MAX_RESULTS, MAX_LINKS: MAX_LINKS, normalize: normalize,
    looksLikeUrl: looksLikeUrl, isDirectVideo: isDirectVideo,
    hostOf: hostOf, kindOf: kindOf, fileTitleOf: fileTitleOf,
    extractTitle: extractTitle, extractVideosFromHtml: extractVideosFromHtml,
    splitLinkList: splitLinkList, dailymotionId: dailymotionId,
    dailymotionMetadataUrl: dailymotionMetadataUrl,
    parseDailymotionMetadata: parseDailymotionMetadata,
    isBlockedHost: isBlockedHost };
});
