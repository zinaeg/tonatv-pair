// Pure update logic shared by main process and node tests.
// No credentials, no network, no fs here: decisions and script generation
// only, so every rule can be unit-tested off Windows.
//
// Update safety contract (user directive: no silent update failure, ever):
//  1. The manifest MUST carry the sha256 of the new exe. Missing/invalid
//     hash, or a download whose hash differs, stops the update BEFORE any
//     file is replaced.
//  2. A detached helper waits for the app (and the portable stub locking
//     the exe) to fully exit, swaps the exe in place via a staging file +
//     rename, keeping the old exe as "<exe>.tunatv-old" backup.
//  3. The helper relaunches the exe. On ANY failure it restores/leaves the
//     old exe in place and relaunches THAT, and records the failure.
//  4. The relaunched app reads the recorded state on startup: the new
//     version confirms itself (then the backup is deleted); if the old
//     version is what opened, the failure is reported to the user.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TunaUpdateCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var CONSTANTS = {
    minExeBytes: 10 * 1024 * 1024,
    waitPidTimeoutSec: 120,    // helper: app process exit
    unlockTimeoutSec: 180,     // helper: portable stub releases the exe
    pollMs: 500,
    launchCheckSec: 3,         // helper: new exe must survive this long
    pendingStaleMs: 10 * 60 * 1000 // startup: pending state older = failed
  };

  function parseVersion(v) {
    const m = String(v == null ? '' : v).trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    if (!m) return null;
    return [Number(m[1]) || 0, Number(m[2]) || 0, Number(m[3]) || 0];
  }
  function compareVersions(a, b) {
    const pa = parseVersion(a), pb = parseVersion(b);
    if (!pa || !pb) return 0;
    for (let i = 0; i < 3; i++) {
      if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
    }
    return 0;
  }
  function isValidSha256(s) {
    return typeof s === 'string' && /^[a-f0-9]{64}$/i.test(s.trim());
  }
  // Validate a parsed manifest object. Only https URLs on github.com /
  // zinaeg.github.io are accepted, so a tampered manifest cannot point the
  // updater at an arbitrary download. sha256 is normalised to lowercase;
  // a missing/invalid hash yields sha256:null and apply MUST refuse.
  function parseManifest(obj) {
    if (!obj || typeof obj !== 'object') return null;
    const version = String(obj.version || '').trim();
    if (!parseVersion(version)) return null;
    let url;
    try { url = new URL(String(obj.url || '')); } catch (_) { return null; }
    if (url.protocol !== 'https:') return null;
    if (!['github.com', 'zinaeg.github.io'].includes(url.hostname)) return null;
    const sha = String(obj.sha256 || '').trim().toLowerCase();
    return {
      version,
      url: url.href,
      notes: String(obj.notes || '').slice(0, 500),
      sha256: isValidSha256(sha) ? sha : null
    };
  }
  function isUpdateAvailable(current, manifest) {
    const m = parseManifest(manifest);
    if (!m) return false;
    return compareVersions(m.version, current) > 0;
  }

  // Decide whether a finished download may be installed. Hash is mandatory:
  // no hash in the manifest, or any mismatch, means DO NOT REPLACE.
  // meta: {size, expectedSize, sha256 (computed), expectedSha256, head}
  function verifyDownload(meta) {
    const m = meta || {};
    if (!isValidSha256(m.expectedSha256 || ''))
      return { ok: false, error: 'hash-missing' };
    if (String(m.head || '') !== 'MZ')
      return { ok: false, error: 'bad-download' };
    if (!(Number(m.size) >= CONSTANTS.minExeBytes))
      return { ok: false, error: 'bad-download' };
    if (Number(m.expectedSize) > 0 && Number(m.size) !== Number(m.expectedSize))
      return { ok: false, error: 'truncated-download' };
    if (!isValidSha256(m.sha256 || '') ||
        String(m.sha256).toLowerCase() !== String(m.expectedSha256).toLowerCase())
      return { ok: false, error: 'hash-mismatch' };
    return { ok: true, error: '' };
  }

  // Which file does the user actually open? For the electron-builder
  // portable build that is PORTABLE_EXECUTABLE_FILE (the stub exe on disk);
  // process.execPath is the extracted copy inside %TEMP%, which the stub
  // deletes on exit. Swapping the extracted copy would leave the real file
  // old forever, so without the portable env var we refuse to auto-swap
  // and the UI offers the manual download instead.
  function resolveUpdateTarget(env, execPath, isPackaged) {
    const portable = env && String(env.PORTABLE_EXECUTABLE_FILE || '').trim();
    if (portable && /\.exe$/i.test(portable))
      return { ok: true, target: portable, error: '' };
    if (!isPackaged) return { ok: false, target: '', error: 'not-portable' };
    // Packaged but no portable marker: execPath is either the temp
    // extraction (portable without env) or an installed exe whose folder
    // we must not silently rewrite. Either way: no auto-swap.
    void execPath;
    return { ok: false, target: '', error: 'not-portable' };
  }

  // Paths travel into the PowerShell helper base64-encoded (UTF-8), never
  // as string literals: Windows PowerShell 5.1 reads a BOM-less .ps1 as
  // ANSI, which corrupts non-ASCII (e.g. Arabic) paths embedded in the
  // script, and $-interpolation/quoting can mangle others. The generated
  // script is pure ASCII for any path.
  function encodePsValue(s) {
    const str = String(s == null ? '' : s);
    if (typeof Buffer !== 'undefined')
      return Buffer.from(str, 'utf8').toString('base64');
    return btoa(unescape(encodeURIComponent(str)));
  }

  // Build the detached update helper (PowerShell 5.1 compatible).
  // opts: {src, dst, logPath, statePath, pid, expectedSize, expectedSha256,
  //        fromVersion, toVersion}
  // The helper NEVER leaves the user with nothing: every failure path
  // records state=failed and relaunches the old exe; success records
  // state=swapped BEFORE relaunch and keeps the .tunatv-old backup until
  // the new version confirms itself on startup.
  function buildHelperScript(opts) {
    const o = opts || {};
    const dst = String(o.dst || '');
    const backup = dst + '.tunatv-old';
    const staging = dst + '.tunatv-new';
    const dec = (v) =>
      '[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String(\'' +
      encodePsValue(v) + '\'))';
    const lines = [
      '# TunaTv update helper - generated, pure ASCII by design.',
      '$ErrorActionPreference = \'Stop\'',
      '$src = ' + dec(o.src),
      '$dst = ' + dec(dst),
      '$backup = ' + dec(backup),
      '$staging = ' + dec(staging),
      '$logPath = ' + dec(o.logPath),
      '$statePath = ' + dec(o.statePath),
      '$appPid = ' + (Number(o.pid) || 0),
      '$expectedSize = ' + (Number(o.expectedSize) || 0),
      '$expectedSha = ' + dec(String(o.expectedSha256 || '').toLowerCase()),
      '$fromVersion = ' + dec(o.fromVersion),
      '$toVersion = ' + dec(o.toVersion),
      '$swapped = $false',
      'function Log($m) { try { Add-Content -LiteralPath $logPath -Encoding UTF8 -Value ((Get-Date -Format o) + \' \' + $m) } catch {} }',
      'function WriteState($state, $err) {',
      '  try {',
      '    $obj = @{ state = $state; error = [string]$err; fromVersion = $fromVersion; toVersion = $toVersion; target = $dst; backup = $backup; at = (Get-Date -Format o) }',
      '    $json = $obj | ConvertTo-Json -Compress',
      '    [System.IO.File]::WriteAllText($statePath, $json, (New-Object System.Text.UTF8Encoding($false)))',
      '  } catch { Log (\'state-write-failed: \' + $_.Exception.Message) }',
      '}',
      'function TestExe($path) {',
      '  for ($i = 0; $i -lt 10; $i++) {',
      '    try {',
      '      if (-not (Test-Path -LiteralPath $path)) { return $false }',
      '      $item = Get-Item -LiteralPath $path',
      '      if ($expectedSize -gt 0 -and $item.Length -ne $expectedSize) { return $false }',
      '      $hash = (Get-FileHash -LiteralPath $path -Algorithm SHA256 -ErrorAction Stop).Hash.ToLower()',
      '      return ($hash -eq $expectedSha)',
      '    } catch { Start-Sleep -Milliseconds 500 }',
      '  }',
      '  return $false',
      '}',
      'function Launch($path) {',
      '  return (Start-Process -FilePath $path -WorkingDirectory (Split-Path -Parent $path) -PassThru)',
      '}',
      'function RemoveQuiet($path) { try { if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force -ErrorAction Stop } } catch { Log (\'cleanup-failed \' + $path + \': \' + $_.Exception.Message) } }',
      'try {',
      '  Log (\'helper start: \' + $fromVersion + \' -> \' + $toVersion + \' dst=\' + $dst)',
      '  # 1. Wait for the app process to fully exit.',
      '  $deadline = (Get-Date).AddSeconds(' + CONSTANTS.waitPidTimeoutSec + ')',
      '  while ((Get-Date) -lt $deadline) {',
      '    if (-not (Get-Process -Id $appPid -ErrorAction SilentlyContinue)) { break }',
      '    Start-Sleep -Milliseconds ' + CONSTANTS.pollMs,
      '  }',
      '  if (Get-Process -Id $appPid -ErrorAction SilentlyContinue) { throw \'app-did-not-close\' }',
      '  Log \'app exited\'',
      '  # 2. Re-verify the downloaded exe (size + sha256) before touching dst.',
      '  if (-not (TestExe $src)) { throw \'hash-mismatch\' }',
      '  # 3. Stage the new exe next to dst (same folder = same volume), verify.',
      '  RemoveQuiet $staging',
      '  Copy-Item -LiteralPath $src -Destination $staging -Force -ErrorAction Stop',
      '  if (-not (TestExe $staging)) { throw \'hash-mismatch\' }',
      '  Log \'staging verified\'',
      '  # 4. Wait until dst is unlocked: the portable stub (parent of the app)',
      '  #    holds the exe image open until it finishes cleaning its temp',
      '  #    extraction. Overwriting before that fails; renaming/relaunching',
      '  #    into its cleanup can kill the new instance.',
      '  try { Set-ItemProperty -LiteralPath $dst -Name IsReadOnly -Value $false -ErrorAction Stop } catch {}',
      '  $deadline = (Get-Date).AddSeconds(' + CONSTANTS.unlockTimeoutSec + ')',
      '  $unlocked = $false',
      '  while ((Get-Date) -lt $deadline) {',
      '    try {',
      '      $fs = [System.IO.File]::Open($dst, \'Open\', \'ReadWrite\', \'None\')',
      '      $fs.Close(); $unlocked = $true; break',
      '    } catch { Start-Sleep -Milliseconds ' + CONSTANTS.pollMs + ' }',
      '  }',
      '  if (-not $unlocked) { throw \'target-locked\' }',
      '  Log \'dst unlocked\'',
      '  # 5. Swap by rename, keeping the old exe as backup until the new',
      '  #    version confirms itself on startup.',
      '  RemoveQuiet $backup',
      '  Move-Item -LiteralPath $dst -Destination $backup -Force -ErrorAction Stop',
      '  try {',
      '    Move-Item -LiteralPath $staging -Destination $dst -Force -ErrorAction Stop',
      '  } catch {',
      '    Move-Item -LiteralPath $backup -Destination $dst -Force -ErrorAction SilentlyContinue',
      '    throw \'swap-failed\'',
      '  }',
      '  $swapped = $true',
      '  if (-not (TestExe $dst)) {',
      '    RemoveQuiet $dst',
      '    Move-Item -LiteralPath $backup -Destination $dst -Force -ErrorAction SilentlyContinue',
      '    $swapped = $false',
      '    throw \'verify-after-swap\'',
      '  }',
      '  Log (\'swap done, backup kept at \' + $backup)',
      '  # 6. Record success BEFORE relaunch so the new version can confirm,',
      '  #    then relaunch and make sure it actually stays up.',
      '  WriteState \'swapped\' \'\'',
      '  $proc = Launch $dst',
      '  Start-Sleep -Seconds ' + CONSTANTS.launchCheckSec,
      '  try { $proc.Refresh() } catch {}',
      '  if ($proc.HasExited) {',
      '    Log \'new exe exited immediately, rolling back\'',
      '    RemoveQuiet $dst',
      '    Move-Item -LiteralPath $backup -Destination $dst -Force -ErrorAction Stop',
      '    $swapped = $false',
      '    WriteState \'failed\' \'new-version-exited\'',
      '    Launch $dst | Out-Null',
      '  } else {',
      '    Log \'new exe launched\'',
      '  }',
      '  RemoveQuiet $src',
      '  RemoveQuiet $staging',
      '} catch {',
      '  $code = $_.Exception.Message',
      '  Log (\'helper failed: \' + $code)',
      '  # Never leave dst missing: if the swap half-happened, restore old.',
      '  if (-not (Test-Path -LiteralPath $dst) -and (Test-Path -LiteralPath $backup)) {',
      '    try { Move-Item -LiteralPath $backup -Destination $dst -Force -ErrorAction Stop } catch { Log (\'restore-failed: \' + $_.Exception.Message) }',
      '  }',
      '  if (-not $swapped) { WriteState \'failed\' $code }',
      '  RemoveQuiet $staging',
      '  RemoveQuiet $src',
      '  # Relaunch whatever is at dst (the old version on failure) so the',
      '  # user is never left with a closed app and no explanation: the',
      '  # relaunched app shows the recorded failure on startup.',
      '  try { if (Test-Path -LiteralPath $dst) { Launch $dst | Out-Null } } catch { Log (\'relaunch-failed: \' + $_.Exception.Message) }',
      '}',
      'Log \'helper done\'',
      'RemoveQuiet $MyInvocation.MyCommand.Path'
    ];
    return lines.join('\r\n') + '\r\n';
  }

  // Startup decision from the recorded update state. Pure: main performs
  // the file cleanup / UI from this verdict.
  // state: parsed update-state.json or null. nowMs for pending staleness.
  function decideStartupUpdate(state, currentVersion, nowMs) {
    if (!state || typeof state !== 'object' || !state.state)
      return { action: 'none', cleanupBackup: false, clearState: false, error: '' };
    const to = String(state.toVersion || '');
    const isNew = to && compareVersions(currentVersion, to) === 0;
    if (state.state === 'swapped') {
      if (isNew)
        return { action: 'confirm-success', cleanupBackup: true, clearState: true, error: '', toVersion: to };
      // Swap was recorded but the old version is what opened: report it,
      // do not silently stay old. Backup is a copy of the running old exe.
      return { action: 'report-failure', cleanupBackup: true, clearState: true, error: 'still-old-version', toVersion: to };
    }
    if (state.state === 'failed') {
      if (isNew) // user manually installed the new exe after the failure
        return { action: 'confirm-success', cleanupBackup: true, clearState: true, error: '', toVersion: to };
      return { action: 'report-failure', cleanupBackup: true, clearState: true, error: String(state.error || 'helper-error'), toVersion: to };
    }
    if (state.state === 'pending') {
      if (isNew)
        return { action: 'confirm-success', cleanupBackup: true, clearState: true, error: '', toVersion: to };
      const started = Number(state.startedAtMs) || 0;
      const now = Number(nowMs) || Date.now();
      if (started && now - started < CONSTANTS.pendingStaleMs)
        return { action: 'none', cleanupBackup: false, clearState: false, error: '' }; // helper may still be working
      return { action: 'report-failure', cleanupBackup: true, clearState: true, error: 'helper-did-not-finish', toVersion: to };
    }
    return { action: 'none', cleanupBackup: false, clearState: false, error: '' };
  }

  return {
    CONSTANTS, parseVersion, compareVersions, isValidSha256, parseManifest,
    isUpdateAvailable, verifyDownload, resolveUpdateTarget, encodePsValue,
    buildHelperScript, decideStartupUpdate
  };
});
