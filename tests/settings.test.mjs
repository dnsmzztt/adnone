import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = (name) => readFileSync(new URL('../extension/' + name + '.js', import.meta.url), 'utf8');
const flush = () => new Promise(setImmediate);

function context(stored, scheme = 'chrome-extension') {
  const events = {};
  const browser = {
    runtime: { getURL: (file) => scheme + '://adnone/' + file },
    storage: {
      local: { get: async () => ({ ...stored }) },
      onChanged: { addListener: (fn) => { events.change = fn; } },
    },
  };
  const ctx = { URL, browser };
  runInNewContext(source('common'), ctx);
  return { ctx, events };
}

test('Safari keeps the native player and the Shorts preference without overwriting storage', async () => {
  const stored = { ytPlayer: true, hideShorts: true };
  for (const scheme of ['safari-web-extension', 'chrome-extension', 'moz-extension']) {
    const { ctx } = context(stored, scheme);
    const settings = await ctx.AdNone.getSettings();
    assert.equal(settings.ytPlayer, scheme !== 'safari-web-extension');
    assert.equal(settings.hideShorts, true);
    assert.equal(stored.ytPlayer, true);
  }
});

test('bad site entries cannot disable other exceptions or match unrelated hosts', async () => {
  const stored = { allowlist: [null, 'Site.Test.', 'site.test', '', 'other.test/path', 'https://another.test', 'localhost'] };
  const { ctx } = context(stored);
  const { getSettings, hostMatches } = ctx.AdNone;
  const { allowlist } = await getSettings();
  assert.deepEqual([...allowlist], ['site.test', 'localhost']);
  assert.ok(hostMatches('news.SITE.test.', allowlist));
  assert.ok(!hostMatches('unrelatedsite.test', allowlist));
  stored.allowlist = {};
  assert.equal((await getSettings()).allowlist.length, 0);
});

function documentFixture(host, stored, fetch) {
  const { ctx, events } = context(stored);
  const styles = new Set(), attrs = new Map();
  const window = { addEventListener: (name, fn) => { events[name] = fn; } };
  window.top = window;
  const document = {
    documentElement: {
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k),
    },
    head: { appendChild: (node) => styles.add(node) },
    createElement: () => ({ dataset: {}, remove() { styles.delete(this); }, get isConnected() { return styles.has(this); } }),
  };
  runInNewContext(source('content/cosmetic'), Object.assign(ctx, { window, document, fetch, location: { hostname: host } }));
  return { events, attrs, styles };
}

test('a late cosmetic lookup cannot undo a pause, and going Back restores the right style only once', async () => {
  const stored = {};
  let finish, reads = 0;
  const response = new Promise((resolve) => { finish = resolve; });
  const { events, attrs, styles } = documentFixture('news.test', stored, () => { reads++; return response; });
  await flush();
  stored.enabled = false;
  events.change({ enabled: {} }, 'local');
  finish({ json: async () => ({ 'news.test': { s: ['.ad-slot'], x: [1, 5] } }) });
  await flush();
  assert.ok(attrs.has('data-an-off'));
  assert.equal(styles.size, 0);
  stored.enabled = true;
  events.pageshow({ persisted: true });
  await flush();
  assert.ok(!attrs.has('data-an-off'));
  assert.equal(attrs.get('data-an-x'), '1 5');
  assert.match([...styles][0].textContent, /\.ad-slot\{display:none!important\}/);
  stored.allowlist = ['news.test'];
  events.change({ allowlist: {} }, 'local');
  await flush();
  assert.equal(styles.size, 0);
  stored.allowlist = [];
  events.change({ allowlist: {} }, 'local');
  events.pageshow({ persisted: true });
  await flush();
  assert.equal(styles.size, 1);
  assert.equal(reads, 1);
});

test('YouTube never hides generic boxes, even before settings load or after a pause', async () => {
  let reads = 0;
  const stored = { enabled: false };
  const { events, attrs } = documentFixture('www.youtube.com', stored, () => { reads++; });
  assert.ok(attrs.has('data-an-gh'));
  await flush();
  stored.enabled = true;
  events.change({ enabled: {} }, 'local');
  await flush();
  assert.ok(!attrs.has('data-an-off') && attrs.has('data-an-gh'));
  assert.equal(reads, 0);
});
