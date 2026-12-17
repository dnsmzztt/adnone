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
    tipTime: $('.tip-time'), tipChapter: $('.tip-chapter'), ticks: $('.chapter-ticks'),
    resumeNative: $('.resume-native'),
    chapters: $('.chapters'), chapterTitle: $('.chapter-title'),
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
  let settingsReady = false;
  let loadedId = params.get('v');
  let startAt = Number(params.get('t'));
  let startPaused = params.get('paused') === '1';
  // Carry the viewer's speed to the next compatible video in this player, not to other tabs.
  let preferredRate = Number(params.get('rate')) || null;
  let pendingRate = null;
  let pendingSeek = null;   // a timestamp clicked before the new player was ready
  let loadSeq = 0;          // which load this is: states from an earlier embed are dropped
  let lastPlayback = null;  // position and play/pause state last sent to the page
  let nativeEnded = false;
  let errorTicks = 0;       // states in a row in which the embed showed an error
  let seekHold = null;      // { t, until }: show the target time until the player catches up
  let jump = null;
  let stallTimer = null;
  let dragging = null;      // 'seek' | 'volume'
  let dragPointer = null;
  let dragFrac = 0;
  let dragVolume = null;
  let menuPage = null;
  let chapterSource = null;
  let chapters = [];
  let chapterDuration = 0;
  let activeChapter = null;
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
  function load(id, t, paused = false) {
    if (typeof id !== 'string' || !/^[\w-]{11}$/.test(id)) return;
    loadedId = id;
    startAt = Number.isFinite(t) && t > 0 ? t : 0;
    startPaused = paused;
    pendingRate = preferredRate;
    pendingSeek = null;
    if (!settingsReady) return; // the page can navigate before storage.local.get resolves
    clearTimeout(bridgeTimer);
    clearInterval(listening);
    const q = new URLSearchParams({
      [EMBED_MARK]: '1', autoplay: startPaused ? '0' : '1', enablejsapi: '1', playsinline: '1', rel: '0',
      controls: native ? '1' : '0', disablekb: native ? '0' : '1', iv_load_policy: '3',
      [QUALITY_PARAM]: quality,
      [CAPTIONS_PARAM]: ccPref,
      [LOAD_PARAM]: String(++loadSeq),
    });
    if (volPref) {
      q.set(VOLUME_PARAM, String(volPref.vol));
      q.set(MUTED_PARAM, volPref.muted ? '1' : '0');
    }
    if (startAt > 0) q.set('start', String(Math.floor(startAt)));
    st = null;
    seekHold = null;
    trackJump(startAt > 0 && !native ? startAt : null);
    dragging = dragPointer = null;
    dragVolume = null;
    el.progress.classList.remove('drag');
    el.volume.classList.remove('drag');
    lastPlayback = null;
    nativeEnded = false;
    errorTicks = 0;
    chapterSource = activeChapter = null;
    chapters = [];
    chapterDuration = 0;
    el.chapters.hidden = true;
    el.ticks.replaceChildren();
    el.tipChapter.textContent = el.chapterTitle.textContent = '';
    lastControls = null; // the new embed has not been told whether our controls are showing
    closeMenu();
    hideTooltip();
    yt.tabIndex = native ? 0 : -1;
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
    // No word from the bridge: use the embed's own controls.
    clearTimeout(bridgeTimer);
    if (!native) {
      bridgeTimer = setTimeout(() => {
        if (st || native) return;
        native = true;
        ui.hidden = true;
        if (loadedId) load(loadedId, pendingSeek ?? startAt, pendingSeek === null && startPaused);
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
    if (seekHold && Date.now() < seekHold.until) return seekHold.t;
    if (startPaused && (st.state === S.CUED || st.state === S.UNSTARTED)) return startAt;
    const t = st.state === S.PLAYING ? st.t + ((performance.now() - stAt) / 1000) * st.rate : st.t;
    return st.d ? Math.min(t, st.d) : t;
  }

  // ---- Rendering ----
  // The watch page's official chapters take precedence over timestamps in the description.
  function receiveChapters(message, official) {
    const list = message.chapters;
    if (message.id !== loadedId || (!official && chapterSource?.official) ||
        !Array.isArray(list) || list.length < 2 || list.length > 500) return;
    const clean = [];
    for (const entry of list) {
      if (!Number.isFinite(entry?.t) || entry.t < 0 || (clean.length && entry.t <= clean.at(-1).t) ||
          typeof entry.title !== 'string' || !entry.title.trim()) return;
      clean.push({ t: entry.t, title: entry.title.trim().slice(0, 250) });
    }
    chapterSource = { list: clean, official };
    chapterDuration = -1;
    render();
  }
  function updateChapters() {
    const duration = !st.live && Number.isFinite(st.d) ? st.d : 0;
    if (!chapterSource || chapterDuration === duration) return;
    chapterDuration = duration;
    chapters = chapterSource.list.filter(c => c.t < duration);
    if (chapters.length < 2) chapters = [];
    el.chapters.hidden = !chapters.length;
    el.ticks.replaceChildren(...chapters.filter(c => c.t > 0).map(c => {
      const tick = document.createElement('i');
      tick.style.left = `${100 * c.t / duration}%`;
      return tick;
    }));
    if (menuPage === 'chapters') {
      if (!chapters.length) closeMenu();
      menuKey = '';
    }
  }
  const chapterAt = t => chapters.findLast(c => c.t <= t) || null;

  function render() {
    if (!st || native) return;
    ui.classList.remove('loading');
    ui.classList.toggle('passthrough', !!st.error);
    ui.classList.toggle('buffering', st.state === S.BUFFERING);
    el.title.textContent = st.title;

    // play / pause / replay, prev / next
    const ended = st.state === S.ENDED;
    const isPlaying = playing();
    icon(useOf(el.play), ended ? 'replay' : isPlaying ? 'pause' : 'play');
    setTip(el.play, ended ? 'Replay' : isPlaying ? 'Pause' : 'Play', ['K']);
    el.next.hidden = !page.hasNext;
    el.prev.hidden = !page.hasPrev;
    setTip(el.next, 'Next', ['⇧', 'N']);
    setTip(el.prev, 'Previous', ['⇧', 'P']);

    // volume
    const vol = st.muted ? 0 : st.vol;
    const shownVol = dragging === 'volume' ? dragFrac * 100 : vol;
    icon(useOf(el.mute), shownVol === 0 ? 'vol-off' : shownVol < 50 ? 'vol-low' : 'vol-high');
    setTip(el.mute, shownVol === 0 ? 'Unmute' : 'Mute', ['M']);
    el.volFill.style.width = `${shownVol}%`;
    el.volKnob.style.left = `${shownVol}%`;

    // captions (the icon fills in when they are on), quality badge, autoplay, theater, fullscreen
    el.cc.hidden = !st.tracks.length;
    el.cc.setAttribute('aria-pressed', String(!!st.cc));
    icon(useOf(el.cc), st.cc ? 'cc-on' : 'cc');
    setTip(el.cc, st.cc ? 'Turn off subtitles' : 'Subtitles', ['C']);
    const hd = /^(hd|highres)/.test(st.q || '');
    el.badge.hidden = !hd;
    el.badge.textContent = /2160|2880|highres/.test(st.q) ? '4K' : 'HD';
    setTip(el.settings, 'Settings');
    setTip(el.chapters, 'Chapters');
    el.autonav.hidden = !page.hasAutoplay;
    el.autonav.setAttribute('aria-checked', String(page.autoplay));
    icon(el.autonav.querySelector('use'), page.autoplay ? 'play' : 'pause');
    setTip(el.autonav, page.autoplay ? 'Autoplay is on' : 'Autoplay is off');
    el.theater.hidden = page.fs;
    icon(useOf(el.theater), page.theater ? 'default' : 'theater');
    setTip(el.theater, page.theater ? 'Default view' : 'Theater mode', ['T']);
    icon(useOf(el.fullscreen), page.fs ? 'fs-exit' : 'fs');
    setTip(el.fullscreen, page.fs ? 'Exit full screen' : 'Full screen', ['F']);
    ui.classList.toggle('fs', page.fs);
    ui.classList.toggle('big', page.fs);

    // time and progress
    el.time.hidden = st.live;
    el.live.hidden = !st.live;
    updateChapters();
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
    const chapter = chapterAt(t);
    if (activeChapter !== chapter) {
      activeChapter = chapter;
      el.chapterTitle.textContent = chapter?.title || '';
      if (menuPage === 'chapters') markCurrentChapter();
    }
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
    if (!btn.dataset.tip || btn.hidden || menuPage) { hideTooltip(); return; }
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
    // Drop incidental pointer focus so the volume slider and tooltips don't stay open.
    btn.addEventListener('click', (e) => { if (e.detail && document.activeElement === btn) btn.blur(); });
    btn.addEventListener('pointerenter', () => showTooltip(btn));
    btn.addEventListener('pointerleave', hideTooltip);
    btn.addEventListener('focus', () => { if (btn.matches(':focus-visible')) showTooltip(btn); });
    btn.addEventListener('blur', hideTooltip);
  }

  // ---- Showing / hiding the controls ----
  function controlsVisible() { return !ui.classList.contains('idle'); }
  function keepControls() {
    return !playing() || menuPage || dragging || overControls || !el.resumeNative.hidden ||
      (document.activeElement?.matches(':focus-visible') && el.bottom.contains(document.activeElement));
  }
  function updateIdle() {
    if (keepControls()) ui.classList.remove('idle');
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
      if (!keepControls()) ui.classList.add('idle');
      updateIdle();
    }, 2500);
    updateIdle();
  }
  ui.addEventListener('pointermove', wake);
  el.bottom.addEventListener('focusin', wake);
  el.bottom.addEventListener('focusout', wake);
  ui.addEventListener('pointerleave', () => {
    if (dragging) return;
    clearTimeout(idleTimer);
    if (!keepControls()) ui.classList.add('idle');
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
  // YouTube can report the requested time before it has delivered a single frame.
  // Let the viewer decide whether to reload the page at that time in YouTube itself.
  function trackJump(t) {
    clearTimeout(stallTimer);
    stallTimer = null;
    jump = t >= 1 ? t : null;
    el.resumeNative.hidden = true;
  }
  function watchJump() {
    if (jump === null) return;
    if (st.live || st.state === S.ENDED || (!seekHold && st.state === S.PLAYING && st.t > jump + 0.25)) {
      trackJump(null);
      return;
    }
    if (startPaused || st.state === S.PAUSED || st.state === S.CUED) {
      trackJump(jump); // restart the wait only when the viewer actually presses play
      return;
    }
    if (stallTimer !== null || !el.resumeNative.hidden) return;
    if (st.state !== S.BUFFERING && st.state !== S.UNSTARTED) return;
    stallTimer = setTimeout(() => {
      stallTimer = null;
      if (!st || jump === null || startPaused || st.live || st.error ||
          ![S.BUFFERING, S.UNSTARTED].includes(st.state)) return;
      el.resumeNative.textContent = `Continue on YouTube at ${fmt(jump)}`;
      el.resumeNative.hidden = false;
      wake();
    }, 4000);
  }
  el.resumeNative.addEventListener('click', () => {
    if (jump === null || el.resumeNative.hidden) return;
    toParent({ type: 'resume-native', id: loadedId, t: Math.floor(jump) });
    trackJump(null);
  });

  function togglePlay(showBezel = false) {
    if (!st) return;
    if (st.state === S.ENDED) {
      seek(0);
      cmd('play');
    } else if (playing()) {
      trackJump(jump);
      cmd('pause');
      st.state = S.PAUSED;
      if (showBezel) bezel('pause');
    } else {
      startPaused = false;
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
    startPaused = false;
    t = clamp(t, 0, st.d || t);
    trackJump(st.live || t <= 0 ? null : t);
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
    // At zero, unmuting should restore the level before this drag, not the last pixel crossed.
    if (v === 0) cmd('mute', true, dragVolume?.vol);
    else cmd('volume', v);
    st.vol = v || dragVolume?.vol || st.vol;
    st.muted = v === 0;
    rememberVolume();
    render();
  }

  // The volume is remembered (settings.ytVolume / ytMuted) and given to the next videos.
  function rememberVolume() {
    // Capture the choice now: by the time the write runs the next video may already be loading.
    volPref = { vol: Math.round(st.vol), muted: !!st.muted };
    clearTimeout(volTimer);
    volTimer = setTimeout(saveVolume, 300);
  }

  function saveVolume() {
    if (volTimer === null) return;
    clearTimeout(volTimer);
    volTimer = null;
    api.storage.local.set({ ytVolume: volPref.vol, ytMuted: volPref.muted });
  }
  window.addEventListener('pagehide', saveVolume);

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
    preferredRate = r;
    pendingRate = null;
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
    return byPref(lastLang) || byLang(base(navigator.language || 'en')) || byLang('en')
      || tracks.find((t) => t.kind !== 'asr') || tracks[0];
  }

  function toggleCaptions() {
    if (!st || !st.tracks.length) return;
    if (st.cc) {
      lastLang = `${st.cc.lang}|${st.cc.kind}`;
      setCaptions(null);
      bezel(null, 'Subtitles off');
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
    if (menuPage && menuPage !== 'chapters') closeMenu(); else openMenu('main');
  });
  el.chapters.addEventListener('click', (e) => {
    e.stopPropagation();
    if (menuPage === 'chapters') closeMenu(); else openMenu('chapters');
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
    const time = frac * (st.d || 0);
    const chapter = chapterAt(time);
    el.tipChapter.textContent = chapter ? `${fmt(chapter.t)} · ${chapter.title}` : '';
    el.tipTime.textContent = fmt(time);
    const half = el.tip.offsetWidth / 2;
    el.tip.style.left = `${clamp(frac * r.width, half, r.width - half)}px`;
  }

  // Both sliders keep working when a drag crosses the iframe boundary. Read the
  // current bounds on release too: a window resize need not cause a pointermove.
  function beginDrag(e, kind, slider) {
    if (dragging || e.button !== 0 || !st || (kind === 'seek' && st.live && !st.d)) return;
    slider.setPointerCapture(e.pointerId);
    dragPointer = e.pointerId;
    dragging = kind;
    toParent({ type: 'drag', id: loadedId, pointerId: dragPointer });
    if (kind === 'volume') {
      dragVolume = { vol: st.vol, muted: st.muted };
      el.volume.classList.add('drag');
      dragFrac = fracAt(e, el.volTrack);
      render();
    } else {
      el.progress.classList.add('drag');
      moveDrag(e);
    }
  }
  function moveDrag(e) {
    if (!dragging || dragPointer !== e.pointerId) return;
    if (e.buttons === 0) { cancelDrag(); return; }
    if (dragging === 'seek') {
      dragFrac = fracAt(e, el.progress);
      showTip(dragFrac);
      renderProgress();
    } else {
      dragFrac = fracAt(e, el.volTrack);
      setVolume(dragFrac * 100);
    }
  }
  function clearDrag() {
    dragging = dragPointer = null;
    toParent({ type: 'drag', id: loadedId, pointerId: null });
    el.progress.classList.remove('drag');
    el.volume.classList.remove('drag');
  }
  function endDrag(e) {
    if (!dragging || dragPointer !== e.pointerId) return;
    const timeline = dragging === 'seek';
    const position = fracAt(e, timeline ? el.progress : el.volTrack);
    clearDrag();
    if (timeline) seek(position * (st.d || 0));
    else setVolume(position * 100);
    dragVolume = null;
    wake();
  }
  function cancelDrag() {
    if (!dragging) return;
    clearDrag();
    if (dragVolume) {
      const { vol, muted } = dragVolume;
      dragVolume = null;
      if (muted) {
        cmd('mute', true, vol);
        st.vol = vol;
        st.muted = true;
        rememberVolume();
      } else setVolume(vol);
    }
    render();
    wake();
  }
  for (const [slider, kind] of [[el.progress, 'seek'], [el.volSlider, 'volume']]) {
    slider.addEventListener('pointerdown', (e) => beginDrag(e, kind, slider));
    slider.addEventListener('pointermove', (e) => {
      if (!dragging && kind === 'seek') showTip(fracAt(e, slider));
      else moveDrag(e);
    });
    slider.addEventListener('pointerup', endDrag);
    for (const type of ['pointercancel', 'lostpointercapture']) {
      slider.addEventListener(type, (e) => { if (dragging === kind && e.pointerId === dragPointer) cancelDrag(); });
    }
  }
  el.volume.addEventListener('wheel', (e) => {
    if (!st || !e.deltaY || e.ctrlKey || e.metaKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    setVolume((st.muted ? 0 : st.vol) + (e.deltaY < 0 ? 5 : -5));
  }, { passive: false });

  // ---- Settings menu ----
  function rateLabel(r) { return r === 1 ? 'Normal' : String(r); }
  function qualityValue() {
    if (!st) return '';
    if (st.qMode === 'auto') return st.qLabel ? `Auto (${st.qLabel})` : 'Auto';
    return st.qLabel || 'Auto';
  }
  function ccValue() {
    if (!st || !st.cc) return 'Off';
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
      if (e.key !== 'Enter') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      const button = menuButton();
      onClick();
      if (!menuPage) button.focus();
    });
    return row;
  }
  function head(title) {
    const row = document.createElement('div');
    row.className = 'head';
    row.setAttribute('role', 'menuitem');
    row.setAttribute('aria-label', 'Back to settings');
    row.tabIndex = 0;
    row.appendChild(svgIcon('back'));
    const l = document.createElement('span');
    l.textContent = title;
    row.appendChild(l);
    const back = (e) => { e.stopPropagation(); openMenu('main'); };
    row.addEventListener('click', back);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) back(e); } });
    return row;
  }

  let menuKey = '';
  let parentRow = 0;
  const menuButton = () => menuPage === 'chapters' ? el.chapters : el.settings;
  function markCurrentChapter() {
    for (const [index, row] of [...el.menu.children].entries()) {
      const selected = chapters[index] === activeChapter;
      row.classList.toggle('sel', selected);
      row.setAttribute('aria-checked', String(selected));
    }
  }
  function renderMenu() {
    if (!st || !menuPage) return;
    // Rebuild only when something shown in the menu changed (a rebuild under the pointer loses clicks).
    const key = menuPage === 'chapters' ? 'chapters' :
      JSON.stringify([menuPage, st.rate, st.rates, st.qMode, st.qLabel, st.levels, st.tracks, st.cc]);
    if (key === menuKey) return;
    menuKey = key;
    const rows = [];
    if (menuPage === 'chapters') {
      for (const chapter of chapters) {
        const row = item({ label: chapter.title, onClick: () => { closeMenu(); seek(chapter.t); } });
        row.setAttribute('role', 'menuitemradio');
        const stamp = document.createElement('span');
        stamp.className = 'stamp';
        stamp.textContent = fmt(chapter.t);
        row.prepend(stamp);
        rows.push(row);
      }
    } else if (menuPage === 'main') {
      if (st.tracks.length) rows.push(item({ iconName: 'cc', label: 'Subtitles', value: ccValue(), onClick: () => openMenu('cc') }));
      rows.push(item({ iconName: 'speed', label: 'Playback speed', value: rateLabel(st.rate), onClick: () => openMenu('rate') }));
      if (st.levels.length) rows.push(item({ iconName: 'hd', label: 'Quality', value: qualityValue(), onClick: () => openMenu('quality') }));
    } else if (menuPage === 'rate') {
      rows.push(head('Playback speed'));
      for (const r of (st.rates.length ? st.rates : [1])) {
        rows.push(item({ label: rateLabel(r), opt: true, sel: r === st.rate, onClick: () => { setRate(r); closeMenu(); } }));
      }
    } else if (menuPage === 'quality') {
      rows.push(head('Quality'));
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
      rows.push(head('Subtitles'));
      rows.push(item({ label: 'Off', opt: true, sel: !st.cc, onClick: () => { if (st.cc) toggleCaptions(); closeMenu(); } }));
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
    if (menuPage === 'chapters') markCurrentChapter();
    if (focused >= 0 && rows[focused]) rows[focused].focus();
  }

  function openMenu(name) {
    const back = name === 'main' && menuPage && menuPage !== 'chapters';
    menuButton().setAttribute('aria-expanded', 'false');
    if (menuPage === 'main') parentRow = [...el.menu.children].indexOf(document.activeElement);
    menuPage = name;
    menuKey = '';
    hideTooltip();
    el.menu.classList.toggle('chapter-list', name === 'chapters');
    el.menu.setAttribute('aria-label', name === 'chapters' ? 'Chapters' : 'Settings');
    el.menu.hidden = false;
    renderMenu();
    const first = (back && el.menu.children[parentRow]) || el.menu.querySelector('.item.sel') || el.menu.querySelector('.item');
    first?.focus();
    menuButton().setAttribute('aria-expanded', 'true');
    wake();
  }
  function closeMenu(restoreFocus = false) {
    const button = menuButton();
    menuPage = null;
    el.menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (restoreFocus) button.focus();
    wake();
  }
  el.menu.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !menuPage) return;
    const rows = [...el.menu.children];
    const i = rows.indexOf(document.activeElement);
    switch (e.key) {
      case 'ArrowDown': rows[(i + 1) % rows.length]?.focus(); break;
      case 'ArrowUp': rows[(i + rows.length - 1) % rows.length]?.focus(); break;
      case 'Home': rows[0]?.focus(); break;
      case 'End': rows.at(-1)?.focus(); break;
      case 'ArrowRight': if (menuPage === 'main') rows[i]?.click(); break;
      case 'ArrowLeft': if (menuPage !== 'main' && menuPage !== 'chapters') openMenu('main'); else closeMenu(true); break;
      case 'Escape': closeMenu(true); break;
      case 'Tab': closeMenu(true); return;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
  });
  window.addEventListener('blur', () => {
    if (menuPage) closeMenu();
    cancelDrag();
    hideTooltip();
  });
  document.addEventListener('click', (e) => {
    if (menuPage && !el.menu.contains(e.target) && !el.settings.contains(e.target)) closeMenu();
  });

  // ---- Keyboard (here, and keys forwarded by the YouTube page) ----
  function handleKey(key, shift) {
    if (!st) return false;
    const d = st.d || 0;
    switch (key) {
      case ' ':
        // Space is always play/pause inside the player, even after Escape returns focus
        // to Settings. Enter still activates the focused control or menu option.
        if (menuPage) closeMenu();
        togglePlay(true);
        break;
      case 'k': case 'K': togglePlay(true); break;
      case 'j': case 'J': seek(now() - 10); bezel(null, '- 10 seconds'); break;
      case 'l': case 'L': seek(now() + 10); bezel(null, '+ 10 seconds'); break;
      case 'ArrowLeft': seek(now() - 5); bezel(null, '- 5 seconds'); break;
      case 'ArrowRight': seek(now() + 5); bezel(null, '+ 5 seconds'); break;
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
      case 'Escape': if (dragging) cancelDrag(); else if (menuPage) closeMenu(true); else return false; break;
      default:
        if (/^[0-9]$/.test(key) && d) { seek((d * Number(key)) / 10); break; }
        return false;
    }
    wake();
    return true;
  }
  document.addEventListener('keydown', (e) => {
    if (native || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.repeat && [' ', 'Enter', 'k', 'K', 'm', 'M', 'c', 'C', 'f', 'F', 't', 'T', 'N', 'P'].includes(e.key)) {
      e.preventDefault();
      return;
    }
    if (handleKey(e.key, e.shiftKey)) e.preventDefault();
  });

  // ---- Messages ----
  // The page can restore the native video when the viewer turns this module off mid-playback.
  function reportPlayback() {
    if (![S.PLAYING, S.BUFFERING, S.PAUSED, S.ENDED].includes(st.state) || st.error) return;
    const active = playing();
    const state = { second: Math.floor(st.t), playing: active, vol: st.vol, muted: st.muted, rate: st.rate };
    if (lastPlayback && Object.keys(state).every((key) => lastPlayback[key] === state[key])) return;
    lastPlayback = state;
    toParent({ type: 'playback', id: loadedId, t: st.t, playing: active, vol: st.vol, muted: st.muted, rate: st.rate });
  }

  function seekAndPlay(t) {
    startPaused = false;
    if (!settingsReady) { startAt = t; return; }
    if (native) {
      for (const [func, args] of [['seekTo', [t, true]], ['playVideo', []]]) {
        yt.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args }), YT_ORIGIN);
      }
      return;
    }
    if (!st || st.state === S.UNSTARTED) { pendingSeek = t; return; }
    pendingSeek = null;
    seek(t);
    cmd('play');
  }

  window.addEventListener('message', (e) => {
    if (e.source === yt.contentWindow && e.origin === YT_ORIGIN) {
      let d = e.data;
      if (d?.an === 1 && d.type === 'chapters') {
        if (!native && d.n === String(loadSeq)) receiveChapters(d, false);
        return;
      }
      if (d && d.an === 1 && d.type === 'state') {
        // The previous video's embed can still speak after the next one was asked for: not its turn.
        if (native || d.n !== String(loadSeq)) return;
        clearTimeout(bridgeTimer);
        const prev = st;
        const wasPlaying = playing();
        st = d;
        if (d.state === S.PLAYING) startPaused = false;
        if (pendingRate && d.state === S.PLAYING && d.rates?.includes(pendingRate)) {
          if (d.rate !== pendingRate) cmd('rate', pendingRate);
          pendingRate = null;
        }
        stAt = performance.now();
        if (seekHold && (Date.now() >= seekHold.until || Math.abs(st.t - seekHold.t) <= 1.5)) seekHold = null;
        if (!prev) lastControls = null; // first word from a new embed: tell it whether our controls show
        if (pendingSeek !== null && !d.error) seekAndPlay(pendingSeek);
        watchJump();
        render();
        if (!prev || (!wasPlaying && playing())) wake();
        reportPlayback();
        // The embed cannot play this video (its owner does not allow embedding, an age limit...):
        // hand it back to YouTube's own player, once the error has stayed for a moment.
        errorTicks = d.error ? errorTicks + 1 : 0;
        if (errorTicks === 3) toParent({ type: 'unplayable', id: loadedId });
        // The video just ended: the YouTube page moves on (autoplay, playlists).
        if (prev && prev.id === d.id && prev.state !== S.ENDED && d.state === S.ENDED) toParent({ type: 'ended', id: loadedId });
        return;
      }
      // Without the bridge: YouTube's own embed API messages, only for "ended".
      if (!native) return;
      try { d = typeof d === 'string' ? JSON.parse(d) : d; } catch { return; }
      if (!d || !d.event) return;
      clearInterval(listening);
      const state = d.event === 'onStateChange' ? d.info : d.info?.playerState;
      if (typeof state === 'number') {
        if (state === S.ENDED && !nativeEnded) toParent({ type: 'ended', id: loadedId });
        nativeEnded = state === S.ENDED;
      }
      return;
    }
    if (e.source === window.parent && e.origin === parentOrigin && e.data && e.data.an === 1) {
      const m = e.data;
      if (m.type === 'load') load(m.id, m.t);
      else if (m.type === 'chapters') receiveChapters(m, true);
      else if (m.type === 'drag' && dragging && m.pointerId === dragPointer && Number.isFinite(m.x)) {
        const pointer = { pointerId: m.pointerId, clientX: m.x * window.innerWidth };
        if (m.event === 'pointerup') endDrag(pointer);
        else if (m.event === 'pointermove') moveDrag(pointer);
        else if (m.event === 'pointercancel') cancelDrag();
      }
      else if (m.type === 'page') { page = { ...page, ...m.page }; render(); }
      else if (m.type === 'key') { if (!native) handleKey(m.key, m.shift); }
      else if (m.type === 'seek' && Number.isFinite(m.t)) seekAndPlay(Math.max(0, m.t));
    }
  });

  // A new choice in the popup applies to the video that is playing.
  api.storage.onChanged.addListener(async (_c, area) => {
    if (area !== 'local') return;
    const s = await getSettings();
    ccPref = s.ytCaptions || 'off'; // also from other tabs; used by the next video
    if (volTimer === null) volPref = s.ytVolume === null ? null : { vol: s.ytVolume, muted: !!s.ytMuted };
    const next = qualityOf(s);
    if (next === quality) return;
    quality = next;
    cmd('forceQuality', quality);
  });

  getSettings().then((s) => {
    quality = qualityOf(s);
    ccPref = s.ytCaptions || 'off';
    if (ccPref !== 'off') lastLang = ccPref;
    if (params.has('vol')) volPref = { vol: clamp(Number(params.get('vol')), 0, 100), muted: params.get('muted') === '1' };
    else if (s.ytVolume !== null) volPref = { vol: s.ytVolume, muted: !!s.ytMuted };
    settingsReady = true;
    load(loadedId, startAt, startPaused);
  });
})();
