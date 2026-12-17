// Shared by the background script, content scripts, popup and player page.
(() => {
  if (globalThis.AdNone) return;
  const api = globalThis.browser || globalThis.chrome;
  // Safari doesn't apply the embed referrer rule. Keep its native video and Shorts preference.
  const isSafari = api.runtime.getURL('').startsWith('safari-web-extension:');
  const playerSupported = !isSafari;

  const DEFAULTS = {
    enabled: true,      // master switch
    privacy: true,      // block trackers (EasyPrivacy)
    ytPlayer: true,     // YouTube: play videos in the ad-free embedded player
    hideShorts: false,  // YouTube: hide Shorts shelves and links
    ytForceQuality: false, // YouTube: force the player quality instead of YouTube's automatic choice
    ytQuality: 'max',   // 'max' or a YouTube quality label (hd2160, hd1440, hd1080, hd720, large, medium)
    ytCaptions: 'off',  // YouTube: the viewer's last captions choice, 'off' or 'language|kind'
    ytVolume: null,     // YouTube: the viewer's last volume (0-100), null until they change it
    ytMuted: false,     // YouTube: whether the viewer left the player muted
    allowlist: [],      // sites where blocking is off
    iconColor: 'auto',  // toolbar icon: 'auto' (follows the theme), 'dark' (for light toolbars) or 'light'
  };

  async function getSettings() {
    const stored = await api.storage.local.get(Object.keys(DEFAULTS));
    const s = { ...DEFAULTS, ...stored };
    if (!playerSupported) s.ytPlayer = false;
    // A single malformed domain can invalidate the whole dynamic rules update.
    s.allowlist = [...new Set((Array.isArray(s.allowlist) ? s.allowlist : [])
      .filter((d) => typeof d === 'string').map(normalizeHost).filter((d) => {
        try { return d && new URL('https://' + d).hostname === d; } catch { return false; }
      }))];
    return s;
  }

  const normalizeHost = (host) => host.toLowerCase().replace(/\.$/, '');
  function hostMatches(host, list) {
    host = normalizeHost(host);
    return list.some((d) => host === d || host.endsWith('.' + d));
  }

  globalThis.AdNone = {
    NAME: 'AdNone',
    api,
    DEFAULTS,
    isSafari,
    playerSupported,
    normalizeHost,
    getSettings,
    hostMatches,
    // The YouTube embed refuses to play without a referrer (error 153). Requests for embeds made by
    // our player page carry EMBED_MARK and get this referrer from a declarativeNetRequest rule.
    EMBED_REFERRER: 'https://adnone.app/',
    EMBED_MARK: 'an_embed',
    QUALITY_PARAM: 'an_q', // quality the embed should use (read by youtube/bridge.js)
    CAPTIONS_PARAM: 'an_cc', // captions the embed should show: 'off' or 'language|kind'
    VOLUME_PARAM: 'an_vol',  // volume the embed should start with (0-100)
    MUTED_PARAM: 'an_m',     // '1' when the embed should start muted
    LOAD_PARAM: 'an_n',      // number of this load: the embed echoes it, so late words from the previous video are ignored
  };
})();
