// YouTube module. On watch pages it covers YouTube's own player with our player page
// (player/player.html), which plays the same video in YouTube's embedded player, where the
// pre-roll and mid-roll ads of the main site are not shown. YouTube's own player stays on the page
// but is kept paused, so the site keeps working normally and does not see any blocked requests.
(() => {
  if (window.top !== window) return;
  const { api, getSettings, hostMatches } = globalThis.AdNone;
  const root = document.documentElement;
  const PLAYER_URL = api.runtime.getURL('player/player.html');
  const PLAYER_ORIGIN = new URL(PLAYER_URL).origin;

  let settings = null;
  let wrap = null;
  let frame = null;
  let current = null; // latest watch URL, including changes while player.html is still loading
  let loaded = null;  // what player.html has actually been asked to play
  let pendingSeek = null;
  let playback = null;
  let nativeVisit = null; // only for a live handoff, never persisted across pages
  let dragPointer = null;
  let placement = null;
  let lastPage = '';
  // Videos our player cannot play (embedding not allowed by the owner, age limits): for these we
  // step aside and YouTube's own player plays them.
  const nativeOnly = new Set();
  let resumedNative = null;
  let pendingNative = null;
  const NATIVE_ONCE = 'adnone.nativeOnce';
  let reopened = null;
  let reopenedAudio = null;
  let localFallback = null;
  // A fresh watch page can load the requested segment even when both existing
  // players have stopped receiving data. Consume this tab's request exactly once.
  try {
    const saved = sessionStorage.getItem(NATIVE_ONCE);
    if (saved) {
      sessionStorage.removeItem(NATIVE_ONCE);
      const request = JSON.parse(saved);
      const video = currentVideo();
      if (video && request.id === video.id && request.t === video.t && request.until > Date.now()) {
        reopened = request.id;
        reopenedAudio = request.audio;
      }
    }
  } catch { /* site storage may be disabled */ }

  function reopenNative(t) {
    if (!Number.isSafeInteger(t) || t <= 0) return;
    const url = new URL(location.href);
    url.searchParams.set('t', t + 's');
    try {
      const audio = { vol: playback?.vol, muted: playback?.muted };
      sessionStorage.setItem(NATIVE_ONCE, JSON.stringify({ id: current.id, t, audio, until: Date.now() + 60000 }));
      location.replace(url.href);
    } catch {
      // Private browsing may deny session storage. Never risk a reload loop.
      playback = { ...playback, t, playing: true };
      localFallback = current.id;
      tick();
    }
  }

  function parseTime(t) {
    if (!t) return null;
    const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
    if (!m) return null;
    const seconds = (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
    return Number.isSafeInteger(seconds) ? seconds : null;
  }

  function currentVideo(u = new URL(location.href)) {
    let id = null;
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/live\/([\w-]{11})\/?$/);
      if (m) id = m[1];
    }
    if (!id || !/^[\w-]{11}$/.test(id)) return null;
    return { id, t: parseTime(u.searchParams.get('t')) ?? 0, list: u.searchParams.get('list') };
  }

  function nativeVideos() {
    return document.querySelectorAll('#movie_player video');
  }

  const nativeVideo = () => document.querySelector('#movie_player video.html5-main-video') || document.querySelector('#movie_player video');

  function takeBack(video) {
    const visit = nativeVisit;
    nativeVisit = null;
    if (visit?.id !== video.id) return null;
    const v = nativeVideo();
    // The viewer may have scrubbed or paused in YouTube while AdNone was off.
    // Never use an ad's position or a live broadcast's time as a movie timestamp.
    if (!v || v.ended || !Number.isFinite(v.duration) || v.duration <= 0 ||
        document.querySelector('#movie_player.ad-showing')) return visit.state;
    return { t: v.currentTime, playing: !v.paused, vol: Math.round(v.volume * 100), muted: v.muted, rate: v.playbackRate };
  }

  function pauseNative() {
    for (const v of nativeVideos()) {
      if (v.paused) continue;
      playback ??= { playing: true };
      v.pause();
    }
  }

  // Only once our player page has loaded: before that the frame is still about:blank (Firefox
  // reports a message sent to it as an error).
  let frameReady = false;
  function send(msg) {
    if (frame && frameReady && frame.contentWindow) frame.contentWindow.postMessage({ an: 1, ...msg }, PLAYER_ORIGIN);
  }

  // The expanded chapter panel contains the complete list even when closed. The description
  // carousel repeats the first few entries and each item has two links. Read one per row.
  const CHAPTER_LIST = 'ytd-engagement-panel-section-list-renderer[target-id^="engagement-panel-macro-markers-"]'
    + '[target-id$="-chapters"] ytd-macro-markers-list-renderer';
  let chapterSource = null;
  let chapterObserver = null;
  let nextChapterCheck = 0;
  let lastChapters = '';

  function resetChapters() {
    chapterObserver?.disconnect();
    chapterSource = null;
    nextChapterCheck = 0;
    lastChapters = '';
  }

  function readChapters(list) {
    const chapters = [];
    for (const row of list.querySelectorAll('ytd-macro-markers-list-item-renderer')) {
      const link = row.querySelector('a#endpoint[href]');
      const title = row.querySelector('h3.macro-markers, #details h3')?.textContent.trim();
      if (!link || !title) return null;
      let u;
      try { u = new URL(link.href); } catch { return null; }
      // The old panel can outlive a navigation, and YouTube can reuse it one row at a time.
      if (u.origin !== location.origin || currentVideo(u)?.id !== current.id) return null;
      const t = u.searchParams.has('t') ? parseTime(u.searchParams.get('t')) : 0;
      if (t === null || (!chapters.length && t !== 0) || t < chapters.at(-1)?.t) return null;
      if (t !== chapters.at(-1)?.t) chapters.push({ t, title });
    }
    return chapters.length > 1 ? chapters : null;
  }

  function sendChapters() {
    if (!frameReady || chapterSource?.isConnected || Date.now() < nextChapterCheck) return;
    chapterObserver?.disconnect();
    nextChapterCheck = Date.now() + 1500; // the panel can arrive after yt-navigate-finish
    for (const list of document.querySelectorAll(CHAPTER_LIST)) {
      const chapters = readChapters(list);
      if (!chapters) continue;
      // Once found, only changes inside this list or replacement of the list require another read.
      chapterSource = list;
      chapterObserver ??= new MutationObserver(() => { chapterSource = null; nextChapterCheck = 0; });
      chapterObserver.observe(list, { childList: true, subtree: true, characterData: true, attributeFilter: ['href'] });
      const signature = JSON.stringify(chapters);
      if (signature !== lastChapters) {
        lastChapters = signature;
        send({ type: 'chapters', id: current.id, chapters });
      }
      return;
    }
  }

  function showPlayer(video) {
    const host = document.querySelector('#movie_player');
    if (!host || !document.body) {
      if (current && current.id !== video.id) hidePlayer();
      return; // player not built yet; next tick will retry
    }
    if (current?.id !== video.id) {
      playback = dragPointer = null;
      resetChapters();
    }
    if (current?.id !== video.id || current.t !== video.t) pendingSeek = null;
    current = video;
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'adnone-player';
      frame = document.createElement('iframe');
      frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
      frame.allowFullscreen = true;
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.title = 'AdNone video player';
      frame.addEventListener('load', (e) => {
        if (e.target !== frame) return; // a previous frame was removed while loading
        frameReady = true;
        loaded = video; // the URL used for the initial navigation
        lastPage = '';
        resetChapters();
        tick(); // the viewer may already have moved on, even more than once
      });
      playback = takeBack(video);
      const q = new URLSearchParams({ v: video.id, t: String(playback?.t ?? video.t), origin: location.origin });
      if (playback?.playing === false) q.set('paused', '1');
      if (Number.isFinite(playback?.vol)) {
        q.set('vol', String(playback.vol));
        q.set('muted', playback.muted ? '1' : '0');
      }
      if (playback?.rate) q.set('rate', String(playback.rate));
      frame.src = `${PLAYER_URL}?${q}`; // before insertion: no about:blank load first
      wrap.appendChild(frame);
    }
    // YouTube moves its player around the page (theater mode, layout changes, hover) and moving an
    // iframe reloads it. So ours lives directly in <body> and follows the player's position instead.
    if (!wrap.isConnected) {
      frameReady = false;
      document.body.appendChild(wrap);
      if (placement === null) placement = requestAnimationFrame(place);
    }
    if (frameReady) {
      const t = pendingSeek ?? video.t;
      if (video.id !== loaded.id) send({ type: 'load', id: video.id, t });
      else if (pendingSeek !== null || video.t !== loaded.t) send({ type: 'seek', t });
      loaded = video;
      pendingSeek = null;
    }
    root.toggleAttribute('data-an-yt', true);
    pauseNative();
  }

  let placed = '';
  function place() {
    if (!wrap) return;
    placement = requestAnimationFrame(place);
    if (document.fullscreenElement === wrap) return;
    const host = document.querySelector('#movie_player');
    const r = host ? host.getBoundingClientRect() : null;
    const pos = r && r.width && r.height
      ? `${r.left + scrollX},${r.top + scrollY},${r.width},${r.height}`
      : 'none';
    if (pos === placed) return;
    placed = pos;
    if (pos === 'none') {
      wrap.style.display = 'none';
      return;
    }
    wrap.style.display = '';
    wrap.style.left = `${r.left + scrollX}px`;
    wrap.style.top = `${r.top + scrollY}px`;
    wrap.style.width = `${r.width}px`;
    wrap.style.height = `${r.height}px`;
  }

  function positionNative(v, state) {
    if (!v || document.querySelector('#movie_player.ad-showing') || !(v.duration > 0)) return false;
    if (!Number.isFinite(v.duration)) return true; // live streams have their own clock
    if (state.rate >= 0.25 && state.rate <= 4) v.playbackRate = state.rate;
    if (Number.isFinite(state.t) && state.t >= 0 && state.t <= v.duration) v.currentTime = state.t;
    return true;
  }

  // Hand back to YouTube after an embed error, or when the viewer disables the module.
  function resumeNative(state) {
    const v = nativeVideo();
    if (!v) return false;
    if (typeof state?.muted === 'boolean') v.muted = state.muted;
    if (Number.isFinite(state?.vol)) v.volume = Math.max(0, Math.min(1, state.vol / 100));
    // Wait for the movie rather than applying a chapter timestamp to a pre-roll.
    if (state && !positionNative(v, state) && state.t > 0) pendingNative = { id: currentVideo()?.id, state };
    if (state?.playing !== false) v.play()?.catch(() => {}); // autoplay refused: the viewer presses play
    return true;
  }

  function hidePlayer() {
    if (wrap && document.fullscreenElement === wrap) document.exitFullscreen().catch(() => {});
    if (wrap) wrap.remove();
    if (placement !== null) cancelAnimationFrame(placement);
    placement = null;
    lastPage = '';
    resetChapters();
    wrap = null;
    frame = null;
    placed = '';
    current = loaded = null;
    pendingSeek = playback = dragPointer = null;
    frameReady = false;
    root.removeAttribute('data-an-yt');
  }

  // YouTube's own player buttons stay on the page (hidden): our controls use them for theater
  // mode, next/previous and autoplay, so YouTube keeps doing what it normally does.
  const nativeBtn = (sel) => document.querySelector(`#movie_player ${sel}`);
  const enabledButton = (b) => !!b && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
  // YouTube sometimes hides a working navigation link when it collapses its own controls.
  const canNavigate = (b) => enabledButton(b) && (!!b.getAttribute('href') || (!b.hidden && getComputedStyle(b).display !== 'none'));

  function pageState() {
    const flexy = document.querySelector('ytd-watch-flexy');
    const auto = nativeBtn('.ytp-autonav-toggle-button');
    return {
      theater: !!flexy && flexy.hasAttribute('theater'),
      fs: !!wrap && document.fullscreenElement === wrap,
      autoplay: !!auto && auto.getAttribute('aria-checked') === 'true',
      hasAutoplay: !!auto && !current?.list,
      hasNext: canNavigate(nativeBtn('.ytp-next-button')),
      hasPrev: !!current?.list && canNavigate(nativeBtn('.ytp-prev-button')),
    };
  }

  function sendPage() {
    if (!frameReady) return;
    const s = JSON.stringify(pageState());
    if (s === lastPage) return;
    lastPage = s;
    send({ type: 'page', page: JSON.parse(s) });
  }

  function onAction(name) {
    if (name === 'fullscreen') {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else if (wrap) wrap.requestFullscreen().catch(() => {});
    } else {
      const sel = { theater: '.ytp-size-button', next: '.ytp-next-button', prev: '.ytp-prev-button', autoplay: '.ytp-autonav-toggle-button' }[name];
      const b = sel && nativeBtn(sel);
      if (enabledButton(b)) b.click();
    }
    setTimeout(sendPage, 50);
  }

  function playNext() {
    const autoplayOn = nativeBtn('.ytp-autonav-toggle-button')?.getAttribute('aria-checked') === 'true';
    if (current.list || autoplayOn) onAction('next');
  }

  function tick() {
    if (!settings) return;
    // Off everywhere, or "Blocca su questo sito" turned off on YouTube: leave YouTube as it is.
    const on = settings.enabled && !hostMatches(location.hostname, settings.allowlist);
    root.toggleAttribute('data-an-noshorts', on && settings.hideShorts);
    // Let YouTube handle consent. An autoplaying embed behind this dialog is audible
    // but cannot be reached with the mouse, and it would take keyboard shortcuts too.
    const consent = document.querySelector('ytd-consent-bump-v2-lightbox');
    if (consent && consent.contains(document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2))) {
      if (wrap) hidePlayer();
      return;
    }
    const video = currentVideo();
    const enabled = on && settings.ytPlayer;
    if (reopened && reopened !== video?.id) reopened = reopenedAudio = null;
    if (reopened) return; // let YouTube itself handle the start time, including pre-rolls
    if (localFallback && localFallback !== video?.id) localFallback = null;
    const useNative = video && (nativeOnly.has(video.id) || localFallback === video.id);
    if (pendingNative && (!video || pendingNative.id !== video.id || (enabled && !useNative)
        || positionNative(nativeVideo(), pendingNative.state))) pendingNative = null;
    if (nativeVisit && nativeVisit.id !== video?.id) nativeVisit = null;
    if (enabled && useNative) {
      // An embed can fail mid-video too, for example when loading a different chapter.
      const state = video.id === current?.id && playback?.t > 0 ? playback : null;
      if (wrap) hidePlayer();
      if (resumedNative !== video.id && resumeNative(state)) resumedNative = video.id;
      return;
    }
    resumedNative = null;
    if (enabled && video) {
      showPlayer(video);
      sendPage();
      sendChapters();
    } else {
      if (wrap) {
        const state = video?.id === current.id ? playback : null;
        hidePlayer();
        if (state) resumeNative(state);
        if (video) nativeVisit = { id: video.id, state };
      }
      if (video && !nativeVisit) nativeVisit = { id: video.id, state: null };
    }
  }

  // YouTube restarts its own player on navigation, autoplay and ads: stop it straight away.
  document.addEventListener('play', (e) => {
    if (reopenedAudio && currentVideo()?.id === reopened && e.target instanceof HTMLVideoElement && e.target.closest('#movie_player')) {
      if (reopenedAudio.muted === true) e.target.muted = true;
      if (Number.isFinite(reopenedAudio.vol)) e.target.volume = Math.max(0, Math.min(1, reopenedAudio.vol / 100));
      reopenedAudio = null;
    }
    if (root.hasAttribute('data-an-yt') && e.target instanceof HTMLVideoElement && e.target.closest('#movie_player')) {
      playback ??= { playing: true };
      e.target.pause();
    }
  }, true);

  window.addEventListener('message', (e) => {
    if (e.origin !== PLAYER_ORIGIN || !frame || e.source !== frame.contentWindow) return;
    const d = e.data;
    if (!d || d.an !== 1 || currentVideo()?.id !== current.id) return;
    if (d.type === 'action' && typeof d.name === 'string') { onAction(d.name); return; }
    if (d.id !== current.id) return;
    if (d.type === 'resume-native') reopenNative(d.t);
    else if (d.type === 'ended') playNext();
    else if (d.type === 'drag') dragPointer = Number.isInteger(d.pointerId) ? d.pointerId : null;
    else if (d.type === 'unplayable') { nativeOnly.add(d.id); tick(); }
    else if (d.type === 'playback') playback = { playing: d.playing, t: d.t, vol: d.vol, muted: d.muted, rate: d.rate };
  });

  // Chrome can route the rest of a captured drag to the outer page as soon as the
  // pointer leaves the iframe. Send the horizontal position in frame coordinates.
  function outsideDrag(e) {
    if (!frameReady || !frame || !e.isTrusted) return;
    // A very fast release can arrive before the frame's drag-start message.
    if (e.pointerId !== dragPointer && !(e.type === 'pointerup' && document.activeElement === frame)) return;
    if (e.type === 'pointermove' && !(e.buttons & 1)) return;
    const r = frame.getBoundingClientRect();
    if (!r.width) return;
    send({ type: 'drag', event: e.type, pointerId: e.pointerId, x: (e.clientX - r.left) / r.width });
    if (e.type !== 'pointermove') dragPointer = null;
  }
  for (const type of ['pointermove', 'pointerup', 'pointercancel']) window.addEventListener(type, outsideDrag, true);

  // Keyboard shortcuts on the YouTube page go to our player instead of YouTube's (paused) one.
  const FORWARD = new Set([' ', 'k', 'K', 'j', 'J', 'l', 'L', 'm', 'M', 'c', 'C', '<', '>', ',', '.', 'Home', 'End',
    'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
  const TOGGLES = new Set([' ', 'k', 'K', 'm', 'M', 'c', 'C']);
  const WIDGETS = 'input, textarea, select, [contenteditable], dialog, tp-yt-paper-dialog, tp-yt-iron-dropdown, '
    + '[role="dialog"], [role="alertdialog"], [role="menu"], [role^="menuitem"], [role="listbox"], '
    + '[role="textbox"], [role="combobox"], [role="searchbox"], [role="slider"], [role="spinbutton"], '
    + '[role="tablist"], [role="radiogroup"], [role="checkbox"], [role="switch"]';
  function pageOwnsKeyboard(e) {
    // Include shadow hosts: a custom control's innermost child need not have a role of its own.
    for (const node of e.composedPath()) {
      if (!(node instanceof Element)) continue;
      if (node.isContentEditable || node.matches(WIDGETS)) return true;
      if (e.key === ' ' && node.matches('button, a, [role="button"], tp-yt-paper-item')) return true;
    }
    // Some menus keep focus on the opener, or on <body>, while handling arrows themselves.
    for (const popup of document.querySelectorAll('dialog:modal, [aria-modal="true"], tp-yt-paper-dialog, ytd-menu-popup-renderer')) {
      if (popup.getAttribute('aria-hidden') !== 'true' && popup.getClientRects().length && getComputedStyle(popup).visibility === 'visible') return true;
    }
    return false;
  }
  window.addEventListener('keydown', (e) => {
    if (!frame || !root.hasAttribute('data-an-yt') || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    let action;
    if (e.key === 'f' || e.key === 'F') action = 'fullscreen';
    else if (e.key === 't' || e.key === 'T') action = 'theater';
    else if (e.shiftKey && e.key === 'N') action = 'next';
    else if (e.shiftKey && e.key === 'P') action = 'prev';
    else if (!FORWARD.has(e.key)) return;
    if (pageOwnsKeyboard(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat && (action || TOGGLES.has(e.key))) return;
    if (!action) send({ type: 'key', key: e.key, shift: e.shiftKey });
    else if (action !== 'theater' || document.fullscreenElement !== wrap) onAction(action);
  }, true);

  // Timestamps in the description and comments (links to this same video with &t=) seek our player.
  document.addEventListener('click', (e) => {
    if (!frame || !root.hasAttribute('data-an-yt') || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const a = e.target instanceof Element && e.target.closest('a[href*="t="]');
    if (!a || (a.target && a.target.toLowerCase() !== '_self') || a.hasAttribute('download')) return;
    let u;
    try { u = new URL(a.href, location.href); } catch { return; }
    if (u.origin !== location.origin || currentVideo(u)?.id !== current.id) return;
    // A linked comment or playlist entry can include a timestamp too. Preserve its navigation.
    if (u.searchParams.has('lc') || (u.searchParams.has('list') && u.searchParams.get('list') !== current.list)
        || (u.searchParams.has('index') && u.searchParams.get('index') !== new URL(location.href).searchParams.get('index'))) return;
    const t = parseTime(u.searchParams.get('t'));
    if (t === null) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (frameReady) send({ type: 'seek', t });
    else pendingSeek = t;
    wrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, true);

  document.addEventListener('fullscreenchange', sendPage);

  document.addEventListener('yt-navigate-finish', tick);
  setInterval(tick, 250);

  let settingsVersion = 0;
  async function refreshSettings() {
    const version = ++settingsVersion;
    const next = await getSettings();
    if (version !== settingsVersion) return;
    settings = next;
    tick();
  }
  api.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && ['enabled', 'allowlist', 'ytPlayer', 'hideShorts'].some((key) => key in changes)) return refreshSettings();
  });
  refreshSettings();
})();
