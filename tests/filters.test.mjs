// Offline checks. Build and package in a fresh copy so a running browser's extension stays intact.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { LISTS, shardOf, YT_EXCLUDED_DOMAINS } from '../scripts/filters-config.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adnone-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const entry of ['scripts', 'package.json']) fs.cpSync(path.join(root, entry), path.join(dir, entry), { recursive: true });
  const env = { ...process.env };
  for (const key of ['SAFARI_RULES', 'SAFARI_MAX_ADS', 'SAFARI_MAX_PRIVACY']) delete env[key];
  const run = (script, ...args) => execFileSync(process.execPath, [`scripts/${script}.mjs`, ...args], { cwd: dir, env, stdio: 'pipe' });
  return { dir, run };
}

test('rejects all unknown build targets before cleaning any directory', (t) => {
  const { dir, run } = fixture(t);
  fs.mkdirSync(path.join(dir, 'dist', 'chrome'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'outside'));
  assert.throws(() => run('build', 'chrome', '../outside'), /Unknown target/);
  assert.ok(fs.existsSync(path.join(dir, 'dist', 'chrome')));
  assert.ok(fs.existsSync(path.join(dir, 'outside')));
});

test('converts negative resource types, scoped uBO rules and cosmetic exceptions offline', (t) => {
  const { dir, run } = fixture(t);
  const src = path.join(dir, 'filters-src');
  const out = path.join(dir, 'extension');
  for (const part of ['main', 'regex']) {
    fs.mkdirSync(path.join(src, 'ubol', 'rulesets', part), { recursive: true });
    fs.writeFileSync(path.join(src, 'ubol', 'rulesets', part, 'ublock-filters.json'), '[]');
  }
  fs.writeFileSync(path.join(src, 'ubol', 'version.txt'), 'test');
  const main = path.join(src, 'ubol', 'rulesets', 'main', 'ublock-filters.json');
  fs.writeFileSync(main, JSON.stringify([['youtube.com'], ['www.youtube.com', 'news.test'], ['com']].map((initiatorDomains) =>
    ({ action: { type: 'block' }, condition: { initiatorDomains, urlFilter: '/ad.js' } }))));
  for (const list of LISTS) fs.writeFileSync(path.join(src, list.file), '');
  fs.writeFileSync(path.join(src, 'easylist.txt'), [
    '/webtracking/*$~document,~subdocument,domain=~wwwapps.ups.com',
    '@@||allow.test^$~document', '||static.test^$all,~image', '||empty.test^$script,~script',
    '##.adbox', 'news.test#@#.adbox', '||popup.test^$popup',
  ].join('\n'));
  run('build-filters');
  const ads = read(path.join(out, 'rules', 'ads.json'));
  const tracking = ads.find((r) => r.condition.urlFilter === '/webtracking/*');
  assert.deepEqual(tracking.condition.excludedResourceTypes, ['main_frame', 'sub_frame']);
  assert.ok(tracking.condition.excludedInitiatorDomains.includes('wwwapps.ups.com'));
  assert.equal(ads.find((r) => r.condition.requestDomains?.includes('allow.test')).action.type, 'allow');
  assert.ok(!ads.find((r) => r.condition.requestDomains?.includes('static.test')).condition.resourceTypes.includes('image'));
  assert.ok(!ads.some((r) => r.condition.requestDomains?.includes('empty.test')));
  const ubo = read(path.join(out, 'rules', 'ubo.json'));
  assert.deepEqual(ubo.map((r) => r.condition.initiatorDomains), [['news.test'], ['com']]);
  assert.deepEqual(ubo[1].condition.excludedInitiatorDomains, YT_EXCLUDED_DOMAINS);
  assert.match(fs.readFileSync(path.join(out, 'cosmetic', 'generic.css'), 'utf8'), /data-an-x~="0"/);
  const shard = read(path.join(out, 'cosmetic', 'shards', `${shardOf('news.test')}.json`));
  assert.deepEqual(shard['news.test'].x, [0]);
  assert.ok(read(path.join(out, 'popunders.json')).d.includes('popup.test'));

  // An incomplete download must leave the previous working rulesets together.
  fs.writeFileSync(main, '{');
  fs.writeFileSync(path.join(src, 'easylist.txt'), '');
  assert.throws(() => run('build-filters'), /SyntaxError/);
  assert.deepEqual(read(path.join(out, 'rules', 'ads.json')), ads);
});

test('release ZIPs, SHA256SUMS and browser builds match the version, rules and resources', async (t) => {
  const { dir, run } = fixture(t);
  fs.cpSync(path.join(root, 'extension'), path.join(dir, 'extension'), { recursive: true });
  run('build');
  const cache = path.join(dir, 'dist', 'chrome', '_metadata');
  fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, 'index'), 'Chrome cache');
  fs.writeFileSync(path.join(dir, 'dist', 'AdNone-chrome-0.0.0.zip'), 'older release');
  run('package');
  const { version } = read(path.join(dir, 'package.json'));
  assert.match(version, /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/, 'expected a stable major.minor.patch release');
  const sums = [];
  for (const target of ['chrome', 'firefox', 'safari']) {
    let dest = path.join(dir, 'dist', target);
    if (target !== 'safari') {
      const archive = path.join(dir, 'dist', `AdNone-${target}-${version}.zip`);
      const digest = await webcrypto.subtle.digest('SHA-256', fs.readFileSync(archive));
      sums.push(`${Buffer.from(digest).toString('hex')}  ${path.basename(archive)}\n`);
      dest = path.join(dir, target);
      fs.mkdirSync(dest);
      if (process.platform === 'win32') execFileSync('tar.exe', ['-xf', archive, '-C', dest]);
      else execFileSync('unzip', ['-q', archive, '-d', dest]);
      if (target === 'chrome') {
        assert.deepEqual(fs.readdirSync(dest), ['AdNone']);
        dest = path.join(dest, 'AdNone');
        assert.ok(fs.readFileSync(path.join(dest, 'LEGGIMI.txt'), 'utf8').startsWith(`AdNone ${version}:`));
        assert.ok(!fs.existsSync(path.join(dest, '_metadata')));
      }
    }
    const m = read(path.join(dest, 'manifest.json'));
    assert.equal(m.version, version);
    if (target === 'chrome') assert.equal(m.background.service_worker, `background-${version}.js`);
    for (const file of [m.action.default_popup, ...Object.values(m.icons), ...(m.background.scripts || [m.background.service_worker]),
      ...m.content_scripts.flatMap(({ js, css }) => [...js, ...(css || [])]), 'popunders.json']) {
      assert.ok(fs.existsSync(path.join(dest, file)), `${target} missing ${file}`);
    }
    const resources = m.declarative_net_request.rule_resources;
    assert.equal(resources.some((r) => r.id === 'ubo'), target !== 'safari');
    for (const resource of resources) {
      const rules = read(path.join(dest, resource.path));
      assert.ok(rules.length > 0);
      assert.equal(new Set(rules.map((r) => r.id)).size, rules.length);
      for (const { action, condition: c } of rules) {
        assert.ok(!c.topDomains && !c.excludedTopDomains);
        if (target !== 'chrome') assert.ok(!c.responseHeaders && !c.excludedResponseHeaders);
        if (action.type !== 'block') continue;
        for (const host of YT_EXCLUDED_DOMAINS) {
          if (c.excludedInitiatorDomains?.includes(host)) continue;
          assert.ok(c.initiatorDomains?.every((d) => d !== host && !d.endsWith('.' + host) && !host.endsWith('.' + d)));
        }
      }
      if (target === 'safari') {
        const count = rules.reduce((sum, r) => sum + (r.condition.requestDomains?.length || 0), 0);
        assert.ok(count <= (resource.id === 'ads' ? 20000 : 10000));
        const exceptions = (items) => items.filter((r) => r.action.type !== 'block' && r.condition.requestDomains).map((r) => r.condition);
        assert.deepEqual(exceptions(rules), exceptions(read(path.join(dir, 'extension', resource.path))));
      }
    }
  }
  const mac = path.join(dir, 'dist', 'AdNone-macOS.zip');
  const digest = await webcrypto.subtle.digest('SHA-256', fs.readFileSync(mac));
  sums.push(`${Buffer.from(digest).toString('hex')}  AdNone-macOS.zip\n`);
  assert.equal(fs.readFileSync(path.join(dir, 'dist', 'SHA256SUMS'), 'utf8'), sums.join(''));
  if (process.platform !== 'win32') {
    const installer = 'AdNone-macOS.command';
    const content = execFileSync('unzip', ['-p', mac, installer]);
    assert.deepEqual(content, fs.readFileSync(path.join(root, 'scripts', installer)));
    assert.match(execFileSync('unzip', ['-p', mac, 'LEGGIMI.txt'], { encoding: 'utf8' }), /--uninstall/);
  }
});
