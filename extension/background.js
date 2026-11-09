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

api.runtime.onInstalled.addListener(applySettings);
if (api.runtime.onStartup) api.runtime.onStartup.addListener(applySettings);
api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (Object.keys(changes).some((k) => k !== 'toolbarDark')) applySettings();
  updateIcons();
});
applySettings();

// ---- Toolbar icon ----
// A target with an arrow in the bullseye while AdNone is on; the arrow is gone when AdNone is off,
// everywhere or on the site in that tab. Black on light toolbars, white on dark ones. Firefox's and Safari's background pages can
// ask the theme themselves; Chrome's service worker hears it from content/state.js and the popup.
// The tabs on a site where AdNone is off are reported by content/state.js too.
const pageTheme = globalThis.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
let toolbarDark = pageTheme ? pageTheme.matches : false;
const offTabs = new Set();

function mark(off) {
  const name = `icons/toolbar-${off ? 'off' : 'on'}-${toolbarDark ? 'white' : 'black'}`;
  return { 16: `${name}-16.png`, 32: `${name}-32.png` };
}
const setIcon = (details) => Promise.resolve(api.action.setIcon(details)).catch(() => {});

async function updateIcons() {
  const s = await getSettings();
  await setIcon({ path: mark(!s.enabled) });
  for (const tabId of offTabs) setIcon({ tabId, path: mark(true) });
}

api.runtime.onMessage.addListener((msg, sender) => {
  if (sender.id !== api.runtime.id || !msg || msg.an !== 'state') return;
  if (typeof msg.dark === 'boolean' && !pageTheme) {
    toolbarDark = msg.dark;
    api.storage.local.set({ toolbarDark: msg.dark }); // updateIcons() runs from storage.onChanged
  }
  if (msg.siteOff === true && sender.tab && sender.tab.id !== undefined) {
    offTabs.add(sender.tab.id);
    setIcon({ tabId: sender.tab.id, path: mark(true) });
  }
});

// A tab that navigates goes back to the global icon until its new page says otherwise.
api.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status !== 'loading' || !offTabs.delete(tabId)) return;
  getSettings().then((s) => setIcon({ tabId, path: mark(!s.enabled) }));
});
api.tabs.onRemoved.addListener((tabId) => offTabs.delete(tabId));

if (pageTheme) {
  pageTheme.addEventListener('change', () => { toolbarDark = pageTheme.matches; updateIcons(); });
  updateIcons();
} else {
  api.storage.local.get('toolbarDark').then(({ toolbarDark: dark }) => { toolbarDark = !!dark; updateIcons(); });
}

