// Element hiding. Generic rules come from cosmetic/generic.css (injected by the manifest); this
// script adds the site-specific rules and switches generic rules off where filter lists say so.
(() => {
  const { api, getSettings, hostMatches } = globalThis.AdNone;
  const root = document.documentElement;
  const host = location.hostname.toLowerCase();
  if (!root || !host) return;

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

  (async () => {
    const settings = await getSettings();
    if (!settings.enabled || hostMatches(host, settings.allowlist)) {
      root.setAttribute('data-an-off', '');
      return;
    }
    // On YouTube nothing is hidden, by the generic rules or the site's own: YouTube checks that its
    // ad boxes are on screen and warns "ad blocker detected" when they are not. Videos are kept
    // ad-free by the YouTube module, which hides nothing.
    if (hostMatches(host, ['youtube.com'])) { root.setAttribute('data-an-gh', ''); return; }
    const r = await lookup();
    if (r.off) { root.setAttribute('data-an-off', ''); return; }
    if (r.genericHide) root.setAttribute('data-an-gh', '');
    if (r.exceptions.length) root.setAttribute('data-an-x', r.exceptions.join(' '));
    if (r.selectors.length) {
      const style = document.createElement('style');
      style.dataset.adnone = '';
      // One rule per selector: an invalid selector only drops its own rule.
      style.textContent = r.selectors.map((s) => `${s}{display:none!important}`).join('\n');
      (document.head || root).appendChild(style);
    }
  })().catch(() => {});
})();
