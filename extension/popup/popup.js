(async () => {
  const { api, getSettings, hostMatches, normalizeHost, playerSupported } = globalThis.AdNone;
  const $ = (id) => document.getElementById(id);
  let settings = await getSettings();
  // The popup knows the browser's theme too: the toolbar icon is drawn white on dark themes.
  Promise.resolve(api.runtime.sendMessage({ an: 'state', dark: matchMedia('(prefers-color-scheme: dark)').matches })).catch(() => {});

  const switches = ['enabled', 'ytPlayer', 'hideShorts', 'privacy'];
  const save = async (values) => {
    $('saveError').hidden = true;
    Object.assign(settings, values);
    render();
    try {
      await api.storage.local.set(values);
      if (['allowlist', 'enabled', 'privacy', 'ytPlayer'].some((key) => key in values)) {
        // Wait for the worker to finish before reloading a tab with the new site exception.
        if (!await api.runtime.sendMessage({ an: 'apply' })) throw new Error('Rules not applied');
      }
      return true;
    } catch {
      $('saveError').textContent = 'Could not apply this change. Please try again.';
      $('saveError').hidden = false;
      settings = await getSettings();
      render();
      return false;
    }
  };

  for (const key of switches) {
    $(key).checked = settings[key];
    $(key).addEventListener('change', () => save({ [key]: $(key).checked }));
  }

  // Video quality: one choice, "Auto" (YouTube decides) or a forced quality.
  const QUALITIES = [
    { id: 'auto', label: 'Auto', sub: 'YouTube decides' },
    { id: 'max', label: 'Highest', sub: "the video's best" },
    { id: 'hd2160', label: '2160p', sub: '4K' },
    { id: 'hd1440', label: '1440p' },
    { id: 'hd1080', label: '1080p' },
    { id: 'hd720', label: '720p' },
    { id: 'large', label: '480p' },
    { id: 'medium', label: '360p' },
  ];
  const currentQuality = () => (settings.ytForceQuality ? settings.ytQuality : 'auto');

  // Toolbar icon colour. Chrome does not tell extensions the colour of its toolbar, so "Auto"
  // goes by the theme web pages are given, which can differ from the toolbar's (for example a light
  // Chrome theme on a dark system): the viewer can then pick the colour themselves.
  const ICON_COLORS = [
    { id: 'auto', label: 'Auto', sub: 'follows the theme', hint: 'Follows the theme' },
    { id: 'dark', label: 'Dark', sub: 'for light toolbars', hint: 'For light toolbars' },
    { id: 'light', label: 'Light', sub: 'for dark toolbars', hint: 'For dark toolbars' },
  ];

  // A row that opens a list of choices (one of them selected) below it.
  function picker(btn, list, choices, onChoose) {
    btn.setAttribute('aria-haspopup', 'listbox');
    const open = (show) => {
      list.hidden = !show;
      btn.setAttribute('aria-expanded', String(show));
      if (show) {
        const selected = list.querySelector('[aria-selected="true"]') || list.firstElementChild;
        selected.focus({ preventScroll: true });
        // The toolbar window can be shorter than the contents, especially after a list opens.
        list.scrollIntoView({ block: 'nearest' });
        selected.scrollIntoView({ block: 'nearest' });
      }
    };
    for (const c of choices) {
      const opt = document.createElement('div');
      opt.className = 'opt';
      opt.role = 'option';
      opt.tabIndex = -1;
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
    btn.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      open(true);
    });
    list.addEventListener('keydown', (e) => {
      const option = e.target;
      if (e.key === 'Escape' || e.key === 'Tab') {
        if (e.key === 'Escape' || e.shiftKey) e.preventDefault();
        open(false);
        btn.focus();
        return;
      }
      if (e.key === 'ArrowDown') (option.nextElementSibling || option).focus();
      else if (e.key === 'ArrowUp') (option.previousElementSibling || option).focus();
      else if (e.key === 'Home') list.firstElementChild.focus();
      else if (e.key === 'End') list.lastElementChild.focus();
      else return;
      e.preventDefault();
    });
    // Close after the click, so collapsing this list never moves the next control out from
    // under the pointer between pointerdown and pointerup.
    document.addEventListener('click', (e) => {
      if (!list.hidden && !btn.contains(e.target) && !list.contains(e.target)) open(false);
    });
    return {
      open,
      select(id) { for (const opt of list.children) opt.setAttribute('aria-selected', String(opt.dataset.id === id)); },
    };
  }

  const quality = picker($('qualityBtn'), $('qualityList'), QUALITIES,
    (id) => save(id === 'auto' ? { ytForceQuality: false } : { ytForceQuality: true, ytQuality: id }));
  const iconColor = picker($('iconBtn'), $('iconList'), ICON_COLORS, (id) => save({ iconColor: id }));
  if (!playerSupported) {
    $('playerRow').hidden = true;
    $('qualityBtn').hidden = true;
    $('uboCredit').hidden = true;
  }

  let tab = null;
  let host = null;
  let liveYouTube = false;
  try {
    [tab] = await api.tabs.query({ active: true, currentWindow: true });
    // Some browsers omit tab.url when the action is opened without an activeTab grant.
    const url = new URL(tab.url || (await api.webNavigation.getFrame({ tabId: tab.id, frameId: 0 })).url);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      const hostname = normalizeHost(url.hostname);
      host = hostname.replace(/^www\./, '');
      liveYouTube = hostname === 'www.youtube.com';
    }
  } catch { /* no access to the tab URL */ }

  if (host) {
    $('site').hidden = false;
    $('siteOn').addEventListener('change', async () => {
      const on = $('siteOn').checked;
      $('siteOn').disabled = true;
      try {
        const { allowlist } = await getSettings();
        const next = on ? allowlist.filter((d) => !hostMatches(host, [d])) : [...new Set([...allowlist, host])];
        if (!await save({ allowlist: next })) return;
        // The desktop YouTube module switches players live and preserves the playback position.
        if (!liveYouTube) {
          $('reloadHint').hidden = false;
          await api.tabs.reload(tab.id);
        }
      } catch {
        $('saveError').textContent = 'Could not refresh this tab. Reload the page to try again.';
        $('saveError').hidden = false;
      } finally {
        $('siteOn').disabled = false;
      }
    });
  }

  function render() {
    for (const key of switches) $(key).checked = settings[key];
    document.body.classList.toggle('off', !settings.enabled);
    document.querySelector('main').inert = !settings.enabled;
    const siteOff = !!host && hostMatches(host, settings.allowlist);
    document.body.classList.toggle('site-off', siteOff);
    $('status').textContent = !settings.enabled ? 'Paused' : siteOff ? 'Paused on this site' : 'Protection on';
    const q = QUALITIES.find((x) => x.id === currentQuality()) || QUALITIES[0];
    $('qualityValue').textContent = q.label;
    $('qualityHint').textContent = q.id === 'auto' ? 'YouTube decides' : 'Forced on every video';
    quality.select(q.id);
    $('qualityBtn').disabled = !settings.ytPlayer;
    if (!settings.ytPlayer) quality.open(false);
    const c = ICON_COLORS.find((x) => x.id === settings.iconColor) || ICON_COLORS[0];
    $('iconValue').textContent = c.label;
    $('iconHint').textContent = c.hint;
    iconColor.select(c.id);
    if (host) {
      // The network and cosmetic rules also apply to subdomains. Show the scope that
      // switching protection back on will affect, including inherited exceptions.
      const scope = settings.allowlist.filter((d) => hostMatches(host, [d])).sort((a, b) => a.length - b.length)[0];
      $('siteOn').checked = !scope;
      $('host').textContent = scope || host;
      $('siteLabel').textContent = scope && scope !== host ? 'Block on domain and subdomains' : 'Block on this site';
      $('siteOn').setAttribute('aria-label', $('siteLabel').textContent);
    }
  }
  render();
})();
