// Chrome only (Firefox uses theme_icons in the manifest). Tells the extension whether the browser
// uses a dark theme, so the toolbar icon can switch to its white tile: the black one would disappear
// on a dark toolbar. Only a yes/no leaves the page, and only when it changes.
(() => {
  if (window.top !== window || !window.matchMedia) return;
  const api = globalThis.browser || globalThis.chrome;
  const mq = matchMedia('(prefers-color-scheme: dark)');

  async function tell() {
    try {
      const { toolbarDark } = await api.storage.local.get('toolbarDark');
      if (toolbarDark === mq.matches) return;
      await api.runtime.sendMessage({ an: 'theme', dark: mq.matches });
    } catch { /* extension reloaded or not reachable: next page will retry */ }
  }

  tell();
  mq.addEventListener('change', tell);
})();
