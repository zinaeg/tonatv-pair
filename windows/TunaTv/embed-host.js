// Loopback embed host (3.9.8, main process only): serves ONE tiny page
// at http://localhost:<random port>/embed that frames the official
// Twitch / YouTube player. The app UI is file://, which both services
// refuse (Twitch parent mismatch; YouTube Error 153 — no Referer), so
// the official iframe needs a real http origin: parent=localhost for
// Twitch, a loopback Referer for YouTube.
//
// Safety/perf contract:
//  - Lazy: nothing listens until the user first presses play on a
//    Twitch/YouTube card (ensure() is called from that click's IPC).
//  - Loopback only: bound to 127.0.0.1 and ::1, never the LAN; random
//    port; no directory, no files — only the fixed embed page built
//    from regex-validated ids (embed-core), everything else 404/400.
//  - The page can frame ONLY player.twitch.tv / youtube-nocookie.com
//    (CSP frame-src), loads no script, and is never cached.
'use strict';
const http = require('http');
const embedCore = require('./embed-core');

function createEmbedHost(core) {
  const C = core || embedCore;
  let servers = [];
  let base = '';
  let starting = null;

  function handler(req, res) {
    const send = (status, body, type) => {
      res.writeHead(status, {
        'Content-Type': type || 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Content-Security-Policy':
          "default-src 'none'; frame-src https://player.twitch.tv " +
          'https://www.youtube-nocookie.com; style-src \'unsafe-inline\'; ' +
          "base-uri 'none'; form-action 'none'"
      });
      res.end(body);
    };
    if (req.method !== 'GET') return send(405, 'method not allowed');
    const parsed = C.parseEmbedRequest(req.url || '');
    if (!parsed) {
      const pathOnly = String(req.url || '').split('?')[0];
      return send(pathOnly === '/embed' ? 400 : 404,
        pathOnly === '/embed' ? 'bad embed request' : 'not found');
    }
    // Origin of THIS page, so YouTube's origin param + Referer agree.
    const origin = 'http://' + (req.headers.host || 'localhost');
    const html = C.hostPageHtml(parsed, origin);
    if (!html) return send(400, 'bad embed request');
    return send(200, html, 'text/html; charset=utf-8');
  }

  function listenOn(host, port) {
    return new Promise((resolve, reject) => {
      const srv = http.createServer(handler);
      srv.once('error', reject);
      srv.listen(port, host, () => {
        srv.removeListener('error', reject);
        resolve(srv);
      });
    });
  }

  // Start once (concurrent callers share the same promise); resolves to
  // the base URL the renderer frames, e.g. http://localhost:51234.
  function ensure() {
    if (base) return Promise.resolve(base);
    if (starting) return starting;
    starting = (async () => {
      // IPv4 loopback first (random port), then IPv6 loopback on the
      // SAME port so "localhost" works however Windows resolves it.
      // Either family alone is enough; both failing rejects.
      let first = null;
      let firstErr = null;
      try { first = await listenOn('127.0.0.1', 0); }
      catch (e) { firstErr = e; }
      if (!first) {
        try { first = await listenOn('::1', 0); }
        catch (_) { throw firstErr || new Error('embed-host-unavailable'); }
      }
      servers = [first];
      const port = first.address().port;
      const other = first.address().address === '127.0.0.1' ? '::1' : '127.0.0.1';
      try { servers.push(await listenOn(other, port)); } catch (_) {}
      base = 'http://localhost:' + port;
      return base;
    })();
    starting.catch(() => { starting = null; });
    return starting;
  }

  function close() {
    servers.forEach((srv) => {
      try { if (srv.closeAllConnections) srv.closeAllConnections(); } catch (_) {}
      try { srv.close(); } catch (_) {}
    });
    servers = [];
    base = '';
    starting = null;
  }

  return { ensure, close, get base() { return base; } };
}

module.exports = { createEmbedHost };
