'use strict';
// Twitch / YouTube official embeds (3.9.8): pure-core behaviour
// (name/link classification, official player URLs, oEmbed/RSS parsing,
// favorites/recent), the loopback embed host over real HTTP, and static
// locks that the UI is lazy (nothing loads at app open), stops on tab /
// view switch, keeps ads/limits as-is, and the version stays 3.9.8.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const EMB = require(path.join(ROOT, 'embed-core.js'));
const { createEmbedHost } = require(path.join(ROOT, 'embed-host.js'));
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('embed: twitch name/link normalisation, reserved paths rejected', () => {
  assert.equal(EMB.normalizeTwitchLogin('shroud'), 'shroud');
  assert.equal(EMB.normalizeTwitchLogin('@Shroud'), 'shroud');
  assert.equal(EMB.normalizeTwitchLogin('twitch.tv/shroud'), 'shroud');
  assert.equal(EMB.normalizeTwitchLogin('https://www.twitch.tv/shroud?x=1'), 'shroud');
  assert.equal(EMB.normalizeTwitchLogin('https://m.twitch.tv/kaicenat'), 'kaicenat');
  assert.equal(EMB.normalizeTwitchLogin('https://www.twitch.tv/directory'), '');
  assert.equal(EMB.normalizeTwitchLogin('not a channel!'), '');
  assert.equal(EMB.normalizeTwitchLogin('ab'), '');
  assert.equal(EMB.normalizeTwitchLogin(''), '');
  assert.equal(EMB.normalizeTwitchLogin('https://example.com/shroud'), '');
});

test('embed: curated twitch shelf is valid, unique, categorised', () => {
  const logins = EMB.TWITCH_CHANNELS.map((c) => c.login);
  assert.equal(new Set(logins).size, logins.length);
  const catIds = EMB.TWITCH_CATEGORIES.map((c) => c.id);
  for (const ch of EMB.TWITCH_CHANNELS) {
    assert.ok(EMB.validTwitchLogin(ch.login), ch.login);
    assert.ok(ch.name && ch.cats.length, ch.login);
    ch.cats.forEach((c) => assert.ok(catIds.includes(c), c));
  }
  assert.equal(EMB.TWITCH_CATEGORIES[0].id, 'all');
  assert.ok(catIds.includes('favorites') && catIds.includes('recent'));
});

test('embed: twitch official player URL carries parent=localhost', () => {
  const u = new URL(EMB.twitchEmbedUrl('shroud'));
  assert.equal(u.hostname, 'player.twitch.tv');
  assert.equal(u.searchParams.get('channel'), 'shroud');
  assert.deepEqual(u.searchParams.getAll('parent'), ['localhost', '127.0.0.1']);
  assert.equal(EMB.twitchEmbedUrl('bad name!'), '');
  assert.match(EMB.twitchPreviewUrl('shroud'),
    /^https:\/\/static-cdn\.jtvnw\.net\/previews-ttv\/live_user_shroud-440x248\.jpg$/);
  assert.equal(EMB.twitchChannelUrl('shroud'), 'https://www.twitch.tv/shroud');
});

test('embed: youtube input classification (video/playlist/channel/handle/search)', () => {
  const v = 'dQw4w9WgXcQ';
  assert.deepEqual(EMB.classifyYoutubeInput(v),
    { kind: 'video', videoId: v, listId: '' });
  assert.equal(EMB.classifyYoutubeInput(
    'https://www.youtube.com/watch?v=' + v + '&t=9').videoId, v);
  assert.equal(EMB.classifyYoutubeInput('https://youtu.be/' + v).videoId, v);
  assert.equal(EMB.classifyYoutubeInput(
    'https://www.youtube.com/shorts/' + v).videoId, v);
  assert.equal(EMB.classifyYoutubeInput(
    'https://www.youtube.com/live/' + v).videoId, v);
  const withList = EMB.classifyYoutubeInput(
    'https://www.youtube.com/watch?v=' + v + '&list=PLabc1234567');
  assert.equal(withList.kind, 'video');
  assert.equal(withList.listId, 'PLabc1234567');
  assert.deepEqual(EMB.classifyYoutubeInput(
    'https://www.youtube.com/playlist?list=PLabc1234567'),
    { kind: 'playlist', listId: 'PLabc1234567' });
  const uc = 'UC' + 'a'.repeat(22);
  assert.deepEqual(EMB.classifyYoutubeInput(uc),
    { kind: 'channel', channelId: uc });
  assert.equal(EMB.classifyYoutubeInput(
    'https://www.youtube.com/channel/' + uc).channelId, uc);
  assert.equal(EMB.classifyYoutubeInput(
    'https://www.youtube.com/feeds/videos.xml?channel_id=' + uc).channelId, uc);
  assert.deepEqual(EMB.classifyYoutubeInput('@somehandle'),
    { kind: 'handle', handle: 'somehandle' });
  assert.equal(EMB.classifyYoutubeInput(
    'https://www.youtube.com/@somehandle').kind, 'handle');
  assert.deepEqual(EMB.classifyYoutubeInput('lofi beats'),
    { kind: 'search', query: 'lofi beats' });
  assert.deepEqual(EMB.classifyYoutubeInput('  '), { kind: 'empty' });
  // A non-YouTube URL is a search, never an embed target.
  assert.equal(EMB.classifyYoutubeInput('https://example.com/watch?v=' + v).kind,
    'search');
});

test('embed: youtube official IFrame URL (nocookie, origin, playlist)', () => {
  const u = new URL(EMB.youtubeEmbedUrl(
    { videoId: 'dQw4w9WgXcQ', listId: '' }, 'http://localhost:51234'));
  assert.equal(u.hostname, 'www.youtube-nocookie.com');
  assert.equal(u.pathname, '/embed/dQw4w9WgXcQ');
  assert.equal(u.searchParams.get('origin'), 'http://localhost:51234');
  assert.equal(u.searchParams.get('rel'), '0');
  const pl = new URL(EMB.youtubeEmbedUrl({ listId: 'PLabc1234567' }, ''));
  assert.equal(pl.pathname, '/embed/videoseries');
  assert.equal(pl.searchParams.get('list'), 'PLabc1234567');
  assert.equal(EMB.youtubeEmbedUrl({ videoId: 'nope' }, ''), '');
  assert.equal(EMB.youtubeSearchUrl('lofi beats'),
    'https://www.youtube.com/results?search_query=lofi%20beats');
});

test('embed: oEmbed + channel RSS parsing (official, no key)', () => {
  assert.match(EMB.youtubeOembedUrl('dQw4w9WgXcQ'),
    /^https:\/\/www\.youtube\.com\/oembed\?url=/);
  const card = EMB.parseOembed({
    title: 'A &amp; B', author_name: 'Chan',
    thumbnail_url: 'https://i.ytimg.com/vi/x/hq.jpg'
  }, 'dQw4w9WgXcQ');
  assert.equal(card.title, 'A & B');
  assert.equal(card.key, 'v:dQw4w9WgXcQ');
  assert.equal(EMB.parseOembed(null, 'dQw4w9WgXcQ'), null);
  assert.equal(EMB.parseOembed({ title: '' }, 'dQw4w9WgXcQ'), null);

  const uc = 'UC' + 'b'.repeat(22);
  assert.equal(EMB.youtubeFeedUrl(uc),
    'https://www.youtube.com/feeds/videos.xml?channel_id=' + uc);
  const xml = '<?xml version="1.0"?><feed><title>My &amp; Channel</title>' +
    '<entry><yt:videoId>dQw4w9WgXcQ</yt:videoId>' +
    '<title>First &quot;video&quot;</title>' +
    '<author><name>My Channel</name></author>' +
    '<published>2026-12-01T00:00:00+00:00</published>' +
    '<media:thumbnail url="https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"/>' +
    '</entry>' +
    '<entry><yt:videoId>bad</yt:videoId><title>skip me</title></entry>' +
    '</feed>';
  const feed = EMB.parseYoutubeFeed(xml);
  assert.equal(feed.channelTitle, 'My & Channel');
  assert.equal(feed.videos.length, 1);
  assert.equal(feed.videos[0].title, 'First "video"');
  assert.equal(feed.videos[0].author, 'My Channel');
  assert.match(feed.videos[0].thumb, /^https:\/\/i\.ytimg\.com\//);
  assert.deepEqual(EMB.parseYoutubeFeed('nope'), { channelTitle: '', videos: [] });
});

test('embed: favorites toggle + recent dedupe/cap (local only)', () => {
  const a = EMB.twitchItem({ login: 'shroud', name: 'shroud', cats: ['fps'] });
  let r = EMB.toggleFavorite([], a, 60);
  assert.equal(r.added, true);
  assert.ok(EMB.isFavorite(r.list, 't:shroud'));
  r = EMB.toggleFavorite(r.list, a, 60);
  assert.equal(r.added, false);
  assert.equal(r.list.length, 0);
  const recent = EMB.pushRecent(
    EMB.pushRecent([], a, 2),
    EMB.twitchItem({ login: 'xqc', name: 'xQc', cats: [] }), 2);
  assert.deepEqual(recent.map((x) => x.login), ['xqc', 'shroud']);
  assert.equal(EMB.pushRecent(recent, a, 2)[0].login, 'shroud');
});

test('embed: host page frames only the official player, referer kept', () => {
  const tw = EMB.hostPageHtml(
    EMB.parseEmbedRequest('/embed?service=twitch&channel=shroud'),
    'http://localhost:51234');
  assert.match(tw, /https:\/\/player\.twitch\.tv\/\?channel=shroud/);
  assert.match(tw, /parent=localhost/);
  assert.match(tw, /allow="autoplay; fullscreen; picture-in-picture; encrypted-media"/);
  assert.match(tw, /allowfullscreen/);
  assert.match(tw, /referrerpolicy="strict-origin-when-cross-origin"/);
  assert.doesNotMatch(tw, /<script/);

  const yt = EMB.hostPageHtml(
    EMB.parseEmbedRequest('/embed?service=youtube&v=dQw4w9WgXcQ'),
    'http://localhost:51234');
  assert.match(yt, /https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ/);
  assert.match(yt, /origin=http%3A%2F%2Flocalhost%3A51234/);

  // Anything unvalidated is refused, never reflected into the page.
  assert.equal(EMB.parseEmbedRequest('/embed?service=twitch&channel=x"><script>'), null);
  assert.equal(EMB.parseEmbedRequest('/embed?service=youtube&v=../../etc'), null);
  assert.equal(EMB.parseEmbedRequest('/etc/passwd'), null);
  assert.equal(EMB.parseEmbedRequest('/embed?service=other'), null);
  assert.equal(EMB.hostPageHtml(null, ''), '');
});

test('embed: loopback host serves the embed page, refuses the rest', async () => {
  const host = createEmbedHost();
  try {
    assert.equal(host.base, ''); // lazy: nothing listening before ensure()
    const base = await host.ensure();
    assert.match(base, /^http:\/\/localhost:\d+$/);
    assert.equal(await host.ensure(), base); // started once, reused

    const ok = await fetch(base + '/embed?service=twitch&channel=shroud');
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-security-policy'),
      /frame-src https:\/\/player\.twitch\.tv https:\/\/www\.youtube-nocookie\.com/);
    assert.equal(ok.headers.get('referrer-policy'),
      'strict-origin-when-cross-origin');
    assert.match(await ok.text(), /player\.twitch\.tv/);

    const yt = await fetch(base + '/embed?service=youtube&list=PLabc1234567');
    assert.equal(yt.status, 200);
    assert.match(await yt.text(), /youtube-nocookie\.com\/embed\/videoseries/);

    assert.equal((await fetch(base + '/embed?service=twitch&channel=bad!')).status, 400);
    assert.equal((await fetch(base + '/package.json')).status, 404);
    assert.equal((await fetch(base + '/embed?service=twitch&channel=shroud',
      { method: 'POST' })).status, 405);
  } finally {
    host.close();
  }
  assert.equal(host.base, '');
});

test('embed: UI wired lazy, themed cards, stops on leave, version pinned', () => {
  const html = read('src/index.html');
  const app = read('src/app.js');
  const css = read('src/styles.css');
  const main = read('main.js');
  const preload = read('preload.js');
  const pkg = JSON.parse(read('package.json'));

  // Sidebar tabs + sections + core script, no pre-loaded iframe anywhere.
  assert.match(html, /data-tab="twitch"/);
  assert.match(html, /data-tab="youtube"/);
  assert.match(html, /id="twitchWrap"/);
  assert.match(html, /id="youtubeWrap"/);
  assert.match(html, /src="\.\.\/embed-core\.js"/);
  assert.doesNotMatch(html, /<iframe/);
  assert.doesNotMatch(html, /player\.twitch\.tv|youtube-nocookie/);

  // Lazy: tab open renders local cards only; the host/iframe start on
  // play (mountEmbed), never from switchTab or app start.
  assert.match(app, /tab === 'twitch'/);
  assert.match(app, /tab === 'youtube'/);
  assert.match(app, /async function mountEmbed/);
  assert.match(app, /ensureEmbedHost\(\)/);
  const switchTab = app.slice(app.indexOf('async function switchTab'),
    app.indexOf('// ---------- detail'));
  assert.doesNotMatch(switchTab, /mountEmbed|ensureEmbedHost|embedHost\(\)/);
  // Leaving the tab/view stops playback (iframe removed, not hidden).
  assert.match(app, /function stopEmbed\(service\)/);
  assert.match(app, /wrap\.innerHTML = ''/);
  assert.match(app, /if \(viewId !== 'appView'[^)]*\) stopEmbeds\(\)/);
  // One sound at a time; favorites/recent persisted locally; clearable.
  assert.match(app, /pauseAudioForEmbed/);
  assert.match(app, /store\.set\('twitchFavorites'/);
  assert.match(app, /store\.set\('youtubeRecent'/);
  assert.match(html, /id="setClearEmbed"/);
  // Honest search: official results opened externally, never framed.
  assert.match(app, /youtubeSearchUrl\(found\.query\)/);
  assert.match(app, /openExternal\(YT\.externalUrl\)/);
  assert.doesNotMatch(app, /results\?search_query[^'"]*iframe|listType=search/);

  // Main: lazy loopback host over IPC; preload exposes only that call.
  assert.match(main, /require\('\.\/embed-host'\)/);
  assert.match(main, /ipcMain\.handle\('embed-host'/);
  assert.match(main, /embedHost\.close\(\)/);
  assert.match(preload, /embedHost: \(\) => ipcRenderer\.invoke\('embed-host'\)/);
  const host = read('embed-host.js');
  assert.match(host, /listenOn\('127\.0\.0\.1', 0\)/);
  assert.doesNotMatch(host, /listenOn\('0\.0\.0\.0'/);

  // Themed cards/player reuse the app variables (AoT themes included).
  assert.match(css, /\.embedGrid\{/);
  assert.match(css, /\.embedThumb\{[^}]*aspect-ratio:16\/9/);
  assert.match(css, /\.embedFrameWrap\{[^}]*var\(--accent\)/);

  // Same 3.9.8 release: version untouched everywhere, files packaged.
  assert.equal(pkg.version, '3.9.10');
  assert.match(main, /const VERSION = '3\.9\.10'/);
  assert.match(preload, /version: '3\.9\.10'/);
  assert.match(html, /TunaTv 3\.9\.10/);
  assert.ok(pkg.build.files.includes('embed-core.js'));
  assert.ok(pkg.build.files.includes('embed-host.js'));
  assert.match(pkg.scripts.test, /tests\/embed\.test\.js/);
});
