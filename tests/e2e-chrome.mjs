// End-to-end checks of dist/chrome in Chrome for Testing.
// Usage: node tests/e2e-chrome.mjs [--headful] [--only=yt|ads|site]
//        Uses PUPPETEER_EXECUTABLE_PATH if set, else the newest Chrome for Testing that
//        `npx @puppeteer/browsers install chrome@stable` put in ~/.cache/puppeteer.
import puppeteer from 'puppeteer';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../scripts/find-chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'dist', 'chrome');
const only = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`); if (!ok) failures++; };

const TEST_PAGE = `<!doctype html><html><head><title>ads test</title></head><body>
<div id="AD_300">ad box (generic id)</div>
<ins class="adsbygoogle" data-ad-client="ca-pub-0000000000000000">ad ins (generic class)</ins>
<div id="content">real content</div>
<script src="https://securepubads.g.doubleclick.net/tag/js/gpt.js"></script>
<script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"></script>
<script src="https://www.googletagmanager.com/gtag/js?id=G-TEST"></script>
<img src="https://ad.doubleclick.net/ddm/ad/test.gif">
</body></html>`;
// Pop-up test: an ad server from popunders.json, sent to this computer (--host-resolver-rules), so the
// test never reaches the real one.
const POPUP_AD = 'popads.net';
const POPPER_PAGE = `<!doctype html><title>popups</title>
<button id="ad" onclick="window.open('http://${POPUP_AD}:8766/landing-direct')">ad</button>
<button id="via" onclick="window.open('http://127.0.0.1:8766/redirect')">via redirect</button>
<button id="noop" onclick="window.open('http://${POPUP_AD}:8766/landing-noopener', '_blank', 'noopener')">noopener</button>
<a id="link" href="http://${POPUP_AD}:8766/landing-link" target="_blank" rel="noopener noreferrer">link</a>
<button id="blank" onclick="const w = window.open('about:blank'); setTimeout(() => { w.location = 'http://${POPUP_AD}:8766/landing-blank'; }, 300)">blank first</button>
<button id="relay" onclick="const w = window.open(); setTimeout(() => { w.location = 'http://relay-a.test:8766/hop'; }, 300)">relay</button>
<button id="blankok" onclick="const w = window.open(); setTimeout(() => { w.location = 'http://other.test:8766/ok-blank'; }, 300)">blank ok</button>
<button id="win" onclick="window.open('http://${POPUP_AD}:8766/landing-window', 'w', 'width=400,height=300')">window</button>
<button id="ok" onclick="window.open('http://127.0.0.1:8766/ok')">ok</button>`;
const server = http.createServer((q, r) => {
  if (q.url === '/redirect') { r.writeHead(302, { location: `http://${POPUP_AD}:8766/landing-redirect` }); r.end(); return; }
  r.setHeader('content-type', 'text/html');
  // An ad network's throwaway domain, in no list: it passes the tab on to another site by itself.
  if (q.url === '/hop') { r.end("<script>setTimeout(() => { location.href = 'http://relay-b.test:8766/landing-relay'; }, 300)</script>"); return; }
  r.end(q.url === '/popper' ? POPPER_PAGE : TEST_PAGE);
}).listen(8766);

const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: !process.argv.includes('--headful'),
  // --mute-audio: the test videos play for real, and a headless browser still uses the speakers.
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--lang=it-IT', '--window-size=1280,900', `--host-resolver-rules=MAP ${POPUP_AD} 127.0.0.1, MAP *.test 127.0.0.1`],
  defaultViewport: { width: 1280, height: 860 },
});
const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker');
const sw = await swTarget.worker();
await sleep(1000);

// 1. Rulesets
const dnr = await sw.evaluate(async () => ({
  enabled: await chrome.declarativeNetRequest.getEnabledRulesets(),
  dynamic: (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.action.type),
  available: await chrome.declarativeNetRequest.getAvailableStaticRuleCount(),
}));
check(dnr.enabled.includes('ads') && dnr.enabled.includes('privacy'), 'static rulesets enabled', JSON.stringify(dnr.enabled));
check(dnr.dynamic.includes('modifyHeaders'), 'embed referrer rule installed');

function blockedRequests(page) {
  const blocked = [];
  page.on('requestfailed', (r) => { if (r.failure()?.errorText === 'net::ERR_BLOCKED_BY_CLIENT') blocked.push(r.url()); });
  return blocked;
}

// 2. Local test page: network + cosmetic
if (!only || only === 'ads') {
  const page = await browser.newPage();
  const blocked = blockedRequests(page);
  await page.goto('http://localhost:8766/', { waitUntil: 'networkidle2' });
  await sleep(500);
  const hidden = await page.evaluate(() => ['#AD_300', '.adsbygoogle', '#content'].map((s) => getComputedStyle(document.querySelector(s)).display));
  check(blocked.some((u) => u.includes('doubleclick.net/tag')), 'blocks Google Publisher Tag');
  check(blocked.some((u) => u.includes('googlesyndication')), 'blocks AdSense');
  check(blocked.some((u) => u.includes('googletagmanager')), 'blocks tracker (EasyPrivacy)');
  check(hidden[0] === 'none' && hidden[1] === 'none', 'hides ad elements', JSON.stringify(hidden));
  check(hidden[2] !== 'none', 'keeps real content visible');
  await page.close();
}

// 2b. Toolbar icon: the Ø has its bar while AdNone is on and loses it when AdNone is off
//     (everywhere or on this site); light on dark browser themes. content/state.js reports the theme and the sites that are off.
if (!only || only === 'ads') {
  const page = await browser.newPage();
  const toolbarDark = () => sw.evaluate(async () => (await chrome.storage.local.get('toolbarDark')).toolbarDark);
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await page.goto('http://localhost:8766/', { waitUntil: 'load' });
  await sleep(1200);
  const dark = await toolbarDark();
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await sleep(1200);
  const light = await toolbarDark();
  check(dark === true && light === false, 'toolbar icon follows the dark/light theme', JSON.stringify({ dark, light }));
  const iconsOk = await sw.evaluate(async () => {
    try {
      for (const state of ['on', 'off']) for (const color of ['black', 'white']) {
        await chrome.action.setIcon({ path: { 16: `icons/toolbar-${state}-${color}-16.png`, 32: `icons/toolbar-${state}-${color}-32.png` } });
      }
      await updateIcons();
      return true;
    } catch (e) { return e.message; }
  });
  check(iconsOk === true, 'toolbar icons load (on/off, black/white)', String(iconsOk));
  // Popup "Toolbar icon": Auto follows the theme, Dark/Light override it.
  const picked = await sw.evaluate(async () => {
    const out = {};
    for (const dark of [false, true]) for (const color of ['auto', 'dark', 'light']) {
      await chrome.storage.local.set({ iconColor: color });
      await new Promise((r) => setTimeout(r, 150));
      toolbarDark = dark;
      out[`${dark ? 'darkTheme' : 'lightTheme'}-${color}`] = mark(false)[16].includes('-white-') ? 'white' : 'black';
    }
    await chrome.storage.local.set({ iconColor: 'auto' });
    return out;
  });
  const want = { 'lightTheme-auto': 'black', 'lightTheme-dark': 'black', 'lightTheme-light': 'white', 'darkTheme-auto': 'white', 'darkTheme-dark': 'black', 'darkTheme-light': 'white' };
  check(JSON.stringify(picked) === JSON.stringify(want), 'icon colour chosen in the popup overrides the theme', JSON.stringify(picked));
  const popup = await browser.newPage();
  await popup.goto(`chrome-extension://${new URL(swTarget.url()).host}/popup/popup.html`, { waitUntil: 'load' });
  await popup.click('#iconBtn');
  await popup.click('#iconList .opt[data-id="dark"]');
  await sleep(300);
  const fromPopup = {
    stored: await sw.evaluate(async () => (await chrome.storage.local.get('iconColor')).iconColor),
    value: await popup.$eval('#iconValue', (e) => e.textContent),
    closed: await popup.$eval('#iconList', (e) => e.hidden),
  };
  await sw.evaluate(() => chrome.storage.local.set({ iconColor: 'auto' }));
  await popup.close();
  check(fromPopup.stored === 'dark' && fromPopup.value === 'Dark' && fromPopup.closed, 'popup saves the icon colour', JSON.stringify(fromPopup));
  await sw.evaluate(() => chrome.storage.local.set({ allowlist: ['localhost'] }));
  await sleep(500);
  await page.reload({ waitUntil: 'load' });
  await sleep(1200);
  const offTabs = () => sw.evaluate(async () => [...(await tabsWithIcon()).values()].filter(Boolean).length);
  const offHere = await offTabs();
  // The worker is put to sleep between events and forgets: the tabs must come back from session storage.
  await sw.evaluate(() => { iconTabs = null; });
  await sw.evaluate(() => chrome.storage.local.set({ allowlist: [] }));
  await sleep(500);
  await page.reload({ waitUntil: 'load' });
  await sleep(800);
  const offAfter = await offTabs();
  check(offHere === 1 && offAfter === 0, 'icon loses its bar on a site where AdNone is off, and gets it back (also after the worker slept)', JSON.stringify({ offHere, offAfter }));
  await page.close();
}

// 2c. Pop-ups: a tab a page opens by itself is closed when it goes to an ad server, also after a
//     redirect (background.js, popunders.json); other new tabs stay.
if (!only || only === 'ads') {
  const listed = await sw.evaluate(async (host) => (await (await fetch('/popunders.json')).json()).d.includes(host), POPUP_AD);
  const page = await browser.newPage();
  await page.goto('http://localhost:8766/popper', { waitUntil: 'load' });
  // Each way a page opens a tab: window.open, through a redirect, noopener, a link, about:blank first, a window,
  // and empty then relayed between two sites no list knows. An empty tab sent to one other site stays.
  const KINDS = ['direct', 'redirect', 'noopener', 'link', 'blank', 'window', 'relay'];
  for (const id of ['ad', 'via', 'noop', 'link', 'blank', 'win', 'relay', 'blankok', 'ok']) { await page.bringToFront(); await page.click(`#${id}`); await sleep(700); }
  await sleep(3000);
  const urls = (await browser.pages()).map((p) => p.url());
  const open = Object.fromEntries(KINDS.map((k) => [k, urls.some((u) => u.includes(`landing-${k}`))]));
  open.ok = urls.some((u) => u.endsWith(':8766/ok'));
  open.blankOk = urls.some((u) => u.endsWith(':8766/ok-blank'));
  check(listed && KINDS.every((k) => !open[k]) && open.ok && open.blankOk, 'ad pop-ups are closed however they are opened, other new tabs stay', JSON.stringify({ listed, ...open }));
  for (const p of await browser.pages()) if (/:8766\/ok(-blank)?$/.test(p.url())) await p.close();
  // Off on this site: its pop-ups are left alone.
  await sw.evaluate(() => chrome.storage.local.set({ allowlist: ['localhost'] }));
  await sleep(500);
  await page.bringToFront();
  await page.click('#ad');
  await sleep(2500);
  const kept = (await browser.pages()).filter((p) => p.url().includes('landing-direct'));
  check(kept.length === 1, 'pop-ups are left alone on a site where AdNone is off', `${kept.length} open`);
  for (const p of kept) await p.close();
  await sw.evaluate(() => chrome.storage.local.set({ allowlist: [] }));
  await page.close();
}

// 3. A real Italian news site
if (!only || only === 'site') {
  const page = await browser.newPage();
  const blocked = blockedRequests(page);
  await page.goto('https://www.repubblica.it/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await sleep(8000);
  const hosts = [...new Set(blocked.map((u) => new URL(u).hostname))];
  check(blocked.length > 5, `real site (repubblica.it): ${blocked.length} requests blocked`, hosts.slice(0, 8).join(', '));
  await page.close();
}

// 4. YouTube
async function embedState(page) {
  for (const fr of page.frames()) {
    if (!/youtube\.com\/embed\//.test(fr.url())) continue;
    try {
      return await fr.evaluate(() => {
        const p = document.querySelector('#movie_player');
        const v = document.querySelector('video');
        return {
          url: location.pathname,
          err: (document.querySelector('.ytp-error')?.innerText || '').slice(0, 80),
          ad: !!p?.classList.contains('ad-showing'),
          t: v ? +v.currentTime.toFixed(1) : null,
          paused: v ? v.paused : null,
        };
      });
    } catch (e) { return { evalError: e.message.slice(0, 80) }; }
  }
  return null;
}

async function openYouTube(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  if (page.url().includes('consent.')) {
    const btn = await page.$('button[aria-label*="Rifiuta"], button[aria-label*="Reject"]');
    if (btn) { await btn.click(); await page.waitForNavigation({ waitUntil: 'domcontentloaded' }).catch(() => {}); }
  }
  // In-page consent dialog: choose "Reject all" (the privacy-preserving option).
  for (let i = 0; i < 10; i++) {
    await sleep(1000);
    const clicked = await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => /^(Reject all|Rifiuta tutto)$/i.test(x.innerText.trim()));
      if (b) { b.click(); return true; }
      return false;
    });
    if (clicked) break;
  }
}

if (!only || only === 'yt') {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let navigations = 0;
  page.on('framenavigated', (f) => { if (f.url().includes('/player/player.html')) navigations++; });
  await openYouTube(page, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  let st = null;
  for (let i = 0; i < 10; i++) { await sleep(2000); st = await embedState(page); if (st?.t > 3) break; }
  const native = await page.evaluate(() => {
    const v = document.querySelector('#movie_player video');
    return { hasOverlay: !!document.querySelector('#adnone-player iframe'), nativePaused: v ? v.paused : null, nativeAd: !!document.querySelector('#movie_player.ad-showing') };
  });
  check(native.hasOverlay, 'YouTube: our player is on the watch page');
  // Ad boxes stay in view on YouTube (it warns "ad blocker detected" when they are hidden).
  const adBoxes = await page.evaluate(() => ['ytd-ad-slot-renderer', 'ytd-in-feed-ad-layout-renderer', 'div#masthead-ad', 'div#player-ads', 'div#AD_300'].map((sel) => {
    const [tag, rest] = sel.split(/(?=[#.])/);
    const el = document.createElement(tag);
    if (rest && rest[0] === '#') el.id = rest.slice(1);
    if (rest && rest[0] === '.') el.className = rest.slice(1);
    document.body.appendChild(el);
    const hidden = getComputedStyle(el).display === 'none';
    el.remove();
    return hidden ? sel : null;
  }).filter(Boolean));
  check(adBoxes.length === 0, 'YouTube: ad boxes around the video are not hidden', JSON.stringify(adBoxes));
  check(st && !st.err && st.t > 3, 'YouTube: video plays in our player', JSON.stringify(st));
  check(st && !st.ad, 'YouTube: no ad in our player');
  check(native.nativePaused !== false, 'YouTube: YouTube\'s own player stays paused', `(native ad present: ${native.nativeAd})`);
  await page.screenshot({ path: path.join(ROOT, 'tests', 'out-youtube.png') });

  // SPA navigation to another video
  const next = await page.evaluate(() => {
    const a = [...document.querySelectorAll('a[href^="/watch?v="]')].find((x) => !x.href.includes('dQw4w9WgXcQ') && x.offsetParent);
    if (a) { a.click(); return a.getAttribute('href'); }
    return null;
  });
  if (next) {
    const id = new URL(next, 'https://www.youtube.com').searchParams.get('v');
    let st2 = null;
    for (let i = 0; i < 10; i++) { await sleep(2000); st2 = await embedState(page); if (st2?.url?.includes(id) && st2.t > 2) break; }
    check(st2?.url?.includes(id) && st2.t > 2 && !st2.ad, 'YouTube: switching video loads it in our player', JSON.stringify(st2));
  } else check(false, 'YouTube: found a related video to click');
  // Back to the known video for the checks below (related videos vary: live streams, short clips).
  await page.evaluate(() => history.back());
  let stBack = null;
  for (let i = 0; i < 12; i++) { await sleep(1500); stBack = await embedState(page); if (stBack?.url?.includes('dQw4w9WgXcQ') && stBack.t > 1) break; }
  const backUrl = page.url();
  check(stBack?.url?.includes('dQw4w9WgXcQ') && stBack.t > 1 && backUrl.includes('dQw4w9WgXcQ'),
    'YouTube: the Back button goes back one video, page and player together', JSON.stringify({ page: backUrl.slice(-24), player: stBack }));
  // Our controls (player/player.js) drive the embed through youtube/bridge.js.
  const playerFrame = () => page.frames().find((f) => f.url().startsWith('chrome-extension://') && f.url().includes('/player/player.html'));
  const embedFrame = () => page.frames().find((f) => /youtube\.com\/embed\//.test(f.url()));
  const embedPlayer = () => embedFrame().evaluate(() => {
    const p = document.getElementById('movie_player');
    return { state: p.getPlayerState(), t: p.getCurrentTime() };
  });
  const ui = await playerFrame().evaluate(() => ({
    shown: !document.getElementById('ui').classList.contains('loading'),
    buttons: ['.play', '.mute', '.settings', '.theater', '.fullscreen'].every((s) => document.querySelector(s)),
  }));
  check(ui.shown && ui.buttons, 'YouTube: AdNone controls are shown', JSON.stringify(ui));
  await playerFrame().evaluate(() => document.querySelector('.play').click());
  await sleep(1200);
  const paused = await embedPlayer();
  await playerFrame().evaluate(() => document.querySelector('.play').click());
  await sleep(1500);
  const resumed = await embedPlayer();
  check(paused.state === 2 && resumed.state === 1 && resumed.t >= paused.t, 'YouTube: play/pause button works', JSON.stringify({ paused, resumed }));
  await playerFrame().evaluate(() => document.querySelector('.play').click()); // pause, so the seek is exact
  await sleep(800);
  await page.keyboard.press('5'); // forwarded from the YouTube page: jump to 50%
  await sleep(1500);
  const half = await embedFrame().evaluate(() => { const p = document.getElementById('movie_player'); return p.getCurrentTime() / p.getDuration(); });
  check(Math.abs(half - 0.5) < 0.03, 'YouTube: keyboard shortcut from the page seeks our player', half.toFixed(3));
  // Captions are off: the embed turns them back on by itself after a seek; they must never show.
  const captionsShown = () => embedFrame().evaluate(() => {
    const c = document.querySelector('.ytp-caption-window-container');
    return !!c && getComputedStyle(c).display !== 'none' && !!document.querySelector('.ytp-caption-segment');
  });
  let ccFlashes = 0;
  for (const key of ['l', 'l']) {
    await page.keyboard.press(key);
    for (let i = 0; i < 12; i++) { if (await captionsShown()) ccFlashes++; await sleep(100); }
  }
  check(ccFlashes === 0, 'YouTube: captions stay off after seeking', `${ccFlashes} samples with captions`);
  // The embed's own UI (title, channel, paid promotion note, play button) must not show over ours
  // after a seek or while paused: only the video and the captions layer.
  const embedUi = await embedFrame().evaluate(() => [...document.querySelectorAll('body *')].filter((el) => {
    if (el.closest('video, .ytp-caption-window-container')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own && el.tagName !== 'IMG') return false;
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return false;
    }
    return true;
  }).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}: ${(el.textContent || '').trim().slice(0, 30)}`));
  check(embedUi.length === 0, "YouTube: the embed's own title and buttons stay hidden after a seek", JSON.stringify(embedUi.slice(0, 5)));
  // Frame by frame with . and , (paused): three frames forward, one back.
  const frameT = () => embedFrame().evaluate(() => document.getElementById('movie_player').getCurrentTime());
  const f0 = await frameT();
  for (let i = 0; i < 3; i++) { await page.keyboard.press('.'); await sleep(350); }
  await sleep(500);
  const f3 = await frameT();
  await page.keyboard.press(',');
  await sleep(800);
  const f2 = await frameT();
  const fwd = f3 - f0;
  const back = f3 - f2;
  check(fwd > 0.03 && fwd < 0.16 && back > 0.01 && back < 0.06 && (await embedPlayer()).state === 2,
    'YouTube: . and , step one frame at a time', JSON.stringify({ forward3: +fwd.toFixed(3), back1: +back.toFixed(3) }));
  await playerFrame().evaluate(() => document.querySelector('.play').click());
  const menu = await playerFrame().evaluate(async () => {
    document.querySelector('.settings').click();
    await new Promise((r) => setTimeout(r, 300));
    const text = document.querySelector('.menu').innerText;
    document.querySelector('.settings').click();
    return text;
  });
  check(/Playback speed/.test(menu) && /Quality/.test(menu), 'YouTube: settings menu lists speed and quality', menu.replace(/\n/g, ' | '));
  const reloadsBefore = navigations;
  await page.keyboard.press('t');
  await sleep(1500);
  await page.keyboard.press('t');
  await sleep(1500);
  check(navigations === reloadsBefore, 'YouTube: theater mode does not reload our player', `${navigations - reloadsBefore} reloads`);

  // Forced quality (popup: "Forza la qualità video"), applied live to the video that is playing.
  async function quality(page) {
    for (const fr of page.frames()) {
      if (!/youtube\.com\/embed\//.test(fr.url())) continue;
      try {
        return await fr.evaluate(() => {
          const p = document.querySelector('#movie_player');
          return p && p.getAvailableQualityLevels ? { now: p.getPlaybackQuality(), levels: p.getAvailableQualityLevels() } : null;
        });
      } catch { return null; }
    }
    return null;
  }
  async function waitQuality(page, ok) {
    let q = null;
    for (let i = 0; i < 25; i++) { await sleep(1000); q = await quality(page); if (q && ok(q)) break; }
    return q;
  }
  await sw.evaluate(() => chrome.storage.local.set({ ytForceQuality: true, ytQuality: 'max' }));
  const qMax = await waitQuality(page, (q) => q.now === q.levels[0]);
  check(qMax && qMax.now === qMax.levels[0], 'YouTube: "Highest" forces the highest quality', JSON.stringify(qMax));
  await sw.evaluate(() => chrome.storage.local.set({ ytQuality: 'hd720' }));
  // 720p, or the best below it when the video does not go that high (as bridge.js picks it).
  const ORDER = ['highres', 'hd2880', 'hd2160', 'hd1440', 'hd1080', 'hd720', 'large', 'medium', 'small', 'tiny'];
  const want720 = (q) => q.levels.filter((l) => ORDER.includes(l)).find((l) => ORDER.indexOf(l) >= ORDER.indexOf('hd720'));
  const q720 = await waitQuality(page, (q) => q.now === want720(q));
  check(q720 && q720.now === want720(q720), 'YouTube: "720p" forces 720p (or the best below it)', JSON.stringify(q720));
  await sw.evaluate(() => chrome.storage.local.set({ ytForceQuality: false, ytQuality: 'max' }));

  // Volume is remembered: lower it, let the video end; the next one starts by itself at that volume.
  const embedInfo = () => embedFrame().evaluate(() => {
    const p = document.getElementById('movie_player');
    return { id: p.getVideoData().video_id, state: p.getPlayerState(), t: p.getCurrentTime(), vol: p.getVolume(), ctl: document.documentElement.classList.contains('an-ctl') };
  });
  await page.mouse.move(1270, 40); // pointer away from the player
  if ((await embedPlayer()).state !== 1) { await page.keyboard.press('k'); await sleep(700); }
  for (let i = 0; i < 4; i++) { await page.keyboard.press('ArrowDown'); await sleep(250); }
  await sleep(600);
  const before = await embedInfo();
  await page.keyboard.press('End');
  let after = null;
  for (let i = 0; i < 25; i++) { await sleep(1000); try { after = await embedInfo(); } catch { after = null; } if (after && after.id !== before.id && after.t > 1) break; }
  check(after && after.id !== before.id && after.state === 1, 'YouTube: at the end the next video starts by itself', JSON.stringify(after && { id: after.id, state: after.state }));
  check(before.vol === 80 && after && after.vol === 80, 'YouTube: volume is remembered on the next video', JSON.stringify({ before: before.vol, after: after && after.vol }));
  const pb = await (await page.$('#adnone-player')).boundingBox();
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await page.mouse.move(pb.x + pb.width / 2 + 8, pb.y + pb.height / 2 + 5);
  await sleep(700);
  const ctlInfo = { ...(await embedInfo()), ui: await playerFrame().evaluate(() => ({ cls: document.getElementById('ui').className, hover: !!document.querySelector('#ui:hover') })),
    under: await page.evaluate((x, y) => { const e = document.elementFromPoint(x, y); return e ? `${e.tagName}#${e.id}` : null; }, pb.x + pb.width / 2, pb.y + pb.height / 2), box: [Math.round(pb.x), Math.round(pb.y), Math.round(pb.width), Math.round(pb.height)] };
  check(ctlInfo.ctl, 'YouTube: the next video is told our controls are showing (captions lifted)', JSON.stringify(ctlInfo));

  // "Blocca su questo sito" turned off on YouTube: our player steps aside, and comes back.
  await sw.evaluate(() => chrome.storage.local.set({ allowlist: ['youtube.com'] }));
  await sleep(1200);
  const gone = await page.evaluate(() => !document.querySelector('#adnone-player') && !document.documentElement.hasAttribute('data-an-yt'));
  await sw.evaluate(() => chrome.storage.local.set({ allowlist: [] }));
  await sleep(1500);
  const playerBack = await page.evaluate(() => !!document.querySelector('#adnone-player'));
  await sw.evaluate(() => chrome.storage.local.remove(['ytVolume', 'ytMuted']));
  check(gone && playerBack, 'YouTube: off on this site removes our player, on brings it back', JSON.stringify({ gone, playerBack }));

  check(errors.length === 0, 'YouTube: no page errors from the extension', errors.slice(0, 3).join(' | '));

  // A video whose owner does not allow embedding (NFL): our player steps aside, YouTube's own plays it.
  await page.goto('https://www.youtube.com/watch?v=2_ruHrqYSI4', { waitUntil: 'domcontentloaded' });
  let fb = null;
  for (let i = 0; i < 14; i++) {
    await sleep(1500);
    fb = await page.evaluate(() => {
      const v = document.querySelector('#movie_player video');
      return { ours: !!document.querySelector('#adnone-player'), nativePlaying: !!v && !v.paused && v.currentTime > 0 };
    });
    if (!fb.ours && fb.nativePlaying) break;
  }
  const embedPlays = fb.ours && (await embedState(page))?.t > 1; // the video became embeddable: nothing to fall back from
  check((!fb.ours && fb.nativePlaying) || embedPlays, 'YouTube: a video that cannot be embedded plays in YouTube\'s own player',
    embedPlays ? 'the test video is embeddable now: fallback not exercised' : JSON.stringify(fb));
  await page.close();
}

await browser.close();
server.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
