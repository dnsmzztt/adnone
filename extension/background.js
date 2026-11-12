// Chrome loads this as a service worker; Safari and Firefox load common.js first via manifest.
if (typeof importScripts === 'function' && !globalThis.AdNone) importScripts('common.js');

const { api, getSettings, EMBED_REFERRER, EMBED_MARK } = globalThis.AdNone;
const DNR = api.declarativeNetRequest;
const ALLOWLIST_BASE_ID = 1000;

async function applySettings() {
  const s = await getSettings();
  const enable = [];
  const disable = [];
  if (s.enabled) {
    enable.push('ads');
    (s.privacy ? enable : disable).push('privacy');
  } else {
    disable.push('ads', 'privacy');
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
