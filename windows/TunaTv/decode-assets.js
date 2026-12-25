// Reconstructs binary assets (icon + Tuna outfit PNGs) from the chunked
// base64 parts in assets-b64-parts/. The GitHub connector used to publish
// this project only pushes UTF-8 text, so binaries travel as base64 and
// the CI workflow runs this script before electron-builder.
// Usage: node decode-assets.js   (from windows/TunaTv/)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = __dirname;
const partsDir = path.join(root, 'assets-b64-parts');
const assetsDir = path.join(root, 'assets');
const checksums = JSON.parse(
  fs.readFileSync(path.join(partsDir, 'checksums.json'), 'utf8')
);

fs.mkdirSync(assetsDir, { recursive: true });

for (const [name, expectedSha] of Object.entries(checksums)) {
  const parts = fs
    .readdirSync(partsDir)
    .filter((f) => f.startsWith(name + '.b64.'))
    .sort();
  if (parts.length === 0) {
    console.error(`No base64 parts found for ${name}`);
    process.exit(1);
  }
  const data = Buffer.concat(
    parts.map((p) =>
      Buffer.from(fs.readFileSync(path.join(partsDir, p), 'utf8').trim(), 'base64')
    )
  );
  const sha = crypto.createHash('sha256').update(data).digest('hex');
  if (sha !== expectedSha) {
    console.error(`Checksum mismatch for ${name}: got ${sha}, want ${expectedSha}`);
    process.exit(1);
  }
  fs.writeFileSync(path.join(assetsDir, name), data);
  console.log(`decoded assets/${name} (${data.length} bytes, sha256 ok)`);
}
console.log('All assets decoded.');

// Cinzel font (3.9.8 character themes): binary woff2 travels the same
// base64 route, but lands in src/fonts/ (next to its OFL licence),
// not assets/, so it is decoded explicitly here.
{
  const fontName = 'Cinzel-650.woff2';
  const fontSha = 'ca218127e316c95a24420baf3c62c2485b2932b2148000a4203bcaa3143ebcbd';
  const parts = fs
    .readdirSync(partsDir)
    .filter((f) => f.startsWith(fontName + '.b64.'))
    .sort();
  if (parts.length === 0) {
    console.error(`No base64 parts found for ${fontName}`);
    process.exit(1);
  }
  const data = Buffer.concat(
    parts.map((p) =>
      Buffer.from(fs.readFileSync(path.join(partsDir, p), 'utf8').trim(), 'base64')
    )
  );
  const sha = crypto.createHash('sha256').update(data).digest('hex');
  if (sha !== fontSha) {
    console.error(`Checksum mismatch for ${fontName}: got ${sha}, want ${fontSha}`);
    process.exit(1);
  }
  const fontsDir = path.join(root, 'src', 'fonts');
  fs.mkdirSync(fontsDir, { recursive: true });
  fs.writeFileSync(path.join(fontsDir, fontName), data);
  console.log(`decoded src/fonts/${fontName} (${data.length} bytes, sha256 ok)`);
}

// --- TunaTv TV APK publish (2.8+) ---
// Same text-only-connector constraint: signed TV APK lives as
// chunked base64 in ../../tv-apk-parts/. If its sha256 differs from
// ../../TonaTv.apk, decode + verify + commit it (this workflow runs
// with contents:write). No-op when already published; failure here
// must never break the Windows build.
try {
  const { execSync } = require('child_process');
  const repoRoot = path.join(root, '..', '..');
  const shaFile = path.join(repoRoot, 'tv-apk-parts', 'sha256.txt');
  if (fs.existsSync(shaFile)) {
    const expected = fs.readFileSync(shaFile, 'utf8').trim();
    const apkPath = path.join(repoRoot, 'TonaTv.apk');
    const current = fs.existsSync(apkPath)
      ? crypto.createHash('sha256').update(fs.readFileSync(apkPath)).digest('hex')
      : '';
    if (current === expected) {
      console.log('TonaTv.apk already at ' + expected);
    } else {
      const parts = fs.readdirSync(path.join(repoRoot, 'tv-apk-parts'))
        .filter((f) => /^part-\d+\.b64$/.test(f)).sort();
      // Concat the base64 TEXT first, then decode once: parts are
      // split at arbitrary byte offsets, so per-part decoding corrupts.
      const b64 = parts.map((p) =>
        fs.readFileSync(path.join(repoRoot, 'tv-apk-parts', p), 'utf8')).join('');
      const data = Buffer.from(b64, 'base64');
      const sha = crypto.createHash('sha256').update(data).digest('hex');
      if (sha !== expected) throw new Error('TV APK sha mismatch ' + sha);
      fs.writeFileSync(apkPath, data);
      const git = (cmd) => execSync('git ' + cmd, { cwd: repoRoot, stdio: 'inherit' });
      git('config user.name "github-actions[bot]"');
      git('config user.email "github-actions[bot]@users.noreply.github.com"');
      git('add TonaTv.apk');
      git('commit -m "TunaTv TV APK (decoded from tv-apk-parts)"');
      git('push origin HEAD:main');
      console.log('published TonaTv.apk ' + expected);
    }
  }
} catch (e) {
  console.log('WARNING: TV APK publish step failed: ' + e.message);
}

// 3.2 publish trigger: decode tv-apk-parts into TonaTv.apk (startup crash fix).

// TunaTv 3.3: trigger TV APK decode.

// TunaTv 3.4: trigger TV APK decode (hotfix, 3.2 base).

// TunaTv 3.5: trigger TV APK decode and Windows 3.5 build.

// TunaTv 3.7 / Windows 3.9.6: trigger TV APK decode and Windows build (Radio).

// TunaTv 3.8 / Windows 3.9.7: trigger TV APK decode and Windows build (Podcast, sleep, alerts).

// TunaTv 3.9 / Windows 3.9.8: trigger TV APK decode and Windows build
// (4 Attack on Titan themes with Cinzel + Tuna mascot, Twitch & YouTube
// official embedded players).
