// Tells the extension what the toolbar icon needs to know about this tab, and nothing else:
// - whether AdNone is off on this site (the icon then loses its arrow on this tab);
// - whether the browser uses a dark theme, so the icon is drawn light instead of dark. Chrome's
//   background (a service worker) cannot ask this itself. Sent only when it changes.
(() => {
  if (window.top !== window || !globalThis.AdNone) return;
  const { api, getSettings, hostMatches } = globalThis.AdNone;
  const send = (msg) => Promise.resolve(api.runtime.sendMessage({ an: 'state', ...msg })).catch(() => {});

  getSettings().then((s) => {
    const host = location.hostname.toLowerCase().replace(/^www\./, '');
    if (host && s.allowlist.length && hostMatches(host, s.allowlist)) send({ siteOff: true });
  }).catch(() => {});

  if (!window.matchMedia) return;
  const mq = matchMedia('(prefers-color-scheme: dark)');
  async function tellTheme() {
    try {
      const { toolbarDark } = await api.storage.local.get('toolbarDark');
      if (toolbarDark !== mq.matches) send({ dark: mq.matches });
    } catch { /* extension reloaded: the next page will tell */ }
  }
  tellTheme();
  mq.addEventListener('change', tellTheme);
})();
