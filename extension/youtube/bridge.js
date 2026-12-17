// Runs in the page world of YouTube's embedded player, only when our player page (player/player.html)
// loaded it. The embed is loaded without its own controls; our page draws YouTube-style controls on
// top of it. This bridge reports the player state to our page and runs the commands it sends, using
// the player's own methods (the same ones YouTube's controls and quality menu use).
(() => {
  const params = new URLSearchParams(location.search);
  // A slow or broken bridge can cause a second load with native controls. Leave those intact.
  if (params.get('an_embed') !== '1' || params.get('controls') === '1' || window.parent === window) return;
  // Only for our player page: an extension page. Another site adding an_embed=1 to an embed gets
  // nothing (where the browser tells us the parent's origin; commands are checked in any case).
  const EXTENSION = /^(chrome-extension|moz-extension|safari-web-extension):\/\//;
  const ancestors = location.ancestorOrigins;
  if (ancestors && ancestors.length && !EXTENSION.test(ancestors[0])) return;
  const parentOrigin = ancestors && ancestors.length ? ancestors[0] : '*';
  const root = document.documentElement;
  root.classList.add('an-embed');

  // Our page draws the controls, so what is left of the embed's own UI goes. A constructed style
  // sheet is used because the embed's CSP does not apply to it and it needs no extension URL.
  const CSS = `
html.an-embed :is(
  .ytp-chrome-top,
  .ytp-chrome-bottom,
  .ytp-gradient-top,
  .ytp-gradient-bottom,
  .ytp-large-play-button,
  .ytp-pause-overlay,
  .ytp-pause-overlay-container,
  .ytp-watermark,
  .ytp-youtube-button,
  .ytp-ce-element,
  .ytp-cards-teaser,
  .ytp-cards-button,
  .ytp-paid-content-overlay,
  .ytp-impression-link,
  .ytp-contextmenu,
  .ytp-bezel,
  .ytp-bezel-text-wrapper,
  .iv-branding,
  .html5-endscreen,
  .videowall-endscreen,
  /* YouTube's newer embed UI: on a seek or pause it shows its own title, channel, avatar, paid
     promotion note, play button and shade, in a layer of its own next to the player. Its buffering
     spinner goes with it; the player's own spinner replaces it. */
  .ytPlayerControlsContainerHost,
  ytm-custom-control,
  ytm-paid-content-overlay-renderer,
  embedded-player-video-details
) {
  display: none !important;
}

html.an-embed .ytp-caption-window-container {
  transition: transform 0.25s cubic-bezier(0.4, 0, 1, 1);
}
html.an-embed.an-ctl .ytp-caption-window-container {
  transform: translateY(-52px);
}
/* Captions turned off in our player: the embed turns them back on by itself (at the start, when
   playback resumes, after every seek); hide them so they never flash, while the module is unloaded. */
html.an-embed.an-cc-off .ytp-caption-window-container {
  display: none !important;
}
`;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  const adopt = () => {
    if (!document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  };
  adopt();

  // Highest first, as YouTube lists them. large = 480p, medium = 360p, small = 240p, tiny = 144p.
  const ORDER = ['highres', 'hd2880', 'hd2160', 'hd1440', 'hd1080', 'hd720', 'large', 'medium', 'small', 'tiny'];
  const LABEL = { highres: '4320p', hd2880: '2880p', hd2160: '2160p', hd1440: '1440p', hd1080: '1080p', hd720: '720p', large: '480p', medium: '360p', small: '240p', tiny: '144p' };

  let forced = params.get('an_q') || 'auto'; // quality chosen in the popup ('auto', 'max' or a label)
  let qMode = 'auto';                         // what the viewer sees selected in the quality menu
  let doneFor = null;                         // video id the popup quality was applied to

  // Captions follow the viewer's last choice ('off' or 'language|kind'). The embed turns them on by
  // itself when the video's language differs from the browser's, picking any track (even Japanese),
  // at the start and again when playback resumes: so the choice is kept applied. The viewer changes
  // it only through our controls, which update it here.
  let ccPref = params.get('an_cc') || 'off';
  let ccLast = 0;
  let ccTimer = null;
  const markCaptionsOff = () => root.classList.toggle('an-cc-off', ccPref === 'off');
  markCaptionsOff();

  // Volume: the embed forgets it from one video to the next (each video is a new embed), so our
  // page passes the viewer's last volume and it is applied as the player starts.
  const volParam = params.get('an_vol');
  let volPref = volParam !== null && volParam !== '' && Number.isFinite(Number(volParam))
    ? { vol: Math.max(0, Math.min(100, Math.round(Number(volParam)))), muted: params.get('an_m') === '1' }
    : null;
  function applyVolume(p) {
    if (!volPref) return;
    call(p, 'setVolume', volPref.vol);
    if (volPref.muted) call(p, 'mute'); // never unmute here: that is the browser's and the viewer's call
    const started = call(p, 'getPlayerState') !== -1;
    if (started && call(p, 'getVolume') === volPref.vol && (!volPref.muted || call(p, 'isMuted'))) volPref = null;
  }

  const player = () => {
    const p = document.getElementById('movie_player');
    return p && typeof p.getPlayerState === 'function' ? p : null;
  };
  const call = (p, fn, ...args) => (typeof p[fn] === 'function' ? p[fn](...args) : undefined);
  const videoId = (p) => (call(p, 'getVideoData') || {}).video_id || '';

  function pickQuality(levels, target) {
    const list = levels.filter((l) => ORDER.includes(l));
    if (!list.length) return null;
    if (target === 'max') return list[0];
    const cap = ORDER.indexOf(target);
    if (cap < 0) return null;
    // The chosen quality, or the best one below it when the video does not have it.
    return list.find((l) => ORDER.indexOf(l) >= cap) || list[list.length - 1];
  }

  function setQuality(p, q) {
    if (q === 'auto') {
      call(p, 'setPlaybackQualityRange', 'auto', 'auto');
      return true;
    }
    call(p, 'setPlaybackQualityRange', q, q);
    call(p, 'setPlaybackQuality', q);
    return call(p, 'getPlaybackQuality') === q;
  }

  function applyForced(p) {
    const id = videoId(p);
    if (!id || doneFor === id) return;
    if (forced === 'auto') {
      qMode = 'auto';
      doneFor = id;
      return;
    }
    const want = pickQuality(call(p, 'getAvailableQualityLevels') || [], forced);
    if (!want) return; // levels not known yet: try again on the next tick
    qMode = want;
    if (setQuality(p, want)) doneFor = id;
  }

  // When the watch page has no chapter metadata, use the creator's timestamp list.
  // Only accept a time at an edge of a line, allowing decorations such as "⌨️ (0:00)".
  function manualChapters(description, duration) {
    const chapters = [];
    const hasText = /[\p{L}\p{N}]/u;
    for (const raw of description.split(/\r?\n/)) {
      const line = raw.replace(/(?:https?:\/\/|www\.)\S+/gi, '').trim();
      const stamp = /(?<![\d:])(?:(\d{1,3}):([0-5]\d)|(\d{1,3})):([0-5]\d)(?!\d|:\d)/.exec(line);
      if (!stamp) continue;
      const before = line.slice(0, stamp.index).trim();
      const after = line.slice(stamp.index + stamp[0].length).trim();
      let title;
      if (!hasText.test(before)) title = after.replace(/^[)\]}\s:|–—-]+/, '');
      else if (!hasText.test(after)) title = before.replace(/[(\[{\s:|–—-]+$/, '');
      if (!title || !hasText.test(title)) continue;
      const t = Number(stamp[1] || 0) * 3600 + Number(stamp[2] || stamp[3]) * 60 + Number(stamp[4]);
      if (!chapters.length && t !== 0) continue;
      if (t >= duration || (chapters.length && t <= chapters.at(-1).t)) return [];
      chapters.push({ t, title });
    }
    return chapters.length >= 3 ? chapters : [];
  }

  const sentChapters = new Set();
  let checkedChapters;
  function reportChapters({ id, n, d, live }, details) {
    if (!id || live || sentChapters.has(id) || !details || (details.videoId && details.videoId !== id)) return;
    const text = details.shortDescription;
    const duration = Number(details.lengthSeconds) || d;
    if (typeof text !== 'string' || !text || !(duration > 0)) return;
    // The embed sometimes fills in the description after its first state. Don't repeatedly
    // scan a description with no chapter list, and never send the description to the parent.
    if (checkedChapters?.id === id && checkedChapters.text === text) return;
    checkedChapters = { id, text };
    const chapters = manualChapters(text, duration);
    if (!chapters.length) return;
    sentChapters.add(id);
    window.parent.postMessage({ an: 1, type: 'chapters', n, id, chapters }, parentOrigin);
  }

  // Captions: the list comes from the player response; the captions module shows the chosen track.
  function captionTracks(pr) {
    const list = pr && pr.captions && pr.captions.playerCaptionsTracklistRenderer
      && pr.captions.playerCaptionsTracklistRenderer.captionTracks;
    return (list || []).map((t) => ({
      lang: t.languageCode,
      kind: t.kind || '',
      name: (t.name && (t.name.simpleText || (t.name.runs || []).map((r) => r.text).join(''))) || t.languageCode,
    }));
  }

  function currentCaption(p) {
    try {
      const t = call(p, 'getOption', 'captions', 'track');
      return t && t.languageCode ? { lang: t.languageCode, kind: t.kind || '' } : null;
    } catch { return null; }
  }

  function setCaption(p, track) {
    // A previous track may still be waiting for YouTube to load its caption module.
    clearTimeout(ccTimer);
    ccTimer = null;
    if (!track) {
      call(p, 'unloadModule', 'captions');
      return;
    }
    call(p, 'loadModule', 'captions');
    let tries = 0;
    const attempt = () => {
      ccTimer = null;
      let list = [];
      try { list = call(p, 'getOption', 'captions', 'tracklist') || []; } catch { /* module loading */ }
      const match = list.find((t) => t.languageCode === track.lang && (t.kind || '') === track.kind)
        || list.find((t) => t.languageCode === track.lang);
      if (match) call(p, 'setOption', 'captions', 'track', match);
      else if (++tries < 20) ccTimer = setTimeout(attempt, 150);
      else call(p, 'setOption', 'captions', 'track', { languageCode: track.lang, kind: track.kind || undefined });
    };
    attempt();
  }

  function applyCaptionPref(p) {
    if (call(p, 'getPlayerState') === -1) return; // not started yet
    const cur = currentCaption(p);
    if (ccPref === 'off') {
      if (cur && Date.now() - ccLast > 400) {
        ccLast = Date.now();
        call(p, 'unloadModule', 'captions');
      }
      return;
    }
    const [lang, kind = ''] = ccPref.split('|');
    const tracks = captionTracks(call(p, 'getPlayerResponse'));
    const base = (l) => l.split('-')[0].toLowerCase();
    const want = tracks.find((t) => t.lang === lang && t.kind === kind)
      || tracks.find((t) => t.lang === lang)
      || tracks.find((t) => base(t.lang) === base(lang));
    if (!want) {
      if (cur && Date.now() - ccLast > 400) {
        ccLast = Date.now();
        call(p, 'unloadModule', 'captions');
      }
      return;
    }
    if (cur && cur.lang === want.lang && cur.kind === want.kind) return;
    if (ccTimer !== null || Date.now() - ccLast < 1500) return;
    ccLast = Date.now();
    setCaption(p, want);
  }

  // The embed cannot play the video (embedding not allowed, age limit...). The older embed shows a
  // .ytp-error box; the newer one shows its own error screen and only its video data says so
  // (errorCode, for example 'auth' when the owner does not allow embedding).
  function errorText(data) {
    const e = document.querySelector('.ytp-error');
    if (e && e.offsetParent) return (e.innerText || '').trim().slice(0, 200) || 'error';
    return data.errorCode ? `error: ${data.errorCode}` : '';
  }

  function state(p, response) {
    const data = call(p, 'getVideoData') || {};
    const levels = (call(p, 'getAvailableQualityLevels') || []).filter((l) => ORDER.includes(l));
    const qData = call(p, 'getAvailableQualityData') || [];
    const label = (q) => (qData.find((d) => d.quality === q) || {}).qualityLabel || LABEL[q] || q;
    const now = call(p, 'getPlaybackQuality');
    return {
      an: 1,
      type: 'state',
      n: params.get('an_n') || '',
      id: data.video_id || '',
      title: data.title || '',
      live: !!data.isLive,
      state: call(p, 'getPlayerState'),
      t: call(p, 'getCurrentTime') || 0,
      d: call(p, 'getDuration') || 0,
      loaded: call(p, 'getVideoLoadedFraction') || 0,
      vol: call(p, 'getVolume') ?? 100,
      muted: !!call(p, 'isMuted'),
      rate: call(p, 'getPlaybackRate') || 1,
      rates: call(p, 'getAvailablePlaybackRates') || [1],
      q: now,
      qLabel: now && ORDER.includes(now) ? label(now) : '',
      qMode,
      levels: levels.map((q) => ({ q, label: label(q) })),
      tracks: captionTracks(response),
      cc: currentCaption(p),
      error: errorText(data),
    };
  }

  function report() {
    adopt();
    const p = player();
    if (!p) return;
    applyVolume(p);
    applyForced(p);
    applyCaptionPref(p);
    const response = call(p, 'getPlayerResponse');
    const current = state(p, response);
    window.parent.postMessage(current, parentOrigin);
    reportChapters(current, response?.videoDetails);
  }

  const COMMANDS = {
    play: (p) => call(p, 'playVideo'),
    pause: (p) => call(p, 'pauseVideo'),
    seek: (p, t) => { if (Number.isFinite(t)) call(p, 'seekTo', Math.max(0, t), true); },
    volume: (p, v) => {
      if (!Number.isFinite(v)) return;
      volPref = null; // the viewer's hand on the volume wins over the remembered one
      call(p, 'setVolume', Math.max(0, Math.min(100, Math.round(v))));
      if (v > 0) call(p, 'unMute');
    },
    mute: (p, on, restoreVolume) => {
      volPref = null;
      call(p, on ? 'mute' : 'unMute');
      if (on && Number.isFinite(restoreVolume)) call(p, 'setVolume', Math.max(0, Math.min(100, restoreVolume)));
    },
    rate: (p, r) => { if (Number.isFinite(r)) call(p, 'setPlaybackRate', r); },
    quality: (p, q) => {
      if (q !== 'auto' && !ORDER.includes(q)) return;
      qMode = q;
      doneFor = videoId(p); // the viewer's choice wins over the popup until the next video
      setQuality(p, q);
    },
    forceQuality: (p, q) => {
      if (q !== 'auto' && q !== 'max' && !ORDER.includes(q)) return;
      forced = q;
      doneFor = null;
      if (q === 'auto') setQuality(p, 'auto');
    },
    captions: (p, track) => {
      if (track && (typeof track.lang !== 'string' || typeof track.kind !== 'string')) return;
      ccPref = track ? `${track.lang}|${track.kind}` : 'off'; // the viewer's choice from now on
      ccLast = Date.now();
      markCaptionsOff();
      setCaption(p, track || null);
    },
    controls: (_p, visible) => root.classList.toggle('an-ctl', !!visible),
  };

  window.addEventListener('message', (e) => {
    if (e.source !== window.parent || !EXTENSION.test(e.origin)) return;
    const d = e.data;
    if (!d || d.an !== 1 || d.type !== 'cmd' || !Object.hasOwn(COMMANDS, d.fn)) return;
    const p = player();
    if (d.fn === 'controls') { COMMANDS.controls(p, ...(Array.isArray(d.args) ? d.args : [])); return; } // needs no player
    if (!p) return;
    COMMANDS[d.fn](p, ...(Array.isArray(d.args) ? d.args : []));
    report();
  });

  // After a seek the embed turns captions back on: put the viewer's choice back straight away.
  document.addEventListener('seeked', () => {
    const p = player();
    if (p) { ccLast = 0; applyCaptionPref(p); }
  }, true);

  setInterval(report, 250);
})();
