// Filter lists bundled into the extension. All three are published by the EasyList authors
// under GPLv3 / CC BY-SA 3.0 (https://easylist.to/pages/licence.html): credit them in the app.
export const LISTS = [
  { ruleset: 'ads', file: 'easylist.txt', url: 'https://easylist.to/easylist/easylist.txt' },
  { ruleset: 'ads', file: 'easylistitaly.txt', url: 'https://easylist-downloads.adblockplus.org/easylistitaly.txt' },
  { ruleset: 'privacy', file: 'easyprivacy.txt', url: 'https://easylist.to/easylist/easyprivacy.txt' },
];

// Requests started by these sites are never blocked (see the YouTube module).
export const YT_EXCLUDED_DOMAINS = ['youtube.com', 'youtube-nocookie.com'];

// Applied both when importing uBO and when packaging an existing ruleset. A scoped rule can
// explicitly target YouTube, or a wider domain like "com" that also includes YouTube.
export function prepareUboRule({ action, condition: c }, target) {
  // topDomains requires Chrome 145 (we support 128). Dropping just the condition would allow
  // the rule to block unrelated sites. Firefox also lacks response-header matching.
  if (target && (c.topDomains || c.excludedTopDomains)) return false;
  if (target === 'firefox' && (c.responseHeaders || c.excludedResponseHeaders)) return false;
  if (action.type !== 'block') return true;
  if (c.initiatorDomains) {
    c.initiatorDomains = c.initiatorDomains.filter((host) =>
      !YT_EXCLUDED_DOMAINS.some((d) => host === d || host.endsWith('.' + d)));
    if (!c.initiatorDomains.length) return false;
    if (!c.initiatorDomains.some((host) => YT_EXCLUDED_DOMAINS.some((d) => d.endsWith('.' + host)))) return true;
  }
  c.excludedInitiatorDomains = [...new Set([...(c.excludedInitiatorDomains || []), ...YT_EXCLUDED_DOMAINS])];
  return true;
}

// Must match shardOf() in extension/content/cosmetic.js.
export const SHARD_COUNT = 64;
export function shardOf(domain) {
  let h = 0x811c9dc5;
  for (let i = 0; i < domain.length; i++) { h ^= domain.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h % SHARD_COUNT;
}
