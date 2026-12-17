// End-to-end checks of dist/chrome in Chrome for Testing.
// Usage: node tests/e2e-chrome.mjs [--headful] [--only=yt|ads|site]
//        Uses PUPPETEER_EXECUTABLE_PATH if set, else the newest Chrome for Testing that
//        `npx @puppeteer/browsers install chrome@stable` put in ~/.cache/puppeteer.
import puppeteer from 'puppeteer';
import { openYouTube } from './open-youtube.mjs';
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
  if (q.url === '/88/tag.min.js') { r.setHeader('content-type', 'text/javascript'); r.end('window.adLoaded = true'); return; }
  if (q.url === '/settings' || q.url === '/frame') {
    r.end('<!doctype html><div id="AD_300">ad</div><div id="content">real</div>' +
      (q.url === '/settings' ? '<script src="/88/tag.min.js"></script><iframe src="http://frame.test:8766/frame"></iframe>' : ''));
    return;
  }
  if (q.url === '/ok-blank') { r.end('<a href="http://third.test:8766/choice">Continue</a>'); return; }
  if (q.url !== '/' && q.url !== '/hop' && q.url !== '/popper') { r.end('<title>local landing page</title>'); return; }
  // An ad network's throwaway domain, in no list: it passes the tab on to another site by itself.
  if (q.url === '/hop') { r.end("<script>setTimeout(() => { location.href = 'http://relay-b.test:8766/landing-relay'; }, 300)</script>"); return; }
  r.end(q.url === '/popper' ? POPPER_PAGE : TEST_PAGE);
}).listen(8766, '127.0.0.1');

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
check(['ads', 'privacy', 'ubo'].every((id) => dnr.enabled.includes(id)), 'static rulesets enabled', JSON.stringify(dnr.enabled));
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
  await page.goto('http://localhost:8766/frame', { waitUntil: 'load' });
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

// 2c. Live settings, including the actual toolbar popup with a subdomain in the active tab.
if (!only || only === 'ads') {
  const page = await browser.newPage();
  await page.goto('http://news.example.test:8766/settings', { waitUntil: 'load' });
  async function configure(values) {
    return sw.evaluate(async (settings) => {
      await chrome.storage.local.set(settings);
      if (!await applySettingsQueued()) throw new Error('DNR update failed');
      return {
        enabled: (await chrome.declarativeNetRequest.getEnabledRulesets()).sort(),
        rules: await chrome.declarativeNetRequest.getDynamicRules(),
      };
    }, values);
  }
  async function visibleInBoth(visible) {
    const frames = page.frames();
    await Promise.all(frames.map((frame) => frame.waitForFunction((show) =>
      (getComputedStyle(document.getElementById('AD_300')).display !== 'none') === show, { timeout: 5000 }, visible)));
    return frames.length === 2;
  }
  const paused = await configure({ enabled: false });
  check(!paused.enabled.length && !paused.rules.length && await visibleInBoth(true), 'pausing also clears the embed rule and unhides ads in open frames');
  const active = await configure({ enabled: true, privacy: false });
  check(active.enabled.join() === 'ads,ubo' && await visibleInBoth(false), 'resuming re-applies filters immediately and respects tracker settings');
  const noPlayer = await configure({ ytPlayer: false });
  check(!noPlayer.rules.length, 'turning off the player removes its header rule');
  await configure({ ytPlayer: true, privacy: true, allowlist: ['example.test', 'unrelated.test'] });
  check(await visibleInBoth(true), 'an excluded site includes subdomains and third-party frames');
  await page.reload({ waitUntil: 'load' });
  check(await page.evaluate(() => window.adLoaded === true), 'the inherited exception also allows ad requests');
  await page.bringToFront();
  await sw.evaluate(() => chrome.action.openPopup());
  const target = await browser.waitForTarget((t) => t.url().endsWith('/popup/popup.html'), { timeout: 5000 });
  const popup = await target.asPage();
  await popup.waitForSelector('#site:not([hidden])');
  const scope = await popup.evaluate(() => ({
    host: document.getElementById('host').textContent, on: document.getElementById('siteOn').checked,
    status: document.getElementById('status').textContent,
  }));
  check(scope.host === 'example.test' && !scope.on && scope.status === 'Paused on this site',
    'popup shows the inherited exception and its scope', JSON.stringify(scope));
  await popup.click('#qualityBtn');
  await popup.keyboard.press('ArrowDown');
  const highest = await popup.evaluate(() => document.activeElement.dataset.id === 'max');
  await popup.keyboard.press('End');
  const last = await popup.evaluate(() => document.activeElement.dataset.id === 'medium' &&
    document.activeElement.getBoundingClientRect().bottom <= innerHeight + 1);
  await popup.keyboard.press('Escape');
  check(highest && last && await popup.evaluate(() => document.activeElement.id === 'qualityBtn' &&
    document.getElementById('qualityList').hidden && document.getElementById('qualityValue').textContent === 'Auto'),
    'popup keyboard navigation reaches the last option and Escape cancels the choice');
  await popup.click('#iconBtn');
  await popup.click('#qualityBtn');
  const oneList = await popup.evaluate(() => document.getElementById('iconList').hidden && !document.getElementById('qualityList').hidden);
  await popup.click('header h1');
  check(oneList && await popup.$eval('#qualityList', (el) => el.hidden), 'opening a picker closes the other and outside clicks dismiss it');
  await popup.click('#playerRow .label');
  check(await popup.$eval('#qualityBtn', (el) => el.disabled), 'clicking a switch label toggles the setting');
  await popup.click('#playerRow .switch');
  await Promise.all([page.waitForNavigation({ waitUntil: 'load', timeout: 7000 }), popup.click('#siteLabel')]);
  const domains = await sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).find((r) => r.action.type === 'allowAllRequests')?.condition.requestDomains);
  check(domains?.join() === 'unrelated.test' && await visibleInBoth(false), 'popup removes the matching exception before reload and keeps other sites excluded');
  check(await page.evaluate(() => window.adLoaded === undefined), 'the first reload already blocks ad requests again');
  await configure({ allowlist: [] });
  await page.close();
}

// 2d. Pop-ups: a tab a page opens by itself is closed when it goes to an ad server, also after a
//     redirect (background.js, popunders.json); other new tabs stay.
if (!only || only === 'ads') {
  const listed = await sw.evaluate(async (host) => (await (await fetch('/popunders.json')).json()).d.includes(host), POPUP_AD);
  const page = await browser.newPage();
  await page.goto('http://localhost:8766/popper', { waitUntil: 'load' });
  // Each way a page opens a tab: window.open, through a redirect, noopener, a link, about:blank first, a window,
  // and empty then relayed between two sites no list knows. An empty tab sent to one other site stays.
  const KINDS = ['direct', 'redirect', 'noopener', 'link', 'blank', 'window', 'relay'];
  // An ad tab can disappear before CDP acknowledges mouseup (Input.dispatchMouseEvent hangs).
  // Trigger the page's actual window.open/link handlers in a user-gesture evaluation. Keep
  // the trusted mouse click below for the separate real-interaction test in the opened tab.
  for (const id of ['ad', 'via', 'noop', 'link', 'blank', 'win', 'relay', 'blankok', 'ok']) {
    await page.bringToFront();
    await page.$eval(`#${id}`, (el) => el.click());
    await sleep(700);
  }
  await sleep(3000);
  const urls = (await browser.pages()).map((p) => p.url());
  const open = Object.fromEntries(KINDS.map((k) => [k, urls.some((u) => u.includes(`landing-${k}`))]));
  open.ok = urls.some((u) => u.endsWith(':8766/ok'));
  open.blankOk = urls.some((u) => u.endsWith(':8766/ok-blank'));
  check(listed && KINDS.every((k) => !open[k]) && open.ok && open.blankOk, 'ad pop-ups are closed however they are opened, other new tabs stay', JSON.stringify({ listed, ...open }));
  const blank = (await browser.pages()).find((p) => p.url().endsWith(':8766/ok-blank'));
  if (blank) {
    await blank.bringToFront();
    await blank.click('a');
    await sleep(600);
    check(!blank.isClosed() && blank.url().endsWith('/choice'), 'following a real link in a new tab does not trigger the pop-under detector');
    if (!blank.isClosed()) await blank.close();
  }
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

  // Keep the rate across SPA navigation, including the browser's Back button.
  await page.keyboard.press('>');
  await sleep(600);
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
  const rateBack = await embedFrame().evaluate(() => document.getElementById('movie_player').getPlaybackRate());
  check(rateBack === 1.25, 'YouTube: playback speed survives a video change and Back', String(rateBack));
  await page.keyboard.press('<');
  await sleep(400);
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
  async function embedInfo() {
    // Ignore unrelated embeds elsewhere on the watch page and the old frame during navigation.
    const frame = playerFrame()?.childFrames().find((f) => f.url().includes('youtube.com/embed/'));
    if (!frame) return null;
    try {
      return await frame.evaluate(() => {
        const p = document.getElementById('movie_player');
        const data = p?.getVideoData?.();
        if (!data) return null;
        return { id: data.video_id, error: data.errorCode, state: p.getPlayerState(), t: p.getCurrentTime(), vol: p.getVolume(),
          ctl: document.documentElement.classList.contains('an-ctl') };
      });
    } catch (e) {
      if (page.isClosed() || (!frame.detached && !/context|detached|navigation|Target closed/i.test(e.message))) throw e;
      return null;
    }
  }
  async function waitForVideo(previous) {
    let denied, info;
    for (let i = 0; i < 200; i++) {
      await sleep(125);
      const url = new URL(page.url());
      const id = url.searchParams.get('v') || url.pathname.match(/^\/live\/([\w-]{11})/)?.[1];
      if (!id || id === previous) continue;
      // Once YouTube has refused this embed, its target can disappear mid-evaluation.
      // Observe the handoff in the top page instead of polling the departing iframe.
      if (denied === id) {
        if (await page.evaluate(() => {
          const v = document.querySelector('#movie_player video');
          return !document.querySelector('#adnone-player') && v && !v.paused && v.currentTime > 0;
        })) return { denied };
        continue;
      }
      info = await embedInfo();
      if (info?.id === id && info.error === 'auth') denied = id;
      if (info?.id === id && !info.error && info.state === 1 && info.t > 1) return info;
    }
    console.log('      video did not start', { page: page.url(), previous, denied, info });
    return null;
  }
  async function playNext(id) {
    // A fresh profile can get autoplay turned off. Use our actual control to enable it.
    if (await page.$('#movie_player .ytp-autonav-toggle-button[aria-checked="false"]')) {
      await playerFrame().evaluate(() => document.querySelector('.autonav').click());
      await page.waitForSelector('#movie_player .ytp-autonav-toggle-button[aria-checked="true"]', { timeout: 5000 });
    }
    await page.keyboard.press('End');
    return waitForVideo(id);
  }
  await page.mouse.move(1270, 40); // pointer away from the player
  if ((await embedPlayer()).state === 2) { await page.keyboard.press('k'); await sleep(700); }
  for (let i = 0; i < 4; i++) { await page.keyboard.press('ArrowDown'); await sleep(250); }
  await sleep(600);
  const before = await embedInfo();
  let after = before?.id && await playNext(before.id);
  // Recommendations vary. Only an explicit YouTube refusal followed by native playback
  // qualifies for a second real autoplay run. A missing frame alone is still a failure.
  if (after?.denied) {
    console.log('      YouTube refused embedding', after.denied, 'and the native player took over. Checking autoplay from Big Buck Bunny.');
    await page.goto('https://www.youtube.com/watch?v=aqz-KE-bpKQ', { waitUntil: 'domcontentloaded' });
    const alternate = await waitForVideo();
    check(alternate?.vol === 80, 'YouTube: volume survives the native fallback', JSON.stringify(alternate));
    after = alternate?.id && await playNext(alternate.id);
  }
  check(after?.state === 1, 'YouTube: at the end the next video starts by itself', JSON.stringify(after));
  check(before?.vol === 80 && after?.vol === 80, 'YouTube: volume is remembered on the next video', JSON.stringify({ before: before?.vol, after: after?.vol }));
  const pb = await (await page.$('#adnone-player'))?.boundingBox();
  let ctlInfo = null;
  if (after?.id && pb) {
    await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
    await page.mouse.move(pb.x + pb.width / 2 + 8, pb.y + pb.height / 2 + 5);
    await sleep(700);
    ctlInfo = await embedInfo();
  }
  check(ctlInfo?.ctl && ctlInfo.id === after.id, 'YouTube: the next video is told our controls are showing (captions lifted)', JSON.stringify(ctlInfo));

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
