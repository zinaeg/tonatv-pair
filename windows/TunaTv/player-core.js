// Pure playback routing + bundled-mpv session logic (shared by the Electron
// main process, the renderer, and node tests).
//
// Why this file exists (3.8): in 3.6 the mpv command line gained
// "--screen=current". mpv only accepts --screen=<default|0-32> ("current" is
// valid for --fs-screen, not --screen), so mpv exited instantly with a fatal
// option-parse error on EVERY mpv-routed title — live .ts channels, MKV
// movies and series alike. The app window was hidden before spawn and mpv's
// stderr was discarded, so the user only saw "opening the player…" and then
// nothing. The rules here make that class of failure impossible to hide:
//   * only documented-valid mpv options, --no-config, --force-window so the
//     mpv window appears immediately even while the stream is loading;
//   * the app window is hidden ONLY after mpv has stayed alive past a grace
//     period; an early exit / spawn failure never hides it;
//   * mpv stderr is captured, credential-redacted, and returned so the UI
//     can show the real reason instead of a silent black screen.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TunaPlayerCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Containers Chromium cannot decode reliably -> bundled mpv.
  var MPV_EXTS = ['mkv', 'avi', 'wmv', 'flv', 'ts', 'm2ts', 'mpd'];
  // Containers worth one internal-player attempt as a fallback.
  var INTERNAL_FALLBACK_EXTS = ['mp4', 'm4v', 'webm', 'mov', 'mkv', 'mp3', 'm4a'];

  function extOf(url) {
    var clean = String(url || '').split('?')[0].split('#')[0];
    var m = clean.match(/\.([a-z0-9]+)$/i);
    return m ? m[1].toLowerCase() : '';
  }

  // 'mpv' | 'hls' | 'internal'
  function routeFor(url, opts) {
    opts = opts || {};
    var ext = extOf(url);
    if (MPV_EXTS.indexOf(ext) >= 0 && opts.mpvPref !== 'internal') return 'mpv';
    if (ext === 'm3u8' || opts.live) return 'hls';
    return 'internal';
  }

  // What to try when the primary route fails, so playback either shows a
  // picture or ends in a clear message — never a silent blank.
  // Returns {route, url} or null when nothing sensible is left.
  function fallbackPlan(url, opts) {
    opts = opts || {};
    var ext = extOf(url);
    var tried = opts.tried || {};
    if (opts.failedRoute === 'mpv') {
      // Xtream live .ts almost always also serves .m3u8 — play it internally.
      if (opts.live && (ext === 'ts' || ext === 'm2ts') && !tried.hls) {
        return { route: 'hls', url: String(url).replace(/\.(ts|m2ts)(\?|$)/i, '.m3u8$2') };
      }
      if (!tried.internal && INTERNAL_FALLBACK_EXTS.indexOf(ext) >= 0) {
        return { route: 'internal', url: url };
      }
      if (opts.live && !tried.hls) return { route: 'hls', url: url };
      return null;
    }
    // Internal/HLS failed: mpv decodes almost anything, try it once.
    if (!tried.mpv) return { route: 'mpv', url: url };
    return null;
  }

  // mpv arguments. Every option/value pair here is documented-valid for
  // current mpv; tests pin the invalid 3.6 value out. The stream URL (which
  // carries the user's credentials) goes last, after "--", and is only ever
  // an argument to the local mpv process.
  function buildMpvArgs(opts) {
    opts = opts || {};
    var title = String(opts.title || 'TunaTv').slice(0, 200);
    var args = [
      '--no-config',
      '--title=' + title,
      '--force-media-title=' + title,
      '--force-window=yes',
      '--save-position-on-quit',
      // 3.9.2: ONE player only. mpv's own OSC is OFF (it drew the
      // cache seekbar inside a windowed mpv over the app's glass
      // bar — two players, two times). The bundled Lua script draws the
      // single TunaTv A glass bar inside the fullscreen mpv window.
      '--osc=no',
      '--osd-level=1',
      '--osd-bar=no',
      '--osd-font=Segoe UI',
      '--osd-font-size=34',
      '--osd-color=#F7F0F4',
      '--osd-border-color=#131013',
      '--sub-font=Segoe UI',
      '--sub-font-size=46',
      '--sub-bold=yes',
      '--sub-color=#FFFFFF',
      '--sub-border-color=#131013',
      '--sub-border-size=2.4',
      '--sub-pos=93',
      '--sub-auto=fuzzy',
      '--slang=ar,ara,arabic,eng',
      '--alang=ar,ara,arabic,eng',
      '--keepaspect=yes',
      '--cursor-autohide=1500',
      '--input-default-bindings=yes',
      '--fs-screen=current'
    ];
    if (opts.popout) {
      // Pop-up start: small always-on-top window the user can move/resize
      // while browsing outside the app; playback is never interrupted.
      args.push('--ontop=yes', '--border=yes',
        '--geometry=520x293-24-24', '--autofit-larger=520x293');
    } else {
      // Fill the whole screen: fullscreen + explicit 100% geometry/autofit
      // so mpv can never sit as a small window over the app again.
      args.push('--border=no', '--fullscreen=yes',
        '--geometry=100%x100%+0+0', '--autofit=100%x100%',
        '--window-maximized=yes');
    }
    if (opts.scriptPath) args.push('--script=' + opts.scriptPath);
    if (opts.watchDir) args.splice(5, 0, '--watch-later-directory=' + opts.watchDir);
    var startAt = Math.max(0, Math.floor(Number(opts.startAt) || 0));
    if (startAt > 0) args.push('--start=' + startAt);
    args.push('--', String(opts.url || ''));
    return args;
  }

  // Strip anything that could carry credentials out of mpv's stderr before
  // it is shown or returned: the exact stream URL, any URL, and user:pass@
  // fragments. Keep the tail — the fatal line is what matters.
  function redact(text, url) {
    var s = String(text || '');
    if (url) s = s.split(String(url)).join('[stream]');
    s = s.replace(/https?:\/\/[^\s'"]+/gi, '[stream]');
    s = s.replace(/[^\s/:@]+:[^\s/@]+@/g, '[login]@');
    s = s.replace(/\s+/g, ' ').trim();
    if (s.length > 300) s = '…' + s.slice(-300);
    return s;
  }

  // Bilingual, user-facing reason for a playback failure.
  function errorText(reason, detail) {
    var base = {
      'mpv-missing': 'المشغل المدمج مش موجود في النسخة دي — حدّث TunaTv لآخر نسخة. / The bundled player is missing in this build — update TunaTv.',
      'mpv-exited-early': 'المشغل مقدرش يفتح الستريم ده — القناة/العنوان ممكن يكون واقف أو اللينك انتهى. جرّب عنوان تاني أو ارجع وحاول تاني. / The player could not open this stream — it may be offline or the link expired. Press Back and try another title.',
      'mpv-spawn-failed': 'المشغل المدمج مفتحش أصلاً — حدّث TunaTv أو ثبّتها من جديد. / The bundled player failed to start — update or reinstall TunaTv.',
      'bad-url': 'لينك التشغيل مش صالح. / The playback link is not valid.',
      'timeout': 'الستريم مبيردش — القناة/العنوان ممكن يكون واقف أو النت بطيء. ارجع وحاول تاني. / The stream is not responding — it may be offline or the connection is slow. Press Back and try again.',
      'stream-error': 'مقدرناش نشغّل الستريم ده — القناة/العنوان ممكن يكون واقف أو اللينك انتهى. ارجع وجرّب عنوان تاني. / Could not play this stream — it may be offline or the link expired. Press Back and try another title.'
    };
    var msg = base[reason] || base['stream-error'];
    if (detail) msg += ' (' + detail + ')';
    return msg;
  }

  // Run one mpv session. Dependencies are injected so tests can simulate
  // success/failure without Windows or a real mpv:
  //   deps.spawn(exe, args) -> child (EventEmitter with .stderr emitter)
  //   deps.win -> {hide(), show(), focus(), isVisible(), isDestroyed()}
  //   deps.readPos() -> saved position seconds (watch-later), optional
  //   deps.graceMs -> how long mpv must stay alive before we hide the app
  //   deps.setTimeout/clearTimeout -> optional, for tests
  // Resolves {ok, code, pos, error, detail, hidWindow}. Never rejects.
  function runMpvSession(deps, opts) {
    var graceMs = deps.graceMs == null ? 2500 : deps.graceMs;
    var setT = deps.setTimeout || setTimeout;
    var clearT = deps.clearTimeout || clearTimeout;
    return new Promise(function (resolve) {
      var win = deps.win || null;
      var wasVisible = !!(win && win.isVisible && win.isVisible());
      var hidWindow = false;
      var settled = false;
      var stderrBuf = '';
      var graceTimer = null;

      function restore() {
        if (hidWindow && win && wasVisible && !(win.isDestroyed && win.isDestroyed())) {
          try { win.show(); win.focus(); } catch (_) {}
        }
        hidWindow = false;
      }
      function finish(result) {
        if (settled) return;
        settled = true;
        if (graceTimer) clearT(graceTimer);
        restore();
        result.hidWindow = result.hidWindow || false;
        resolve(result);
      }

      var child;
      try {
        child = deps.spawn(opts.exe, opts.args);
      } catch (e) {
        finish({ ok: false, error: 'mpv-spawn-failed',
                 detail: redact(e && e.message || e, opts.url) });
        return;
      }
      if (child.stderr && child.stderr.on) {
        child.stderr.on('data', function (d) {
          stderrBuf = (stderrBuf + String(d)).slice(-4000);
        });
      }
      var spawnedAt = Date.now();
      // Only once mpv has proven it is alive (window forced open) do we
      // hide the app window behind it. An instant death (bad option,
      // refused stream, missing DLL) leaves the app fully visible.
      graceTimer = setT(function () {
        graceTimer = null;
        if (settled) return;
        // 3.9 user directive: never hide the app during playback; it
        // stays in the background and regains focus when mpv closes.
        hidWindow = false;
      }, graceMs);

      child.on('error', function (e) {
        finish({ ok: false, error: 'mpv-spawn-failed',
                 detail: redact(e && e.message || e, opts.url),
                 hidWindow: hidWindow });
      });
      child.on('close', function (code) {
        var pos = 0;
        try { pos = Number(deps.readPos && deps.readPos()) || 0; } catch (_) {}
        var aliveMs = Date.now() - spawnedAt;
        if (code === 0 || pos > 0) {
          finish({ ok: true, code: code, pos: pos, hidWindow: hidWindow });
        } else if (aliveMs < graceMs && !hidWindow) {
          finish({ ok: false, code: code, pos: pos, error: 'mpv-exited-early',
                   detail: redact(stderrBuf, opts.url), hidWindow: false });
        } else {
          finish({ ok: false, code: code, pos: pos, error: 'mpv-exited-early',
                   detail: redact(stderrBuf, opts.url), hidWindow: hidWindow });
        }
      });
    });
  }

  // Lua helper loaded into mpv (--script=): draws the ONE TunaTv A glass
  // bar inside the fullscreen mpv window (mpv OSC is off, so no Cache
  // seekbar), handles click/seek/volume/CC/audio/sleep/pop-up/fullscreen,
  // and P toggles the small always-on-top pop-up without restarting.
  // Written to userData by main.
  var MPV_PLAYER_LUA = [
    "-- TunaTv single-player bar (3.9.2): mpv OSC is disabled; this script",
    "-- draws the ONE TunaTv A glass control bar inside the fullscreen mpv",
    "-- window. No second time, no window-in-window.",
    "local overlay = mp.create_osd_overlay(\"ass-events\")",
    "local visible = true",
    "local hide_timer = nil",
    "local popout = false",
    "local sleep_mins = 0",
    "local sleep_timer = nil",
    "",
    "local function esc(s)",
    "  s = tostring(s or \"\")",
    "  s = s:gsub(\"\\\", \"\\\\\"):gsub(\"{\", \"\\{\"):gsub(\"}\", \"\\}\")",
    "  return s",
    "end",
    "local function fmt(t)",
    "  t = math.max(0, math.floor(tonumber(t) or 0))",
    "  local h = math.floor(t / 3600)",
    "  local m = math.floor((t % 3600) / 60)",
    "  local s = t % 60",
    "  if h > 0 then return string.format(\"%d:%02d:%02d\", h, m, s) end",
    "  return string.format(\"%d:%02d\", m, s)",
    "end",
    "local function dims()",
    "  local d = mp.get_property_native(\"osd-dimensions\") or {}",
    "  return math.max(640, d.w or 1280), math.max(360, d.h or 720)",
    "end",
    "local function layout()",
    "  local w, h = dims()",
    "  local bw = math.min(w - 48, 1760)",
    "  local bx = (w - bw) / 2",
    "  local bh = 92",
    "  local by = h - bh - 26",
    "  return w, h, bx, by, bw, bh",
    "end",
    "local function rect(x, y, w, h, color, alpha)",
    "  return string.format(",
    "    \"{\\an7\\pos(%.0f,%.0f)\\bord0\\shad0\\1c&H%s&\\1a&H%02X&\\p1}m 0 0 l %.0f 0 l %.0f %.0f l 0 %.0f{\\p0}\n\",",
    "    x, y, color, alpha or 0, w, w, h, h)",
    "end",
    "local function text(x, y, size, color, s, align)",
    "  return string.format(",
    "    \"{\\an%d\\pos(%.0f,%.0f)\\fnSegoe UI\\fs%d\\bord1\\3c&H101013&\\shad0\\1c&H%s&}%s\n\",",
    "    align or 7, x, y, size, color, esc(s))",
    "end",
    "local function draw()",
    "  local w, h, bx, by, bw, bh = layout()",
    "  overlay.res_x = w",
    "  overlay.res_y = h",
    "  if not visible then",
    "    overlay.data = \"\"",
    "    overlay:update()",
    "    return",
    "  end",
    "  local pos = mp.get_property_number(\"time-pos\", 0) or 0",
    "  local dur = mp.get_property_number(\"duration\", 0) or 0",
    "  local paused = mp.get_property_bool(\"pause\", false)",
    "  local vol = mp.get_property_number(\"volume\", 100) or 100",
    "  local muted = mp.get_property_bool(\"mute\", false)",
    "  local title = mp.get_property(\"media-title\", \"TunaTv\") or \"TunaTv\"",
    "  local frac = (dur > 0) and math.min(1, math.max(0, pos / dur)) or 0",
    "  local seek_x, seek_w = bx + 28, bw - 56",
    "  local seek_y = by + 20",
    "  local cy = by + 58",
    "  local a = {}",
    "  -- Title strip (same glass theme, part of the same single player)",
    "  a[#a + 1] = rect(0, 0, w, 76, \"101013\", 70)",
    "  a[#a + 1] = text(34, 16, 34, \"F4F0F7\", \"<\", 7)",
    "  a[#a + 1] = text(78, 20, 25, \"F4F0F7\", title, 7)",
    "  -- Floating A glass bar",
    "  a[#a + 1] = rect(bx, by, bw, bh, \"131013\", 42)",
    "  a[#a + 1] = rect(bx, by, bw, 2, \"8C2CEC\", 30) -- pink-red top edge (BGR)",
    "  -- Seek track + red progress + knob (the only seek/time in the window)",
    "  a[#a + 1] = rect(seek_x, seek_y, seek_w, 6, \"4A444A\", 20)",
    "  a[#a + 1] = rect(seek_x, seek_y, seek_w * frac, 6, \"2B2BE8\", 0)",
    "  a[#a + 1] = rect(seek_x + seek_w * frac - 7, seek_y - 5, 14, 16, \"FFFFFF\", 0)",
    "  -- Left controls: play, volume",
    "  a[#a + 1] = text(bx + 30, cy - 17, 30, \"FFFFFF\", paused and \"▶\" or \"❚❚\", 7)",
    "  a[#a + 1] = text(bx + 92, cy - 15, 25, \"FFFFFF\", muted and \"🔇\" or \"🔊\", 7)",
    "  a[#a + 1] = rect(bx + 140, cy - 3, 110, 6, \"4A444A\", 20)",
    "  a[#a + 1] = rect(bx + 140, cy - 3, 110 * math.min(1, vol / 100), 6, \"2B2BE8\", 0)",
    "  -- The single current / total time",
    "  local tim = (dur > 0) and (fmt(pos) .. \" / \" .. fmt(dur)) or \"LIVE\"",
    "  a[#a + 1] = text(bx + 276, cy - 14, 23, \"F4F0F7\", tim, 7)",
    "  -- Right controls: CC, audio, sleep, pop-up, fullscreen",
    "  local rx = bx + bw - 30",
    "  a[#a + 1] = text(rx, cy - 15, 24, \"FFFFFF\", \"⛶\", 9)",
    "  a[#a + 1] = text(rx - 62, cy - 15, 24, \"FFFFFF\", \"◱\", 9)",
    "  a[#a + 1] = text(rx - 124, cy - 15, 24, sleep_mins > 0 and \"4BB9C9\" or \"FFFFFF\", \"☾\", 9)",
    "  a[#a + 1] = text(rx - 186, cy - 15, 24, \"FFFFFF\", \"♪\", 9)",
    "  a[#a + 1] = text(rx - 248, cy - 14, 21, \"FFFFFF\", \"CC\", 9)",
    "  overlay.data = table.concat(a)",
    "  overlay:update()",
    "end",
    "local function poke()",
    "  visible = true",
    "  draw()",
    "  if hide_timer then hide_timer:kill() end",
    "  hide_timer = mp.add_timeout(3.2, function()",
    "    if not mp.get_property_bool(\"pause\", false) then",
    "      visible = false",
    "      draw()",
    "    end",
    "  end)",
    "end",
    "local function toggle_popout()",
    "  popout = not popout",
    "  if popout then",
    "    mp.set_property_bool(\"fullscreen\", false)",
    "    mp.set_property_bool(\"ontop\", true)",
    "    mp.set_property_bool(\"border\", true)",
    "    pcall(mp.set_property, \"geometry\", \"520x293-24-24\")",
    "  else",
    "    mp.set_property_bool(\"ontop\", false)",
    "    mp.set_property_bool(\"border\", false)",
    "    mp.set_property_bool(\"fullscreen\", true)",
    "    pcall(mp.set_property, \"geometry\", \"100%x100%+0+0\")",
    "  end",
    "  poke()",
    "end",
    "local function cycle_sleep()",
    "  local steps = {0, 15, 30, 60}",
    "  local idx = 1",
    "  for i, v in ipairs(steps) do if v == sleep_mins then idx = i end end",
    "  sleep_mins = steps[(idx % #steps) + 1]",
    "  if sleep_timer then sleep_timer:kill(); sleep_timer = nil end",
    "  if sleep_mins > 0 then",
    "    sleep_timer = mp.add_timeout(sleep_mins * 60, function()",
    "      mp.set_property_bool(\"pause\", true)",
    "      poke()",
    "    end)",
    "    mp.osd_message(\"Sleep timer: \" .. sleep_mins .. \" min\", 2)",
    "  else",
    "    mp.osd_message(\"Sleep timer: off\", 2)",
    "  end",
    "  poke()",
    "end",
    "local function on_click()",
    "  local mx, my = mp.get_mouse_pos()",
    "  if not visible then poke(); return end",
    "  local w, h, bx, by, bw, bh = layout()",
    "  local seek_x, seek_w, seek_y = bx + 28, bw - 56, by + 20",
    "  local cy = by + 58",
    "  local dur = mp.get_property_number(\"duration\", 0) or 0",
    "  if my < 76 and mx < 76 then",
    "    mp.command(\"quit-watch-later\")",
    "  elseif my >= seek_y - 12 and my <= seek_y + 18 and mx >= seek_x and mx <= seek_x + seek_w and dur > 0 then",
    "    mp.set_property_number(\"time-pos\", dur * (mx - seek_x) / seek_w)",
    "  elseif my >= by and my <= by + bh and mx >= bx + 18 and mx <= bx + 82 then",
    "    mp.command(\"cycle pause\")",
    "  elseif my >= by and my <= by + bh and mx >= bx + 82 and mx <= bx + 136 then",
    "    mp.command(\"cycle mute\")",
    "  elseif my >= by and my <= by + bh and mx >= bx + 136 and mx <= bx + 260 then",
    "    mp.set_property_number(\"volume\", 100 * (mx - (bx + 140)) / 110)",
    "    mp.set_property_bool(\"mute\", false)",
    "  elseif my >= by and my <= by + bh and mx >= bx + bw - 292 and mx <= bx + bw - 232 then",
    "    mp.command(\"cycle sid\")",
    "  elseif my >= by and my <= by + bh and mx >= bx + bw - 230 and mx <= bx + bw - 170 then",
    "    mp.command(\"cycle aid\")",
    "  elseif my >= by and my <= by + bh and mx >= bx + bw - 168 and mx <= bx + bw - 108 then",
    "    cycle_sleep()",
    "  elseif my >= by and my <= by + bh and mx >= bx + bw - 106 and mx <= bx + bw - 46 then",
    "    toggle_popout()",
    "  elseif my >= by and my <= by + bh and mx >= bx + bw - 44 then",
    "    mp.command(\"cycle fullscreen\")",
    "  elseif my < by then",
    "    mp.command(\"cycle pause\")",
    "  end",
    "  poke()",
    "end",
    "mp.add_key_binding(\"MBTN_LEFT\", \"tunatv-click\", on_click)",
    "mp.add_key_binding(\"MBTN_LEFT_DBL\", \"tunatv-dbl\", function()",
    "  mp.command(\"cycle fullscreen\"); poke()",
    "end)",
    "mp.add_key_binding(\"WHEEL_UP\", \"tunatv-vol-up\", function()",
    "  mp.command(\"add volume 5\"); poke()",
    "end)",
    "mp.add_key_binding(\"WHEEL_DOWN\", \"tunatv-vol-down\", function()",
    "  mp.command(\"add volume -5\"); poke()",
    "end)",
    "mp.add_key_binding(\"p\", \"tunatv-popout\", toggle_popout)",
    "mp.add_key_binding(\"P\", \"tunatv-popout-shift\", toggle_popout)",
    "mp.add_key_binding(\"ESC\", \"tunatv-back\", function()",
    "  if mp.get_property_bool(\"fullscreen\", false) and not popout then",
    "    mp.command(\"quit-watch-later\")",
    "  else",
    "    toggle_popout()",
    "  end",
    "end)",
    "mp.observe_property(\"mouse-pos\", \"native\", function() poke() end)",
    "mp.observe_property(\"time-pos\", \"number\", function() if visible then draw() end end)",
    "mp.observe_property(\"pause\", \"bool\", function() poke() end)",
    "mp.observe_property(\"duration\", \"number\", function() draw() end)",
    "mp.observe_property(\"osd-dimensions\", \"native\", function() draw() end)",
    "mp.register_event(\"file-loaded\", poke)",
    "poke()",
    ''
  ].join('\n');
  var MPV_POPOUT_LUA = MPV_PLAYER_LUA;

  return {
    MPV_EXTS: MPV_EXTS,
    MPV_PLAYER_LUA: MPV_PLAYER_LUA,
    MPV_POPOUT_LUA: MPV_POPOUT_LUA,
    extOf: extOf,
    routeFor: routeFor,
    fallbackPlan: fallbackPlan,
    buildMpvArgs: buildMpvArgs,
    redact: redact,
    errorText: errorText,
    runMpvSession: runMpvSession
  };
});
