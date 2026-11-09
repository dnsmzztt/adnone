// Filter lists bundled into the extension. All three are published by the EasyList authors
// under GPLv3 / CC BY-SA 3.0 (https://easylist.to/pages/licence.html): credit them in the app.
export const LISTS = [
  { ruleset: 'ads', file: 'easylist.txt', url: 'https://easylist.to/easylist/easylist.txt' },
  { ruleset: 'ads', file: 'easylistitaly.txt', url: 'https://easylist-downloads.adblockplus.org/easylistitaly.txt' },
  { ruleset: 'privacy', file: 'easyprivacy.txt', url: 'https://easylist.to/easylist/easyprivacy.txt' },
];

// Requests started by these sites are never blocked (see the YouTube module).
export const YT_EXCLUDED_DOMAINS = ['youtube.com', 'youtube-nocookie.com'];

// Must match shardOf() in extension/content/cosmetic.js.
export const SHARD_COUNT = 64;
export function shardOf(domain) {
  let h = 0x811c9dc5;
  for (let i = 0; i < domain.length; i++) { h ^= domain.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h % SHARD_COUNT;
}
