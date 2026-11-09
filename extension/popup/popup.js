(async () => {
  const { api, getSettings } = globalThis.AdNone;
  const $ = (id) => document.getElementById(id);
  let settings = await getSettings();
  // The popup knows the browser's theme too: the toolbar icon is drawn white on dark themes.
  Promise.resolve(api.runtime.sendMessage({ an: 'state', dark: matchMedia('(prefers-color-scheme: dark)').matches })).catch(() => {});

  const save = (values) => {
    Object.assign(settings, values);
    render();
    return api.storage.local.set(values);
  };

  for (const key of ['enabled', 'ytPlayer', 'hideShorts', 'privacy']) {
    $(key).checked = settings[key];
    $(key).addEventListener('change', () => save({ [key]: $(key).checked }));
  }

  // Video quality: one choice, "Automatica" (YouTube decides) or a forced quality.
  const QUALITIES = [
    { id: 'auto', label: 'Automatica', sub: 'la sceglie YouTube' },
    { id: 'max', label: 'Massima', sub: 'la più alta del video' },
    { id: 'hd2160', label: '2160p', sub: '4K' },
    { id: 'hd1440', label: '1440p' },
    { id: 'hd1080', label: '1080p' },
    { id: 'hd720', label: '720p' },
    { id: 'large', label: '480p' },
    { id: 'medium', label: '360p' },
  ];
  const currentQuality = () => (settings.ytForceQuality ? settings.ytQuality : 'auto');
  const list = $('qualityList');
  for (const q of QUALITIES) {
    const opt = document.createElement('div');
    opt.className = 'opt';
    opt.role = 'option';
    opt.tabIndex = 0;
    opt.dataset.q = q.id;
    const check = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-check');
    check.appendChild(use);
    opt.append(check, q.label);
    if (q.sub) {
      const sub = document.createElement('span');
      sub.className = 'sub';
      sub.textContent = q.sub;
      opt.appendChild(sub);
    }
    const choose = () => {
      save(q.id === 'auto' ? { ytForceQuality: false } : { ytForceQuality: true, ytQuality: q.id });
      openQuality(false);
      $('qualityBtn').focus();
    };
    opt.addEventListener('click', choose);
    opt.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } });
    list.appendChild(opt);
  }
  function openQuality(open) {
    list.hidden = !open;
    $('qualityBtn').setAttribute('aria-expanded', String(open));
  }
  $('qualityBtn').addEventListener('click', () => openQuality(list.hidden));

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
      const allow = new Set(settings.allowlist);
      if ($('siteOn').checked) allow.delete(host); else allow.add(host);
      await save({ allowlist: [...allow] });
      $('reloadHint').hidden = false;
      if (tab && tab.id !== undefined) api.tabs.reload(tab.id);
    });
  }

  function render() {
    document.body.classList.toggle('off', !settings.enabled);
    $('status').textContent = settings.enabled ? 'Protezione attiva' : 'In pausa';
    const q = QUALITIES.find((x) => x.id === currentQuality()) || QUALITIES[0];
    $('qualityValue').textContent = q.label;
    $('qualityHint').textContent = q.id === 'auto' ? 'La sceglie YouTube' : 'Forzata su tutti i video';
    for (const opt of list.children) opt.setAttribute('aria-selected', String(opt.dataset.q === q.id));
    $('qualityBtn').disabled = !settings.ytPlayer;
    if (!settings.ytPlayer) openQuality(false);
    if (host) $('siteOn').checked = !settings.allowlist.includes(host);
  }
  render();
})();
