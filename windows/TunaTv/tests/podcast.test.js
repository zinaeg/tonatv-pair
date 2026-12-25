'use strict';
// Podcasts / smart sleep / notifications (3.9.7): pure-core behaviour
// (iTunes Arabic/stories discovery, RSS parsing, subscriptions + resume,
// new-episode detection, TheSportsDB match alerts, sleep fade planning)
// + static locks that the UI is wired into the sidebar / Player-A bar,
// loads lazily, checks alerts lightly, and that update / Continue
// Watching / Categories / Radio are intact.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const POD = require(path.join(ROOT, 'podcast-core.js'));
const AC = require(path.join(ROOT, 'alerts-core.js'));
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const show = (over) => Object.assign({
  collectionId: 123, collectionName: 'حكايات قبل النوم',
  artistName: 'راوي', feedUrl: 'https://feeds.example.com/show.xml',
  artworkUrl600: 'https://img.example.com/600.jpg',
  artworkUrl100: 'https://img.example.com/100.jpg',
  primaryGenreName: 'Fiction', trackCount: 42,
  releaseDate: '2026-12-01T00:00:00Z'
}, over || {});

const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
<channel>
  <title><![CDATA[حكايات &amp; روايات]]></title>
  <itunes:image href="https://img.example.com/cover.jpg"/>
  <item>
    <title>الحلقة &quot;الأخيرة&quot;</title>
    <guid isPermaLink="false">ep-3</guid>
    <pubDate>Wed, 24 Dec 2026 10:00:00 GMT</pubDate>
    <itunes:duration>1:02:03</itunes:duration>
    <itunes:summary><![CDATA[<p>وصف <b>الحلقة</b> التالتة</p>]]></itunes:summary>
    <enclosure url="https://cdn.example.com/ep3.mp3" type="audio/mpeg" length="10"/>
  </item>
  <item>
    <title>الحلقة التانية</title>
    <guid>ep-2</guid>
    <pubDate>Tue, 23 Dec 2026 10:00:00 GMT</pubDate>
    <itunes:duration>31:30</itunes:duration>
    <description>وصف عادي</description>
    <enclosure type="audio/x-m4a" url='https://cdn.example.com/ep2.m4a'/>
  </item>
  <item>
    <title>فيديو مش صوت</title>
    <guid>vid-1</guid>
    <enclosure url="https://cdn.example.com/v.mp4" type="video/mp4"/>
  </item>
  <item>
    <title>من غير ملف</title>
    <guid>none-1</guid>
  </item>
  <item>
    <title>الحلقة الأولى</title>
    <pubDate>Mon, 22 Dec 2026 10:00:00 GMT</pubDate>
    <itunes:duration>1800</itunes:duration>
    <enclosure url="https://cdn.example.com/ep1.mp3"/>
  </item>
  <item>
    <title>تكرار</title>
    <guid>ep-2</guid>
    <enclosure url="https://cdn.example.com/dupe.mp3" type="audio/mpeg"/>
  </item>
</channel></rss>`;

test('podcast: stories/Arabic first, subscribed local, EG storefront', () => {
  assert.equal(POD.CATEGORIES[0].id, 'stories');
  assert.match(POD.CATEGORIES[0].label, /حكايات/);
  assert.ok(POD.CATEGORIES[0].terms.some((t) => t.includes('حكايات')));
  assert.equal(POD.categoryById('subscribed').terms, null);
  assert.equal(POD.categoryById('nope').id, 'stories');
  const u = new URL(POD.buildSearchUrl({ term: 'حكايات' }));
  assert.equal(u.hostname, 'itunes.apple.com');
  assert.equal(u.searchParams.get('media'), 'podcast');
  assert.equal(u.searchParams.get('entity'), 'podcast');
  assert.equal(u.searchParams.get('country'), 'EG');
  assert.equal(u.searchParams.get('term'), 'حكايات');
});

test('podcast: normalize needs a public RSS feedUrl, dedupes id+feed', () => {
  const list = POD.normalizeShows([
    show(),
    show({ collectionId: 124, collectionName: 'من غير فيد', feedUrl: '' }),
    show({ collectionId: 125, collectionName: 'فيد غلط', feedUrl: 'ftp://x/feed' }),
    show({ collectionId: 123, collectionName: 'تكرار id',
           feedUrl: 'https://feeds.example.com/other.xml' }),
    show({ collectionId: 126, collectionName: 'تكرار فيد' })
  ]);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, '123');
  assert.equal(list[0].artwork, 'https://img.example.com/600.jpg');
  assert.match(POD.showMeta(list[0]), /42 حلقة/);
});

test('podcast: fetchShows merges Arabic terms, one failure never kills shelf', async () => {
  const urls = [];
  const page = await POD.fetchShows(async (url) => {
    urls.push(url);
    if (url.includes(encodeURIComponent('قصص صوتية'))) throw new Error('down');
    return { results: [show(),
      show({ collectionId: 9, collectionName: 'برنامج تاني',
             feedUrl: 'https://feeds.example.com/b.xml' })] };
  }, { category: 'stories' });
  assert.equal(urls.length, 3);
  assert.ok(urls.every((u) => u.includes('country=EG')));
  assert.equal(page.shows.length, 2); // deduped across terms

  const searched = await POD.fetchShows(async (url) => {
    assert.equal(new URL(url).searchParams.get('term'), 'ألف ليلة');
    return { results: [show()] };
  }, { category: 'stories', query: 'ألف ليلة' });
  assert.equal(searched.shows.length, 1);

  await assert.rejects(
    POD.fetchShows(async () => { throw new Error('down'); }, {}),
    (e) => e.code === 'podcast-unreachable');
});

test('podcast: RSS parse — audio only, CDATA/entities, durations, dedupe', () => {
  const feed = POD.parseFeed(FEED);
  assert.equal(feed.title, 'حكايات & روايات');
  assert.equal(feed.artwork, 'https://img.example.com/cover.jpg');
  assert.deepEqual(feed.episodes.map((e) => e.guid),
    ['ep-3', 'ep-2', 'https://cdn.example.com/ep1.mp3']);
  assert.equal(feed.episodes[0].title, 'الحلقة "الأخيرة"');
  assert.equal(feed.episodes[0].duration, 3723);
  assert.equal(feed.episodes[0].description, 'وصف الحلقة التالتة');
  assert.equal(feed.episodes[1].duration, 1890);
  assert.equal(feed.episodes[1].url, 'https://cdn.example.com/ep2.m4a');
  assert.equal(feed.episodes[2].duration, 1800);
  assert.ok(feed.episodes[0].pubTs > feed.episodes[1].pubTs);
  assert.equal(POD.parseDuration('62:03'), 3723);
  assert.equal(POD.parseDuration(''), 0);
  assert.equal(POD.parseDuration('abc'), 0);
  assert.throws(() => POD.parseFeed('<html>nope</html>'),
    (e) => e.code === 'podcast-bad-feed');
  assert.equal(POD.parseFeed(FEED, { limit: 2 }).episodes.length, 2);
  // Atom feeds: <entry> + <link rel="enclosure">.
  const atom = POD.parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom">
    <title>Atom Show</title>
    <entry><title>حلقة أتوم</title><id>urn:ep:1</id>
      <published>2026-12-24T10:00:00Z</published>
      <link rel="alternate" href="https://example.com/ep1"/>
      <link rel="enclosure" type="audio/mpeg" href="https://cdn.example.com/a1.mp3"/>
    </entry></feed>`);
  assert.equal(atom.episodes.length, 1);
  assert.equal(atom.episodes[0].guid, 'urn:ep:1');
  assert.equal(atom.episodes[0].url, 'https://cdn.example.com/a1.mp3');
  assert.ok(atom.episodes[0].pubTs > 0);
});

test('podcast: subscriptions + watermark; backlog never counts as new', () => {
  const s = POD.normalizeShow(show());
  const eps = POD.parseFeed(FEED).episodes;
  let r = POD.toggleSubscription([], s, POD.watermarkOf(eps));
  assert.equal(r.added, true);
  assert.equal(POD.isSubscribed(r.list, '123'), true);
  assert.equal(r.list[0].lastGuid, 'ep-3');
  // Same feed again: nothing new.
  assert.deepEqual(POD.newEpisodes(r.list[0], eps), []);
  // A newer episode appears above the watermark.
  const withNew = [{ guid: 'ep-4', title: 'جديدة', url: 'https://x/4.mp3',
                     pubTs: eps[0].pubTs + 86400000 }].concat(eps);
  assert.deepEqual(POD.newEpisodes(r.list[0], withNew).map((e) => e.guid),
    ['ep-4']);
  // Watermark guid rotated out: publish-time fallback.
  const rotated = withNew.slice(0, 2);
  assert.deepEqual(POD.newEpisodes(r.list[0], rotated).map((e) => e.guid),
    ['ep-4']);
  // No watermark yet (just subscribed): nothing is "new".
  assert.deepEqual(POD.newEpisodes({ lastGuid: '', lastPubTs: 0 }, eps), []);
  r = POD.toggleSubscription(r.list, s);
  assert.equal(r.added, false);
  assert.equal(r.list.length, 0);
});

test('podcast: resume positions saved, finished restarts, pruned', () => {
  const key = POD.episodeKey('123', { guid: 'ep-2' });
  assert.equal(key, '123|ep-2');
  let prog = POD.recordProgress({}, key,
    { pos: 754, dur: 1890, showId: '123', title: 'الحلقة التانية' });
  assert.equal(POD.resumePos(prog, key), 754);
  // A few seconds in is not a resume point.
  prog = POD.recordProgress(prog, 'x|y', { pos: 5, dur: 100 });
  assert.equal(prog['x|y'], undefined);
  // Near the end = finished; replay starts from zero.
  prog = POD.recordProgress(prog, key, { pos: 1880, dur: 1890 });
  assert.equal(prog[key].finished, true);
  assert.equal(POD.resumePos(prog, key), 0);
  prog = POD.recordProgress(prog, key, { pos: 100, dur: 1890, finished: true });
  assert.equal(prog[key].finished, true);
  // Pruning keeps the newest MAX_PROGRESS entries.
  let big = {};
  for (let i = 0; i < POD.MAX_PROGRESS + 5; i++)
    big = POD.recordProgress(big, 's|e' + i,
      { pos: 100, dur: 1000, ts: 1000 + i });
  assert.equal(Object.keys(big).length, POD.MAX_PROGRESS);
  assert.equal(big['s|e0'], undefined);
  assert.ok(big['s|e' + (POD.MAX_PROGRESS + 4)]);
});

test('alerts: TheSportsDB free URLs, team/event normalisation', () => {
  assert.equal(AC.teamSearchUrl('Al Ahly'),
    'https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t=Al%20Ahly');
  assert.match(AC.teamNextEventsUrl('133604'), /eventsnext\.php\?id=133604$/);
  // Arabic team names map to TheSportsDB's English index.
  assert.equal(AC.teamSearchTerm('الأهلي'), 'Al Ahly');
  assert.equal(AC.teamSearchTerm('الزمالك'), 'Zamalek');
  assert.equal(AC.teamSearchTerm('Arsenal'), 'Arsenal');
  assert.match(AC.teamSearchUrl('الأهلي'), /t=Al%20Ahly$/);
  const teams = AC.normalizeTeams([
    { idTeam: '1', strTeam: 'Al Ahly', strBadge: 'https://x/b.png',
      strLeague: 'Egyptian Premier League', strCountry: 'Egypt' },
    { idTeam: '', strTeam: 'No id' },
    { idTeam: '1', strTeam: 'Dupe' },
    null
  ]);
  assert.equal(teams.length, 1);
  assert.equal(teams[0].name, 'Al Ahly');
  const events = AC.normalizeEvents([
    { idEvent: 'e2', strEvent: 'Al Ahly vs Zamalek', strHomeTeam: 'Al Ahly',
      strAwayTeam: 'Zamalek', strTimestamp: '2026-12-26T18:00:00',
      strLeague: 'Egyptian Premier League' },
    { idEvent: 'e1', strHomeTeam: 'Al Ahly', strAwayTeam: 'Pyramids',
      dateEvent: '2026-12-25', strTime: '19:00:00' },
    { idEvent: 'bad', strHomeTeam: 'X', strAwayTeam: 'Y' }
  ]);
  assert.deepEqual(events.map((e) => e.id), ['e1', 'e2']); // sorted, bad dropped
  assert.equal(events[0].title, 'Al Ahly vs Pyramids');
  assert.equal(events[1].ts, Date.parse('2026-12-26T18:00:00Z') ||
    events[1].ts); // timestamp parsed (zone handling is upstream's)
});

test('alerts: followed teams toggle; match alert fires once in lead window', () => {
  const team = AC.normalizeTeam({ idTeam: '1', strTeam: 'Al Ahly' });
  let r = AC.toggleTeam([], team);
  assert.equal(r.added, true);
  assert.equal(AC.isFollowed(r.list, '1'), true);
  r = AC.toggleTeam(r.list, team);
  assert.equal(r.added, false);

  const now = Date.parse('2026-12-25T17:40:00Z');
  const events = AC.normalizeEvents([
    { idEvent: 'soon', strHomeTeam: 'Al Ahly', strAwayTeam: 'Zamalek',
      dateEvent: '2026-12-25', strTime: '18:00:00' },     // in 20 min
    { idEvent: 'later', strHomeTeam: 'Al Ahly', strAwayTeam: 'Pyramids',
      dateEvent: '2026-12-28', strTime: '18:00:00' },     // days away
    { idEvent: 'started', strHomeTeam: 'Al Ahly', strAwayTeam: 'Ismaily',
      dateEvent: '2026-12-25', strTime: '17:35:00' },     // just kicked off
    { idEvent: 'old', strHomeTeam: 'Al Ahly', strAwayTeam: 'Masry',
      dateEvent: '2026-12-25', strTime: '15:00:00' }      // long over
  ]);
  let due = AC.dueMatchAlerts(events, now, 30, []);
  assert.deepEqual(due.map((e) => e.id), ['started', 'soon']);
  // Already notified for this lead: never again.
  let notified = AC.rememberNotified([], AC.matchAlertKey('soon', 30));
  notified = AC.rememberNotified(notified, AC.matchAlertKey('started', 30));
  assert.deepEqual(AC.dueMatchAlerts(events, now, 30, notified), []);
  assert.equal(AC.hasNotified(notified, 'match|soon|30'), true);
  assert.equal(AC.nextMatch(events, now).id, 'started');
  // De-dupe store is pruned.
  let many = [];
  for (let i = 0; i < AC.MAX_NOTIFIED + 3; i++)
    many = AC.rememberNotified(many, 'k' + i);
  assert.equal(many.length, AC.MAX_NOTIFIED);
  assert.equal(AC.episodeAlertKey('123', 'ep-4'), 'ep|123|ep-4');
});

test('sleep: episode/minutes/clock plans, deadline rollover, fade curve', () => {
  assert.deepEqual(AC.normalizeSleepPlan({ mode: 'bogus' }),
    { mode: 'off', minutes: 30, clock: '' });
  assert.equal(AC.normalizeSleepPlan({ mode: 'clock', clock: '' }).mode, 'off');
  const now = new Date(2026, 11, 25, 23, 30, 0).getTime();
  assert.equal(AC.sleepDeadlineMs({ mode: 'minutes', minutes: 45 }, now),
    now + 45 * 60000);
  const clock = AC.sleepDeadlineMs({ mode: 'clock', clock: '00:15' }, now);
  assert.ok(clock > now && clock - now < 3600000, 'clock rolls to tomorrow');
  assert.equal(AC.sleepDeadlineMs({ mode: 'episode' }, now), 0);
  assert.equal(AC.sleepDeadlineMs({ mode: 'off' }, now), 0);
  // Fade: full until the last 30s, smooth ramp, silence at the end.
  assert.equal(AC.fadeFactor(60000), 1);
  assert.equal(AC.fadeFactor(30000), 1);
  assert.equal(AC.fadeFactor(0), 0);
  assert.equal(AC.fadeFactor(-5000), 0);
  const mid = AC.fadeFactor(15000);
  assert.ok(mid > 0.4 && mid < 0.6, 'mid-fade is about half volume');
  assert.ok(AC.fadeFactor(5000) < AC.fadeFactor(15000));
  assert.equal(AC.sleepLabel({ mode: 'episode' }), '🌙 بعد الحلقة');
  assert.equal(AC.sleepLabel({ mode: 'minutes', minutes: 30 }), '🌙 30د');
  assert.equal(AC.sleepLabel({ mode: 'clock', clock: '23:45' }), '🌙 23:45');
});

test('podcast UI: tab, lazy load, Player-A bar reuse, resume, sleep, alerts', () => {
  const html = read('src/index.html');
  const app = read('src/app.js');
  const css = read('src/styles.css');
  const main = read('main.js');
  const preload = read('preload.js');
  assert.ok(html.includes('data-tab="podcasts"'));
  assert.ok(html.indexOf('data-tab="radio"') < html.indexOf('data-tab="podcasts"') &&
            html.indexOf('data-tab="podcasts"') < html.indexOf('id="btnSettings"'),
    'podcasts sits after radio, before Settings');
  assert.ok(html.includes('id="podcastWrap"') && html.includes('id="podcastDetail"'));
  assert.ok(html.includes('id="podcastSeek"') && html.includes('id="podcastSleepBar"'));
  assert.ok(html.includes('id="sleepPanel"') && html.includes('id="sleepClock"'));
  assert.ok(html.includes('id="teamSearchInput"') && html.includes('id="myTeams"'));
  assert.ok(html.indexOf('podcast-core.js') < html.indexOf('src="app.js"'));
  assert.ok(html.indexOf('alerts-core.js') < html.indexOf('src="app.js"'));
  // One shared audio element/bar: no second player for podcasts.
  assert.equal((html.match(/<audio /g) || []).length, 1);
  assert.ok(app.includes("tab === 'podcasts'"));
  assert.ok(!/boot[\s\S]{0,400}loadPodcasts/.test(app.slice(app.indexOf('boot: restore'))),
    'podcasts never load at boot');
  assert.ok(app.includes("store.get('podcastSubs'"));
  assert.ok(app.includes("store.set('podcastProgress'"));
  assert.ok(app.includes('savePodcastProgress(false)'), 'position saved on pause/switch');
  assert.ok(app.includes('pendingResume'), 'episode resumes where it stopped');
  assert.ok(app.includes('pauseRadioForVideo()'), 'video still pauses audio');
  // Smart sleep: fade multiplier, episode end, clock + custom minutes.
  assert.ok(app.includes('AC.fadeFactor(remaining, AC.FADE_MS)'));
  assert.ok(app.includes("SLEEP.plan.mode === 'episode'"));
  assert.ok(app.includes("setSleep({ mode: 'clock', clock })"));
  // Light alert checks + exactly-once keys + Windows toast via main.
  assert.ok(app.includes('setTimeout(() => runAlertChecks(false), 90000)'));
  assert.ok(app.includes('30 * 60 * 1000') && app.includes('15 * 60 * 1000'));
  assert.ok(app.includes('AC.episodeAlertKey') && app.includes('AC.matchAlertKey'));
  assert.ok(main.includes("ipcMain.handle('notify'"));
  assert.ok(main.includes('new Notification('));
  assert.ok(main.includes("app.setAppUserModelId('com.abdelrahman.tunatv')"),
    'Windows toasts need the AppUserModelId');
  assert.ok(preload.includes("ipcRenderer.invoke('notify'"));
  assert.ok(css.includes('#podcastGrid{') && css.includes('.episodeRow{'));
  assert.ok(css.includes('var(--accent)'), 'podcast UI uses the theme accent');
});

test('3.9.10: versions + cores ship; update/CW/categories/radio untouched', () => {
  const pkg = JSON.parse(read('package.json'));
  const main = read('main.js');
  const preload = read('preload.js');
  const html = read('src/index.html');
  const app = read('src/app.js');
  assert.equal(pkg.version, '3.9.10');
  assert.equal(main.match(/const VERSION = '([^']+)'/)[1], '3.9.10');
  assert.ok(preload.includes("version: '3.9.10'"));
  assert.equal((html.match(/TunaTv 3\.9\.10/g) || []).length, 3);
  assert.ok(pkg.build.files.includes('podcast-core.js'));
  assert.ok(pkg.build.files.includes('alerts-core.js'));
  assert.ok(pkg.build.files.includes('radio-core.js'));
  // Update mechanism unchanged.
  assert.ok(main.includes('windows-version.json'));
  assert.ok(main.includes('spawn(tmpExe, [],'));
  assert.ok(main.includes('isValidSha256'));
  // Continue Watching + Categories unchanged.
  assert.ok(app.includes('Continue Watching / كمّل مشاهدة'));
  assert.ok(app.includes("store.set('positions', S.positions)"));
  assert.ok(app.includes("['live', 'movies', 'series'].includes(S.tab)"));
  // Radio unchanged: tab, lazy load, favorites, background playback.
  assert.ok(html.includes('data-tab="radio"'));
  assert.ok(app.includes("store.get('radioFavorites'"));
  assert.ok(main.includes('backgroundThrottling: false'));
});

// --- Renderer simulation: real cores + app.js in a minimal DOM stub -----
// Drives the Podcasts tab end to end (discover -> subscribe -> episodes ->
// play/resume -> smart sleep fade -> new-episode + match notifications)
// with a fake bridge. No browser here; the user's Windows device remains
// the visual/notification proof.
const vm = require('node:vm');

class El {
  constructor(id) {
    this.id = id || ''; this.children = []; this.dataset = {};
    this.style = { setProperty() {} };
    this._classes = new Set(); this._listeners = {}; this._qs = {};
    this.textContent = ''; this.value = ''; this.min = 0; this.max = 100;
    const self = this;
    this.classList = {
      add: (...c) => c.forEach((x) => self._classes.add(x)),
      remove: (...c) => c.forEach((x) => self._classes.delete(x)),
      toggle: (c, force) => {
        if (force === undefined) force = !self._classes.has(c);
        if (force) self._classes.add(c); else self._classes.delete(c);
        return force;
      },
      contains: (c) => self._classes.has(c)
    };
  }
  set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get className() { return [...this._classes].join(' '); }
  set innerHTML(v) { this._html = v; if (!v) this.children = []; }
  get innerHTML() { return this._html || ''; }
  appendChild(c) {
    if (c && c.isFragment) this.children.push(...c.children);
    else this.children.push(c);
    return c;
  }
  remove() {} focus() {}
  click() { this.dispatch('click', { preventDefault() {}, stopPropagation() {}, target: this }); }
  addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); }
  removeEventListener(t, fn) {
    this._listeners[t] = (this._listeners[t] || []).filter((f) => f !== fn);
  }
  dispatch(t, ev) {
    (this._listeners[t] || []).slice()
      .forEach((fn) => fn(ev || { preventDefault() {}, target: this }));
  }
  querySelector(sel) { return this._qs[sel] || (this._qs[sel] = new El()); }
  querySelectorAll() { return []; }
}
function makeMedia(el) {
  el.paused = true; el.duration = NaN; el.currentTime = 0;
  el.volume = 1; el.muted = false; el.playbackRate = 1; el.readyState = 4;
  el.textTracks = []; el.ended = false;
  el.play = function () { this.paused = false; this.ended = false; return Promise.resolve(); };
  el.pause = function () { this.paused = true; this.dispatch('pause'); };
  el.load = function () {};
  el.removeAttribute = function () { this.src = ''; };
  return el;
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

test('podcast UI sim: discover, subscribe, resume, sleep fade, alerts', async () => {
  let feedXml = FEED;
  const notifyCalls = [];
  const els = {};
  const tabs = ['home', 'live', 'movies', 'series', 'favorites', 'stream',
    'radio', 'podcasts'].map((t) => {
      const el = new El(); el.dataset.tab = t; return el;
    });
  const document = {
    getElementById(id) {
      if (!els[id]) {
        els[id] = new El(id);
        if (['video', 'previewVideo', 'radioAudio'].includes(id)) makeMedia(els[id]);
        if (id === 'seekBar' || id === 'podcastSeek') { els[id].max = 1000; els[id].value = 0; }
        if (id === 'volumeBar' || id === 'radioVolume') { els[id].max = 100; els[id].value = 100; }
        if (id.endsWith('View')) els[id]._classes.add('hidden');
      }
      return els[id];
    },
    createElement() { return new El(); },
    createDocumentFragment() { const f = new El(); f.isFragment = true; return f; },
    querySelectorAll(sel) {
      if (sel === '.mainTab') return tabs;
      if (sel === '.podcastOnly')
        return ['podcastBack15', 'podcastFwd30', 'podcastSpeed', 'podcastSleepBar']
          .map((id) => document.getElementById(id));
      return [];
    },
    querySelector() { return new El(); },
    addEventListener() {},
    documentElement: new El(), fullscreenElement: null,
    exitFullscreen() { return Promise.resolve(); },
    activeElement: null, body: new El()
  };
  const store = new Map([
    ['tunatv.login', JSON.stringify({ mode: 'xtream',
      server: 'http://srv.example:8080', user: 'u', pass: 'p' })],
    ['tunatv.podcastProgress', JSON.stringify({
      '123|ep-2': { pos: 754, dur: 1890, ts: Date.now(),
                    finished: false, showId: '123', title: 'الحلقة التانية' }
    })]
  ]);
  const kickoff = new Date(Date.now() + 20 * 60000).toISOString();
  const bridge = {
    fetchText: async (url) => {
      let body;
      if (url.includes('itunes.apple.com'))
        body = JSON.stringify({ resultCount: 1, results: [show()] });
      else if (url.includes('feeds.example.com')) body = feedXml;
      else if (url.includes('searchteams.php'))
        body = JSON.stringify({ teams: [{ idTeam: '1', strTeam: 'Al Ahly',
          strLeague: 'Egyptian Premier League', strCountry: 'Egypt' }] });
      else if (url.includes('eventsnext.php'))
        body = JSON.stringify({ events: [{ idEvent: 'm1',
          strEvent: 'Al Ahly vs Zamalek', strHomeTeam: 'Al Ahly',
          strAwayTeam: 'Zamalek', strTimestamp: kickoff,
          strLeague: 'Egyptian Premier League' }] });
      else if (url.includes('action=get_')) body = '[]';
      else if (url.includes('player_api.php'))
        body = JSON.stringify({ user_info: { auth: '1', exp_date: '1893456000' } });
      else return { ok: false, status: 404, body: '' };
      return { ok: true, status: 200, body };
    },
    streamFetch: async () => ({ ok: false, status: 0 }),
    playExternal: async () => ({ ok: false, error: 'mpv-missing' }),
    checkUpdate: async () => ({ ok: true, available: false, current: '3.9.7' }),
    getUpdateResult: async () => ({ action: 'none' }),
    onUpdateProgress() {}, openExternal: async () => true,
    notify: async (opts) => { notifyCalls.push(opts); return { ok: true }; },
    onNotifyClick() {},
    version: '3.9.7'
  };
  class Hls { static isSupported() { return false; } }
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    queueMicrotask, URL, URLSearchParams, Promise, Date, Math, JSON, document,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    navigator: {}, confirm: () => true,
    fetch: async () => { throw new Error('no network in tests'); },
    Hls, tunaBridge: bridge, addEventListener() {}
  };
  sandbox.window = sandbox; sandbox.self = sandbox;
  vm.createContext(sandbox);
  for (const f of ['theme-core.js', 'stream-core.js', 'player-core.js', 'poster-core.js',
                   'radio-core.js', 'podcast-core.js', 'alerts-core.js',
                   'src/app.js'])
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox,
      { filename: f });
  await tick(60); // saved login -> home

  // Open Podcasts: Arabic/stories shelf loads lazily, one deduped card.
  tabs.find((t) => t.dataset.tab === 'podcasts').click();
  await tick(60);
  const grid = document.getElementById('podcastGrid');
  assert.equal(grid.children.length, 1, 'one show card; status=' + document.getElementById('podcastStatus').textContent + ' toast=' + document.getElementById('toast').textContent);
  grid.children[0].children[0].click(); // card main -> detail
  await tick(60);
  const rows = document.getElementById('podcastEpisodeList').children;
  assert.equal(rows.length, 3, 'three audio episodes listed');

  // Subscribe (watermark = newest), then a new episode appears in feed.
  document.getElementById('podcastSubscribe').click();
  await tick(20);
  const subs = JSON.parse(store.get('tunatv.podcastSubs'));
  assert.equal(subs.length, 1);
  assert.equal(subs[0].lastGuid, 'ep-3');
  feedXml = FEED.replace('<item>\n    <title>الحلقة &quot;الأخيرة&quot;</title>',
    `<item><title>حلقة جديدة خالص</title><guid>ep-4</guid>
     <pubDate>Thu, 25 Dec 2026 10:00:00 GMT</pubDate>
     <enclosure url="https://cdn.example.com/ep4.mp3" type="audio/mpeg"/></item>
     <item>\n    <title>الحلقة &quot;الأخيرة&quot;</title>`);
  const epToggle = document.getElementById('setNotifyEpisodes');
  epToggle.value = 'on';
  epToggle.dispatch('change', { target: epToggle });
  await tick(80);
  assert.ok(notifyCalls.some((n) => n.title.includes('حلقة جديدة') &&
    n.body.includes('حلقة جديدة خالص')), 'new-episode notification fired');
  // Exactly once: another forced check does not re-notify ep-4.
  const before = notifyCalls.length;
  epToggle.dispatch('change', { target: epToggle });
  await tick(80);
  assert.equal(notifyCalls.length, before, 'no duplicate episode alert');

  // Play episode 2: resumes at the saved 754s.
  const audio = document.getElementById('radioAudio');
  rows[1].click();
  await tick(30);
  assert.match(audio.src, /ep2\.m4a/);
  audio.duration = 1890;
  audio.dispatch('loadedmetadata');
  assert.equal(audio.currentTime, 754, 'resumed where it stopped');
  assert.equal(document.getElementById('radioBarName').textContent, 'الحلقة التانية');
  assert.ok(!document.getElementById('podcastSeekRow').classList.contains('hidden'));

  // Pause saves the position; play again and arm end-of-episode sleep.
  document.getElementById('radioPlayPause').click();
  await tick(20);
  assert.equal(audio.paused, true);
  let prog = JSON.parse(store.get('tunatv.podcastProgress'));
  assert.equal(prog['123|ep-2'].pos, 754);
  document.getElementById('radioPlayPause').click();
  await tick(20);
  document.getElementById('podcastSleepBar').click(); // -> بعد الحلقة
  assert.match(document.getElementById('podcastSleepBar').textContent, /بعد الحلقة/);
  audio.currentTime = 1875; // 15s left: inside the 30s fade
  await tick(700); // sleep tick (500ms)
  assert.ok(audio.volume < 0.65 && audio.volume > 0.2,
    'volume faded near episode end, got ' + audio.volume);
  audio.ended = true;
  audio.dispatch('ended');
  await tick(30);
  assert.equal(document.getElementById('podcastSleepBar').textContent, '🌙',
    'sleep disarmed after episode');
  prog = JSON.parse(store.get('tunatv.podcastProgress'));
  assert.equal(prog['123|ep-2'].finished, true, 'episode marked finished');

  // Follow a team: match in 20 min inside the 30-min lead notifies once.
  document.getElementById('teamSearchInput').value = 'Al Ahly';
  document.getElementById('teamSearchBtn').click();
  await tick(60);
  const results = document.getElementById('teamResults').children;
  assert.equal(results.length, 1, 'team found');
  results[0].children[results[0].children.length - 1].click(); // Follow
  await tick(100);
  assert.ok(notifyCalls.some((n) => n.title.includes('Al Ahly') &&
    n.body.includes('Zamalek')), 'match notification fired');
  const teams = JSON.parse(store.get('tunatv.followedTeams'));
  assert.equal(teams.length, 1);
  assert.equal(teams[0].name, 'Al Ahly');
});
