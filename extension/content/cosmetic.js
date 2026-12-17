// Element hiding. Generic rules come from cosmetic/generic.css (injected by the manifest); this
// script adds the site-specific rules and switches generic rules off where filter lists say so.
(() => {
  const { api, getSettings, hostMatches, normalizeHost, isSafari } = globalThis.AdNone;
  const host = normalizeHost(location.hostname);
  if (!host) return;

  // Must match shardOf() in scripts/filters-config.mjs.
  const SHARD_COUNT = 64;
  function shardOf(domain) {
    let h = 0x811c9dc5;
    for (let i = 0; i < domain.length; i++) { h ^= domain.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h % SHARD_COUNT;
  }

  // a.b.example.com -> [a.b.example.com, b.example.com, example.com]
  const labels = host.split('.');
  const candidates = [];
  for (let i = 0; i < labels.length - 1; i++) candidates.push(labels.slice(i).join('.'));

  async function lookup() {
    const shards = {};
    await Promise.all([...new Set(candidates.map(shardOf))].map(async (n) => {
      const res = await fetch(api.runtime.getURL(`cosmetic/shards/${n}.json`));
      shards[n] = await res.json();
    }));
    const result = { selectors: [], exceptions: [], off: false, genericHide: false };
    for (const d of candidates) {
      const e = shards[shardOf(d)][d];
      if (!e) continue;
      if (e.s) result.selectors.push(...e.s);
      if (e.x) result.exceptions.push(...e.x);
      if (e.off) result.off = true;
      if (e.gh) result.genericHide = true;
    }
    return result;
  }

  // A page may be open for hours, or restored from the back/forward cache. Reuse its
  // selectors, but never let a late shard request undo a more recent switch to "off".
  let version = 0;
  let rules, style;
  async function frameOff(allowlist) {
    if (window === window.top || !allowlist.length) return false;
    const origins = location.ancestorOrigins;
    if (origins?.length) {
      const origin = origins[origins.length - 1];
      if (origin !== 'null') return hostMatches(new URL(origin).hostname, allowlist);
    }
    return api.runtime.sendMessage({ an: 'frameOff' }).catch(() => false);
  }
  async function refresh() {
    const root = document.documentElement;
    if (!root) return;
    const request = ++version;
    const youtube = hostMatches(host, ['youtube.com']);
    if (youtube) root.setAttribute('data-an-gh', '');
    const settings = await getSettings();
    const off = !settings.enabled || hostMatches(host, settings.allowlist) || await frameOff(settings.allowlist);
    if (request !== version) return;
    if (off) {
      root.setAttribute('data-an-off', '');
      style?.remove();
      return;
    }
    // On YouTube nothing is hidden, by the generic rules or the site's own: YouTube checks that its
    // ad boxes are on screen and warns "ad blocker detected" when they are not. Videos are kept
    // ad-free by the YouTube module, which hides nothing.
    root.removeAttribute('data-an-off');
    if (youtube) return;
    rules ||= lookup().catch(() => { rules = null; return null; });
    const r = await rules;
    if (!r || request !== version) return;
    if (r.off) { root.setAttribute('data-an-off', ''); return; }
    if (r.genericHide) root.setAttribute('data-an-gh', '');
    if (r.exceptions.length) root.setAttribute('data-an-x', r.exceptions.join(' '));
    if (r.selectors.length) {
      if (!style) {
        style = document.createElement('style');
        style.dataset.adnone = '';
        // One rule per selector: an invalid selector only drops its own rule.
        style.textContent = r.selectors.map((s) => `${s}{display:none!important}`).join('\n');
      }
      if (!style.isConnected) (document.head || root).appendChild(style);
    }
  }
  const update = () => refresh().catch(() => {}); // the extension may have been reloaded
  // On pages without author styles WebKit can skip the extension stylesheet entirely.
  // An empty author sheet makes WebKit apply the existing manifest CSS and its guards.
  if (isSafari) document.addEventListener('DOMContentLoaded', () => {
    if (document.styleSheets.length || document.adoptedStyleSheets?.length || !document.head) return;
    const sheet = document.createElement('style');
    sheet.textContent = ':root {}';
    document.head.appendChild(sheet);
  }, { once: true });
  if (document.documentElement) update();
  else document.addEventListener('DOMContentLoaded', update, { once: true });
  api.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && ('enabled' in changes || 'allowlist' in changes)) update();
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted) update(); });
})();
