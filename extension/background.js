// Chrome loads this as a service worker; Safari and Firefox load common.js first via manifest.
if (typeof importScripts === 'function' && !globalThis.AdNone) importScripts('common.js');

const { api, getSettings, hostMatches, EMBED_REFERRER, EMBED_MARK } = globalThis.AdNone;
const DNR = api.declarativeNetRequest;
const ALLOWLIST_BASE_ID = 1000;
const RULESETS = ((api.runtime.getManifest().declarative_net_request || {}).rule_resources || []).map((r) => r.id);

async function applySettings() {
  const s = await getSettings();
  const enable = [];
  const disable = [];
  // 'ubo' (uBlock Origin's filters) goes with 'ads'; the Safari build has no such ruleset.
  const ads = RULESETS.filter((id) => id === 'ads' || id === 'ubo');
  if (s.enabled) {
    enable.push(...ads);
    (s.privacy ? enable : disable).push('privacy');
  } else {
    disable.push(...ads, 'privacy');
  }
  await DNR.updateEnabledRulesets({ enableRulesetIds: enable, disableRulesetIds: disable });

  const rules = [{
    id: 1,
    priority: 100,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [{ header: 'referer', operation: 'set', value: EMBED_REFERRER }],
    },
    condition: { urlFilter: `||youtube.com/embed/*${EMBED_MARK}=1`, resourceTypes: ['sub_frame'] },
  }];
  s.allowlist.forEach((domain, i) => rules.push({
    id: ALLOWLIST_BASE_ID + i,
    priority: 1000,
    action: { type: 'allowAllRequests' },
    condition: { requestDomains: [domain], resourceTypes: ['main_frame', 'sub_frame'] },
  }));
  const existing = await DNR.getDynamicRules();
  await DNR.updateDynamicRules({ removeRuleIds: existing.map((r) => r.id), addRules: rules });
}

// One update at a time: two overlapping runs would both read the old dynamic rules and collide.
let applying = Promise.resolve();
function applySettingsQueued() {
  applying = applying.then(applySettings).catch(() => {});
  return applying;
}

api.runtime.onInstalled.addListener(applySettingsQueued);
if (api.runtime.onStartup) api.runtime.onStartup.addListener(applySettingsQueued);
api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if ('enabled' in changes || 'privacy' in changes || 'allowlist' in changes) applySettingsQueued();
  if ('iconColor' in changes) iconColor = changes.iconColor.newValue || 'auto';
  if ('enabled' in changes || 'toolbarDark' in changes || 'iconColor' in changes) updateIcons();
});
applySettingsQueued();

// ---- Toolbar icon ----
// The Ø has its bar while AdNone is on; the bar is gone (a plain O) when AdNone is off, everywhere or
// on the site in that tab. Dark on light toolbars, light on dark ones. Firefox's and Safari's
// background pages can ask the theme themselves; Chrome's service worker hears it from
// content/state.js and the popup. The tabs on a site where AdNone is off are reported by
// content/state.js too.
// That theme is the one web pages get, which is not always the toolbar's (a light Chrome theme on a
// dark system): the popup lets the viewer pick the icon colour instead ("iconColor" setting).
const pageTheme = globalThis.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
let toolbarDark = pageTheme ? pageTheme.matches : false;
let iconColor = 'auto';
// Chrome: the theme last heard of is in storage; icons wait for it, so none is drawn in the wrong colour.
const themeReady = Promise.all([
  pageTheme ? null : api.storage.local.get('toolbarDark').then(({ toolbarDark: dark }) => { toolbarDark = !!dark; }),
  getSettings().then((s) => { iconColor = s.iconColor; }),
]).catch(() => {});

function mark(off) {
  const light = iconColor === 'auto' ? toolbarDark : iconColor === 'light';
  const name = `icons/toolbar-${off ? 'off' : 'on'}-${light ? 'white' : 'black'}`;
  return { 16: `${name}-16.png`, 32: `${name}-32.png` };
}
const setIcon = (details) => Promise.resolve(api.action.setIcon(details)).catch(() => {});

// Tabs that were given their own icon: tabId -> true while the site in it is off, false once it
// moved on (a tab's own icon cannot be taken back, so it has to be kept in step with the global one).
// Kept in session storage: the background is put to sleep between events and would forget them.
const session = api.storage.session;
let iconTabs = null;
async function tabsWithIcon() {
  if (iconTabs) return iconTabs;
  let saved = {};
  try { if (session) saved = (await session.get('iconTabs')).iconTabs || {}; } catch { /* no session storage */ }
  iconTabs = iconTabs || new Map(Object.entries(saved).map(([id, off]) => [Number(id), !!off]));
  return iconTabs;
}
function saveTabs() {
  if (session && iconTabs) Promise.resolve(session.set({ iconTabs: Object.fromEntries(iconTabs) })).catch(() => {});
}

async function updateIcons() {
  const [s, tabs] = await Promise.all([getSettings(), tabsWithIcon(), themeReady]);
  await setIcon({ path: mark(!s.enabled) });
  for (const [tabId, off] of tabs) setIcon({ tabId, path: mark(off || !s.enabled) });
}

api.runtime.onMessage.addListener((msg, sender) => {
  if (sender.id !== api.runtime.id || !msg || msg.an !== 'state') return;
  if (typeof msg.dark === 'boolean' && !pageTheme) {
    toolbarDark = msg.dark;
    api.storage.local.set({ toolbarDark: msg.dark }); // updateIcons() runs from storage.onChanged
  }
  if (msg.siteOff === true && sender.tab && sender.tab.id !== undefined) {
    const tabId = sender.tab.id;
    Promise.all([tabsWithIcon(), themeReady]).then(([tabs]) => {
      tabs.set(tabId, true);
      saveTabs();
      setIcon({ tabId, path: mark(true) });
    });
  }
});

// A tab that navigates goes back to the global icon until its new page says otherwise.
api.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== 'loading') return;
  const tabs = await tabsWithIcon();
  if (tabs.get(tabId) !== true) return;
  tabs.set(tabId, false);
  saveTabs();
  const [s] = await Promise.all([getSettings(), themeReady]);
  setIcon({ tabId, path: mark(!s.enabled) });
});
api.tabs.onRemoved.addListener(async (tabId) => {
  const tabs = await tabsWithIcon();
  if (tabs.delete(tabId)) saveTabs();
});

if (pageTheme) pageTheme.addEventListener('change', () => { toolbarDark = pageTheme.matches; updateIcons(); });
updateIcons();

// ---- Pop-ups and pop-unders ----
// Sites open ad tabs and windows by themselves, often behind the one in use (pop-unders).
// declarativeNetRequest cannot stop a new window, so a tab a page opened is watched for a few
// seconds and closed as soon as its address (also after redirects) matches popunders.json:
// EasyList's $popup filters and its ad servers (scripts/build-filters.mjs).
const POPUP_WATCH_MS = 15000;
let popupFilters = null;
function loadPopupFilters() {
  const compile = (f) => ({ re: new RegExp(f.r, f.c ? '' : 'i'), t: f.t, i: f.i, x: f.x });
  popupFilters ||= fetch(api.runtime.getURL('popunders.json')).then((r) => r.json())
    .then((j) => ({ hosts: new Set(j.d), block: j.p.map(compile), allow: j.e.map(compile) }))
    .catch(() => ({ hosts: new Set(), block: [], allow: [] }));
  return popupFilters;
}
const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };
// The host and each parent domain: a.b.example.com, b.example.com, example.com.
function domainsOf(host) {
  const out = [];
  for (let h = host; h.includes('.'); h = h.slice(h.indexOf('.') + 1)) out.push(h);
  return out;
}
// The site a host belongs to (example.com for a.example.com, example.co.uk for a.example.co.uk).
function siteOf(host) {
  const p = host.split('.');
  const n = p.length > 2 && p[p.length - 1].length === 2 && /^(co|com|net|org|gov|edu|ac|or|ne|go)$/.test(p[p.length - 2]) ? 3 : 2;
  return p.slice(-n).join('.');
}
function filterMatches(f, url, host, opener) {
  if (f.t !== undefined && (siteOf(host) !== siteOf(opener)) !== (f.t === 1)) return false;
  if (f.i && !domainsOf(opener).some((d) => f.i.includes(d))) return false;
  if (f.x && domainsOf(opener).some((d) => f.x.includes(d))) return false;
  return f.re.test(url);
}
async function isAdPopup(url, opener) {
  if (!/^https?:/i.test(url)) return false;
  const host = hostOf(url);
  if (!host || (opener && siteOf(host) === siteOf(opener))) return false; // the site's own pages
  const F = await loadPopupFilters();
  if (F.allow.some((f) => filterMatches(f, url, host, opener))) return false;
  return domainsOf(host).some((d) => F.hosts.has(d)) || F.block.some((f) => filterMatches(f, url, host, opener));
}

// Sign-in and payment windows open blank and hop between sites too: a tab that touches one of these
// sites is never closed by the redirect rule below (the filters still apply).
const TRUSTED_POPUP_SITES = new Set(['google.com', 'googleusercontent.com', 'youtube.com', 'microsoft.com', 'live.com',
  'microsoftonline.com', 'office.com', 'apple.com', 'icloud.com', 'facebook.com', 'instagram.com', 'github.com',
  'gitlab.com', 'x.com', 'twitter.com', 'linkedin.com', 'amazon.com', 'amazon.it', 'auth0.com', 'okta.com',
  'paypal.com', 'stripe.com', 'klarna.com', 'adyen.com', 'satispay.com', 'nexi.it', 'spid.gov.it', 'dropbox.com',
  'discord.com', 'twitch.tv', 'steampowered.com', 'steamcommunity.com', 'epicgames.com', 'spotify.com']);

// New tabs being watched: tabId -> { until, ready: Promise<opener host, or null when not to close>,
// blank: the page opened it empty and sent it somewhere afterwards, sites: the sites it went through }.
const popupTabs = new Map();
function watchPopup(tabId, sourceTabId) {
  if (popupTabs.has(tabId)) return;
  // Registered at once: the new tab's first navigation can be reported before the checks below end.
  const ready = (async () => {
    const s = await getSettings();
    if (!s.enabled) return null;
    let openerUrl = '';
    try { openerUrl = ((await api.webNavigation.getFrame({ tabId: sourceTabId, frameId: 0 })) || {}).url || ''; } catch { /* opener gone */ }
    if (openerUrl && !/^https?:/i.test(openerUrl)) return null; // opened from a browser or extension page
    const opener = hostOf(openerUrl);
    if (opener && s.allowlist.length && hostMatches(opener.replace(/^www\./, ''), s.allowlist)) return null;
    return opener;
  })().catch(() => null);
  popupTabs.set(tabId, { until: Date.now() + POPUP_WATCH_MS, ready, blank: undefined, sites: new Set() });
}
async function checkPopup(tabId, url) {
  const p = popupTabs.get(tabId);
  if (!p) return;
  if (Date.now() > p.until) { popupTabs.delete(tabId); return; }
  const web = /^https?:/i.test(url);
  if (p.blank === undefined) p.blank = !web; // how it was opened: empty, or straight to an address
  if (web) p.sites.add(siteOf(hostOf(url)));
  const opener = await p.ready;
  if (opener === null) { popupTabs.delete(tabId); return; }
  if (popupTabs.get(tabId) !== p) return;
  // Ad networks use throwaway domains no list knows. What gives them away: the page opens an empty
  // tab, sends it to another site, and that one passes it on to a third by itself.
  const others = [...p.sites].filter((site) => site !== siteOf(opener));
  const relay = p.blank && opener && others.length >= 2 && others.length === p.sites.size
    && !others.some((site) => TRUSTED_POPUP_SITES.has(site));
  if (!relay && !(await isAdPopup(url, opener))) return;
  if (popupTabs.get(tabId) !== p) return;
  popupTabs.delete(tabId);
  Promise.resolve(api.tabs.remove(tabId)).catch(() => {});
}
if (api.webNavigation && api.webNavigation.onCreatedNavigationTarget) {
  // A tab opened empty (window.open() with no address) is only reported by tabs.onCreated.
  api.tabs.onCreated.addListener((tab) => { if (tab.openerTabId !== undefined && tab.id !== undefined) watchPopup(tab.id, tab.openerTabId); });
  api.webNavigation.onCreatedNavigationTarget.addListener((d) => {
    watchPopup(d.tabId, d.sourceTabId);
    checkPopup(d.tabId, d.url);
  });
  const onNav = (d) => { if (d.frameId === 0) checkPopup(d.tabId, d.url); };
  api.webNavigation.onBeforeNavigate.addListener(onNav);
  api.webNavigation.onCommitted.addListener(onNav);
  api.tabs.onRemoved.addListener((tabId) => popupTabs.delete(tabId));
}
