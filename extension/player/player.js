// Runs inside our extension page, framed by youtube.com (youtube/yt.js). Hosts YouTube's embedded
// player without its own controls and draws YouTube-style controls on top of it. The embed is driven
// through youtube/bridge.js, which runs inside it. Theater mode, fullscreen, next/previous and
// autoplay are done by the YouTube page itself (yt.js), with YouTube's own buttons.
(() => {
  const { api, getSettings, EMBED_MARK, QUALITY_PARAM, CAPTIONS_PARAM, VOLUME_PARAM, MUTED_PARAM, LOAD_PARAM } = globalThis.AdNone;
  const YT_ORIGIN = 'https://www.youtube.com';
  const params = new URLSearchParams(location.search);
  // Only the YouTube page frames us (see web_accessible_resources): talk to nobody else.
  const parentOrigin = params.get('origin') === YT_ORIGIN ? YT_ORIGIN : null;
  const $ = (s) => document.querySelector(s);
  const yt = $('#yt');
  const ui = $('#ui');
  const el = {
    title: $('.title'), bezel: $('.bezel'), bezelUse: $('.bezel use'), bezelText: $('.bezel-text'),
    menu: $('.menu'), bottom: $('.bottom'), progress: $('.progress'), loaded: $('.loaded'),
    hover: $('.hover'), played: $('.played'), scrubber: $('.scrubber'), tip: $('.tip'),
    prev: $('.prev'), play: $('.play'), next: $('.next'), volume: $('.volume'), mute: $('.mute'),
    volSlider: $('.vol-slider'), volTrack: $('.vol-track'), volFill: $('.vol-fill'), volKnob: $('.vol-knob'),
    time: $('.time'), cur: $('.cur'), dur: $('.dur'), live: $('.live'), autonav: $('.autonav'), cc: $('.cc'),
    settings: $('.settings'), badge: $('.badge'), theater: $('.theater'), fullscreen: $('.fullscreen'),
  };

  const S = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
  let quality = 'auto';     // quality forced from the popup
  let native = false;       // bridge missing: fall back to the embed's own controls
  let bridgeTimer = null;
  let listening = null;
  let st = null;            // last state from the bridge
  let stAt = 0;             // when it arrived (to move the progress bar smoothly between updates)
  let page = { theater: false, fs: false, autoplay: false, hasAutoplay: false, hasNext: false, hasPrev: false };
  let ccPref = 'off';       // the viewer's captions choice, remembered for the next videos
  let volPref = null;       // { vol, muted }: the viewer's volume, remembered for the next videos
  let volTimer = null;
  let loadedId = null;      // the video we asked the embed for
  let loadSeq = 0;          // which load this is: states from an earlier embed are dropped
  let errorTicks = 0;       // states in a row in which the embed showed an error
  let seekHold = null;      // { t, until }: show the target time until the player catches up
  let dragging = null;      // 'seek' | 'volume'
  let dragFrac = 0;
  let menuPage = null;
  let idleTimer = null;
  let overControls = false;
  let lastControls = null;

  const toParent = (msg) => { if (parentOrigin) window.parent.postMessage({ an: 1, ...msg }, parentOrigin); };
  const cmd = (fn, ...args) => {
    if (yt.contentWindow) yt.contentWindow.postMessage({ an: 1, type: 'cmd', fn, args }, YT_ORIGIN);
  };
  const qualityOf = (s) => (s.ytForceQuality ? s.ytQuality : 'auto');
  const icon = (use, name) => { if (use.getAttribute('href') !== `#i-${name}`) use.setAttribute('href', `#i-${name}`); };
  const useOf = (btn) => btn.querySelector(':scope > svg > use');
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = String(sec % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }

  // ---- Loading the embed ----
  function load(id, t) {
    if (!/^[\w-]{11}$/.test(id || '')) return;
    const q = new URLSearchParams({
      [EMBED_MARK]: '1', autoplay: '1', enablejsapi: '1', playsinline: '1', rel: '0',
      controls: native ? '1' : '0', disablekb: native ? '0' : '1', iv_load_policy: '3',
      [QUALITY_PARAM]: quality,
      [CAPTIONS_PARAM]: ccPref,
      [LOAD_PARAM]: String(++loadSeq),
    });
    if (volPref) {
      q.set(VOLUME_PARAM, String(volPref.vol));
      q.set(MUTED_PARAM, volPref.muted ? '1' : '0');
    }
    if (t > 0) q.set('start', String(Math.floor(t)));
    st = null;
    seekHold = null;
    loadedId = id;
    errorTicks = 0;
    lastControls = null; // the new embed has not been told whether our controls are showing
    closeMenu();
    ui.classList.add('loading');
    const url = `${YT_ORIGIN}/embed/${id}?${q}`;
    // The first load sets the frame's address; the next ones replace it, so changing video leaves no
    // entry in the tab's history (the Back button would otherwise go back inside our player only,
    // leaving the YouTube page on another video).
    if (loadSeq > 1 && yt.contentWindow) {
      try { yt.contentWindow.location.replace(url); return; } catch { /* fall through */ }
    }
    yt.src = url;
  }

  yt.addEventListener('load', () => {
    if (native) startListening();
    // No word from the bridge (Safari, or YouTube changed something): use the embed's own controls.
    clearTimeout(bridgeTimer);
    if (!native) {
      bridgeTimer = setTimeout(() => {
        if (st || native) return;
        native = true;
        ui.hidden = true;
        if (loadedId) load(loadedId, 0);
      }, 10000);
    }
  });

  // Without the bridge the end of the video comes from YouTube's own embed API, which only sends
  // its player events after a "listening" message.
  function startListening() {
    clearInterval(listening);
    let tries = 0;
    listening = setInterval(() => {
      if (++tries > 40) return clearInterval(listening);
      yt.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 'adnone', channel: 'widget' }), YT_ORIGIN);
    }, 250);
  }

  // ---- Current values (the bar moves smoothly between the bridge's updates) ----
  const playing = () => st && (st.state === S.PLAYING || st.state === S.BUFFERING);
  function now() {
    if (!st) return 0;
    if (seekHold) {
      if (Date.now() < seekHold.until && Math.abs(st.t - seekHold.t) > 1.5) return seekHold.t;
      seekHold = null;
    }
    const t = st.state === S.PLAYING ? st.t + ((performance.now() - stAt) / 1000) * st.rate : st.t;
    return st.d ? Math.min(t, st.d) : t;
  }

  // ---- Rendering ----
  function render() {
    if (!st || native) return;
    ui.classList.remove('loading');
    ui.classList.toggle('passthrough', !!st.error);
    el.title.textContent = st.title;

    // play / pause / replay, prev / next
    const ended = st.state === S.ENDED;
    const isPlaying = playing();
    icon(useOf(el.play), ended ? 'replay' : isPlaying ? 'pause' : 'play');
    setTip(el.play, ended ? 'Riguarda' : isPlaying ? 'Pausa' : 'Riproduci', ['K']);
    el.next.hidden = !page.hasNext;
    el.prev.hidden = !page.hasPrev;
    setTip(el.next, 'Successivo', ['⇧', 'N']);
    setTip(el.prev, 'Precedente', ['⇧', 'P']);

    // volume
    const vol = st.muted ? 0 : st.vol;
    const shownVol = dragging === 'volume' ? dragFrac * 100 : vol;
    icon(useOf(el.mute), shownVol === 0 ? 'vol-off' : shownVol < 50 ? 'vol-low' : 'vol-high');
    setTip(el.mute, shownVol === 0 ? 'Riattiva audio' : 'Disattiva audio', ['M']);
    el.volFill.style.width = `${shownVol}%`;
    el.volKnob.style.left = `${shownVol}%`;

    // captions (the icon fills in when they are on), quality badge, autoplay, theater, fullscreen
    el.cc.hidden = !st.tracks.length;
    el.cc.setAttribute('aria-pressed', String(!!st.cc));
    icon(useOf(el.cc), st.cc ? 'cc-on' : 'cc');
    setTip(el.cc, st.cc ? 'Disattiva sottotitoli' : 'Attiva sottotitoli', ['C']);
    const hd = /^(hd|highres)/.test(st.q || '');
    el.badge.hidden = !hd;
    el.badge.textContent = /2160|2880|highres/.test(st.q) ? '4K' : 'HD';
    setTip(el.settings, 'Impostazioni');
    el.autonav.hidden = !page.hasAutoplay;
    el.autonav.setAttribute('aria-checked', String(page.autoplay));
    icon(el.autonav.querySelector('use'), page.autoplay ? 'play' : 'pause');
    setTip(el.autonav, page.autoplay ? 'Riproduzione automatica attiva' : 'Riproduzione automatica disattivata');
    el.theater.hidden = page.fs;
    icon(useOf(el.theater), page.theater ? 'default' : 'theater');
    setTip(el.theater, page.theater ? 'Visualizzazione predefinita' : 'Modalità cinema', ['T']);
    icon(useOf(el.fullscreen), page.fs ? 'fs-exit' : 'fs');
    setTip(el.fullscreen, page.fs ? 'Esci da schermo intero' : 'Schermo intero', ['F']);
    ui.classList.toggle('fs', page.fs);
    ui.classList.toggle('big', page.fs);

    // time and progress
    el.time.hidden = st.live;
    el.live.hidden = !st.live;
    renderProgress();
    if (menuPage) renderMenu();
    updateIdle();
  }

  function renderProgress() {
    if (!st) return;
    const d = st.d || 0;
    const t = dragging === 'seek' ? dragFrac * d : now();
    const frac = d ? clamp(t / d, 0, 1) : 0;
    el.played.style.width = `${frac * 100}%`;
    el.scrubber.style.left = `${frac * 100}%`;
    el.loaded.style.width = `${clamp(st.loaded, 0, 1) * 100}%`;
    el.cur.textContent = fmt(t);
    el.dur.textContent = fmt(d);
  }

  // Smooth progress while playing and visible.
  (function frame() {
    if (st && !native && playing() && !ui.classList.contains('idle')) renderProgress();
    requestAnimationFrame(frame);
  })();

  // ---- Tooltips: on hover, straight away, with the keyboard shortcut (as on YouTube) ----
  const tooltip = $('.tooltip');
  const ttLabel = $('.tt-label');
  const ttKeys = $('.tt-keys');
  let tipFor = null;

  function setTip(btn, label, keys = []) {
    if (btn.dataset.tip === label && btn.dataset.keys === keys.join(' ')) return;
    btn.dataset.tip = label;
    btn.dataset.keys = keys.join(' ');
    btn.setAttribute('aria-label', label);
    if (keys.length) btn.setAttribute('aria-keyshortcuts', keys.join('+').replace('⇧', 'Shift'));
    if (tipFor === btn) showTooltip(btn);
  }

  function showTooltip(btn) {
    if (!btn.dataset.tip || btn.hidden || (btn === el.settings && menuPage)) { hideTooltip(); return; }
    tipFor = btn;
    ttLabel.textContent = btn.dataset.tip;
    if (ttKeys.dataset.k !== btn.dataset.keys) {
      ttKeys.dataset.k = btn.dataset.keys;
      ttKeys.replaceChildren(...(btn.dataset.keys ? btn.dataset.keys.split(' ') : []).map((k) => {
        const kbd = document.createElement('kbd');
        kbd.textContent = k;
        return kbd;
      }));
    }
    const u = ui.getBoundingClientRect();
    const b = btn.getBoundingClientRect();
    const panel = el.bottom.getBoundingClientRect();
    const w = tooltip.offsetWidth;
    const x = clamp(b.left + b.width / 2 - u.left, w / 2 + 8, u.width - w / 2 - 8);
    tooltip.style.left = `${x - w / 2}px`;
    tooltip.style.bottom = `${u.bottom - panel.top + 10}px`;
    tooltip.classList.add('show');
  }
  function hideTooltip() {
    tipFor = null;
    tooltip.classList.remove('show');
  }
  for (const btn of document.querySelectorAll('.controls .btn')) {
    btn.addEventListener('pointerenter', () => showTooltip(btn));
    btn.addEventListener('pointerleave', hideTooltip);
    btn.addEventListener('focus', () => { if (btn.matches(':focus-visible')) showTooltip(btn); });
    btn.addEventListener('blur', hideTooltip);
  }

  // ---- Showing / hiding the controls ----
  function controlsVisible() { return !ui.classList.contains('idle'); }
  function updateIdle() {
    const keep = !playing() || menuPage || dragging || overControls;
    if (keep) ui.classList.remove('idle');
    const vis = controlsVisible();
    if (vis !== lastControls) {
      lastControls = vis;
      cmd('controls', vis);
    }
  }
  function wake() {
    ui.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (playing() && !menuPage && !dragging && !overControls) ui.classList.add('idle');
      updateIdle();
    }, 2500);
    updateIdle();
  }
  ui.addEventListener('pointermove', wake);
  ui.addEventListener('pointerleave', () => {
    if (dragging) return;
    clearTimeout(idleTimer);
    if (playing() && !menuPage) ui.classList.add('idle');
    updateIdle();
  });
  el.bottom.addEventListener('pointerenter', () => { overControls = true; });
  el.bottom.addEventListener('pointerleave', () => { overControls = false; });

  // ---- Big centre icon ----
  function bezel(name, text = '') {
    el.bezel.classList.remove('show');
    el.bezel.classList.toggle('textonly', !name);
    if (name) icon(el.bezelUse, name);
    el.bezelText.textContent = text;
    void el.bezel.offsetWidth; // restart the animation
    el.bezel.classList.add('show');
  }

  // ---- Actions ----
  function togglePlay(showBezel = false) {
    if (!st) return;
    if (st.state === S.ENDED) {
      seek(0);
      cmd('play');
    } else if (playing()) {
      cmd('pause');
      st.state = S.PAUSED;
      if (showBezel) bezel('pause');
    } else {
      cmd('play');
      st.state = S.PLAYING;
      stAt = performance.now();
      if (showBezel) bezel('play');
    }
    render();
    wake();
  }

  function seek(t) {
    if (!st) return;
    t = clamp(t, 0, st.d || t);
    cmd('seek', t);
    seekHold = { t, until: Date.now() + 2000 };
    st.t = t;
    stAt = performance.now();
    if (st.state === S.ENDED) st.state = S.PAUSED;
    render();
  }

  function setVolume(v) {
    if (!st) return;
    v = Math.round(clamp(v, 0, 100));
    cmd('volume', v);
    if (v === 0) cmd('mute', true);
    st.vol = v || st.vol;
    st.muted = v === 0;
    rememberVolume();
    render();
  }

  // The volume is remembered (settings.ytVolume / ytMuted) and given to the next videos.
  function rememberVolume() {
    clearTimeout(volTimer);
    volTimer = setTimeout(() => {
      if (!st) return;
      volPref = { vol: Math.round(st.vol), muted: !!st.muted };
      api.storage.local.set({ ytVolume: volPref.vol, ytMuted: volPref.muted });
    }, 300);
  }

  function toggleMute() {
    if (!st) return;
    const unmute = st.muted || st.vol === 0;
    if (unmute && st.vol === 0) cmd('volume', 50);
    cmd('mute', !unmute);
    st.muted = !unmute;
    if (unmute && st.vol === 0) st.vol = 50;
    rememberVolume();
    render();
    return unmute;
  }

  function setRate(r) {
    if (!st) return;
    cmd('rate', r);
    st.rate = r;
    render();
  }

  function stepRate(dir) {
    if (!st) return;
    const rates = st.rates.length ? st.rates : [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    const i = rates.indexOf(st.rate);
    const next = rates[clamp((i < 0 ? rates.indexOf(1) : i) + dir, 0, rates.length - 1)];
    setRate(next);
    bezel(null, `${next}x`);
  }

  // One frame forward or back, as on YouTube. Playback pauses first. The frame rate comes from
  // the quality label (1080p60 = 60 fps); YouTube's other formats are 30 fps or lower.
  function stepFrame(dir) {
    if (!st || st.live) return;
    if (playing()) {
      cmd('pause');
      st.t = now();
      st.state = S.PAUSED;
    }
    const fps = Number((/p(\d{2,3})/.exec(st.qLabel || '') || [])[1]) || 30;
    seek(st.t + dir / fps);
  }

  // Captions: the choice is remembered (settings.ytCaptions) and applied to the next videos.
  let lastLang = null; // language of the last captions shown, for the CC button and the c key
  function setCaptions(track) {
    cmd('captions', track ? { lang: track.lang, kind: track.kind } : null);
    st.cc = track ? { lang: track.lang, kind: track.kind } : null;
    if (track) lastLang = `${track.lang}|${track.kind}`;
    ccPref = track ? `${track.lang}|${track.kind}` : 'off';
    api.storage.local.set({ ytCaptions: ccPref });
    render();
  }

  // Turning captions on: the last language used, else the browser's, else English, else the first.
  function defaultTrack() {
    const tracks = st.tracks;
    const base = (l) => l.split('-')[0].toLowerCase();
    const byPref = (pref) => {
      if (!pref || pref === 'off') return null;
      const [lang, kind = ''] = pref.split('|');
      return tracks.find((t) => t.lang === lang && t.kind === kind) || tracks.find((t) => base(t.lang) === base(lang));
    };
    const byLang = (lang) => tracks.find((t) => base(t.lang) === lang && t.kind !== 'asr') || tracks.find((t) => base(t.lang) === lang);
    return byPref(lastLang) || byLang(base(navigator.language || 'it')) || byLang('en')
      || tracks.find((t) => t.kind !== 'asr') || tracks[0];
  }

  function toggleCaptions() {
    if (!st || !st.tracks.length) return;
    if (st.cc) {
      lastLang = `${st.cc.lang}|${st.cc.kind}`;
      setCaptions(null);
      bezel(null, 'Sottotitoli disattivati');
    } else {
      const track = defaultTrack();
      setCaptions(track);
      bezel(null, track.name);
    }
  }

  const pageAction = (name) => toParent({ type: 'action', name });

  // ---- Clicks ----
  el.play.addEventListener('click', () => togglePlay());
  el.next.addEventListener('click', () => pageAction('next'));
  el.prev.addEventListener('click', () => pageAction('prev'));
  el.mute.addEventListener('click', () => toggleMute());
  el.cc.addEventListener('click', () => toggleCaptions());
  el.autonav.addEventListener('click', () => {
    page.autoplay = !page.autoplay;
    render();
    pageAction('autoplay');
  });
  el.theater.addEventListener('click', () => pageAction('theater'));
  el.fullscreen.addEventListener('click', () => pageAction('fullscreen'));
  el.settings.addEventListener('click', (e) => {
    e.stopPropagation();
    if (menuPage) closeMenu(); else openMenu('main');
  });

  // Clicking the video plays/pauses; double click goes fullscreen (as on YouTube).
  ui.addEventListener('click', (e) => {
    if (e.target !== ui && !e.target.closest('.top, .gradient')) return;
    if (menuPage) { closeMenu(); return; }
    togglePlay(true);
  });
  ui.addEventListener('dblclick', (e) => {
    if (e.target !== ui && !e.target.closest('.top, .gradient')) return;
    pageAction('fullscreen');
  });

  // ---- Progress bar: hover preview and drag to seek ----
  const fracAt = (e, node) => {
    const r = node.getBoundingClientRect();
    return r.width ? clamp((e.clientX - r.left) / r.width, 0, 1) : 0;
  };
  function showTip(frac) {
    if (!st) return;
    const r = el.progress.getBoundingClientRect();
    el.hover.style.width = `${frac * 100}%`;
    el.tip.textContent = fmt(frac * (st.d || 0));
    const half = el.tip.offsetWidth / 2;
    el.tip.style.left = `${clamp(frac * r.width, half, r.width - half)}px`;
  }
  el.progress.addEventListener('pointermove', (e) => {
    const f = fracAt(e, el.progress);
    showTip(f);
    if (dragging === 'seek') { dragFrac = f; renderProgress(); }
  });
  el.progress.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !st || st.live && !st.d) return;
    dragging = 'seek';
    dragFrac = fracAt(e, el.progress);
    el.progress.setPointerCapture(e.pointerId);
    el.progress.classList.add('drag');
    showTip(dragFrac);
    renderProgress();
  });
  const endSeekDrag = () => {
    if (dragging !== 'seek') return;
    dragging = null;
    el.progress.classList.remove('drag');
    seek(dragFrac * (st.d || 0));
    wake();
  };
  el.progress.addEventListener('pointerup', endSeekDrag);
  el.progress.addEventListener('pointercancel', endSeekDrag);

  // ---- Volume slider ----
  el.volSlider.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !st) return;
    dragging = 'volume';
    dragFrac = fracAt(e, el.volTrack);
    el.volSlider.setPointerCapture(e.pointerId);
    el.volume.classList.add('drag');
    render();
  });
  el.volSlider.addEventListener('pointermove', (e) => {
    if (dragging !== 'volume') return;
    dragFrac = fracAt(e, el.volTrack);
    setVolume(dragFrac * 100);
  });
  const endVolDrag = () => {
    if (dragging !== 'volume') return;
    dragging = null;
    el.volume.classList.remove('drag');
    setVolume(dragFrac * 100);
  };
  el.volSlider.addEventListener('pointerup', endVolDrag);
  el.volSlider.addEventListener('pointercancel', endVolDrag);
  el.volume.addEventListener('wheel', (e) => {
    if (!st) return;
    e.preventDefault();
    setVolume((st.muted ? 0 : st.vol) + (e.deltaY < 0 ? 5 : -5));
  }, { passive: false });

  // ---- Settings menu ----
  function rateLabel(r) { return r === 1 ? 'Normale' : String(r); }
  function qualityValue() {
    if (!st) return '';
    if (st.qMode === 'auto') return st.qLabel ? `Auto (${st.qLabel})` : 'Auto';
    return st.qLabel || 'Auto';
  }
  function ccValue() {
    if (!st || !st.cc) return 'Disattivati';
    const t = st.tracks.find((x) => x.lang === st.cc.lang && x.kind === st.cc.kind)
      || st.tracks.find((x) => x.lang === st.cc.lang);
    return t ? t.name : st.cc.lang;
  }

  function svgIcon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(ns, 'svg');
    const u = document.createElementNS(ns, 'use');
    u.setAttribute('href', `#i-${name}`);
    s.appendChild(u);
    return s;
  }
  function item({ iconName, label, value, sub, subPlain, sel, opt, onClick }) {
    const row = document.createElement('div');
    row.className = `item${opt ? ' opt' : ''}${sel ? ' sel' : ''}`;
    row.tabIndex = 0;
    row.setAttribute('role', opt ? 'menuitemradio' : 'menuitem');
    if (opt) row.setAttribute('aria-checked', String(!!sel));
    if (iconName) row.appendChild(svgIcon(iconName));
    const l = document.createElement('span');
    l.className = 'label';
    l.textContent = label;
    if (sub) {
      const s = document.createElement('span');
      s.className = subPlain ? 'sub plain' : 'sub';
      s.textContent = sub;
      l.appendChild(s);
    }
    row.appendChild(l);
    if (value !== undefined) {
      const v = document.createElement('span');
      v.className = 'value';
      v.textContent = value;
      row.appendChild(v);
      row.appendChild(svgIcon('chevron'));
    }
    row.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onClick(); }
    });
    return row;
  }
  function head(title) {
    const row = document.createElement('div');
    row.className = 'head';
    row.tabIndex = 0;
    row.appendChild(svgIcon('back'));
    const l = document.createElement('span');
    l.textContent = title;
    row.appendChild(l);
    const back = (e) => { e.stopPropagation(); openMenu('main'); };
    row.addEventListener('click', back);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); back(e); } });
    return row;
  }

  let menuKey = '';
  function renderMenu() {
    if (!st || !menuPage) return;
    // Rebuild only when something shown in the menu changed (a rebuild under the pointer loses clicks).
    const key = JSON.stringify([menuPage, st.rate, st.rates, st.qMode, st.qLabel, st.levels, st.tracks, st.cc]);
    if (key === menuKey) return;
    menuKey = key;
    const rows = [];
    if (menuPage === 'main') {
      if (st.tracks.length) rows.push(item({ iconName: 'cc', label: 'Sottotitoli', value: ccValue(), onClick: () => openMenu('cc') }));
      rows.push(item({ iconName: 'speed', label: 'Velocità di riproduzione', value: rateLabel(st.rate), onClick: () => openMenu('rate') }));
      if (st.levels.length) rows.push(item({ iconName: 'hd', label: 'Qualità', value: qualityValue(), onClick: () => openMenu('quality') }));
    } else if (menuPage === 'rate') {
      rows.push(head('Velocità di riproduzione'));
      for (const r of (st.rates.length ? st.rates : [1])) {
        rows.push(item({ label: rateLabel(r), opt: true, sel: r === st.rate, onClick: () => { setRate(r); closeMenu(); } }));
      }
    } else if (menuPage === 'quality') {
      rows.push(head('Qualità'));
      for (const l of st.levels) {
        rows.push(item({
          label: l.label, opt: true, sel: st.qMode === l.q,
          sub: /^(hd2160|hd2880|highres)$/.test(l.q) ? '4K' : /^hd/.test(l.q) ? 'HD' : '',
          onClick: () => { cmd('quality', l.q); st.qMode = l.q; closeMenu(); },
        }));
      }
      rows.push(item({
        label: 'Auto', sub: st.qMode === 'auto' && st.qLabel ? st.qLabel : '', subPlain: true, opt: true, sel: st.qMode === 'auto',
        onClick: () => { cmd('quality', 'auto'); st.qMode = 'auto'; closeMenu(); },
      }));
    } else if (menuPage === 'cc') {
      rows.push(head('Sottotitoli'));
      rows.push(item({ label: 'Disattivati', opt: true, sel: !st.cc, onClick: () => { if (st.cc) toggleCaptions(); closeMenu(); } }));
      for (const t of st.tracks) {
        const sel = !!st.cc && st.cc.lang === t.lang && st.cc.kind === t.kind;
        rows.push(item({
          label: t.name, opt: true, sel,
          onClick: () => { setCaptions(t); closeMenu(); },
        }));
      }
    }
    const focused = [...el.menu.children].indexOf(document.activeElement);
    el.menu.replaceChildren(...rows);
    if (focused >= 0 && rows[focused]) rows[focused].focus();
  }

  function openMenu(name) {
    menuPage = name;
    menuKey = '';
    if (tipFor === el.settings) hideTooltip();
    el.menu.hidden = false;
    renderMenu();
    const first = el.menu.querySelector('.item.sel, .head, .item');
    if (first && document.activeElement && document.activeElement !== document.body) first.focus();
    el.settings.setAttribute('aria-expanded', 'true');
    wake();
  }
  function closeMenu() {
    menuPage = null;
    el.menu.hidden = true;
    el.settings.setAttribute('aria-expanded', 'false');
    wake();
  }
  document.addEventListener('click', (e) => {
    if (menuPage && !el.menu.contains(e.target) && !el.settings.contains(e.target)) closeMenu();
  });

  // ---- Keyboard (here, and keys forwarded by the YouTube page) ----
  function handleKey(key, shift) {
    if (!st) return false;
    const d = st.d || 0;
    switch (key) {
      case ' ': case 'k': case 'K': togglePlay(true); break;
      case 'j': case 'J': seek(now() - 10); bezel(null, '- 10 secondi'); break;
      case 'l': case 'L': seek(now() + 10); bezel(null, '+ 10 secondi'); break;
      case 'ArrowLeft': seek(now() - 5); bezel(null, '- 5 secondi'); break;
      case 'ArrowRight': seek(now() + 5); bezel(null, '+ 5 secondi'); break;
      case 'ArrowUp': setVolume((st.muted ? 0 : st.vol) + 5); bezel(null, `${Math.round(st.muted ? 0 : st.vol)}%`); break;
      case 'ArrowDown': setVolume((st.muted ? 0 : st.vol) - 5); bezel(null, `${Math.round(st.muted ? 0 : st.vol)}%`); break;
      case 'm': case 'M': bezel(toggleMute() ? 'vol-high' : 'vol-off'); break;
      case 'c': case 'C': toggleCaptions(); break;
      case 'Home': seek(0); break;
      case 'End': if (d) seek(d - 0.1); break;
      case '>': stepRate(1); break;
      case '<': stepRate(-1); break;
      case '.': stepFrame(1); break;
      case ',': stepFrame(-1); break;
      case 'f': case 'F': pageAction('fullscreen'); break;
      case 't': case 'T': if (!page.fs) pageAction('theater'); break;
      case 'N': if (shift) pageAction('next'); else return false; break;
      case 'P': if (shift) pageAction('prev'); else return false; break;
      case 'Escape': if (menuPage) closeMenu(); else return false; break;
      default:
        if (/^[0-9]$/.test(key) && d) { seek((d * Number(key)) / 10); break; }
        return false;
    }
    wake();
    return true;
  }
  document.addEventListener('keydown', (e) => {
    if (native || e.ctrlKey || e.metaKey || e.altKey) return;
    // Let buttons and menu rows react to Enter/Space themselves.
    if ((e.key === ' ' || e.key === 'Enter') && e.target.closest && e.target.closest('button, .item, .head')) return;
    if (handleKey(e.key, e.shiftKey)) e.preventDefault();
  });

  // ---- Messages ----
  window.addEventListener('message', (e) => {
    if (e.source === yt.contentWindow && e.origin === YT_ORIGIN) {
      let d = e.data;
      if (d && d.an === 1 && d.type === 'state') {
        // The previous video's embed can still speak after the next one was asked for: not its turn.
        if (native || d.n !== String(loadSeq)) return;
        clearTimeout(bridgeTimer);
        const prev = st;
        st = d;
        stAt = performance.now();
        if (!prev) lastControls = null; // first word from a new embed: tell it whether our controls show
        render();
        if (!prev) wake();
        // The embed cannot play this video (its owner does not allow embedding, an age limit...):
        // hand it back to YouTube's own player, once the error has stayed for a moment.
        errorTicks = d.error ? errorTicks + 1 : 0;
        if (errorTicks === 3) toParent({ type: 'unplayable', id: loadedId });
        // The video just ended: the YouTube page moves on (autoplay, playlists).
        if (prev && prev.id === d.id && prev.state !== S.ENDED && d.state === S.ENDED) toParent({ type: 'ended' });
        return;
      }
      // Without the bridge: YouTube's own embed API messages, only for "ended".
      if (!native) return;
      try { d = typeof d === 'string' ? JSON.parse(d) : d; } catch { return; }
      if (!d || !d.event) return;
      clearInterval(listening);
      const state = d.event === 'onStateChange' ? d.info : d.info && d.info.playerState;
      if (state === 0) toParent({ type: 'ended' });
      return;
    }
    if (e.source === window.parent && e.origin === parentOrigin && e.data && e.data.an === 1) {
      const m = e.data;
      if (m.type === 'load') load(m.id, m.t);
      else if (m.type === 'page') { page = { ...page, ...m.page }; render(); }
      else if (m.type === 'key') { if (!native) handleKey(m.key, m.shift); }
      else if (m.type === 'seek' && Number.isFinite(m.t)) { seek(m.t); cmd('play'); }
    }
  });

  // A new choice in the popup applies to the video that is playing.
  api.storage.onChanged.addListener(async (_c, area) => {
    if (area !== 'local') return;
    const s = await getSettings();
    ccPref = s.ytCaptions || 'off'; // also from other tabs; used by the next video
    if (s.ytVolume !== null) volPref = { vol: s.ytVolume, muted: !!s.ytMuted };
    const next = qualityOf(s);
    if (next === quality) return;
    quality = next;
    cmd('forceQuality', quality);
  });

  getSettings().then((s) => {
    quality = qualityOf(s);
    ccPref = s.ytCaptions || 'off';
    if (ccPref !== 'off') lastLang = ccPref;
    if (s.ytVolume !== null) volPref = { vol: s.ytVolume, muted: !!s.ytMuted };
    load(params.get('v'), Number(params.get('t')) || 0);
  });
})();
