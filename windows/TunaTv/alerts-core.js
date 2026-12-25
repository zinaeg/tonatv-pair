// Pure alerts + smart-sleep logic (3.9.7):
//  - Match alerts from TheSportsDB's free public API (documented free key
//    "123", 30 requests/min; searchteams + eventsnext). Honest limit of
//    the free tier: eventsnext may only return the team's HOME fixtures,
//    so an away match can be missing — the UI says so, nothing is faked.
//  - Notification de-duplication keys so every alert fires exactly once,
//    however often the light background check runs.
//  - Smart sleep planning: stop after the current episode, after N
//    minutes, or at a clock time, with a volume fade over the last
//    seconds instead of a hard cut.
// Everything here is pure and testable; the renderer owns timers, storage
// and the actual Windows notifications (via the main process).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TunaAlertsCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SPORTS_BASE = 'https://www.thesportsdb.com/api/v1/json/123';
  var MAX_TEAMS = 30;
  var MAX_NOTIFIED = 300;
  var DEFAULT_LEAD_MINS = 30;
  var FADE_MS = 30000; // volume fades over the last 30s before sleep

  function cleanText(s, max) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return max && s.length > max ? s.slice(0, max).trim() + '…' : s;
  }
  function httpUrl(s) {
    s = String(s == null ? '' : s).trim();
    return /^https?:\/\//i.test(s) ? s : '';
  }

  // --- TheSportsDB (free tier) ------------------------------------------
  // TheSportsDB indexes English names; map the Arabic names an Egyptian
  // fan actually types so «الأهلي» finds Al Ahly instead of nothing.
  var TEAM_ALIASES = {
    'الأهلي': 'Al Ahly', 'الاهلي': 'Al Ahly', 'أهلي': 'Al Ahly',
    'الزمالك': 'Zamalek', 'زمالك': 'Zamalek',
    'بيراميدز': 'Pyramids', 'الإسماعيلي': 'Ismaily', 'الاسماعيلي': 'Ismaily',
    'المصري': 'Al Masry', 'الاتحاد': 'Al Ittihad Alexandria',
    'منتخب مصر': 'Egypt', 'مصر': 'Egypt',
    'ليفربول': 'Liverpool', 'ريال مدريد': 'Real Madrid',
    'برشلونة': 'Barcelona', 'مانشستر سيتي': 'Manchester City',
    'مانشستر يونايتد': 'Manchester United', 'أرسنال': 'Arsenal',
    'ارسنال': 'Arsenal', 'تشيلسي': 'Chelsea', 'بايرن ميونخ': 'Bayern Munich',
    'باريس سان جيرمان': 'Paris Saint-Germain', 'يوفنتوس': 'Juventus',
    'ميلان': 'AC Milan', 'إنتر': 'Inter Milan', 'انتر': 'Inter Milan'
  };
  function teamSearchTerm(name) {
    var q = String(name || '').trim().replace(/\s+/g, ' ');
    return TEAM_ALIASES[q] || q;
  }
  function teamSearchUrl(name) {
    return SPORTS_BASE + '/searchteams.php?t=' +
      encodeURIComponent(teamSearchTerm(name));
  }
  function teamNextEventsUrl(teamId) {
    return SPORTS_BASE + '/eventsnext.php?id=' +
      encodeURIComponent(String(teamId || '').trim());
  }

  function normalizeTeam(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var id = String(raw.idTeam || '').trim();
    var name = cleanText(raw.strTeam, 80);
    if (!id || !name) return null;
    return {
      id: id,
      name: name,
      badge: httpUrl(raw.strBadge || raw.strTeamBadge || ''),
      league: cleanText(raw.strLeague, 80),
      country: cleanText(raw.strCountry, 40),
      sport: cleanText(raw.strSport, 40)
    };
  }
  function normalizeTeams(list) {
    var out = [], seen = {};
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      var team = normalizeTeam(raw);
      if (!team || seen[team.id]) return;
      seen[team.id] = true;
      out.push(team);
    });
    return out.slice(0, 20);
  }

  // Kickoff timestamp: prefer strTimestamp (UTC ISO), else
  // dateEvent + strTime interpreted as UTC (TheSportsDB stores UTC).
  function eventTs(raw) {
    var ts = Date.parse(String(raw.strTimestamp || ''));
    if (!isNaN(ts)) return ts;
    var date = String(raw.dateEvent || '').trim();
    var time = String(raw.strTime || '00:00:00').trim() || '00:00:00';
    ts = Date.parse(date + 'T' + time + 'Z');
    return isNaN(ts) ? 0 : ts;
  }
  function normalizeEvent(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var id = String(raw.idEvent || '').trim();
    var home = cleanText(raw.strHomeTeam, 80);
    var away = cleanText(raw.strAwayTeam, 80);
    var ts = eventTs(raw);
    if (!id || (!home && !away) || !ts) return null;
    return {
      id: id,
      title: cleanText(raw.strEvent, 120) ||
        [home, away].filter(Boolean).join(' vs '),
      home: home, away: away,
      homeId: String(raw.idHomeTeam || ''),
      awayId: String(raw.idAwayTeam || ''),
      league: cleanText(raw.strLeague, 80),
      venue: cleanText(raw.strVenue, 80),
      ts: ts
    };
  }
  function normalizeEvents(list) {
    var out = [], seen = {};
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      var ev = normalizeEvent(raw);
      if (!ev || seen[ev.id]) return;
      seen[ev.id] = true;
      out.push(ev);
    });
    return out.sort(function (a, b) { return a.ts - b.ts; });
  }

  // Followed teams (renderer persists in localStorage).
  function isFollowed(teams, teamId) {
    return (teams || []).some(function (t) { return t && t.id === teamId; });
  }
  function toggleTeam(teams, team) {
    var list = (teams || []).slice();
    if (!team || !team.id) return { list: list, added: false };
    if (isFollowed(list, team.id)) {
      return { list: list.filter(function (t) { return t.id !== team.id; }),
               added: false };
    }
    list.unshift({
      id: team.id, name: team.name, badge: team.badge || '',
      league: team.league || '', country: team.country || '',
      sport: team.sport || '', followedAt: Date.now()
    });
    return { list: list.slice(0, MAX_TEAMS), added: true };
  }

  // --- notification de-duplication --------------------------------------
  // notified: array of keys already shown (newest last). rememberNotified
  // returns a NEW pruned array; hasNotified checks membership.
  function hasNotified(notified, key) {
    return (notified || []).indexOf(key) >= 0;
  }
  function rememberNotified(notified, key) {
    var list = (notified || []).slice();
    if (!key || list.indexOf(key) >= 0) return list;
    list.push(key);
    return list.slice(-MAX_NOTIFIED);
  }
  function episodeAlertKey(showId, guid) {
    return 'ep|' + String(showId || '') + '|' + String(guid || '');
  }
  function matchAlertKey(eventId, leadMins) {
    return 'match|' + String(eventId || '') + '|' +
      String(leadMins || DEFAULT_LEAD_MINS);
  }

  // Which upcoming matches deserve an alert right now: kickoff within the
  // lead window (or just started, <=10 min ago — e.g. the app opened
  // late), and not already notified for this lead. Sorted by kickoff.
  function dueMatchAlerts(events, nowMs, leadMins, notified) {
    var lead = Math.max(1, Number(leadMins) || DEFAULT_LEAD_MINS) * 60000;
    return (Array.isArray(events) ? events : [])
      .filter(function (ev) {
        if (!ev || !ev.ts) return false;
        var until = ev.ts - nowMs;
        if (until > lead || until < -10 * 60000) return false;
        return !hasNotified(notified, matchAlertKey(ev.id, leadMins));
      })
      .sort(function (a, b) { return a.ts - b.ts; });
  }
  // Next future match for display ("الماتش الجاي: …"), or null.
  function nextMatch(events, nowMs) {
    var future = (Array.isArray(events) ? events : [])
      .filter(function (ev) { return ev && ev.ts > nowMs - 2 * 3600000; })
      .sort(function (a, b) { return a.ts - b.ts; });
    return future[0] || null;
  }

  // --- smart sleep --------------------------------------------------------
  // Plan shape: {mode:'off'|'episode'|'minutes'|'clock', minutes, clock}
  // clock is "HH:MM" local. sleepDeadlineMs resolves a timed plan to an
  // absolute deadline (clock rolls to tomorrow once passed); 'episode'
  // and 'off' have no deadline — the episode end itself is the trigger,
  // with the fade driven by the episode's remaining time.
  function normalizeSleepPlan(plan) {
    plan = plan || {};
    var mode = ['off', 'episode', 'minutes', 'clock'].indexOf(plan.mode) >= 0
      ? plan.mode : 'off';
    var minutes = Math.max(1, Math.min(600,
      Math.round(Number(plan.minutes) || 30)));
    var clock = /^\d{1,2}:\d{2}$/.test(String(plan.clock || ''))
      ? String(plan.clock) : '';
    if (mode === 'clock' && !clock) mode = 'off';
    return { mode: mode, minutes: minutes, clock: clock };
  }
  function sleepDeadlineMs(plan, nowMs) {
    var p = normalizeSleepPlan(plan);
    if (p.mode === 'minutes') return nowMs + p.minutes * 60000;
    if (p.mode === 'clock') {
      var parts = p.clock.split(':');
      var d = new Date(nowMs);
      d.setHours(Math.min(23, parseInt(parts[0], 10) || 0),
                 Math.min(59, parseInt(parts[1], 10) || 0), 0, 0);
      if (d.getTime() <= nowMs) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
    return 0;
  }
  // Volume multiplier (0..1) for a fade ending at deadlineMs: full volume
  // until FADE_MS before the end, then a smooth (cosine) ramp to silence.
  // remainingMs is how long is left (deadline-now, or episode time left).
  function fadeFactor(remainingMs, fadeMs) {
    var fade = Math.max(1000, Number(fadeMs) || FADE_MS);
    if (remainingMs >= fade) return 1;
    if (remainingMs <= 0) return 0;
    var x = remainingMs / fade;              // 1 -> 0 across the fade
    return Math.round(((1 - Math.cos(x * Math.PI)) / 2) * 1000) / 1000;
  }
  function sleepLabel(plan) {
    var p = normalizeSleepPlan(plan);
    if (p.mode === 'episode') return '🌙 بعد الحلقة';
    if (p.mode === 'minutes') return '🌙 ' + p.minutes + 'د';
    if (p.mode === 'clock') return '🌙 ' + p.clock;
    return '🌙';
  }

  return {
    SPORTS_BASE: SPORTS_BASE, MAX_TEAMS: MAX_TEAMS,
    MAX_NOTIFIED: MAX_NOTIFIED, DEFAULT_LEAD_MINS: DEFAULT_LEAD_MINS,
    FADE_MS: FADE_MS,
    teamSearchUrl: teamSearchUrl, teamSearchTerm: teamSearchTerm, teamNextEventsUrl: teamNextEventsUrl,
    normalizeTeam: normalizeTeam, normalizeTeams: normalizeTeams,
    normalizeEvent: normalizeEvent, normalizeEvents: normalizeEvents,
    isFollowed: isFollowed, toggleTeam: toggleTeam,
    hasNotified: hasNotified, rememberNotified: rememberNotified,
    episodeAlertKey: episodeAlertKey, matchAlertKey: matchAlertKey,
    dueMatchAlerts: dueMatchAlerts, nextMatch: nextMatch,
    normalizeSleepPlan: normalizeSleepPlan,
    sleepDeadlineMs: sleepDeadlineMs, fadeFactor: fadeFactor,
    sleepLabel: sleepLabel
  };
});
