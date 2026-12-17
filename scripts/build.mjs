// Builds browser-specific copies of the extension into dist/<target>.
// Usage: node scripts/build.mjs [chrome|firefox|safari ...]   (default: all)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareUboRule } from './filters-config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'extension');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// The YouTube module targets the desktop site only; on phones it is off for now (m.youtube.com).
const YT = ['*://www.youtube.com/*'];
const icons = { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png', 48: 'icons/icon-48.png', 96: 'icons/icon-96.png', 128: 'icons/icon-128.png' };

function manifestFor(target) {
  const m = {
    manifest_version: 3,
    name: 'AdNone',
    version: pkg.version,
    description: target === 'safari' ? 'Block ads and trackers and optionally hide YouTube Shorts.'
      : 'Ad-free YouTube videos, and every site cleared of ads and trackers.',
    icons,
    action: { default_popup: 'popup/popup.html', default_icon: icons, default_title: 'AdNone' },
    // webNavigation: tells which tabs a page opened by itself, so ad pop-ups can be closed.
    permissions: ['declarativeNetRequest', 'storage', 'activeTab', 'webNavigation'],
    host_permissions: ['*://*.youtube.com/*'],
    declarative_net_request: {
      rule_resources: [
        { id: 'ads', enabled: true, path: 'rules/ads.json' },
        { id: 'privacy', enabled: true, path: 'rules/privacy.json' },
        // uBlock Origin's own filters (scripts/build-filters.mjs). Not in Safari: see below.
        ...(target === 'safari' ? [] : [{ id: 'ubo', enabled: true, path: 'rules/ubo.json' }]),
      ],
    },
    content_scripts: [
      {
        matches: ['<all_urls>'],
        js: ['common.js', 'content/cosmetic.js'],
        css: ['cosmetic/generic.css'],
        run_at: 'document_start',
        all_frames: true,
      },
      { matches: YT, js: ['common.js', 'youtube/yt.js'], css: ['youtube/yt.css'], run_at: 'document_start' },
      // Tells the toolbar icon about this tab: AdNone off on this site, dark browser theme.
      { matches: ['<all_urls>'], js: ['common.js', 'content/state.js'], run_at: 'document_idle' },
    ],
    web_accessible_resources: [
      { resources: ['player/*', 'common.js'], matches: YT },
      { resources: ['cosmetic/shards/*'], matches: ['<all_urls>'] },
    ],
  };
  if (target !== 'safari') {
    // Inside YouTube's embed: the bridge our controls drive it with. Safari keeps the native player.
    m.content_scripts.push({
      matches: ['*://www.youtube.com/embed/*'], js: ['youtube/bridge.js'], run_at: 'document_start', all_frames: true, world: 'MAIN',
    });
  }
  if (target === 'chrome') {
    // On restart Chrome can read the new unpacked manifest but reuse the old
    // worker's script cache. A new URL registers the actual code for this release.
    m.background = { service_worker: `background-${pkg.version}.js` };
    m.minimum_chrome_version = '128'; // rules/ubo.json matches on response headers (Chrome 128)
  } else if (target === 'firefox') {
    m.background = { scripts: ['common.js', 'background.js'] };
    m.browser_specific_settings = {
      gecko: { id: 'adnone@denismazzotti', strict_min_version: '128.0' },
      gecko_android: { strict_min_version: '128.0' },
    };
  } else if (target === 'safari') {
    m.background = { scripts: ['common.js', 'background.js'] };
  }
  return m;
}

const SAFARI_DOMAIN_CAP = { 'ads.json': 20000, 'privacy.json': 10000 };
const supported = ['chrome', 'firefox', 'safari'];
const targets = process.argv.length > 2 ? process.argv.slice(2) : supported;
// Validate the full list before using any command-line argument as a directory to remove.
for (const target of targets) {
  if (!supported.includes(target)) throw new Error(`Unknown target "${target}". Expected ${supported.join(', ')}.`);
}
for (const target of targets) {
  const out = path.join(ROOT, 'dist', target);
  fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(SRC, out, { recursive: true, filter: (p) => !p.endsWith('.DS_Store') && !p.replaceAll('\\', '/').endsWith('rules/meta.json') });
  const manifest = manifestFor(target);
  if (target === 'chrome') fs.renameSync(path.join(out, 'background.js'), path.join(out, manifest.background.service_worker));
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const uboFile = path.join(out, 'rules', 'ubo.json');
  if (target === 'safari') {
    fs.rmSync(uboFile, { force: true });
    makeSafariSafe(path.join(out, 'rules'));
  } else {
    const kept = JSON.parse(fs.readFileSync(uboFile, 'utf8')).filter((rule) => prepareUboRule(rule, target));
    fs.writeFileSync(uboFile, JSON.stringify(kept));
  }
  console.log(`built dist/${target}`);
}

// Safari compiles declarativeNetRequest rules into a WebKit content blocker (a DFA). URL patterns
// with a wildcard in the middle make that compilation explode and crash Safari, so they are
// dropped from the Safari build; domain rules and simple path rules are kept.
function makeSafariSafe(dir) {
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const p = path.join(dir, file);
    const rules = JSON.parse(fs.readFileSync(p, 'utf8'));
    const mode = process.env.SAFARI_RULES || 'safe';
    const kept = rules.filter((r) => {
      const f = r.condition.urlFilter;
      if (mode === 'none') return false;
      if (mode === 'domains') return !f;
      if (!f) return true;
      if (mode === 'anchored' && !f.startsWith('||') && !f.startsWith('|')) return false;
      const core = f.replace(/^\|\|?/, '').replace(/[\^|*]+$/, '');
      return !core.includes('*');
    });
    // Cap the number of blocked domains per ruleset (Safari expands each domain into its own rule).
    const cap = Number(process.env[`SAFARI_MAX_${file.replace('.json', '').toUpperCase()}`] || SAFARI_DOMAIN_CAP[file] || Infinity);
    // Reserve room for exceptions first. Otherwise a single large block list uses up the
    // entire budget before site-specific exceptions (e.g. scripts needed by a site) are seen.
    let used = 0;
    const byAction = [...kept].sort((a, b) => Number(a.action.type === 'block') - Number(b.action.type === 'block'));
    for (const r of byAction) {
      const d = r.condition.requestDomains;
      if (!d) continue;
      r.condition.requestDomains = d.slice(0, Math.max(0, cap - used));
      used += r.condition.requestDomains.length;
    }
    const final = kept.filter((r) => !r.condition.requestDomains || r.condition.requestDomains.length)
      .map((r, i) => ({ ...r, id: i + 1 }));
    fs.writeFileSync(p, JSON.stringify(final));
    console.log(`  safari ${file}: ${rules.length} -> ${final.length} rules, ${used} domains`);
  }
}
