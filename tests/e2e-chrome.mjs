// End-to-end checks of dist/chrome in Chrome for Testing.
// Usage: PUPPETEER_EXECUTABLE_PATH=<Chrome for Testing> node tests/e2e-chrome.mjs [--headful] [--only=yt|ads|site]
import puppeteer from 'puppeteer';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
const server = http.createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end(TEST_PAGE); }).listen(8766);

const browser = await puppeteer.launch({
  headless: !process.argv.includes('--headful'),
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--autoplay-policy=no-user-gesture-required', '--lang=it-IT', '--window-size=1280,900'],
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
  await openYouTube(page, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  let st = null;
  for (let i = 0; i < 10; i++) { await sleep(2000); st = await embedState(page); if (st?.t > 3) break; }
  const native = await page.evaluate(() => {
    const v = document.querySelector('#movie_player video');
    return { hasOverlay: !!document.querySelector('#adnone-player iframe'), nativePaused: v ? v.paused : null, nativeAd: !!document.querySelector('#movie_player.ad-showing') };
  });
  check(native.hasOverlay, 'YouTube: our player is on the watch page');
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
  check(errors.length === 0, 'YouTube: no page errors from the extension', errors.slice(0, 3).join(' | '));
  await page.close();
}

await browser.close();
server.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
