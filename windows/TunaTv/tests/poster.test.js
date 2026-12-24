'use strict';
// 3.8 poster regression tests. User screenshot: Movies grid with almost
// every card on the clapper placeholder, only two posters loaded. Causes
// fixed in poster-core + main + renderer: no fetch timeout (dead hosts
// held all 8 proxy slots forever), un-normalised provider URLs (spaces /
// Arabic filenames / relative paths / entities), one attempt only with a
// truncated UA and no Referer, HTML error pages accepted as images, and
// the renderer deleting the <img> on first error. All URLs here are
// public-shaped examples or a local test server — no user credentials.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const PC = require('../poster-core');

const JPEG = Buffer.concat([
  Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(64, 7),
  Buffer.from([0xFF, 0xD9])
]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
  Buffer.alloc(32, 3)
]);

test('normalize: spaces, Arabic, brackets, stray %, entities', () => {
  assert.equal(
    PC.normalizePosterUrl('http://cdn.example.com/posters/الفيل الأزرق 2014.jpg'),
    'http://cdn.example.com/posters/%D8%A7%D9%84%D9%81%D9%8A%D9%84%20%D8%A7%D9%84%D8%A3%D8%B2%D8%B1%D9%82%202014.jpg');
  assert.equal(
    PC.normalizePosterUrl('https://img.example.com/a b/[poster] (1).jpg?size=large&amp;lang=ar'),
    'https://img.example.com/a%20b/%5Bposter%5D%20(1).jpg?size=large&lang=ar');
  assert.equal(
    PC.normalizePosterUrl('http://x.example.com/100%.jpg'),
    'http://x.example.com/100%25.jpg');
  // Already-encoded URLs are not double-encoded.
  assert.equal(
    PC.normalizePosterUrl('http://x.example.com/already%20encoded.jpg'),
    'http://x.example.com/already%20encoded.jpg');
  assert.equal(
    PC.normalizePosterUrl('  "http://x.example.com/p.jpg"  '),
    'http://x.example.com/p.jpg');
  assert.equal(
    PC.normalizePosterUrl('http:\\\\x.example.com\\posters\\p.jpg'),
    'http://x.example.com/posters/p.jpg');
});

test('normalize: protocol-relative, server-relative, scheme repair, junk', () => {
  assert.equal(
    PC.normalizePosterUrl('//cdn.example.com/p.jpg', 'http://srv.example.com:2095'),
    'http://cdn.example.com/p.jpg');
  assert.equal(
    PC.normalizePosterUrl('/images/p.jpg', 'http://srv.example.com:2095'),
    'http://srv.example.com:2095/images/p.jpg');
  assert.equal(
    PC.normalizePosterUrl('images/p.jpg', 'https://srv.example.com'),
    'https://srv.example.com/images/p.jpg');
  assert.equal(PC.normalizePosterUrl('http:/x.example.com/p.jpg'),
    'http://x.example.com/p.jpg');
  assert.equal(PC.normalizePosterUrl(''), '');
  assert.equal(PC.normalizePosterUrl(null), '');
  assert.equal(PC.normalizePosterUrl('not a url'), '');
  assert.equal(PC.normalizePosterUrl('ftp://x.example.com/p.jpg'), '');
  assert.equal(PC.normalizePosterUrl(['/images/a.jpg'], 'http://s.example.com'),
    'http://s.example.com/images/a.jpg');
});

test('pickPoster: every provider field shape', () => {
  assert.equal(PC.pickPoster({ stream_icon: 'a.jpg', cover: 'b.jpg' }), 'a.jpg');
  assert.equal(PC.pickPoster({ stream_icon: '', cover: 'b.jpg' }), 'b.jpg');
  assert.equal(PC.pickPoster({ cover_big: 'c.jpg' }), 'c.jpg');
  assert.equal(PC.pickPoster({ movie_image: 'd.jpg' }), 'd.jpg');
  assert.equal(PC.pickPoster({ backdrop_path: ['', 'e.jpg'] }), 'e.jpg');
  assert.equal(PC.pickPoster({}), '');
  assert.equal(PC.pickPoster(null), '');
});

test('sniff: magic bytes win, HTML is not an image', () => {
  assert.equal(PC.sniffImageType(JPEG), 'image/jpeg');
  assert.equal(PC.sniffImageType(PNG), 'image/png');
  assert.equal(PC.sniffImageType(Buffer.from('GIF89a....')), 'image/gif');
  assert.equal(PC.sniffImageType(Buffer.from('RIFFxxxxWEBP....')), 'image/webp');
  assert.equal(PC.sniffImageType(Buffer.from('<svg xmlns="x"></svg>')), 'image/svg+xml');
  assert.equal(PC.sniffImageType(Buffer.from('<!DOCTYPE html><html>blocked</html>')), '');
  assert.equal(PC.looksLikeHtml(Buffer.from('<!DOCTYPE html><html>')), true);
  assert.equal(PC.looksLikeHtml(JPEG), false);
});

function fakeResp(status, body, type) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (h.toLowerCase() === 'content-type' ? (type || '') : null) },
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length)
  };
}

test('fetch: hotlink 403 retried with same-origin Referer', async () => {
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push({ url, referer: init.headers.Referer || '', ua: init.headers['User-Agent'] });
    if (!init.headers.Referer) return fakeResp(403, Buffer.from('<html>hotlink</html>'), 'text/html');
    return fakeResp(200, JPEG, 'application/octet-stream'); // wrong header, real JPEG
  };
  const out = await PC.fetchPosterWith(fetchFn, 'http://cdn.example.com/p.jpg');
  assert.equal(out.type, 'image/jpeg', 'magic bytes beat the wrong Content-Type');
  assert.equal(seen.length, 2);
  assert.equal(seen[1].referer, 'http://cdn.example.com/');
  assert.match(seen[0].ua, /Chrome\/126/, 'full browser UA, not the truncated one');
});

test('fetch: HTML 200 challenge rejected, scheme swap is last resort', async () => {
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    if (url.startsWith('https://')) {
      return fakeResp(200, Buffer.from('<!DOCTYPE html><html>challenge</html>'), 'text/html');
    }
    return fakeResp(200, PNG, 'image/png');
  };
  const out = await PC.fetchPosterWith(fetchFn, 'https://cdn.example.com/p.png');
  assert.equal(out.type, 'image/png');
  assert.equal(urls[urls.length - 1], 'http://cdn.example.com/p.png');
});

test('fetch: a hanging host times out instead of holding the slot', async () => {
  const fetchFn = (url, init) => new Promise((_, reject) => {
    if (init.signal) init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    // otherwise never resolves: dead host
  });
  const started = Date.now();
  await assert.rejects(
    PC.fetchPosterWith(fetchFn, 'http://dead.example.com/p.jpg', { timeoutMs: 60 }),
    /aborted|poster-timeout/);
  assert.ok(Date.now() - started < 2000, 'all attempts bounded by the timeout');
});

test('fetch: genuinely missing poster fails after attempts (clapper is honest)', async () => {
  let calls = 0;
  const fetchFn = async () => { calls++; return fakeResp(404, Buffer.from('nope'), 'text/plain'); };
  await assert.rejects(PC.fetchPosterWith(fetchFn, 'http://cdn.example.com/gone.jpg'), /http-404/);
  assert.equal(calls, 3, 'plain + referer + scheme-swap attempts, then give up');
});

test('fetch: real local server — redirect, Arabic path, slow-then-ok', async (t) => {
  const server = http.createServer((req, res) => {
    const path = decodeURIComponent(req.url.split('?')[0]);
    if (path === '/redir.jpg') {
      res.writeHead(302, { Location: encodeURI('/posters/الفيل الأزرق.jpg') });
      return res.end();
    }
    if (path === '/posters/الفيل الأزرق.jpg') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      return res.end(JPEG);
    }
    if (path === '/slow.jpg') {
      return setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(PNG);
      }, 250);
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  // Redirect chain ending at an Arabic filename with a space.
  const a = await PC.fetchPosterWith(fetch, base + '/redir.jpg');
  assert.equal(a.type, 'image/jpeg');
  // Raw un-encoded Arabic + space URL, as providers hand them out.
  const b = await PC.fetchPosterWith(fetch, base + '/posters/الفيل الأزرق.jpg');
  assert.equal(b.type, 'image/jpeg');
  // Slow but alive host still loads within the timeout.
  const c = await PC.fetchPosterWith(fetch, base + '/slow.jpg', { timeoutMs: 3000 });
  assert.equal(c.type, 'image/png');
});
