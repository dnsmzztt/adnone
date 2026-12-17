// Reports changes to the toolbar icon and stops watching pop-ups after a user interaction.
// - whether AdNone is off on this site (the Ø then loses its bar on this tab);
// - whether the browser uses a dark theme, so the icon is drawn light instead of dark. Chrome's
//   background (a service worker) cannot ask this itself. Sent only when it changes.
(() => {
  if (window.top !== window || !globalThis.AdNone) return;
  const { api, getSettings, hostMatches } = globalThis.AdNone;
  const send = (msg) => Promise.resolve(api.runtime.sendMessage({ an: 'state', ...msg })).catch(() => {});

  const host = location.hostname;
  let version = 0;
  function reportSite(force = false) {
    const request = ++version;
    getSettings().then((s) => {
      if (request !== version) return;
      const siteOff = !!host && hostMatches(host, s.allowlist);
      if (siteOff || force) send({ siteOff });
    }).catch(() => {});
  }
  reportSite();
  api.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && 'allowlist' in changes) reportSite(true);
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted) reportSite(true); });

  // An empty window redirected by its opener may be a real page. Once the viewer
  // interacts with it, following a link there is no longer an automatic redirect.
  if (window.opener) {
    const stop = () => {
      window.removeEventListener('pointerdown', interact, true);
      window.removeEventListener('keydown', interact, true);
    };
    const interact = (e) => {
      if (!e.isTrusted) return;
      stop();
      send({ interacted: true });
    };
    window.addEventListener('pointerdown', interact, true);
    window.addEventListener('keydown', interact, true);
    setTimeout(stop, 15000);
  }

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
