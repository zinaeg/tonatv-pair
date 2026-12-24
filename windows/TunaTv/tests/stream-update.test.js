'use strict';
const test = require('node:test');
const assert = require('node:assert');
const SC = require('../stream-core');
const UC = require('../update-core');

test('stream: direct links', () => {
  assert.equal(SC.isDirectVideo('https://cdn.example.com/a/b.MP4?x=1'), true);
  assert.equal(SC.isDirectVideo('https://example.com/watch?v=1'), false);
  assert.equal(SC.kindOf('https://x.example.com/live.m3u8?t=2'), 'HLS stream');
  assert.equal(SC.kindOf('https://x.example.com/movie.mkv'), 'MKV video');
  assert.equal(SC.normalize(' "example.com/v.mp4" '), 'https://example.com/v.mp4');
  assert.equal(SC.looksLikeUrl('https://example.com/x'), true);
  assert.equal(SC.looksLikeUrl('not a url'), false);
});

test('stream: extract og/twitter/video/bare, dedupe, resolve relative', () => {
  const html = `<html><head><title>Page &amp; Title</title>
    <meta property="og:video" content="https://cdn.example.com/og.mp4">
    <meta property="og:video:type" content="video/mp4">
    <meta name="twitter:player:stream" content="/tw.m3u8">
    </head><body>
    <video src="rel/movie.webm" title="Rel Movie"></video>
    <source src="https://cdn.example.com/og.mp4">
    <a href="https://cdn.example.com/bare.mkv?sig=1">x</a>
    <script>var u="https:\\/\\/cdn.example.com\\/esc.m3u8";</script>
    </body></html>`;
  const v = SC.extractVideosFromHtml(html, 'https://example.com/watch/1');
  const urls = v.map(x => x.url);
  assert.deepEqual(urls, [
    'https://cdn.example.com/og.mp4',
    'https://example.com/tw.m3u8',
    'https://example.com/watch/rel/movie.webm',
    'https://cdn.example.com/bare.mkv?sig=1',
    'https://cdn.example.com/esc.m3u8'
  ]);
  assert.equal(v[0].source, 'Page preview');
  assert.equal(v[0].host, 'cdn.example.com');
  assert.equal(v[2].title, 'Rel Movie');
  assert.equal(v[2].kind, 'WEBM video');
});

test('stream: SSRF blocked hosts', () => {
  for (const h of ['localhost', 'x.local', '127.0.0.1', '10.0.0.5',
    '172.16.1.1', '192.168.1.1', '169.254.169.254', '100.64.0.1',
    '::1', 'fe80::1', 'fd00::1', '2130706433'])
    assert.equal(SC.isBlockedHost(h), true, h);
  for (const h of ['example.com', '8.8.8.8', '172.32.0.1', 'cdn.example.co.uk'])
    assert.equal(SC.isBlockedHost(h), false, h);
});

test('stream: dailymotion link recognition', () => {
  assert.equal(SC.dailymotionId('https://www.dailymotion.com/video/xb3jju2'), 'xb3jju2');
  assert.equal(SC.dailymotionId('https://www.dailymotion.com/video/x8ocv9e_some-title_here'), 'x8ocv9e');
  assert.equal(SC.dailymotionId('https://www.dailymotion.com/embed/video/x8ocv9e?autoplay=1'), 'x8ocv9e');
  assert.equal(SC.dailymotionId('https://dai.ly/x8ocv9e'), 'x8ocv9e');
  assert.equal(SC.dailymotionId('https://www.dailymotion.com/player.html?video=x8ocv9e'), 'x8ocv9e');
  assert.equal(SC.dailymotionId('dailymotion.com/video/x8ocv9e'), 'x8ocv9e');
  assert.equal(SC.dailymotionId('https://example.com/video/x8ocv9e'), '');
  assert.equal(SC.dailymotionId('https://www.dailymotion.com/playlist/x8ocv9e'), '');
  assert.equal(SC.dailymotionMetadataUrl('x8ocv9e'),
    'https://www.dailymotion.com/player/metadata/video/x8ocv9e');
});

test('stream: dailymotion metadata parse (ok, deleted, private)', () => {
  const ok = SC.parseDailymotionMetadata(JSON.stringify({
    title: 'A Public Video',
    qualities: {
      '720': [{ type: 'application/x-mpegURL', url: 'https://cdn.example.com/v720.m3u8' }],
      auto: [{ type: 'application/x-mpegURL',
               url: 'https://cdndirector.dailymotion.com/cdn/manifest/video/x8ocv9e.m3u8?sec=abc' }],
      '1080': [{ type: 'application/x-mpegURL', url: 'https://cdn.example.com/v1080.m3u8' }]
    }
  }));
  assert.equal(ok.error, '');
  assert.deepEqual(ok.videos.map(v => v.title),
    ['A Public Video', 'A Public Video — 1080p', 'A Public Video — 720p']);
  assert.equal(ok.videos[0].kind, 'HLS stream');
  assert.equal(ok.videos[0].source, 'Dailymotion');
  assert.equal(ok.videos[0].host, 'cdndirector.dailymotion.com');

  const deleted = SC.parseDailymotionMetadata(JSON.stringify({
    error: { code: 'DM002', message: 'Content deleted', status_code: 410 }
  }));
  assert.deepEqual(deleted.videos, []);
  assert.match(deleted.error, /has been deleted/);
  assert.match(deleted.error, /اتحذف/);

  const priv = SC.parseDailymotionMetadata(JSON.stringify({
    error: { code: 'DM004', message: 'This video is private', status_code: 403 }
  }));
  assert.deepEqual(priv.videos, []);
  assert.match(priv.error, /private or password-protected/);

  assert.match(SC.parseDailymotionMetadata('not json').error, /Could not read/);
  assert.match(SC.parseDailymotionMetadata('{"title":"x","qualities":{}}').error,
    /No playable video/);
});

test('stream: split a pasted list of links', () => {
  assert.deepEqual(SC.splitLinkList(
    'https://www.dailymotion.com/video/xb3jju2\n' +
    'https://dai.ly/x8ocv9e\nhttps://cdn.example.com/movie.mp4'),
    ['https://www.dailymotion.com/video/xb3jju2',
     'https://dai.ly/x8ocv9e',
     'https://cdn.example.com/movie.mp4']);
  // spaces and commas as separators, duplicates dropped, order kept
  assert.deepEqual(SC.splitLinkList(
    'https://a.example.com/1.mp4, https://b.example.com/2.mp4 https://a.example.com/1.mp4'),
    ['https://a.example.com/1.mp4', 'https://b.example.com/2.mp4']);
  assert.deepEqual(SC.splitLinkList(
    'https://a.example.com/1.mp4,https://b.example.com/2.mp4'),
    ['https://a.example.com/1.mp4', 'https://b.example.com/2.mp4']);
  // a comma inside a query string is not a separator
  assert.deepEqual(SC.splitLinkList('https://a.example.com/v.mp4?ids=1,2'),
    ['https://a.example.com/v.mp4?ids=1,2']);
  assert.deepEqual(SC.splitLinkList('  \n '), []);
  assert.deepEqual(SC.splitLinkList('example.com/movie.mp4'),
    ['https://example.com/movie.mp4']);
});

test('update: 3.5 over 2.9, manifest host guard', () => {
  assert.equal(UC.compareVersions('3.5.0', '2.9'), 1);
  assert.equal(UC.compareVersions('2.9', '3.5'), -1);
  assert.equal(UC.isUpdateAvailable('2.9', {
    version: '3.5',
    url: 'https://github.com/zinaeg/tonatv-pair/releases/download/windows-latest/TunaTv-portable.exe'
  }), true);
  assert.equal(UC.isUpdateAvailable('3.5', {
    version: '3.5', url: 'https://github.com/x/y.exe' }), false);
  assert.equal(UC.parseManifest({ version: '9.9', url: 'https://evil.example.com/x.exe' }), null);
});
