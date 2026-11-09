// Shared by the background script, content scripts, popup and player page.
(() => {
  if (globalThis.AdNone) return;
  const api = globalThis.browser || globalThis.chrome;

  const DEFAULTS = {
    enabled: true,      // master switch
    privacy: true,      // block trackers (EasyPrivacy)
    ytPlayer: true,     // YouTube: play videos in the ad-free embedded player
    hideShorts: false,  // YouTube: hide Shorts shelves and links
    ytForceQuality: false, // YouTube: force the player quality instead of YouTube's automatic choice
    ytQuality: 'max',   // 'max' or a YouTube quality label (hd2160, hd1440, hd1080, hd720, large, medium)
    ytCaptions: 'off',  // YouTube: the viewer's last captions choice, 'off' or 'language|kind'
    allowlist: [],      // sites where blocking is off
  };

  async function getSettings() {
    const stored = await api.storage.local.get(Object.keys(DEFAULTS));
    return { ...DEFAULTS, ...stored };
  }

  function hostMatches(host, list) {
    return list.some((d) => host === d || host.endsWith('.' + d));
  }

  globalThis.AdNone = {
    NAME: 'AdNone',
    api,
    DEFAULTS,
    getSettings,
    hostMatches,
    // The YouTube embed refuses to play without a referrer (error 153). Requests for embeds made by
    // our player page carry EMBED_MARK and get this referrer from a declarativeNetRequest rule.
    EMBED_REFERRER: 'https://adnone.app/',
    EMBED_MARK: 'an_embed',
    QUALITY_PARAM: 'an_q', // quality the embed should use (read by youtube/bridge.js)
    CAPTIONS_PARAM: 'an_cc', // captions the embed should show: 'off' or 'language|kind'
  };
})();
