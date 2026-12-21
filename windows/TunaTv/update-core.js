// Pure update-manifest logic shared by main process, renderer, and node tests.
// No credentials, no network here.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TunaUpdateCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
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
  // Validate a parsed manifest object. Only https URLs on github.com /
  // zinaeg.github.io are accepted, so a tampered manifest cannot point the
  // updater at an arbitrary download.
  function parseManifest(obj) {
    if (!obj || typeof obj !== 'object') return null;
    const version = String(obj.version || '').trim();
    if (!parseVersion(version)) return null;
    let url;
    try { url = new URL(String(obj.url || '')); } catch (_) { return null; }
    if (url.protocol !== 'https:') return null;
    if (!['github.com', 'zinaeg.github.io'].includes(url.hostname)) return null;
    return {
      version,
      url: url.href,
      notes: String(obj.notes || '').slice(0, 500)
    };
  }
  function isUpdateAvailable(current, manifest) {
    const m = parseManifest(manifest);
    if (!m) return false;
    return compareVersions(m.version, current) > 0;
  }
  return { parseVersion, compareVersions, parseManifest, isUpdateAvailable };
});
