'use strict';
// 3.8 playback regression tests. Root cause of the 3.6/3.7 total outage:
// "--screen=current" is not a valid mpv value (--screen=<default|0-32>;
// "current" belongs to --fs-screen), so mpv died instantly on every
// mpv-routed title: live .ts, MKV movies, MKV series.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const PC = require('../player-core');

test('mpv args: only valid options, no --screen=current regression', () => {
  const args = PC.buildMpvArgs({
    url: 'http://example.com/movie/u/p/1.mkv', title: 'Film',
    startAt: 120, watchDir: 'C:\\Users\\x\\mpv-watch-later', scriptPath: 'C:\\Users\\x\\tunatv-player.lua'
  });
  assert.ok(!args.some((a) => a.startsWith('--screen=')), 'invalid --screen value must never return');
  assert.ok(args.includes('--fs-screen=current'));
  assert.ok(args.includes('--force-window=yes'), 'mpv window appears while loading');
  assert.ok(args.includes('--no-config'), 'a stray user mpv.conf cannot break playback');
  assert.ok(args.includes('--fullscreen=yes'));
  assert.ok(args.includes('--osc=no'), 'mpv OSC off: no cache seekbar, one A bar only');
  assert.ok(!args.some((a) => a.startsWith('--geometry=100%')),
    'true fullscreen, no geometry fight (taskbar visible in 3.9.2)');
  assert.ok(!args.some((a) => a.includes('slimbox')));
  assert.ok(args.includes('--start=120'));
  assert.equal(args[args.length - 2], '--');
  assert.equal(args[args.length - 1], 'http://example.com/movie/u/p/1.mkv');
});

test('routing: live/movie/series/stream paths', () => {
  // Live channel as Xtream often reports it (.ts) and as HLS (.m3u8)
  assert.equal(PC.routeFor('http://h/live/u/p/9.ts', { live: true }), 'mpv');
  assert.equal(PC.routeFor('http://h/live/u/p/9.m3u8', { live: true }), 'hls');
  // Movie + series episode MKV, MP4 movie
  assert.equal(PC.routeFor('http://h/movie/u/p/9.mkv', {}), 'mpv');
  assert.equal(PC.routeFor('http://h/series/u/p/9.mkv', {}), 'mpv');
  assert.equal(PC.routeFor('http://h/movie/u/p/9.mp4', {}), 'internal');
  // Internal-first preference respected
  assert.equal(PC.routeFor('http://h/movie/u/p/9.mkv', { mpvPref: 'internal' }), 'internal');
  assert.equal(PC.routeFor('https://cdn.example.com/x.webm?sig=1', {}), 'internal');
});

test('fallback plans: never a silent blank, never a loop', () => {
  // Live .ts via mpv fails -> internal HLS on the .m3u8 twin URL
  assert.deepEqual(
    PC.fallbackPlan('http://h/live/u/p/9.ts', { live: true, failedRoute: 'mpv', tried: { mpv: true } }),
    { route: 'hls', url: 'http://h/live/u/p/9.m3u8' });
  // MKV movie via mpv fails -> one internal attempt
  assert.deepEqual(
    PC.fallbackPlan('http://h/movie/u/p/9.mkv', { failedRoute: 'mpv', tried: { mpv: true } }),
    { route: 'internal', url: 'http://h/movie/u/p/9.mkv' });
  // Internal MP4 fails -> mpv once
  assert.deepEqual(
    PC.fallbackPlan('http://h/movie/u/p/9.mp4', { failedRoute: 'internal', tried: { internal: true } }),
    { route: 'mpv', url: 'http://h/movie/u/p/9.mp4' });
  // HLS live fails -> mpv once; everything tried -> null (clear message)
  assert.deepEqual(
    PC.fallbackPlan('http://h/live/u/p/9.m3u8', { live: true, failedRoute: 'hls', tried: { hls: true } }),
    { route: 'mpv', url: 'http://h/live/u/p/9.m3u8' });
  assert.equal(
    PC.fallbackPlan('http://h/movie/u/p/9.mkv', { failedRoute: 'internal', tried: { mpv: true, internal: true } }),
    null);
});

test('redact: credentials never reach the UI', () => {
  const url = 'http://host:8080/movie/SECRETUSER/SECRETPASS/9.mkv';
  const out = PC.redact('Failed to open ' + url + ' user:pass@host error', url);
  assert.ok(!out.includes('SECRETUSER') && !out.includes('SECRETPASS'));
  assert.ok(!out.includes('user:pass'));
  assert.ok(out.includes('Failed to open'));
});

// --- mpv session simulation (fake child + fake window) ---
function fakeWin() {
  return {
    visible: true, hideCalls: 0, showCalls: 0,
    isVisible() { return this.visible; },
    isDestroyed() { return false; },
    hide() { this.visible = false; this.hideCalls++; },
    show() { this.visible = true; this.showCalls++; },
    focus() {}
  };
}
function fakeChild() {
  const c = new EventEmitter();
  c.stderr = new EventEmitter();
  return c;
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

test('session: mpv dies instantly (3.6 bug) -> window NEVER hidden, reason returned', async () => {
  const win = fakeWin();
  const child = fakeChild();
  const p = PC.runMpvSession(
    { spawn: () => child, win, graceMs: 60, readPos: () => 0 },
    { exe: 'mpv.exe', args: [], url: 'http://h/movie/u/p/9.mkv' });
  child.stderr.emit('data', 'Error parsing option screen (option parameter could not be parsed)\n');
  child.emit('close', 1);
  const r = await p;
  assert.equal(r.ok, false);
  assert.equal(r.error, 'mpv-exited-early');
  assert.match(r.detail, /Error parsing option screen/);
  assert.equal(win.hideCalls, 0, 'app window must stay visible on early mpv death');
  assert.equal(win.visible, true);
});

test('session: mpv stays alive -> window stays in background, focus back on close', async () => {
  const win = fakeWin();
  const child = fakeChild();
  const p = PC.runMpvSession(
    { spawn: () => child, win, graceMs: 30, readPos: () => 456 },
    { exe: 'mpv.exe', args: [], url: 'http://h/movie/u/p/9.mkv' });
  await tick(60);
  assert.equal(win.hideCalls, 0, 'app stays in background, never hidden (3.9)');
  assert.equal(win.visible, true, 'never hidden');
  child.emit('close', 0);
  const r = await p;
  assert.equal(r.ok, true);
  assert.equal(r.pos, 456);
  assert.equal(win.visible, true, 'app window restored after mpv closes');
});

test('session: spawn throws / error event -> visible window + clear error', async () => {
  const win1 = fakeWin();
  const r1 = await PC.runMpvSession(
    { spawn: () => { throw new Error('ENOENT mpv.exe'); }, win: win1, graceMs: 30 },
    { exe: 'mpv.exe', args: [], url: 'http://h/x.mkv' });
  assert.equal(r1.ok, false);
  assert.equal(r1.error, 'mpv-spawn-failed');
  assert.equal(win1.hideCalls, 0);

  const win2 = fakeWin();
  const child = fakeChild();
  const p = PC.runMpvSession(
    { spawn: () => child, win: win2, graceMs: 30 },
    { exe: 'mpv.exe', args: [], url: 'http://h/x.mkv' });
  child.emit('error', new Error('spawn EACCES'));
  const r2 = await p;
  assert.equal(r2.ok, false);
  assert.equal(r2.error, 'mpv-spawn-failed');
  assert.equal(win2.visible, true);
});

test('session: mpv fails late -> window still there, failure reported', async () => {
  const win = fakeWin();
  const child = fakeChild();
  const p = PC.runMpvSession(
    { spawn: () => child, win, graceMs: 30, readPos: () => 0 },
    { exe: 'mpv.exe', args: [], url: 'http://h/live/u/p/9.ts' });
  await tick(60);
  assert.equal(win.visible, true, 'never hidden');
  child.stderr.emit('data', 'Failed to open http://h/live/u/p/9.ts\n');
  child.emit('close', 2);
  const r = await p;
  assert.equal(r.ok, false);
  assert.equal(win.visible, true, 'never leave the user with no window');
  assert.ok(!r.detail.includes('/u/p/'), 'stream path/credentials redacted');
});

test('error text is bilingual and specific', () => {
  for (const reason of ['mpv-missing', 'mpv-exited-early', 'mpv-spawn-failed', 'timeout', 'stream-error']) {
    const t = PC.errorText(reason);
    assert.match(t, /[\u0600-\u06FF]/, reason + ' has Arabic');
    assert.match(t, /[A-Za-z]/, reason + ' has English');
  }
});

test('mpv pop-up: P-key lua + popout start args, fullscreen default intact', () => {
  const pop = PC.buildMpvArgs({
    url: 'http://example.com/movie/u/p/1.mkv', title: 'Film',
    popout: true, scriptPath: 'C:\\Users\\x\\tunatv-popout.lua'
  });
  assert.ok(pop.includes('--ontop=yes'), 'pop-up stays above other apps');
  assert.ok(pop.some((a) => a.startsWith('--geometry=520x293')),
    'small movable/resizable window');
  assert.ok(!pop.some((a) => a.startsWith('--fullscreen')));
  assert.ok(pop.includes('--script=C:\\Users\\x\\tunatv-popout.lua'));
  assert.equal(pop[pop.length - 1], 'http://example.com/movie/u/p/1.mkv');
  const full = PC.buildMpvArgs({ url: 'http://example.com/a.mkv', title: 'F' });
  assert.ok(full.includes('--fullscreen=yes'), 'default start fills the screen');
  assert.ok(!full.includes('--ontop=yes'));
  assert.match(PC.MPV_POPOUT_LUA, /add_key_binding\("p", "tunatv-popout"/);
  assert.match(PC.MPV_POPOUT_LUA, /set_property_bool\("ontop", true\)/);
  assert.match(PC.MPV_POPOUT_LUA, /set_property_bool\("fullscreen", true\)/,
    'P again returns to fullscreen without restarting playback');
});

test('mpv single A bar lua: controls, no cache readout, pop-up intact', () => {
  const lua = PC.MPV_PLAYER_LUA;
  assert.ok(!/cache/i.test(lua), 'no cache readout anywhere in the player bar');
  assert.match(lua, /create_osd_overlay/);
  assert.match(lua, /MBTN_LEFT/);
  assert.match(lua, /cycle sid/);
  assert.match(lua, /cycle aid/);
  assert.match(lua, /quit-watch-later/);
  assert.match(lua, /add_key_binding\("p", "tunatv-popout"/);
});

test('mpv bar lua parses: no invalid escapes, true fullscreen (3.9.3 regression)', () => {
  const lua = PC.MPV_PLAYER_LUA;
  // 3.9.2 shipped Lua with invalid escapes (\{, \}, "\", \an, \p and a raw
  // newline inside a format string): mpv rejected the whole script, and
  // with --osc=no the user got NO control bar at all. Pin the fixed forms.
  assert.ok(lua.includes('s:gsub("[\\\\{}]", "\\\\%0")'), 'esc uses a valid Lua pattern');
  assert.ok(lua.includes('"{\\\\an7\\\\pos('), 'ASS tags are double-escaped in Lua source');
  assert.ok(lua.includes('"{\\\\an%d\\\\pos('), 'text ASS tags double-escaped');
  assert.ok(!lua.includes('gsub("{", "\\{")'), 'no invalid \{ escape form');
  assert.ok(!/"\{\\an/.test(lua), 'no single-backslash ASS tag (Lua bell/invalid escape)');
  assert.match(lua, /observe_property\("mouse-pos"/, 'bar returns on mouse move');
  assert.match(lua, /register_event\("file-loaded"/, 'bar shows at playback start');
  assert.match(lua, /add_timeout\(seconds or 3\.2/, 'bar auto-hides after a timeout');
  const full = PC.buildMpvArgs({
    url: 'http://example.com/a.mkv', title: 'F', scriptPath: 'C:\\u\\t.lua'
  });
  assert.ok(full.includes('--fullscreen=yes'), 'true fullscreen hides the taskbar');
  assert.ok(full.includes('--osc=no'), 'single Lua bar, no mpv OSC');
  assert.ok(!full.some((a) => a.startsWith('--geometry=100%')),
    'no geometry fighting fullscreen (taskbar stayed visible in 3.9.2)');
  assert.ok(!full.includes('--window-maximized=yes'), 'not a maximized window');
  assert.ok(!full.some((a) => a.startsWith('--autofit=100%')), 'no autofit fight');
  const noScript = PC.buildMpvArgs({ url: 'http://example.com/a.mkv', title: 'F' });
  assert.ok(noScript.includes('--osc=yes'),
    'if the Lua script cannot be written, mpv OSC remains as a fallback bar');
});
