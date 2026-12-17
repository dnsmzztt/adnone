// Converts Adblock Plus-syntax filter lists (EasyList & co.) into:
//  - declarativeNetRequest static rulesets (extension/rules/*.json)
//  - a generic cosmetic stylesheet (extension/cosmetic/generic.css)
//  - per-domain cosmetic shards (extension/cosmetic/shards/NN.json)
// Usage: node scripts/build-filters.mjs [--download]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LISTS, SHARD_COUNT, shardOf, YT_EXCLUDED_DOMAINS, prepareUboRule } from './filters-config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'filters-src');
const OUT = path.join(ROOT, 'extension');

async function loadList(list) {
  const file = path.join(SRC, list.file);
  if (process.argv.includes('--download') || !fs.existsSync(file)) {
    // curl, not fetch: Node's fetch drops these large downloads on some machines.
    fs.mkdirSync(SRC, { recursive: true });
    execFileSync('curl', ['-sSL', '--fail', '-o', file, list.url]);
  }
  return fs.readFileSync(file, 'utf8').split(/\r?\n/);
}

// ---------- uBlock filters ----------
// uBlock Origin's own list ("uBlock filters", GPLv3, https://github.com/uBlockOrigin/uAssets) is what
// stops the pop-under scripts ad networks serve from throwaway domains: it knows them by the shape
// of their address and by the headers of the server's answer. Its syntax goes well beyond EasyList's,
// so the rules are taken as uBlock Origin Lite compiles them for declarativeNetRequest, from its
// latest release (https://github.com/uBlockOrigin/uBOL-home), and written to extension/rules/ubo.json.
const UBOL_FILES = ['rulesets/main/ublock-filters.json', 'rulesets/regex/ublock-filters.json'];
// Chrome refuses a whole ruleset when one regular expression is too costly for it (its limit is on
// compiled size, which cannot be told from the text): ask Chrome itself, through a throwaway
// extension in the test browser, and keep only the rules it accepts.
async function regexSupported(rules) {
  if (!rules.length) return [];
  const { default: puppeteer } = await import('puppeteer');
  const { findChrome } = await import('./find-chrome.mjs');
  const ext = fs.mkdtempSync(path.join(os.tmpdir(), 'adnone-regex-'));
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'regex check', version: '1', permissions: ['declarativeNetRequest'], background: { service_worker: 'sw.js' },
  }));
  fs.writeFileSync(path.join(ext, 'sw.js'), '');
  const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  try {
    const worker = await (await browser.waitForTarget((t) => t.type() === 'service_worker', { timeout: 20000 })).worker();
    return await worker.evaluate((list) => Promise.all(list.map((o) => chrome.declarativeNetRequest.isRegexSupported(o).then((r) => r.isSupported))),
      rules.map((r) => ({ regex: r.condition.regexFilter, isCaseSensitive: !!r.condition.isUrlFilterCaseSensitive })));
  } finally {
    await browser.close();
    fs.rmSync(ext, { recursive: true, force: true });
  }
}

async function loadUboRules() {
  const dir = path.join(SRC, 'ubol');
  if (process.argv.includes('--download') || !UBOL_FILES.every((f) => fs.existsSync(path.join(dir, f)))) {
    fs.mkdirSync(dir, { recursive: true });
    const curl = (...args) => execFileSync('curl', ['-sSL', '--fail', ...args], { maxBuffer: 64 * 1024 * 1024 });
    const release = JSON.parse(curl('https://api.github.com/repos/uBlockOrigin/uBOL-home/releases/latest').toString());
    const asset = release.assets.find((a) => a.name.endsWith('.chromium.zip'));
    if (!asset) throw new Error('uBOL release: no chromium zip');
    const zip = path.join(dir, 'ubol.zip');
    curl('-o', zip, asset.browser_download_url);
    if (process.platform === 'win32') {
      const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
      execFileSync(tar, ['-x', '-f', zip, '-C', dir, ...UBOL_FILES]);
    } else execFileSync('unzip', ['-o', '-q', zip, ...UBOL_FILES, '-d', dir]);
    fs.rmSync(zip, { force: true });
    fs.writeFileSync(path.join(dir, 'version.txt'), release.tag_name + '\n');
  }
  const source = UBOL_FILES.flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  const withRegex = source.filter((r) => r.condition.regexFilter);
  const ok = await regexSupported(withRegex);
  const refused = new Set(withRegex.filter((_, i) => !ok[i]));
  const rules = [];
  {
    for (const r of source) {
      if (refused.has(r)) continue;
      // Redirects need uBlock's own stand-in files and header changes are not ours to make: left out.
      if (!['block', 'allow', 'allowAllRequests'].includes(r.action.type)) continue;
      if (!prepareUboRule(r)) continue;
      rules.push({ id: rules.length + 1, priority: r.priority || 1, action: { type: r.action.type }, condition: r.condition });
    }
  }
  return { rules, refused: refused.size, version: fs.readFileSync(path.join(dir, 'version.txt'), 'utf8').trim() };
}

// ---------- network filters ----------
const TYPE_MAP = {
  script: 'script', image: 'image', stylesheet: 'stylesheet', css: 'stylesheet', object: 'object',
  xmlhttprequest: 'xmlhttprequest', xhr: 'xmlhttprequest', subdocument: 'sub_frame', frame: 'sub_frame',
  ping: 'ping', beacon: 'ping', media: 'media', font: 'font', websocket: 'websocket', other: 'other',
};
const ALL_TYPES = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'media', 'websocket', 'other'];
const OPTIONS_RE = /^~?[a-z0-9-]+(=[^,]*)?(,~?[a-z0-9-]+(=[^,]*)?)*$/i;
const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const stats = { network: 0, popup: 0, skipped: 0, cosmetic: 0, cosmeticSkipped: 0 };

function parseNetwork(line, sink) {
  let exception = false;
  let body = line;
  if (body.startsWith('@@')) { exception = true; body = body.slice(2); }
  if (body.startsWith('/') && body.lastIndexOf('/') > 0 && /\/(\$|$)/.test(body.slice(body.lastIndexOf('/')))) {
    stats.skipped++; return; // regex filters: not supported in v1
  }
  let pattern = body;
  let opts = [];
  const dollar = body.lastIndexOf('$');
  if (dollar !== -1 && OPTIONS_RE.test(body.slice(dollar + 1))) {
    pattern = body.slice(0, dollar);
    opts = body.slice(dollar + 1).split(',');
  }
  if (opts.some((o) => o.toLowerCase() === 'popup')) { parsePopup(pattern, opts, exception, sink.popups); return; }
  const cond = {};
  const types = new Set();
  const notTypes = new Set();
  let important = false;
  let cosmeticOnly = null; // 'elemhide' | 'generichide' for exception rules
  let documentAllow = false;
  for (const raw of opts) {
    const neg = raw.startsWith('~');
    const [name0, value] = (neg ? raw.slice(1) : raw).split('=');
    const name = name0.toLowerCase();
    if (TYPE_MAP[name]) { (neg ? notTypes : types).add(TYPE_MAP[name]); continue; }
    switch (name) {
      case 'third-party': case '3p': cond.domainType = neg ? 'firstParty' : 'thirdParty'; break;
      case 'first-party': case '1p': cond.domainType = neg ? 'thirdParty' : 'firstParty'; break;
      case 'match-case': cond.isUrlFilterCaseSensitive = true; break;
      case 'important': important = true; break;
      case 'all': ALL_TYPES.forEach((t) => types.add(t)); break;
      case 'document': case 'doc':
        if (neg) notTypes.add('main_frame');
        else if (exception) documentAllow = true;
        else types.add('main_frame');
        break;
      case 'elemhide': case 'ehide': if (!exception) { stats.skipped++; return; } cosmeticOnly = 'elemhide'; break;
      case 'generichide': case 'ghide': if (!exception) { stats.skipped++; return; } cosmeticOnly = 'generichide'; break;
      case 'domain': case 'from': {
        const inc = []; const exc = [];
        for (const d of (value || '').split('|')) {
          const dn = d.replace(/^~/, '').toLowerCase();
          if (!DOMAIN_RE.test(dn)) { stats.skipped++; return; }
          (d.startsWith('~') ? exc : inc).push(dn);
        }
        if (inc.length) cond.initiatorDomains = inc;
        if (exc.length) cond.excludedInitiatorDomains = exc;
        break;
      }
      default: stats.skipped++; return; // csp, redirect, removeparam, popup, badfilter, ...
    }
  }

  // Exceptions that only turn off cosmetic filtering on a site.
  if (cosmeticOnly) {
    const m = pattern.match(/^\|\|([a-z0-9.-]+)\^?$/i);
    if (m && DOMAIN_RE.test(m[1].toLowerCase())) sink.cosmeticOff[cosmeticOnly].add(m[1].toLowerCase());
    else stats.skipped++;
    return;
  }

  if (pattern === '*' ) pattern = '';
  if (/[^\x20-\x7e]/.test(pattern) || pattern.includes(' ')) { stats.skipped++; return; }
  if (pattern.startsWith('||*')) pattern = pattern.slice(2);
  if (!pattern && !cond.initiatorDomains) { stats.skipped++; return; }
  if (pattern && pattern.replace(/[|*^]/g, '').length < 3 && !cond.initiatorDomains) { stats.skipped++; return; }

  if (types.size) {
    cond.resourceTypes = [...types].filter((type) => !notTypes.has(type));
    if (!cond.resourceTypes.length) { stats.skipped++; return; }
  } else if (notTypes.size) cond.excludedResourceTypes = [...new Set([...notTypes, 'main_frame'])];

  let action;
  let priority;
  if (documentAllow) {
    action = { type: 'allowAllRequests' };
    cond.resourceTypes = ['main_frame', 'sub_frame'];
    delete cond.excludedResourceTypes;
    priority = 20;
  } else if (exception) {
    action = { type: 'allow' }; priority = important ? 40 : 20;
  } else {
    if (types.has('main_frame') && types.size === 1 && !pattern.startsWith('||')) { stats.skipped++; return; }
    action = { type: 'block' }; priority = important ? 30 : 10;
    // Never interfere with YouTube's own requests: the YouTube module avoids ads in its own way,
    // and network blocking there triggers anti-adblock warnings.
    cond.excludedInitiatorDomains = [...new Set([...(cond.excludedInitiatorDomains || []), ...YT_EXCLUDED_DOMAINS])];
  }
  if (pattern) cond.urlFilter = cond.isUrlFilterCaseSensitive ? pattern : pattern.toLowerCase();
  if (!cond.isUrlFilterCaseSensitive) delete cond.isUrlFilterCaseSensitive;
  sink.rules.push({ priority, action, condition: cond });
  stats.network++;
}

// ---------- pop-up filters ----------
// $popup filters are about tabs and windows a page opens by itself (pop-ups, pop-unders).
// declarativeNetRequest cannot stop a new window, so they go to extension/popunders.json and
// background.js closes the new tab when its address matches:
//   d: hosts (a popup to the host or a subdomain is closed), p: patterns, e: exceptions.
// A pattern is { r: regex source, c: 1 if case-sensitive, t: 1 third-party / 0 first-party,
// i: opener domains it applies to, x: opener domains it does not apply to }.
function parsePopup(pattern, opts, exception, popups) {
  const f = {};
  for (const raw of opts) {
    const neg = raw.startsWith('~');
    const [name0, value] = (neg ? raw.slice(1) : raw).split('=');
    const name = name0.toLowerCase();
    if (name === 'popup' || name === 'document' || name === 'doc' || name === 'important') continue;
    if (name === 'third-party' || name === '3p') { f.t = neg ? 0 : 1; continue; }
    if (name === 'first-party' || name === '1p') { f.t = neg ? 1 : 0; continue; }
    if (name === 'match-case') { f.c = 1; continue; }
    if (name === 'domain' || name === 'from') {
      for (const d of (value || '').split('|')) {
        const dn = d.replace(/^~/, '').toLowerCase();
        if (!DOMAIN_RE.test(dn)) { stats.skipped++; return; }
        (f[d.startsWith('~') ? 'x' : 'i'] ||= []).push(dn);
      }
      continue;
    }
    stats.skipped++; return;
  }
  if (/[^\x20-\x7e]/.test(pattern) || pattern.includes(' ') || pattern.replace(/[|*^]/g, '').length < 3) { stats.skipped++; return; }
  const host = pattern.match(/^\|\|([a-z0-9.-]+)\^?$/i);
  if (!exception && host && DOMAIN_RE.test(host[1].toLowerCase()) && f.t === undefined && !f.i && !f.x) {
    popups.domains.add(host[1].toLowerCase());
  } else {
    f.r = abpToRegex(f.c ? pattern : pattern.toLowerCase());
    (exception ? popups.allow : popups.block).push(f);
  }
  stats.popup++;
}

// Adblock Plus pattern -> regular expression source.
function abpToRegex(p) {
  let start = '';
  let end = '';
  if (p.startsWith('||')) { start = '^[a-z][a-z0-9+.-]*:\\/\\/(?:[^\\/?#]*\\.)?'; p = p.slice(2); }
  else if (p.startsWith('|')) { start = '^'; p = p.slice(1); }
  if (p.endsWith('|')) { end = '$'; p = p.slice(0, -1); }
  let re = '';
  for (const ch of p) {
    if (ch === '*') re += '.*';
    else if (ch === '^') re += '(?:[^\\w.%-]|$)';
    else re += ch.replace(/[.+?${}()|[\]\\/]/g, '\\$&');
  }
  return start + re + end;
}

// Group `||host^` rules that share everything but the host into one rule with requestDomains.
function mergeRules(rules) {
  const groups = new Map();
  const out = [];
  for (const r of rules) {
    const m = r.condition.urlFilter && r.condition.urlFilter.match(/^\|\|([a-z0-9.-]+)\^$/);
    if (m && DOMAIN_RE.test(m[1])) {
      const { urlFilter, ...rest } = r.condition;
      const key = JSON.stringify([r.priority, r.action, rest]);
      if (!groups.has(key)) groups.set(key, { r, rest, domains: new Set() });
      groups.get(key).domains.add(m[1]);
    } else out.push(r);
  }
  for (const { r, rest, domains } of groups.values()) {
    const list = [...domains].sort();
    for (let i = 0; i < list.length; i += 5000) {
      out.push({ priority: r.priority, action: r.action, condition: { ...rest, requestDomains: list.slice(i, i + 5000) } });
    }
  }
  // de-duplicate identical rules
  const seen = new Set();
  return out.filter((r) => { const k = JSON.stringify(r); if (seen.has(k)) return false; seen.add(k); return true; })
    .map((r, i) => ({ id: i + 1, ...r }));
}

// ---------- cosmetic filters ----------
const PROCEDURAL_RE = /:-abp-|:has-text|:contains\(|:xpath|:upward|:remove|:style\(|:matches-|:min-text|:watch-attr|:-ext-|:nth-ancestor|:others|:if\(|:if-not|:matches-path|:remove-attr|:remove-class/;

function parseCosmetic(line, sep, cos) {
  const idx = line.indexOf(sep);
  const domainsPart = line.slice(0, idx);
  const sel = line.slice(idx + sep.length).trim();
  if (!sel || /[{}]/.test(sel) || PROCEDURAL_RE.test(sel) || sel.startsWith('^') || sel.startsWith('+js')) {
    stats.cosmeticSkipped++; return;
  }
  const inc = []; const exc = [];
  for (const d of domainsPart ? domainsPart.split(',') : []) {
    const dn = d.trim().replace(/^~/, '').toLowerCase();
    if (!DOMAIN_RE.test(dn)) continue; // skips entity filters like google.*
    (d.trim().startsWith('~') ? exc : inc).push(dn);
  }
  if (domainsPart && !inc.length && !exc.length) { stats.cosmeticSkipped++; return; }
  stats.cosmetic++;
  if (sep === '#@#') {
    if (!inc.length) cos.globalExceptions.add(sel);
    else for (const d of inc) addTo(cos.domainExceptions, d, sel);
    return;
  }
  if (!inc.length) {
    cos.generic.add(sel);
    for (const d of exc) addTo(cos.domainExceptions, d, sel);
  } else {
    for (const d of inc) addTo(cos.specific, d, sel);
    for (const d of exc) addTo(cos.domainExceptions, d, sel);
  }
}
function addTo(map, k, v) { if (!map.has(k)) map.set(k, new Set()); map.get(k).add(v); }

// ---------- main ----------
const rulesets = {};
const cos = { generic: new Set(), globalExceptions: new Set(), specific: new Map(), domainExceptions: new Map() };
const cosmeticOff = { elemhide: new Set(), generichide: new Set() };
const popups = { domains: new Set(), block: [], allow: [] };

for (const list of LISTS) {
  const lines = await loadList(list);
  const sink = (rulesets[list.ruleset] ||= { rules: [], cosmeticOff, popups });
  for (let line of lines) {
    line = line.trim();
    if (!line || line.startsWith('!') || line.startsWith('[')) continue;
    if (/#[?$%]#|#@[?$%]#|##\+js|#@#\+js/.test(line)) { stats.cosmeticSkipped++; continue; }
    if (line.includes('#@#')) { parseCosmetic(line, '#@#', cos); continue; }
    if (line.includes('##')) { parseCosmetic(line, '##', cos); continue; }
    parseNetwork(line, sink);
  }
}

// Finish downloading and checking all inputs before replacing any bundled ruleset.
const ubo = await loadUboRules();
fs.mkdirSync(path.join(OUT, 'rules'), { recursive: true });
const ruleCounts = {};
for (const [name, { rules }] of Object.entries(rulesets)) {
  const merged = mergeRules(rules);
  ruleCounts[name] = merged.length;
  fs.writeFileSync(path.join(OUT, 'rules', `${name}.json`), JSON.stringify(merged));
  // Ad servers (EasyList's `||host^` and `||host^$third-party` rules, for any kind of request):
  // a popup that lands on one is an ad as well, as uBlock Origin treats it.
  if (name === 'ads') {
    for (const r of merged) {
      const c = r.condition;
      if (r.action.type !== 'block' || !c.requestDomains || c.urlFilter || c.resourceTypes || c.excludedResourceTypes
        || c.initiatorDomains || c.domainType === 'firstParty') continue;
      c.requestDomains.forEach((d) => popups.domains.add(d));
    }
  }
}
// Hosts an exception lets through (`@@||host^`) never close a popup.
for (const { rules } of Object.values(rulesets)) {
  for (const r of rules) if (r.action.type !== 'block' && r.condition.urlFilter) {
    const m = r.condition.urlFilter.match(/^\|\|([a-z0-9.-]+)\^?$/);
    if (m) popups.domains.delete(m[1]);
  }
}
ruleCounts.ubo = ubo.rules.length;
fs.writeFileSync(path.join(OUT, 'rules', 'ubo.json'), JSON.stringify(ubo.rules));
fs.writeFileSync(path.join(OUT, 'popunders.json'), JSON.stringify({ d: [...popups.domains].sort(), p: popups.block, e: popups.allow }));

// Generic CSS: every selector in its own rule, so one invalid selector cannot disable others.
// `html:not([data-an-off])` lets the content script switch everything off on allow-listed sites;
// selectors with per-domain exceptions get an index the content script can disable.
const generic = [...cos.generic].filter((s) => !cos.globalExceptions.has(s));
const exceptedIndex = new Map();
for (const sels of cos.domainExceptions.values()) for (const s of sels) {
  if (cos.generic.has(s) && !exceptedIndex.has(s)) exceptedIndex.set(s, exceptedIndex.size);
}
// Split a selector list on top-level commas (not inside (), [] or quotes).
function splitSelectorList(sel) {
  const parts = []; let depth = 0; let quote = null; let cur = '';
  for (const ch of sel) {
    if (quote) { if (ch === quote) quote = null; cur += ch; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}
// Prefix with the guard without wrapping in :is(), so browsers can still index each rule by its
// rightmost id/class (an :is() wrapper would force a check of every rule on every element).
function guarded(guard, sel) {
  const m = sel.match(/^(html|:root)(?![\w-])/i);
  if (m) return `html${guard}${sel.slice(m[0].length)}`;
  return `html${guard} ${sel}`;
}
const css = generic.flatMap((s) => {
  const k = exceptedIndex.get(s);
  const guard = ':not([data-an-off]):not([data-an-gh])' + (k === undefined ? '' : `:not([data-an-x~="${k}"])`);
  return splitSelectorList(s).map((part) => `${guarded(guard, part)}{display:none!important}`);
}).join('\n');
fs.mkdirSync(path.join(OUT, 'cosmetic', 'shards'), { recursive: true });
fs.writeFileSync(path.join(OUT, 'cosmetic', 'generic.css'), css + '\n');

// Per-domain shards: { domain: { s: [selectors], x: [generic exception indexes], off: 1|0, gh: 1|0 } }
const shards = Array.from({ length: SHARD_COUNT }, () => ({}));
const domains = new Set([...cos.specific.keys(), ...cos.domainExceptions.keys(), ...cosmeticOff.elemhide, ...cosmeticOff.generichide]);
for (const d of domains) {
  const entry = {};
  const exc = cos.domainExceptions.get(d) || new Set();
  const s = [...(cos.specific.get(d) || [])].filter((x) => !exc.has(x) && !cos.globalExceptions.has(x));
  if (s.length) entry.s = s;
  const x = [...exc].map((e) => exceptedIndex.get(e)).filter((v) => v !== undefined);
  if (x.length) entry.x = x;
  if (cosmeticOff.elemhide.has(d)) entry.off = 1;
  if (cosmeticOff.generichide.has(d)) entry.gh = 1;
  if (Object.keys(entry).length) shards[shardOf(d)][d] = entry;
}
shards.forEach((s, i) => fs.writeFileSync(path.join(OUT, 'cosmetic', 'shards', `${i}.json`), JSON.stringify(s)));

const popupCounts = { hosts: popups.domains.size, patterns: popups.block.length, exceptions: popups.allow.length };
const meta = { builtAt: new Date().toISOString(), ubolVersion: ubo.version, ubolRegexRefused: ubo.refused, ruleCounts, popupCounts, genericSelectors: generic.length, domains: domains.size, stats };
fs.writeFileSync(path.join(OUT, 'rules', 'meta.json'), JSON.stringify(meta, null, 2));
console.log(JSON.stringify(meta, null, 2));
