'use strict';
// Character themes (3.9.8): four Attack-on-Titan-inspired palettes
// (original colours only, no series assets), Tuna outfit treatment,
// per-theme intro name + slogan, instant saved choice, Cinzel (OFL)
// bundled locally for theme names + intro. Default theme untouched.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const TC = require(path.join(ROOT, 'theme-core.js'));

const EXPECTED = [
  ['aot-mikasa', 'Mikasa', 'ميكاسا'], ['aot-levi', 'Levi', 'ليفاي'],
  ['aot-hange', 'Hange', 'هانجي'], ['aot-armin', 'Armin', 'أرمين']
];
// Themes removed from 3.9.10: a saved choice of any of these must
// migrate safely to the default theme (see migration test below).
const REMOVED = ['aot-eren', 'aot-erwin', 'aot-sasha', 'aot-annie'];

function lum(hex) {
  const c = [0, 2, 4].map((i) => parseInt(hex.substr(1 + i, 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) {
  const x = lum(a), y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test('four character themes, named EN + AR, own slogan each', () => {
  assert.deepEqual(TC.AOT_IDS, EXPECTED.map((e) => e[0]));
  const slogans = new Set(), accents = new Set(), bgs = new Set();
  for (const [id, en, ar] of EXPECTED) {
    const t = TC.THEMES[id];
    assert.equal(t.label, en, id);
    assert.equal(t.labelAr, ar, id);
    assert.ok(t.slogan && t.slogan.length > 8, id + ' slogan');
    slogans.add(t.slogan); accents.add(t.a); bgs.add(t.bg);
    for (const k of ['a', 'd', 'l', 'a2', 'bg', 'surface', 'surface2',
      'border', 'text', 'muted', 'cloak', 'cloakDark', 'inner'])
      assert.match(t[k], /^#[0-9A-Fa-f]{6}$/, id + '.' + k);
  }
  assert.equal(slogans.size, 4, 'slogans unique');
  assert.equal(accents.size, 4, 'accents distinct');
  assert.equal(bgs.size, 4, 'backgrounds distinct');
});

test('default + classic themes are exactly the 3.9.7 palette', () => {
  const d = TC.THEMES.default;
  assert.deepEqual([d.a, d.d, d.l], ['#E50914', '#C40818', '#FF4655']);
  assert.deepEqual([d.bg, d.surface, d.surface2, d.border, d.text, d.muted],
    ['#131013', '#1E191F', '#262029', '#3A2E3A', '#F7F0F4', '#C4B2BE']);
  assert.deepEqual(TC.CLASSIC_IDS,
    ['default', 'winter', 'spring', 'summer', 'autumn', 'ramadan']);
  const accents = { winter: '#1E9BD7', spring: '#E7549C', summer: '#F2762E',
    autumn: '#C65A21', ramadan: '#0E7C7B' };
  for (const [id, a] of Object.entries(accents)) {
    assert.equal(TC.THEMES[id].a, a, id + ' accent unchanged');
    assert.equal(TC.THEMES[id].bg, '#131013', id + ' surface unchanged');
    assert.equal(TC.THEMES[id].slogan, null, id + ' keeps rotating slogans');
  }
  const css = read('src/styles.css');
  assert.ok(css.includes('--accent:#E50914'), 'CSS :root default accent');
  assert.ok(css.includes('--bg:#131013'), 'CSS :root default bg');
});

test('cssVars: complete variable set, rgb triplets match hex', () => {
  for (const id of Object.keys(TC.THEMES)) {
    const v = TC.cssVars(id), t = TC.THEMES[id];
    for (const k of ['--accent', '--accent-dark', '--accent-light',
      '--accent2', '--bg', '--surface', '--surface2', '--border', '--text',
      '--muted', '--cloak', '--cloak-dark', '--inner', '--intro-n',
      '--accent-rgb', '--bg-rgb', '--surface-rgb', '--surface2-rgb'])
      assert.ok(v[k], id + ' ' + k);
    assert.equal(v['--accent'], t.a);
    assert.equal(v['--accent-rgb'], TC.rgb(t.a));
    assert.equal(v['--bg-rgb'], TC.rgb(t.bg));
  }
  assert.equal(TC.rgb('#E50914'), '229,9,20');
});

test('applyTo sets variables + data-theme; unknown id falls back', () => {
  const set = {};
  const el = { style: { setProperty: (k, v) => { set[k] = v; } }, dataset: {} };
  assert.equal(TC.applyTo(el, 'aot-levi'), 'aot-levi');
  assert.equal(el.dataset.theme, 'aot-levi');
  assert.equal(set['--accent'], TC.THEMES['aot-levi'].a);
  assert.equal(TC.applyTo(el, 'nope'), 'default');
  assert.equal(el.dataset.theme, 'default');
  assert.equal(set['--accent'], '#E50914');
  assert.equal(TC.resolve(undefined), 'default');
  assert.ok(TC.isAot('aot-mikasa') && !TC.isAot('default'));
});

test('readable contrast on every character theme', () => {
  for (const id of TC.AOT_IDS) {
    const t = TC.THEMES[id];
    assert.ok(contrast('#FFFFFF', t.a) >= 4.5, id + ' white on accent');
    assert.ok(contrast(t.text, t.bg) >= 7, id + ' text on bg');
    assert.ok(contrast(t.muted, t.bg) >= 4.5, id + ' muted on bg');
    assert.ok(contrast(t.l, t.bg) >= 4.5, id + ' accent-light on bg');
  }
});

test('intro copy: character name + slogan; classic rotation preserved', () => {
  const slogans = ['One.', 'Two.', 'Three.'];
  for (const [id, en] of EXPECTED) {
    const copy = TC.introFor(id, slogans, 0);
    assert.equal(copy.name, en.toUpperCase(), id);
    assert.equal(copy.slogan, TC.THEMES[id].slogan.toUpperCase(), id);
  }
  assert.deepEqual(TC.introFor('default', slogans, 0), { name: '', slogan: 'ONE.' });
  assert.deepEqual(TC.introFor('winter', slogans, 4), { name: '', slogan: 'TWO.' });
  assert.deepEqual(TC.introFor('default', slogans, -1), { name: '', slogan: 'THREE.' });
});

test('Cinzel bundled locally with OFL licence, used for names + intro', () => {
  const font = fs.statSync(path.join(ROOT, 'src/fonts/Cinzel-650.woff2'));
  assert.ok(font.size > 4000 && font.size < 40000,
    'subset font stays tiny: ' + font.size);
  const licence = read('src/fonts/Cinzel-OFL.txt');
  assert.ok(licence.includes('SIL OPEN FONT LICENSE Version 1.1'));
  assert.ok(licence.includes('Cinzel'));
  const css = read('src/styles.css');
  assert.ok(css.includes('@font-face{font-family:"Cinzel"'));
  assert.ok(css.includes('url("fonts/Cinzel-650.woff2")'), 'local font file');
  assert.ok(!/url\(\s*"?https?:/.test(css), 'no remote fonts/assets in CSS');
  assert.match(css, /\.themeName\{font-family:"Cinzel"/);
  assert.match(css, /#introTheme\{font-family:"Cinzel"/);
  assert.match(css, /#introSlogan\{font-family:"Cinzel"/);
  assert.ok(css.includes('letter-spacing:.55em'), 'spaced cinematic intro name');
  const html = read('src/index.html');
  assert.ok(html.includes('Cinzel') && html.includes('OFL'),
    'font declared in About');
});

test('wiring: saved theme before paint, instant pick, outfit, ships', () => {
  const html = read('src/index.html');
  const app = read('src/app.js');
  const css = read('src/styles.css');
  const pkg = JSON.parse(read('package.json'));
  // Head applies the saved theme before the body renders (intro included).
  assert.ok(html.indexOf('../theme-core.js') < html.indexOf('id="introOverlay"'));
  assert.ok(html.includes("localStorage.getItem('tunatv.settings')"));
  assert.ok(html.includes('TunaThemeCore.applyTo(document.documentElement'));
  assert.ok(html.includes('id="introTheme"'));
  assert.ok(html.includes('id="setAotThemes"') && html.includes('id="themeNote"'));
  assert.ok(html.includes('id="setPreviewIntro"'));
  assert.equal((html.match(/class="mascotWrap"/g) || []).length, 3,
    'login + rail + brand mascots wrapped for the outfit');
  // Instant + saved choice, intro replay, cards rendered from the core.
  assert.ok(app.includes('function pickTheme(k)'));
  assert.ok(app.includes('saveSettings();') && app.includes('applyTheme();'));
  assert.ok(app.includes('replayIntro();'));
  assert.ok(app.includes('TC.AOT_IDS.forEach'));
  assert.ok(app.includes("theme: 'default'"), 'default stays the default');
  // Tuna wears each character's outfit: one small mascot image per
  // theme, swapped by applyOutfit; classic themes keep the chosen outfit.
  for (const [id, en] of EXPECTED) {
    const t = TC.THEMES[id];
    assert.equal(t.mascot,
      '../assets/tuna-aot-' + en.toLowerCase() + '.webp', id);
    const f = fs.statSync(path.join(ROOT, 'assets',
      'tuna-aot-' + en.toLowerCase() + '.webp'));
    assert.ok(f.size > 5000 && f.size < 60000,
      id + ' mascot stays light: ' + f.size);
  }
  assert.ok(app.includes('(theme && theme.mascot) || o.img || autoOutfitImg()'),
    'character outfit wins, classic outfit preserved');
  assert.ok(app.includes('applyOutfit();        // Tuna wears'));
  assert.ok(css.includes('html[data-theme^="aot-"] #loginCat'),
    'themed mascot frame only on character themes');
  // No series assets / no network in the theme core.
  const core = read('theme-core.js');
  assert.ok(!/https?:\/\//.test(core), 'theme-core fetches nothing');
  // Ships inside the exe (core + font via src/**).
  assert.ok(pkg.build.files.includes('theme-core.js'));
  assert.ok(pkg.build.files.includes('src/**/*'));
  assert.ok(pkg.scripts.test.includes('tests/theme.test.js'));
});

test('removed themes: gone everywhere, saved choice migrates to default', () => {
  for (const id of REMOVED) {
    assert.equal(TC.THEMES[id], undefined, id + ' not defined');
    assert.ok(!TC.AOT_IDS.includes(id), id + ' no card rendered');
    // Saved-choice migration: every entry point lands on default.
    assert.equal(TC.resolve(id), 'default', id + ' resolves to default');
    assert.equal(TC.isAot(id), false, id + ' not a character theme');
    assert.deepEqual(TC.cssVars(id), TC.cssVars('default'),
      id + ' paints the default palette');
    assert.deepEqual(TC.introFor(id, ['One.'], 0),
      { name: '', slogan: 'ONE.' }, id + ' intro is the classic rotation');
    const set = {};
    const el = { style: { setProperty: (k, v) => { set[k] = v; } }, dataset: {} };
    assert.equal(TC.applyTo(el, id), 'default', id + ' applyTo migrates');
    assert.equal(el.dataset.theme, 'default');
    assert.equal(set['--accent'], '#E50914', id + ' default accent painted');
    // Outfit image deleted with the theme.
    const name = id.replace('aot-', '');
    assert.equal(fs.existsSync(path.join(ROOT, 'assets',
      'tuna-aot-' + name + '.webp')), false, id + ' mascot file removed');
  }
  // No trace of the removed characters in shipped code, UI or docs
  // (cards, colours, outfits, slogans all came from these sources).
  const gone = /\b(Eren|Erwin|Sasha|Annie)\b|إيرين|إروين|ساشا|آني/;
  for (const f of ['theme-core.js', 'src/app.js', 'src/index.html',
    'src/styles.css', 'README.md'])
    assert.ok(!gone.test(read(f)), f + ' has no removed-theme trace');
  // The app persists the migration once at startup, so the stored
  // setting itself becomes 'default', not just the painted theme.
  const app = read('src/app.js');
  assert.ok(app.includes('if (SETTINGS.theme !== before) saveSettings();'),
    'startup migration is persisted');
  // Remaining four keep their outfit images.
  for (const [, en] of EXPECTED)
    assert.ok(fs.existsSync(path.join(ROOT, 'assets',
      'tuna-aot-' + en.toLowerCase() + '.webp')), en + ' mascot kept');
});

test('3.9.10: versions match everywhere', () => {
  const pkg = JSON.parse(read('package.json'));
  const main = read('main.js');
  const preload = read('preload.js');
  const html = read('src/index.html');
  assert.equal(pkg.version, '3.9.10');
  assert.equal(main.match(/const VERSION = '([^']+)'/)[1], '3.9.10');
  assert.ok(preload.includes("version: '3.9.10'"));
  assert.equal((html.match(/TunaTv 3\.9\.10/g) || []).length, 3);
  assert.ok(!html.includes('3.9.7'), 'no stale version in UI');
});
