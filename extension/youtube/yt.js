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
  let currentId = null;
  let lastPage = '';
  // Videos our player cannot play (embedding not allowed by the owner, age limits): for these we
  // step aside and YouTube's own player plays them.
  const nativeOnly = new Set();
  let resumedNative = null;

  function parseTime(t) {
    if (!t) return 0;
    if (/^\d+s?$/.test(t)) return parseInt(t, 10);
    const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
    return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
  }

  function currentVideo() {
    const u = new URL(location.href);
    let id = null;
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/live\/([\w-]{11})/);
      if (m) id = m[1];
    }
    if (!id || !/^[\w-]{11}$/.test(id)) return null;
    return { id, t: parseTime(u.searchParams.get('t')), list: u.searchParams.get('list') };
  }

  function nativeVideos() {
    return document.querySelectorAll('#movie_player video, video.html5-main-video');
  }

  function pauseNative() {
    for (const v of nativeVideos()) if (!v.paused) v.pause();
  }

  // Only once our player page has loaded: before that the frame is still about:blank (Firefox
  // reports a message sent to it as an error).
  let frameReady = false;
  function send(msg) {
    if (frame && frameReady && frame.contentWindow) frame.contentWindow.postMessage({ an: 1, ...msg }, PLAYER_ORIGIN);
  }

  function showPlayer(video) {
    const host = document.querySelector('#movie_player');
    if (!host) return; // player not built yet; next tick will retry
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'adnone-player';
      frame = document.createElement('iframe');
      frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
      frame.allowFullscreen = true;
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      frameReady = false;
      frame.addEventListener('load', () => { frameReady = true; lastPage = ''; sendPage(); });
      wrap.appendChild(frame);
    }
    if (video.id !== currentId) {
      if (!frame.src) {
        const q = new URLSearchParams({ v: video.id, t: String(video.t), origin: location.origin });
        frame.src = `${PLAYER_URL}?${q}`; // before the frame is in the page: no about:blank load first
      } else {
        send({ type: 'load', id: video.id, t: video.t });
      }
      currentId = video.id;
    }
    // YouTube moves its player around the page (theater mode, layout changes, hover) and moving an
    // iframe reloads it. So ours lives directly in <body> and follows the player's position instead.
    if (!wrap.isConnected) {
      document.body.appendChild(wrap);
      requestAnimationFrame(place);
    }
    sendPage();
    root.setAttribute('data-an-yt', '');
    pauseNative();
  }

  let placed = '';
  function place() {
    if (!wrap) return;
    requestAnimationFrame(place);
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

  // Our player is gone for a video it could not play: start YouTube's own, which we had paused.
  function resumeNative(id) {
    if (resumedNative === id) return;
    for (const v of nativeVideos()) {
      resumedNative = id;
      const playing = v.play();
      if (playing && playing.catch) playing.catch(() => {}); // autoplay refused: the viewer presses play
      break;
    }
  }

  function hidePlayer() {
    if (wrap && document.fullscreenElement === wrap) document.exitFullscreen().catch(() => {});
    if (wrap) wrap.remove();
    lastPage = '';
    wrap = null;
    frame = null;
    placed = '';
    currentId = null;
    root.removeAttribute('data-an-yt');
  }

  // YouTube's own player buttons stay on the page (hidden): our controls use them for theater
  // mode, next/previous and autoplay, so YouTube keeps doing what it normally does.
  const nativeBtn = (sel) => document.querySelector(`#movie_player ${sel}`);
  const shown = (b) => !!b && getComputedStyle(b).display !== 'none' && b.getAttribute('aria-disabled') !== 'true';

  function pageState() {
    const flexy = document.querySelector('ytd-watch-flexy');
    const auto = nativeBtn('.ytp-autonav-toggle-button');
    const video = currentVideo();
    return {
      theater: !!flexy && flexy.hasAttribute('theater'),
      fs: !!wrap && document.fullscreenElement === wrap,
      autoplay: !!auto && auto.getAttribute('aria-checked') === 'true',
      hasAutoplay: !!auto && !(video && video.list),
      hasNext: shown(nativeBtn('.ytp-next-button')),
      hasPrev: !!(video && video.list) && shown(nativeBtn('.ytp-prev-button')),
    };
  }

  function sendPage() {
    if (!frame) return;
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
      if (b) b.click();
    }
    setTimeout(sendPage, 50);
  }

  function playNext() {
    const video = currentVideo();
    const autoplayOn = document.querySelector('.ytp-autonav-toggle-button[aria-checked="true"]');
    if (!video || (!video.list && !autoplayOn)) return;
    const next = document.querySelector('#movie_player .ytp-next-button');
    if (next) next.click();
  }

  function tick() {
    if (!settings) return;
    // Off everywhere, or "Blocca su questo sito" turned off on YouTube: leave YouTube as it is.
    const on = settings.enabled && !hostMatches(location.hostname.replace(/^www\./, ''), settings.allowlist);
    root.toggleAttribute('data-an-noshorts', on && settings.hideShorts);
    const video = on && settings.ytPlayer ? currentVideo() : null;
    if (video && !nativeOnly.has(video.id)) showPlayer(video);
    else {
      hidePlayer();
      if (video) resumeNative(video.id);
    }
    if (wrap) sendPage();
  }

  // YouTube restarts its own player on navigation, autoplay and ads: stop it straight away.
  document.addEventListener('play', (e) => {
    if (root.hasAttribute('data-an-yt') && e.target instanceof HTMLVideoElement && e.target.closest('#movie_player')) {
      e.target.pause();
    }
  }, true);

  window.addEventListener('message', (e) => {
    if (e.origin !== PLAYER_ORIGIN || !frame || e.source !== frame.contentWindow) return;
    const d = e.data;
    if (!d || d.an !== 1) return;
    if (d.type === 'ended') playNext();
    else if (d.type === 'unplayable' && d.id === currentId) { nativeOnly.add(d.id); tick(); }
    else if (d.type === 'action' && typeof d.name === 'string') onAction(d.name);
  });

  // Keyboard shortcuts on the YouTube page go to our player instead of YouTube's (paused) one.
  const FORWARD = new Set([' ', 'k', 'K', 'j', 'J', 'l', 'L', 'm', 'M', 'c', 'C', '<', '>', ',', '.', 'Home', 'End',
    'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
  window.addEventListener('keydown', (e) => {
    if (!frame || !root.hasAttribute('data-an-yt') || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.composedPath()[0];
    if (t instanceof Element && (t.isContentEditable || t.closest('input, textarea, select, [contenteditable]'))) return;
    if (e.key === ' ' && t instanceof Element && t.closest('button, a, [role="button"], tp-yt-paper-item')) return;
    if (e.key === 'f' || e.key === 'F') onAction('fullscreen');
    else if (e.key === 't' || e.key === 'T') { if (document.fullscreenElement !== wrap) onAction('theater'); }
    else if (e.shiftKey && e.key === 'N') onAction('next');
    else if (e.shiftKey && e.key === 'P') onAction('prev');
    else if (FORWARD.has(e.key)) send({ type: 'key', key: e.key, shift: e.shiftKey });
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);

  // Timestamps in the description and comments (links to this same video with &t=) seek our player.
  document.addEventListener('click', (e) => {
    if (!frame || !root.hasAttribute('data-an-yt') || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const a = e.target instanceof Element && e.target.closest('a[href*="t="]');
    if (!a) return;
    let u;
    try { u = new URL(a.href, location.href); } catch { return; }
    if (u.pathname !== '/watch' || u.searchParams.get('v') !== currentId || !u.searchParams.has('t')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    send({ type: 'seek', t: parseTime(u.searchParams.get('t')) });
    wrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, true);

  document.addEventListener('fullscreenchange', sendPage);

  document.addEventListener('yt-navigate-finish', tick);
  setInterval(tick, 250);

  getSettings().then((s) => { settings = s; tick(); });
  api.storage.onChanged.addListener(async (_c, area) => {
    if (area !== 'local') return;
    settings = await getSettings();
    tick();
  });
})();
