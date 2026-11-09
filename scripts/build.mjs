// Builds browser-specific copies of the extension into dist/<target>.
// Usage: node scripts/build.mjs [chrome|firefox|safari ...]   (default: all)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
    description: 'Blocca pubblicità e tracker su tutti i siti. YouTube senza pubblicità.',
    icons,
    action: { default_popup: 'popup/popup.html', default_icon: icons, default_title: 'AdNone' },
    permissions: ['declarativeNetRequest', 'storage', 'activeTab'],
    host_permissions: ['*://*.youtube.com/*'],
    declarative_net_request: {
      rule_resources: [
        { id: 'ads', enabled: true, path: 'rules/ads.json' },
        { id: 'privacy', enabled: true, path: 'rules/privacy.json' },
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
    ],
    web_accessible_resources: [
      { resources: ['player/*', 'common.js'], matches: YT },
      { resources: ['cosmetic/shards/*'], matches: ['<all_urls>'] },
    ],
  };
  if (target !== 'safari') {
    // Inside YouTube's embed: the bridge our controls drive it with (Safari: the YouTube player is
    // not ready there yet; without the bridge our page falls back to the embed's own controls).
    m.content_scripts.push({
      matches: ['*://www.youtube.com/embed/*'], js: ['youtube/bridge.js'], run_at: 'document_start', all_frames: true, world: 'MAIN',
    });
  }
  if (target === 'chrome') {
    // Reports the browser's theme so the toolbar icon can switch to its white tile on dark toolbars.
    m.content_scripts.push({ matches: ['<all_urls>'], js: ['content/theme.js'], run_at: 'document_idle' });
    m.background = { service_worker: 'background.js' };
    m.minimum_chrome_version = '121';
  } else if (target === 'firefox') {
    // Firefox picks the toolbar icon by theme itself ("light" = the icon for dark themes).
    m.action.theme_icons = [16, 32].map((size) => ({
      light: `icons/toolbar-white-${size}.png`, dark: `icons/icon-${size}.png`, size,
    }));
    m.background = { scripts: ['common.js', 'background.js'] };
    m.browser_specific_settings = {
      gecko: { id: 'adnone@tokiostudio.it', strict_min_version: '128.0' },
      gecko_android: { strict_min_version: '128.0' },
    };
  } else if (target === 'safari') {
    m.background = { scripts: ['common.js', 'background.js'] };
  }
  return m;
}

const SAFARI_DOMAIN_CAP = { 'ads.json': 20000, 'privacy.json': 10000 };
const targets = process.argv.slice(2).length ? process.argv.slice(2) : ['chrome', 'firefox', 'safari'];
for (const target of targets) {
  const out = path.join(ROOT, 'dist', target);
  fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(SRC, out, { recursive: true, filter: (p) => !p.endsWith('.DS_Store') && !p.endsWith('rules/meta.json') });
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifestFor(target), null, 2));
  if (target === 'safari') makeSafariSafe(path.join(out, 'rules'));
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
    let used = 0;
    for (const r of kept) {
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
