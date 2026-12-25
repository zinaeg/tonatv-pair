// Pure theme logic (3.9.8): the classic TunaTv themes plus four
// Attack-on-Titan-inspired character themes (Mikasa, Levi, Hange,
// Armin). Original colour palettes in the spirit of
// each character only — no series artwork, emblems, quotes or assets.
// A theme is just a small set of CSS variables, so switching is instant
// and costs nothing at runtime (performance first). The saved choice is
// applied from <head> before first paint, so the intro already wears it.
// Theme names + intro use Cinzel (SIL OFL 1.1, bundled locally in
// src/fonts/ with its licence) — a spaced cinematic serif, the closest
// free match to the Levi brand lettering.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TunaThemeCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // The untouched 3.9.7 default palette. Classic/seasonal themes keep
  // these surfaces exactly and only move the accent, as before.
  var BASE = {
    bg: '#131013', surface: '#1E191F', surface2: '#262029',
    border: '#3A2E3A', text: '#F7F0F4', muted: '#C4B2BE',
    scroll: '#453547', ph1: '#2c2230', ph2: '#191319', card1: '#241A20'
  };

  function classic(label, a, d, l) {
    return { label: label, group: 'classic', a: a, d: d, l: l,
      a2: l, bg: BASE.bg, surface: BASE.surface, surface2: BASE.surface2,
      border: BASE.border, text: BASE.text, muted: BASE.muted,
      scroll: BASE.scroll, ph1: BASE.ph1, ph2: BASE.ph2, card1: BASE.card1,
      cloak: BASE.surface2, cloakDark: BASE.surface, inner: a,
      introN: '#ff2d37', introMid: '#ff5a5a', slogan: null };
  }

  function aot(label, labelAr, p, slogan) {
    return { label: label, labelAr: labelAr, group: 'aot',
      // Tuna herself in this character's outfit colours (original
      // artwork made for TunaTv; no series assets). ~17 KB WebP each,
      // only the active theme's mascot is ever loaded outside Settings.
      mascot: '../assets/tuna-aot-' + label.toLowerCase() + '.webp',
      a: p.a, d: p.d, l: p.l, a2: p.a2, bg: p.bg, surface: p.surface,
      surface2: p.surface2, border: p.border, text: p.text,
      muted: p.muted, scroll: p.border, ph1: p.surface2, ph2: p.surface,
      card1: p.surface2,
      cloak: p.cloak, cloakDark: p.cloakDark, inner: p.inner,
      introN: p.l, introMid: p.a2, slogan: slogan };
  }

  var THEMES = {
    default: classic('⭐ Default', '#E50914', '#C40818', '#FF4655'),
    winter:  classic('❄ Winter',  '#1E9BD7', '#126EA0', '#7FD4F2'),
    spring:  classic('🌸 Spring',  '#E7549C', '#BE3A7C', '#F5A8C6'),
    summer:  classic('☀ Summer',  '#F2762E', '#C45418', '#FFB27A'),
    autumn:  classic('🍂 Autumn',  '#C65A21', '#8E3B2F', '#E8A33D'),
    ramadan: classic('🌙 Ramadan', '#0E7C7B', '#0A5C5B', '#C9A24B'),

    // Mikasa — scarf crimson over charcoal.
    'aot-mikasa': aot('Mikasa', 'ميكاسا', {
      a: '#A31621', d: '#7C1019', l: '#E88A93', a2: '#D8C7C9',
      bg: '#150F11', surface: '#211619', surface2: '#2B1E23',
      border: '#453038', text: '#F7EFF0', muted: '#C9B4B8',
      cloak: '#3A2A2E', cloakDark: '#241A1D', inner: '#B01E28'
    }, 'Wrapped in warmth. Ready to watch.'),
    // Levi — deep scout green, steel silver, white cravat.
    'aot-levi': aot('Levi', 'ليفاي', {
      a: '#4A7A5B', d: '#33573F', l: '#A8C3AE', a2: '#C7CDD1',
      bg: '#101511', surface: '#18201A', surface2: '#212B23',
      border: '#33443A', text: '#F2F5F0', muted: '#B9C4BA',
      cloak: '#33513D', cloakDark: '#1E3327', inner: '#EDEBE2'
    }, 'Clean. Precise. Press play.'),
    // Hange — copper amber, goggle teal, lab brown.
    'aot-hange': aot('Hange', 'هانجي', {
      a: '#9A5B2E', d: '#74431F', l: '#E8B07D', a2: '#3E8E8A',
      bg: '#16110C', surface: '#221A12', surface2: '#2E2317',
      border: '#4A3826', text: '#F8F1E8', muted: '#D2BEA6',
      cloak: '#6E4A2F', cloakDark: '#472E1C', inner: '#EFE3CE'
    }, 'Curious minds press play.'),
    // Armin — sky blue and blond sand.
    'aot-armin': aot('Armin', 'أرمين', {
      a: '#3E6FA3', d: '#2C5178', l: '#A9C8E8', a2: '#E3C878',
      bg: '#0F1319', surface: '#171F29', surface2: '#202B38',
      border: '#33465C', text: '#F0F4F9', muted: '#B4C2D2',
      cloak: '#4A6482', cloakDark: '#2E4258', inner: '#E3C878'
    }, 'Curiosity opens every world.')
  };

  var AOT_IDS = Object.keys(THEMES).filter(function (k) {
    return THEMES[k].group === 'aot';
  });
  var CLASSIC_IDS = Object.keys(THEMES).filter(function (k) {
    return THEMES[k].group === 'classic';
  });

  // Any unknown id — including a saved choice whose theme was removed
  // in a later build — resolves to the default theme, so an old saved
  // setting can never break paint, intro, outfit or Settings.
  function resolve(id) {
    return THEMES[id] ? id : 'default';
  }
  function isAot(id) { return THEMES[resolve(id)].group === 'aot'; }

  function rgb(hex) {
    var h = String(hex).replace('#', '');
    return [0, 2, 4].map(function (i) {
      return parseInt(h.substr(i, 2), 16);
    }).join(',');
  }

  // The whole runtime cost of a theme: these variables, set once.
  function cssVars(id) {
    var t = THEMES[resolve(id)];
    return {
      '--accent': t.a, '--accent-dark': t.d, '--accent-light': t.l,
      '--accent2': t.a2, '--bg': t.bg, '--surface': t.surface,
      '--surface2': t.surface2, '--border': t.border, '--text': t.text,
      '--muted': t.muted, '--scroll': t.scroll,
      '--ph1': t.ph1, '--ph2': t.ph2, '--card1': t.card1,
      '--cloak': t.cloak, '--cloak-dark': t.cloakDark, '--inner': t.inner,
      '--intro-n': t.introN, '--intro-mid': t.introMid,
      '--accent-rgb': rgb(t.a), '--bg-rgb': rgb(t.bg),
      '--surface-rgb': rgb(t.surface), '--surface2-rgb': rgb(t.surface2)
    };
  }

  function applyTo(rootEl, id) {
    var key = resolve(id);
    var vars = cssVars(key);
    Object.keys(vars).forEach(function (k) {
      rootEl.style.setProperty(k, vars[k]);
    });
    if (rootEl.dataset) rootEl.dataset.theme = key;
    return key;
  }

  // Intro copy: classic themes keep the rotating TunaTv slogans (the
  // caller passes its rotation list); a character theme shows its name
  // in Cinzel above its own slogan.
  function introFor(id, slogans, idx) {
    var key = resolve(id);
    var t = THEMES[key];
    if (t.group === 'aot') {
      return { name: t.label.toUpperCase(), slogan: t.slogan.toUpperCase() };
    }
    var list = (slogans && slogans.length) ? slogans : ['Your cinema. Your rules.'];
    var i = ((Number(idx) || 0) % list.length + list.length) % list.length;
    return { name: '', slogan: String(list[i]).toUpperCase() };
  }

  return {
    THEMES: THEMES, AOT_IDS: AOT_IDS, CLASSIC_IDS: CLASSIC_IDS,
    BASE: BASE, resolve: resolve, isAot: isAot, rgb: rgb,
    cssVars: cssVars, applyTo: applyTo, introFor: introFor
  };
});
