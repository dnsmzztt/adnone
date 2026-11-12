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

  // Toolbar icon colour. Chrome does not tell extensions the colour of its toolbar, so "Automatica"
  // goes by the theme web pages are given, which can differ from the toolbar's (for example a light
  // Chrome theme on a dark system): the viewer can then pick the colour themselves.
  const ICON_COLORS = [
    { id: 'auto', label: 'Automatica', sub: 'segue il tema', hint: 'Segue il tema' },
    { id: 'dark', label: 'Scura', sub: 'per barre chiare', hint: 'Per barre chiare' },
    { id: 'light', label: 'Chiara', sub: 'per barre scure', hint: 'Per barre scure' },
  ];

  // A row that opens a list of choices (one of them selected) below it.
  function picker(btn, list, choices, onChoose) {
    const open = (show) => {
      list.hidden = !show;
      btn.setAttribute('aria-expanded', String(show));
    };
    for (const c of choices) {
      const opt = document.createElement('div');
      opt.className = 'opt';
      opt.role = 'option';
      opt.tabIndex = 0;
      opt.dataset.id = c.id;
      const check = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', '#i-check');
      check.appendChild(use);
      opt.append(check, c.label);
      if (c.sub) {
        const sub = document.createElement('span');
        sub.className = 'sub';
        sub.textContent = c.sub;
        opt.appendChild(sub);
      }
      const choose = () => {
        onChoose(c.id);
        open(false);
        btn.focus();
      };
      opt.addEventListener('click', choose);
      opt.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } });
      list.appendChild(opt);
    }
    btn.addEventListener('click', () => open(list.hidden));
    return {
      open,
      select(id) { for (const opt of list.children) opt.setAttribute('aria-selected', String(opt.dataset.id === id)); },
    };
  }

  const quality = picker($('qualityBtn'), $('qualityList'), QUALITIES,
    (id) => save(id === 'auto' ? { ytForceQuality: false } : { ytForceQuality: true, ytQuality: id }));
  const iconColor = picker($('iconBtn'), $('iconList'), ICON_COLORS, (id) => save({ iconColor: id }));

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
    quality.select(q.id);
    $('qualityBtn').disabled = !settings.ytPlayer;
    if (!settings.ytPlayer) quality.open(false);
    const c = ICON_COLORS.find((x) => x.id === settings.iconColor) || ICON_COLORS[0];
    $('iconValue').textContent = c.label;
    $('iconHint').textContent = c.hint;
    iconColor.select(c.id);
    if (host) $('siteOn').checked = !settings.allowlist.includes(host);
  }
  render();
})();
