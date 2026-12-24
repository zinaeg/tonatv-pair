// Poster URL normalisation + resilient fetching (shared by the Electron
// main process, the renderer, and node tests).
//
// Why this file exists (3.8): on the user's Movies grid almost every card
// showed the clapper placeholder and only two posters loaded. The image
// proxy itself existed, but it was fragile in exactly the ways provider
// poster URLs are messy:
//   * NO TIMEOUT: concurrency was capped at 8 with no abort, so a few
//     posters on a dead/slow host occupied every slot forever and the
//     rest of the grid queued behind them indefinitely.
//   * NO URL NORMALISATION: poster URLs with spaces / Arabic filenames /
//     brackets / stray "%" / protocol-relative or server-relative paths /
//     "&amp;" entities were handed to the network stack as-is and failed,
//     while the rare clean ASCII URL loaded (the two visible posters).
//   * ONE SHOT ONLY: a single attempt with a truncated User-Agent and no
//     Referer; hotlink-protected hosts answered 403, https hosts with a
//     bad certificate errored, some hosts returned an HTML error page
//     with HTTP 200 — and the renderer deleted the <img> on the first
//     error, leaving the clapper permanently.
// The rules here: normalise the URL properly, fetch with a real browser
// UA and a hard per-attempt timeout, retry with a same-origin Referer
// and with the other scheme (http<->https), and only accept bytes that
// actually look like an image (magic bytes win over the Content-Type
// header, which providers frequently get wrong).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TunaPosterCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
    'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  var ACCEPT = 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8';

  // First usable poster candidate from an Xtream row / info object.
  // Providers variously use stream_icon, cover, cover_big, movie_image,
  // backdrop_path (sometimes an array) — take the first non-empty string.
  function pickPoster(raw) {
    if (!raw || typeof raw !== 'object') return '';
    var fields = ['stream_icon', 'cover', 'cover_big', 'movie_image',
      'backdrop_path', 'poster', 'image', 'logo'];
    for (var i = 0; i < fields.length; i++) {
      var v = raw[fields[i]];
      if (Array.isArray(v)) v = v.find(function (x) { return typeof x === 'string' && x.trim(); });
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  }

  function decodeEntities(s) {
    return s.replace(/&amp;/gi, '&').replace(/&#0?38;/g, '&')
      .replace(/&quot;/gi, '"').replace(/&#0?39;|&apos;/gi, "'");
  }

  // Normalise a provider poster URL into a fetchable absolute http(s) URL,
  // or '' when there is nothing usable. `base` (the user's server origin)
  // resolves server-relative and protocol-relative paths.
  function normalizePosterUrl(raw, base) {
    if (Array.isArray(raw)) {
      raw = raw.find(function (x) { return typeof x === 'string' && x.trim(); }) || '';
    }
    if (typeof raw !== 'string') return '';
    var s = decodeEntities(raw.trim()).replace(/^["']+|["']+$/g, '').trim();
    if (!s || /^(data|blob):/i.test(s)) return s && /^data:image\//i.test(s) ? s : '';
    s = s.replace(/\\/g, '/'); // Windows-style separators from some panels
    var baseProto = 'http:';
    var baseOrigin = '';
    if (base) {
      try {
        var b = new URL(String(base));
        baseProto = b.protocol; baseOrigin = b.origin;
      } catch (_) {}
    }
    if (s.startsWith('//')) s = baseProto + s;
    else if (/^https?:\/*[^/]/i.test(s) && !/^https?:\/\//i.test(s)) {
      s = s.replace(/^(https?):\/*/i, '$1://'); // "http:/host", "http:host"
    } else if (!/^https?:\/\//i.test(s)) {
      if (!baseOrigin) return '';
      s = baseOrigin + (s.startsWith('/') ? s : '/' + s);
    }
    var u;
    try { u = new URL(s); } catch (_) { return ''; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (!u.hostname) return '';
    // URL() percent-encodes spaces/Arabic in the path but leaves [ ] { }
    // and a stray "%" untouched; strict servers/CDNs reject those.
    u.pathname = u.pathname
      .replace(/%(?![0-9a-fA-F]{2})/g, '%25')
      .replace(/[\[\]{}|^`]/g, function (c) {
        return '%' + c.charCodeAt(0).toString(16).toUpperCase();
      });
    return u.href;
  }

  function swapScheme(url) {
    if (/^https:\/\//i.test(url)) return 'http://' + url.slice(8);
    if (/^http:\/\//i.test(url)) return 'https://' + url.slice(7);
    return url;
  }

  // Identify an image by magic bytes; returns a MIME type or ''.
  // Accepts Buffer / Uint8Array / ArrayBuffer.
  function sniffImageType(input) {
    var b = input instanceof Uint8Array ? input : new Uint8Array(input || []);
    if (b.length < 4) return '';
    if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'image/png';
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
    if (b[0] === 0x42 && b[1] === 0x4D) return 'image/bmp';
    if (b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x01 && b[3] === 0x00) return 'image/x-icon';
    if (b.length >= 12 &&
        String.fromCharCode(b[0], b[1], b[2], b[3]) === 'RIFF' &&
        String.fromCharCode(b[8], b[9], b[10], b[11]) === 'WEBP') return 'image/webp';
    if (b.length >= 12 &&
        String.fromCharCode(b[4], b[5], b[6], b[7]) === 'ftyp' &&
        /^(avif|avis|heic|heix|mif1)$/.test(
          String.fromCharCode(b[8], b[9], b[10], b[11]))) return 'image/avif';
    // SVG is text: optional BOM/whitespace/XML prolog, then <svg.
    var head = '';
    for (var i = 0; i < Math.min(b.length, 512); i++) head += String.fromCharCode(b[i]);
    if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)?<svg[\s>]/i.test(head.replace(/^\uFEFF/, ''))) {
      return 'image/svg+xml';
    }
    return '';
  }

  function looksLikeHtml(input) {
    var b = input instanceof Uint8Array ? input : new Uint8Array(input || []);
    var head = '';
    for (var i = 0; i < Math.min(b.length, 256); i++) head += String.fromCharCode(b[i]);
    return /^\s*(<!doctype\s+html|<html[\s>])/i.test(head.replace(/^\uFEFF/, ''));
  }

  // Ordered fetch attempts for one poster. Attempt 1 is the plain
  // browser-like request; later attempts only run when earlier ones fail:
  // same-origin Referer (hotlink protection), then the other scheme
  // (bad https certificate / http-only or https-only host).
  function posterAttempts(url) {
    var origin = '';
    try { origin = new URL(url).origin; } catch (_) {}
    var swapped = swapScheme(url);
    var attempts = [
      { url: url, referer: '' },
      { url: url, referer: origin ? origin + '/' : '' }
    ];
    if (swapped !== url) attempts.push({ url: swapped, referer: '' });
    return attempts;
  }

  // Fetch one poster through fetchFn (Electron net.fetch in main, global
  // fetch in tests). Every attempt has a hard timeout so a dead host can
  // never hold a concurrency slot hostage. Resolves {type, buf} with buf
  // a Uint8Array; rejects only after every attempt failed.
  async function fetchPosterWith(fetchFn, rawUrl, opts) {
    opts = opts || {};
    var timeoutMs = opts.timeoutMs || 9000;
    var maxBytes = opts.maxBytes || 8 * 1024 * 1024;
    var url = normalizePosterUrl(rawUrl, opts.base);
    if (!url || /^data:/i.test(url)) throw new Error('bad-poster-url');
    var attempts = posterAttempts(url);
    var lastErr = null;
    for (var i = 0; i < attempts.length; i++) {
      var attempt = attempts[i];
      var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = null;
      try {
        var headers = {
          'User-Agent': BROWSER_UA,
          'Accept': ACCEPT,
          'Accept-Language': 'ar,en;q=0.8'
        };
        if (attempt.referer) headers.Referer = attempt.referer;
        var fetchPromise = Promise.resolve(fetchFn(attempt.url, {
          headers: headers,
          redirect: 'follow',
          signal: controller ? controller.signal : undefined
        }));
        var resp = await Promise.race([
          fetchPromise,
          new Promise(function (_, reject) {
            timer = setTimeout(function () {
              if (controller) { try { controller.abort(); } catch (_) {} }
              reject(new Error('poster-timeout'));
            }, timeoutMs);
          })
        ]);
        if (!resp || !resp.ok) throw new Error('http-' + (resp ? resp.status : 0));
        var buf = new Uint8Array(await resp.arrayBuffer());
        if (!buf.length || buf.length > maxBytes) throw new Error('bad-image-size');
        var type = sniffImageType(buf);
        if (!type) {
          // Unknown magic: trust an image/* header only when the body is
          // not an HTML error/challenge page served with HTTP 200.
          var headerType = '';
          try {
            headerType = String(resp.headers.get('content-type') || '')
              .split(';')[0].trim().toLowerCase();
          } catch (_) {}
          if (/^image\//.test(headerType) && !looksLikeHtml(buf)) type = headerType;
          else throw new Error('not-an-image');
        }
        return { type: type, buf: buf };
      } catch (err) {
        lastErr = err;
        // A definitive 404/410 on the original URL with a referer retry
        // still ahead is worth the referer attempt (some CDNs 404
        // hotlinks); the scheme swap is the last resort either way.
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    throw lastErr || new Error('poster-failed');
  }

  return {
    BROWSER_UA: BROWSER_UA,
    pickPoster: pickPoster,
    normalizePosterUrl: normalizePosterUrl,
    swapScheme: swapScheme,
    sniffImageType: sniffImageType,
    looksLikeHtml: looksLikeHtml,
    posterAttempts: posterAttempts,
    fetchPosterWith: fetchPosterWith
  };
});
