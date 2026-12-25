'use strict';
// Radio (3.9.6): pure-core behaviour (Egypt/Arabic-first directory queries,
// paging, mirror failover, favorites) + static locks that the UI is wired
// into the sidebar / Player-A bar, loads lazily, keeps playing in the
// background, and that update / Continue Watching / Categories are intact.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const RC = require(path.join(ROOT, 'radio-core.js'));
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const station = (over) => Object.assign({
  stationuuid: 'uuid-1', name: 'نجوم إف إم', url: 'http://x.example/old',
  url_resolved: 'http://x.example/stream.mp3', favicon: 'http://x.example/f.png',
  tags: 'music,arabic,pop', country: 'Egypt', countrycode: 'EG',
  language: 'arabic', codec: 'MP3', bitrate: 128, votes: 10,
  clickcount: 99, hls: 0, lastcheckok: 1
}, over || {});

test('radio: Egypt is the default category, Arabic second, favorites local', () => {
  assert.equal(RC.CATEGORIES[0].id, 'egypt');
  assert.equal(RC.CATEGORIES[1].id, 'arabic');
  assert.equal(RC.categoryById('favorites').params, null);
  assert.equal(RC.categoryById('nope').id, 'egypt');
});

test('radio: search URL is Egypt-filtered, popular-first, broken hidden, paged', () => {
  const u = new URL(RC.buildSearchUrl('de1', { category: 'egypt', offset: 60 }));
  assert.equal(u.hostname, 'de1.api.radio-browser.info');
  assert.equal(u.pathname, '/json/stations/search');
  assert.equal(u.searchParams.get('countrycode'), 'EG');
  assert.equal(u.searchParams.get('order'), 'clickcount');
  assert.equal(u.searchParams.get('reverse'), 'true');
  assert.equal(u.searchParams.get('hidebroken'), 'true');
  assert.equal(u.searchParams.get('limit'), String(RC.PAGE_SIZE));
  assert.equal(u.searchParams.get('offset'), '60');
});

test('radio: Arabic + tag categories and in-category name search', () => {
  const ar = new URL(RC.buildSearchUrl('de2', { category: 'arabic', query: 'نجوم' }));
  assert.equal(ar.searchParams.get('language'), 'arabic');
  assert.equal(ar.searchParams.get('name'), 'نجوم');
  const q = new URL(RC.buildSearchUrl('nl1', { category: 'quran' }));
  assert.equal(q.searchParams.get('tag'), 'quran');
  assert.equal(q.searchParams.get('tagExact'), 'true');
  const top = new URL(RC.buildSearchUrl('bogus-mirror', { category: 'top' }));
  assert.equal(top.hostname, 'de1.api.radio-browser.info');
  assert.equal(top.searchParams.get('countrycode'), null);
});

test('radio: normalize keeps url_resolved, drops broken/unplayable, dedupes', () => {
  const list = RC.normalizeStations([
    station(),
    station({ stationuuid: 'uuid-2', name: 'Broken', lastcheckok: 0 }),
    station({ stationuuid: 'uuid-3', name: '', url_resolved: 'http://x.example/a' }),
    station({ stationuuid: 'uuid-4', name: 'No stream', url_resolved: 'ftp://x/a' }),
    station({ stationuuid: 'uuid-1', name: 'Dupe uuid' }),
    station({ stationuuid: 'uuid-5', name: 'Dupe url' }),
    station({ stationuuid: 'uuid-6', name: 'HLS one',
              url_resolved: 'https://x.example/live.m3u8', hls: 1 })
  ]);
  assert.deepEqual(list.map((s) => s.uuid), ['uuid-1', 'uuid-6']);
  assert.equal(list[0].url, 'http://x.example/stream.mp3');
  assert.deepEqual(list[0].tags, ['music', 'arabic', 'pop']);
  assert.equal(list[0].hls, false);
  assert.equal(list[1].hls, true);
  assert.match(RC.stationMeta(list[0]), /Egypt · arabic · 128 kbps · MP3/);
});

test('radio: fetchStations fails over mirrors and reports hasMore by raw page', async () => {
  const seen = [];
  const page = await RC.fetchStations(async (url) => {
    seen.push(url);
    if (url.includes('de2.')) throw new Error('down');
    return [station(), station({ stationuuid: 'u2', url_resolved: 'http://x/2' })];
  }, { category: 'egypt', mirror: 'de2', limit: 2 });
  assert.equal(seen.length, 2);
  assert.match(seen[0], /de2\.api/);
  assert.equal(page.mirror, 'de1');
  assert.equal(page.stations.length, 2);
  assert.equal(page.hasMore, true);

  await assert.rejects(
    RC.fetchStations(async () => { throw new Error('down'); }, {}),
    (e) => e.code === 'radio-unreachable');
  await assert.rejects(
    RC.fetchStations(async () => ({ not: 'array' }), {}),
    (e) => e.code === 'radio-unreachable');
});

test('radio: favorites toggle persists the playable shape, newest first', () => {
  const st = RC.normalizeStation(station());
  let r = RC.toggleFavorite([], st);
  assert.equal(r.added, true);
  assert.equal(RC.isFavorite(r.list, 'uuid-1'), true);
  assert.equal(r.list[0].url, 'http://x.example/stream.mp3');
  const st2 = RC.normalizeStation(station({ stationuuid: 'u9', name: 'B',
    url_resolved: 'http://x/9' }));
  r = RC.toggleFavorite(r.list, st2);
  assert.deepEqual(r.list.map((f) => f.uuid), ['u9', 'uuid-1']);
  r = RC.toggleFavorite(r.list, st);
  assert.equal(r.added, false);
  assert.deepEqual(r.list.map((f) => f.uuid), ['u9']);
  assert.equal(RC.clickUrl('de1', 'a b'),
    'https://de1.api.radio-browser.info/json/url/a%20b');
});

test('radio: حكايات ودراما pins Arab Mix Drama + 256, then live Arabic drama', async () => {
  assert.equal(RC.CATEGORIES[2].id, 'drama');
  assert.match(RC.CATEGORIES[2].label, /حكايات ودراما/);
  const urls = [];
  const page = await RC.fetchStations(async (url) => {
    urls.push(url);
    // API also returns the pinned station: it must not duplicate.
    return [station({ stationuuid: '30a739aa-0ef2-484c-a45a-4be7fbcb9603',
      name: 'Arab Mix Drama',
      url_resolved: 'https://stream.zeno.fm/egynebf171zuv.acc' }),
      station({ stationuuid: 'other', name: 'Other Drama',
        url_resolved: 'https://x.example/drama' })];
  }, { category: 'drama' });
  assert.equal(urls.length, 3);
  assert.ok(urls.every((u) => u.includes('language=arabic')));
  assert.ok(urls.some((u) => u.includes('tag=radiodrama')));
  assert.ok(urls.some((u) => u.includes('tag=drama')));
  assert.deepEqual(page.stations.slice(0, 2).map((x) => x.name),
    ['Arab Mix Drama', 'Arab Mix Drama 256']);
  assert.equal(page.stations.filter((x) => x.name === 'Arab Mix Drama').length, 1);
  assert.equal(page.hasMore, false);
  // Arabic story search still surfaces the pinned stations by tag.
  const byTag = await RC.fetchStations(async () => [],
    { category: 'drama', query: 'حكايات' });
  assert.deepEqual(byTag.stations.map((x) => x.name),
    ['Arab Mix Drama', 'Arab Mix Drama 256']);
  const none = await RC.fetchStations(async () => [],
    { category: 'drama', query: 'zzzz' });
  assert.equal(none.stations.length, 0);
});

test('radio UI: sidebar tab, lazy load, Player-A bar, background playback', () => {
  const html = read('src/index.html');
  const app = read('src/app.js');
  const css = read('src/styles.css');
  const main = read('main.js');
  assert.ok(html.includes('data-tab="radio"'));
  assert.ok(html.indexOf('data-tab="radio"') < html.indexOf('id="btnSettings"'),
    'radio sits in the sidebar before Settings');
  assert.ok(html.includes('id="radioWrap"') && html.includes('id="radioBar"'));
  assert.ok(html.includes('<audio id="radioAudio" preload="none">'));
  assert.ok(html.indexOf('radio-core.js') < html.indexOf('src="app.js"'));
  // Lazy: directory fetch happens from the radio tab / search / refresh,
  // never from boot or home.
  assert.ok(app.includes("tab === 'radio'"));
  assert.ok(!/boot[\s\S]{0,400}loadRadio/.test(app.slice(app.indexOf('boot: restore'))));
  assert.ok(app.includes("store.get('radioFavorites'"));
  assert.ok(app.includes("store.set('radioFavorites'"));
  assert.ok(app.includes('pauseRadioForVideo()'), 'video pauses radio');
  assert.ok(app.includes('if (!video.paused) video.pause()'), 'radio pauses video');
  assert.ok(main.includes('backgroundThrottling: false'),
    'minimized/background window must not throttle radio audio');
  assert.ok(css.includes('#radioBar{') && css.includes('backdrop-filter:blur(18px)'),
    'radio bar reuses the Player-A floating glass style');
  assert.ok(css.includes('var(--accent)'), 'radio uses the theme accent');
});

test('3.9.10: versions match everywhere; update/CW/categories untouched', () => {
  const pkg = JSON.parse(read('package.json'));
  const main = read('main.js');
  const preload = read('preload.js');
  const html = read('src/index.html');
  const app = read('src/app.js');
  assert.equal(pkg.version, '3.9.10');
  assert.equal(main.match(/const VERSION = '([^']+)'/)[1], '3.9.10');
  assert.ok(preload.includes("version: '3.9.10'"));
  assert.ok(!html.includes('3.9.6'));
  assert.equal((html.match(/TunaTv 3\.9\.10/g) || []).length, 3);
  assert.ok(pkg.build.files.includes('radio-core.js'),
    'radio-core must ship inside the exe');
  // Update mechanism: same manifest + hash gate + installer spawn.
  assert.ok(main.includes('windows-version.json'));
  assert.ok(main.includes('spawn(tmpExe, [],'));
  assert.ok(main.includes('isValidSha256'));
  // Continue Watching + Categories still wired as before.
  assert.ok(app.includes('Continue Watching / كمّل مشاهدة'));
  assert.ok(app.includes("store.set('positions', S.positions)"));
  assert.ok(app.includes('function renderCategories()'));
  assert.ok(app.includes("['live', 'movies', 'series'].includes(S.tab)"),
    'categories panel still only for live/movies/series');
});
