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
