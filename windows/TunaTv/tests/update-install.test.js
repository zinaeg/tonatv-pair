'use strict';
// Update-path tests. PowerShell itself only runs on Windows, so the helper
// algorithm is exercised here as a faithful JS twin (same steps, same
// order, same state file) against real files on disk, and the generated
// PowerShell is asserted structurally to contain those same steps in that
// order. What this cannot prove: PS 5.1 execution, Windows file locking,
// and the portable stub's behaviour - those need one real Windows run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const UC = require('../update-core');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
// Fake portable exe: MZ header + marker + padding past the 10MB floor.
function fakeExe(marker) {
  const buf = Buffer.alloc(UC.CONSTANTS.minExeBytes + 1024, 0x2e);
  buf.write('MZ', 0, 'latin1');
  buf.write(marker, 2, 'utf8');
  return buf;
}
function markerOf(file) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(64);
  fs.readSync(fd, buf, 0, 64, 0);
  fs.closeSync(fd);
  return buf.toString('utf8');
}

// JS twin of buildHelperScript's algorithm. deps inject the Windows-only
// parts: pidAlive(), isLocked(), launch(file)->{exitedImmediately},
// failMoveStaging (swap failure injection). Poll counts are shrunk for
// test speed; step order and state writes mirror the PowerShell exactly.
function simulateHelper(o, deps) {
  const backup = o.dst + '.tunatv-old';
  const staging = o.dst + '.tunatv-new';
  let swapped = false;
  const writeState = (state, error) => fs.writeFileSync(o.statePath, JSON.stringify({
    state, error, fromVersion: o.fromVersion, toVersion: o.toVersion,
    target: o.dst, backup, at: new Date().toISOString()
  }));
  const testExe = (p) => fs.existsSync(p) &&
    fs.statSync(p).size === o.expectedSize &&
    sha256(fs.readFileSync(p)) === o.expectedSha256;
  try {
    let waited = 0;
    while (deps.pidAlive() && waited++ < 50) { /* poll */ }
    if (deps.pidAlive()) throw new Error('app-did-not-close');
    if (!testExe(o.src)) throw new Error('hash-mismatch');
    try { fs.unlinkSync(staging); } catch (_) {}
    fs.copyFileSync(o.src, staging);
    if (!testExe(staging)) throw new Error('hash-mismatch');
    let polls = 0;
    while (deps.isLocked() && polls++ < 50) { /* poll */ }
    if (deps.isLocked()) throw new Error('target-locked');
    try { fs.unlinkSync(backup); } catch (_) {}
    fs.renameSync(o.dst, backup);
    try {
      if (deps.failMoveStaging) throw new Error('injected');
      fs.renameSync(staging, o.dst);
    } catch (_) {
      fs.renameSync(backup, o.dst);
      throw new Error('swap-failed');
    }
    swapped = true;
    if (!testExe(o.dst)) {
      fs.unlinkSync(o.dst);
      fs.renameSync(backup, o.dst);
      swapped = false;
      throw new Error('verify-after-swap');
    }
    writeState('swapped', '');
    const proc = deps.launch(o.dst);
    if (proc.exitedImmediately) {
      fs.unlinkSync(o.dst);
      fs.renameSync(backup, o.dst);
      swapped = false;
      writeState('failed', 'new-version-exited');
      deps.launch(o.dst);
    }
    try { fs.unlinkSync(o.src); } catch (_) {}
    try { fs.unlinkSync(staging); } catch (_) {}
  } catch (e) {
    if (!fs.existsSync(o.dst) && fs.existsSync(backup)) fs.renameSync(backup, o.dst);
    if (!swapped) writeState('failed', e.message);
    try { fs.unlinkSync(staging); } catch (_) {}
    try { fs.unlinkSync(o.src); } catch (_) {}
    if (fs.existsSync(o.dst)) deps.launch(o.dst);
  }
}

function setup() {
  // Arabic folder name on purpose: the old helper embedded paths as UTF-8
  // literals in a BOM-less .ps1, which PowerShell 5.1 decodes as ANSI and
  // corrupts. The new helper must handle this path.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunatv-تحديث-'));
  const dst = path.join(dir, 'TunaTv-portable.exe');
  const src = path.join(dir, 'downloaded.exe');
  const statePath = path.join(dir, 'update-state.json');
  const oldBuf = fakeExe('OLD-3.6');
  const newBuf = fakeExe('NEW-3.7');
  fs.writeFileSync(dst, oldBuf);
  fs.writeFileSync(src, newBuf);
  return {
    dir, dst, src, statePath, oldBuf, newBuf,
    opts: {
      src, dst, statePath,
      expectedSize: newBuf.length,
      expectedSha256: sha256(newBuf),
      fromVersion: '3.6', toVersion: '3.7'
    }
  };
}
const readState = (s) => JSON.parse(fs.readFileSync(s.statePath, 'utf8'));

test('update: happy path swaps in place, relaunches new, backup kept until confirm', () => {
  const s = setup();
  const launches = [];
  let lockPolls = 0;
  simulateHelper(s.opts, {
    pidAlive: () => false,
    isLocked: () => lockPolls++ < 3, // stub releases after a few polls
    launch: (f) => { launches.push(markerOf(f)); return { exitedImmediately: false }; }
  });
  assert.match(markerOf(s.dst), /NEW-3\.7/);          // manual reopen = new
  assert.match(markerOf(s.dst + '.tunatv-old'), /OLD-3\.6/); // backup kept
  assert.equal(launches.length, 1);
  assert.match(launches[0], /NEW-3\.7/);              // auto-relaunch = new
  const state = readState(s);
  assert.equal(state.state, 'swapped');
  // New version confirms itself on startup -> backup cleanup authorised.
  const verdict = UC.decideStartupUpdate(state, '3.7', Date.now());
  assert.equal(verdict.action, 'confirm-success');
  assert.equal(verdict.cleanupBackup, true);
  fs.unlinkSync(s.dst + '.tunatv-old');
  assert.equal(fs.existsSync(s.dst + '.tunatv-old'), false);
});

test('update: wrong hash stops before replacement, old relaunched, failure recorded', () => {
  const s = setup();
  const launches = [];
  simulateHelper({ ...s.opts, expectedSha256: sha256(Buffer.from('other')) }, {
    pidAlive: () => false,
    isLocked: () => false,
    launch: (f) => { launches.push(markerOf(f)); return { exitedImmediately: false }; }
  });
  assert.match(markerOf(s.dst), /OLD-3\.6/);
  assert.equal(fs.existsSync(s.dst + '.tunatv-old'), false);
  assert.equal(readState(s).state, 'failed');
  assert.equal(readState(s).error, 'hash-mismatch');
  assert.match(launches[0], /OLD-3\.6/);
  const verdict = UC.decideStartupUpdate(readState(s), '3.6', Date.now());
  assert.equal(verdict.action, 'report-failure');
  assert.equal(verdict.error, 'hash-mismatch');
});

test('update: missing hash in manifest refuses (parse + verify)', () => {
  const m = UC.parseManifest({
    version: '3.7',
    url: 'https://github.com/zinaeg/tonatv-pair/releases/download/windows-latest/TunaTv-portable.exe'
  });
  assert.equal(m.sha256, null);
  assert.deepEqual(
    UC.verifyDownload({ size: 20e6, expectedSize: 20e6, sha256: 'a'.repeat(64), expectedSha256: m.sha256, head: 'MZ' }),
    { ok: false, error: 'hash-missing' });
  const bad = UC.parseManifest({ version: '3.7', url: 'https://github.com/x/y.exe', sha256: 'xyz' });
  assert.equal(bad.sha256, null);
  const good = UC.parseManifest({ version: '3.7', url: 'https://github.com/x/y.exe', sha256: 'A'.repeat(64) });
  assert.equal(good.sha256, 'a'.repeat(64));
});

test('update: verifyDownload gates (truncated, bad MZ, small, ok)', () => {
  const h = 'b'.repeat(64);
  const base = { size: 20e6, expectedSize: 20e6, sha256: h, expectedSha256: h, head: 'MZ' };
  assert.equal(UC.verifyDownload(base).ok, true);
  assert.equal(UC.verifyDownload({ ...base, size: 19e6 }).error, 'truncated-download');
  assert.equal(UC.verifyDownload({ ...base, head: 'ZZ' }).error, 'bad-download');
  assert.equal(UC.verifyDownload({ ...base, size: 100, expectedSize: 100 }).error, 'bad-download');
  assert.equal(UC.verifyDownload({ ...base, sha256: 'c'.repeat(64) }).error, 'hash-mismatch');
});

test('update: locked target times out, old intact and relaunched', () => {
  const s = setup();
  const launches = [];
  simulateHelper(s.opts, {
    pidAlive: () => false,
    isLocked: () => true, // stub never releases
    launch: (f) => { launches.push(markerOf(f)); return { exitedImmediately: false }; }
  });
  assert.match(markerOf(s.dst), /OLD-3\.6/);
  assert.equal(fs.existsSync(s.dst + '.tunatv-new'), false);
  assert.equal(readState(s).error, 'target-locked');
  assert.match(launches[0], /OLD-3\.6/);
});

test('update: swap failure restores backup, old relaunched', () => {
  const s = setup();
  const launches = [];
  simulateHelper(s.opts, {
    pidAlive: () => false,
    isLocked: () => false,
    failMoveStaging: true,
    launch: (f) => { launches.push(markerOf(f)); return { exitedImmediately: false }; }
  });
  assert.match(markerOf(s.dst), /OLD-3\.6/);
  assert.equal(readState(s).error, 'swap-failed');
  assert.match(launches[0], /OLD-3\.6/);
});

test('update: new exe exiting immediately rolls back to old', () => {
  const s = setup();
  const launches = [];
  let first = true;
  simulateHelper(s.opts, {
    pidAlive: () => false,
    isLocked: () => false,
    launch: (f) => {
      launches.push(markerOf(f));
      const exited = first; first = false;
      return { exitedImmediately: exited };
    }
  });
  assert.match(launches[0], /NEW-3\.7/);
  assert.match(launches[1], /OLD-3\.6/);
  assert.match(markerOf(s.dst), /OLD-3\.6/);
  assert.equal(readState(s).error, 'new-version-exited');
});

test('update: app not closing aborts, old untouched', () => {
  const s = setup();
  simulateHelper(s.opts, {
    pidAlive: () => true,
    isLocked: () => false,
    launch: () => ({ exitedImmediately: false })
  });
  assert.match(markerOf(s.dst), /OLD-3\.6/);
  assert.equal(readState(s).error, 'app-did-not-close');
});

test('update: target resolution refuses temp extraction, accepts portable file', () => {
  const arabic = 'C:\\Users\\عبدالرحمن\\Downloads\\TunaTv-portable.exe';
  assert.deepEqual(
    UC.resolveUpdateTarget({ PORTABLE_EXECUTABLE_FILE: arabic }, 'C:\\Temp\\x\\TunaTv.exe', true),
    { ok: true, target: arabic, error: '' });
  // Packaged without portable env: execPath is the temp extraction the stub
  // deletes - swapping it was a silent no-op. Must refuse.
  assert.equal(UC.resolveUpdateTarget(
    {}, 'C:\\Users\\x\\AppData\\Local\\Temp\\tunatv\\TunaTv.exe', true).ok, false);
  assert.equal(UC.resolveUpdateTarget({}, '/dev/electron', false).error, 'not-portable');
});

test('update: helper script is pure ASCII, paths base64 round-trip, steps in order', () => {
  const dst = 'C:\\Users\\عبدالرحمن\\سطح المكتب\\TunaTv-portable.exe';
  const src = 'C:\\Users\\عبدالرحمن\\AppData\\Local\\Temp\\TunaTv-update-3.7.exe';
  const script = UC.buildHelperScript({
    src, dst,
    logPath: 'C:\\Users\\عبدالرحمن\\AppData\\Roaming\\TunaTv\\update-helper.log',
    statePath: 'C:\\Users\\عبدالرحمن\\AppData\\Roaming\\TunaTv\\update-state.json',
    pid: 4242, expectedSize: 12345678,
    expectedSha256: 'd'.repeat(64), fromVersion: '3.6', toVersion: '3.7'
  });
  assert.equal(/[^\x00-\x7F]/.test(script), false, 'script must be pure ASCII');
  const decoded = [...script.matchAll(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/g)]
    .map((m) => Buffer.from(m[1], 'base64').toString('utf8'));
  assert.ok(decoded.includes(dst), 'dst round-trips');
  assert.ok(decoded.includes(src), 'src round-trips');
  assert.ok(decoded.includes(dst + '.tunatv-old'), 'backup path present');
  assert.ok(decoded.includes('d'.repeat(64)), 'expected hash present');
  assert.match(script, /\$ErrorActionPreference = 'Stop'/);
  assert.doesNotMatch(script, /\$ErrorActionPreference = 'SilentlyContinue'/);
  assert.match(script, /Get-FileHash/);
  const order = [
    'Get-Process -Id $appPid',          // wait for app exit
    'if (-not (TestExe $src))',         // verify download hash
    'Copy-Item -LiteralPath $src -Destination $staging',
    '[System.IO.File]::Open($dst',      // wait for stub unlock
    'Move-Item -LiteralPath $dst -Destination $backup',
    'Move-Item -LiteralPath $staging -Destination $dst',
    "WriteState 'swapped' ''",          // record before relaunch
    '$proc = Launch $dst',              // relaunch new
    'rolling back'                      // rollback if it exits at once
  ].map((needle) => script.indexOf(needle));
  assert.ok(order.every((i) => i >= 0), 'all steps present: ' + order);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'steps in order');
  // Failure path relaunches old and records the failure.
  assert.match(script, /WriteState 'failed' \$code/);
  assert.match(script, /Launch \$dst/);
});

test('update: startup verdicts (confirm, still-old, failed, pending)', () => {
  const now = Date.now();
  assert.equal(UC.decideStartupUpdate(
    { state: 'swapped', toVersion: '3.7' }, '3.7', now).action, 'confirm-success');
  const stillOld = UC.decideStartupUpdate(
    { state: 'swapped', toVersion: '3.7' }, '3.6', now);
  assert.equal(stillOld.action, 'report-failure');
  assert.equal(stillOld.error, 'still-old-version');
  assert.equal(UC.decideStartupUpdate(
    { state: 'failed', toVersion: '3.7', error: 'target-locked' }, '3.6', now).error,
    'target-locked');
  assert.equal(UC.decideStartupUpdate(
    { state: 'pending', toVersion: '3.7', startedAtMs: now }, '3.6', now).action, 'none');
  assert.equal(UC.decideStartupUpdate(
    { state: 'pending', toVersion: '3.7', startedAtMs: now - 3600e3 }, '3.6', now).error,
    'helper-did-not-finish');
  assert.equal(UC.decideStartupUpdate(
    { state: 'pending', toVersion: '3.7', startedAtMs: now }, '3.7', now).action,
    'confirm-success');
  assert.equal(UC.decideStartupUpdate(null, '3.7', now).action, 'none');
});

// 3.9.4 regression locks: the release file was always an NSIS installer
// misnamed "portable", latest.yml was never published (404), and
// electron-updater throwing inside check-update killed the whole update
// offer on the user's PC. One mechanism now: manifest -> download ->
// hash -> silent installer -> quit. No electron-updater, no exe swap.
test('3.9.4 update path is installer-only, no electron-updater', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.ok(!main.includes("require('electron-updater')"));
  assert.ok(!main.includes('checkForUpdates'));
  assert.ok(main.includes('spawn(tmpExe, []'));
  assert.ok(main.includes('installer-spawn-failed'));
  assert.ok(main.includes("'update.log'"));
  assert.equal(pkg.build.artifactName, 'TunaTv-portable.exe');
  assert.ok(!main.includes('requestSingleInstanceLock'));
  assert.ok(!pkg.dependencies || !pkg.dependencies['electron-updater']);
  // Version consistency: main VERSION must equal package version
  // (3.9.3 shipped with VERSION 3.9.2, so it always offered itself).
  const m = main.match(/const VERSION = '([^']+)'/);
  assert.equal(m[1], pkg.version);
});
