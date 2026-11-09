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
  if (area === 'local' && Object.keys(changes).some((k) => k !== 'toolbarDark')) applySettings();
});
applySettings();

// Toolbar icon: black tile on light browser themes, white tile on dark ones (where a black tile
// disappears). content/theme.js and the popup report the theme. Firefox does this by itself with
// action.theme_icons in the manifest.
const TOOLBAR_ICONS = {
  light: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png' },
  dark: { 16: 'icons/toolbar-white-16.png', 32: 'icons/toolbar-white-32.png' },
};
function setToolbarIcon(dark) {
  Promise.resolve(api.action.setIcon({ path: dark ? TOOLBAR_ICONS.dark : TOOLBAR_ICONS.light })).catch(() => {});
}
if (!(api.runtime.getManifest().action || {}).theme_icons) {
  api.runtime.onMessage.addListener((msg, sender) => {
    if (sender.id !== api.runtime.id || !msg || msg.an !== 'theme' || typeof msg.dark !== 'boolean') return;
    api.storage.local.set({ toolbarDark: msg.dark });
    setToolbarIcon(msg.dark);
  });
  api.storage.local.get('toolbarDark').then(({ toolbarDark }) => { if (toolbarDark) setToolbarIcon(true); });
}
