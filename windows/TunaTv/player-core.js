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
      '--osc=yes',
      '--script-opts=osc-layout=slimbox,osc-seekbarstyle=bar,osc-boxalpha=130,' +
        'osc-seekbarkeyframes=no,osc-deadzonesize=0.85,osc-minmousemove=3,' +
        'osc-vidscale=no,osc-scalefullscreen=1.15,osc-timems=no',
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
      args.push('--no-border', '--fullscreen');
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

  // Lua helper loaded into mpv (--script=): pressing P inside mpv toggles
  // between fullscreen and a small always-on-top pop-up window (movable,
  // resizable, keeps playing) and back. Written to userData by main.
  var MPV_POPOUT_LUA = [
    '-- TunaTv pop-up toggle: P = small always-on-top window / back.',
    'local popout = false',
    'local function toggle_popout()',
    '  popout = not popout',
    '  if popout then',
    '    mp.set_property_bool("fullscreen", false)',
    '    mp.set_property_bool("ontop", true)',
    '    mp.set_property_bool("border", true)',
    '    pcall(mp.set_property, "geometry", "520x293-24-24")',
    '    mp.osd_message("TunaTv Pop-up: on - press P to go back", 2.5)',
    '  else',
    '    mp.set_property_bool("ontop", false)',
    '    mp.set_property_bool("border", false)',
    '    mp.set_property_bool("fullscreen", true)',
    '    mp.osd_message("TunaTv Pop-up: off", 2)',
    '  end',
    'end',
    'mp.add_key_binding("p", "tunatv-popout", toggle_popout)',
    'mp.add_key_binding("P", "tunatv-popout-shift", toggle_popout)',
    ''
  ].join('\n');

  return {
    MPV_EXTS: MPV_EXTS,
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
