(async () => {
  const { api, getSettings } = globalThis.AdNone;
  const $ = (id) => document.getElementById(id);
  let settings = await getSettings();
  // The popup knows the browser's theme too: keep the toolbar icon in step (see background.js).
  api.runtime.sendMessage({ an: 'theme', dark: matchMedia('(prefers-color-scheme: dark)').matches }).catch(() => {});

  for (const key of ['enabled', 'ytPlayer', 'ytForceQuality', 'hideShorts', 'privacy']) {
    $(key).checked = settings[key];
    $(key).addEventListener('change', async () => {
      settings[key] = $(key).checked;
      await api.storage.local.set({ [key]: settings[key] });
      render();
    });
  }

  $('ytQuality').value = settings.ytQuality;
  $('ytQuality').addEventListener('change', async () => {
    settings.ytQuality = $('ytQuality').value;
    await api.storage.local.set({ ytQuality: settings.ytQuality });
  });

  let tab = null;
  let host = null;
  try {
    [tab] = await api.tabs.query({ active: true, currentWindow: true });
    const url = new URL(tab.url);
    if (url.protocol === 'http:' || url.protocol === 'https:') host = url.hostname.replace(/^www\./, '');
  } catch { /* no access to the tab URL */ }

  if (host) {
    $('site').hidden = false;
    $('host').textContent = host;
    $('siteOn').addEventListener('change', async () => {
      const list = new Set(settings.allowlist);
      if ($('siteOn').checked) list.delete(host); else list.add(host);
      settings.allowlist = [...list];
      await api.storage.local.set({ allowlist: settings.allowlist });
      $('reloadHint').hidden = false;
      if (tab && tab.id !== undefined) api.tabs.reload(tab.id);
    });
  }

  function render() {
    document.body.classList.toggle('off', !settings.enabled);
    $('status').textContent = settings.enabled ? 'Protezione attiva' : 'In pausa';
    $('qualityRow').hidden = !(settings.ytPlayer && settings.ytForceQuality);
    $('ytForceQuality').disabled = !settings.ytPlayer;
    if (host) $('siteOn').checked = !settings.allowlist.includes(host);
  }
  render();
})();
