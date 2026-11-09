// YouTube module. On watch pages it covers YouTube's own player with our player page
// (player/player.html), which plays the same video in YouTube's embedded player, where the
// pre-roll and mid-roll ads of the main site are not shown. YouTube's own player stays on the page
// but is kept paused, so the site keeps working normally and does not see any blocked requests.
(() => {
  if (window.top !== window) return;
  const { api, getSettings } = globalThis.AdNone;
  const root = document.documentElement;
  const PLAYER_URL = api.runtime.getURL('player/player.html');
  const PLAYER_ORIGIN = new URL(PLAYER_URL).origin;

  let settings = null;
  let wrap = null;
  let frame = null;
  let currentId = null;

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

  function send(msg) {
    if (frame && frame.contentWindow) frame.contentWindow.postMessage({ an: 1, ...msg }, PLAYER_ORIGIN);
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
      wrap.appendChild(frame);
    }
    if (wrap.parentElement !== host) host.appendChild(wrap);
    if (video.id !== currentId) {
      if (!frame.src) {
        const q = new URLSearchParams({ v: video.id, t: String(video.t), origin: location.origin });
        frame.src = `${PLAYER_URL}?${q}`;
      } else {
        send({ type: 'load', id: video.id, t: video.t });
      }
      currentId = video.id;
    }
    root.setAttribute('data-an-yt', '');
    pauseNative();
  }

  function hidePlayer() {
    if (wrap) wrap.remove();
    wrap = null;
    frame = null;
    currentId = null;
    root.removeAttribute('data-an-yt');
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
    root.toggleAttribute('data-an-noshorts', settings.enabled && settings.hideShorts);
    const video = settings.enabled && settings.ytPlayer ? currentVideo() : null;
    if (video) showPlayer(video); else hidePlayer();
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
  });

  document.addEventListener('yt-navigate-finish', tick);
  setInterval(tick, 250);

  getSettings().then((s) => { settings = s; tick(); });
  api.storage.onChanged.addListener(async (_c, area) => {
    if (area !== 'local') return;
    settings = await getSettings();
    tick();
  });
})();
