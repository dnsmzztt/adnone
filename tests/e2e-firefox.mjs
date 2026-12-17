// End-to-end checks of dist/firefox in Firefox (Puppeteer over WebDriver BiDi). AdNone is installed
// as a temporary add-on, as from about:debugging. Firefox does not let the test look inside our
// player page (moz-extension://), so the checks look at what happens to the video in the embed.
// Usage: FIREFOX_PATH=<firefox binary> node tests/e2e-firefox.mjs [--headful] [--only=yt|ads]
//        (without FIREFOX_PATH it uses the Firefox installed by `npx @puppeteer/browsers install firefox@stable`)
import puppeteer from 'puppeteer';
import { openYouTube } from './open-youtube.mjs';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'dist', 'firefox');
const only = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`); if (!ok) failures++; };

function findFirefox() {
  if (process.env.FIREFOX_PATH) return process.env.FIREFOX_PATH;
  const dir = path.join(os.homedir(), '.cache', 'puppeteer', 'firefox');
  for (const v of fs.existsSync(dir) ? fs.readdirSync(dir).sort().reverse() : []) {
    for (const bin of ['Firefox.app/Contents/MacOS/firefox', 'Firefox Nightly.app/Contents/MacOS/firefox', 'firefox/firefox', 'core/firefox.exe']) {
      if (fs.existsSync(path.join(dir, v, bin))) return path.join(dir, v, bin);
    }
  }
  throw new Error('Firefox not found: set FIREFOX_PATH or run `npx @puppeteer/browsers install firefox@stable`');
}

const TEST_PAGE = `<!doctype html><html><head><title>ads test</title></head><body>
<div id="AD_300">ad box (generic id)</div>
<ins class="adsbygoogle" data-ad-client="ca-pub-0000000000000000">ad ins (generic class)</ins>
<div id="content">real content</div>
<script src="https://securepubads.g.doubleclick.net/tag/js/gpt.js"></script>
<script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"></script>
<script src="https://www.googletagmanager.com/gtag/js?id=G-TEST"></script>
</body></html>`;
const server = http.createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end(TEST_PAGE); }).listen(8767, '127.0.0.1');

const browser = await puppeteer.launch({
  browser: 'firefox',
  executablePath: findFirefox(),
  headless: !process.argv.includes('--headful'),
  // media.volume_scale 0: the test videos play for real, and a headless browser still uses the speakers.
  extraPrefsFirefox: { 'media.autoplay.default': 0, 'media.autoplay.blocking_policy': 0, 'media.volume_scale': '0.0', 'intl.accept_languages': 'it-IT,it' },
  defaultViewport: { width: 1400, height: 900 },
});
const addonId = await browser.installExtension(EXT);
check(addonId === 'adnone@denismazzotti', 'add-on installs', addonId);

// 1. Local test page: network + cosmetic
if (!only || only === 'ads') {
  const page = await browser.newPage();
  const failed = [];
  page.on('requestfailed', (r) => failed.push(r.url()));
  await page.goto('http://localhost:8767/', { waitUntil: 'load' });
  await sleep(1500);
  const hidden = await page.evaluate(() => ['#AD_300', '.adsbygoogle', '#content'].map((s) => getComputedStyle(document.querySelector(s)).display));
  check(failed.some((u) => u.includes('doubleclick.net/tag')), 'blocks Google Publisher Tag');
  check(failed.some((u) => u.includes('googlesyndication')), 'blocks AdSense');
  check(failed.some((u) => u.includes('googletagmanager')), 'blocks tracker (EasyPrivacy)');
  check(hidden[0] === 'none' && hidden[1] === 'none', 'hides ad elements', JSON.stringify(hidden));
  check(hidden[2] !== 'none', 'keeps real content visible');
  await page.close();
}

// 2. YouTube
if (!only || only === 'yt') {
  const page = await browser.newPage();
  const errors = [];
  // Firefox reports console errors of every frame here; Google's ad-verification frame (sodar)
  // throws because its ads are blocked, which is expected.
  page.on('pageerror', (e) => {
    const m = String(e.message || e);
    if (!/sodar|googlesyndication|downloadable font|Cookie|CORS request did not succeed/.test(m + (e.stack || ''))) errors.push(`${m.slice(0, 160)} @ ${String(e.stack || '').split('\n').slice(1, 3).join(' < ').slice(0, 220)}`);
  });
  let embedLoads = 0;
  page.on('framenavigated', (f) => { if (/youtube\.com\/embed\//.test(f.url())) embedLoads++; });
  const embed = () => page.frames().find((f) => /youtube\.com\/embed\//.test(f.url()));
  const state = () => embed().evaluate(() => {
    const p = document.getElementById('movie_player');
    let cc = null;
    try { const t = p.getOption('captions', 'track'); cc = t && t.languageCode ? t.languageCode : null; } catch { /* captions module not loaded */ }
    return {
      id: p.getVideoData().video_id, s: p.getPlayerState(), t: p.getCurrentTime(), d: p.getDuration(),
      vol: p.getVolume(), rate: p.getPlaybackRate(), q: p.getPlaybackQuality(), levels: p.getAvailableQualityLevels(),
      cc, ad: p.classList.contains('ad-showing'), bridge: document.documentElement.classList.contains('an-embed'),
      tracks: (p.getPlayerResponse?.()?.captions?.playerCaptionsTracklistRenderer?.captionTracks || []).map((t) => t.languageCode),
    };
  });
  const press = async (key, wait = 900) => { await page.keyboard.press(key); await sleep(wait); };

  await openYouTube(page, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  let st = null;
  for (let i = 0; i < 12; i++) { await sleep(2000); try { st = await state(); } catch { st = null; } if (st && st.t > 3) break; }
  const top = await page.evaluate(() => ({ overlay: !!document.querySelector('#adnone-player iframe'), src: document.querySelector('#adnone-player iframe')?.src || '' }));
  check(top.overlay && top.src.startsWith('moz-extension://'), 'YouTube: our player is on the watch page');
  check(st && st.bridge && st.s === 1 && st.t > 3, 'YouTube: video plays in our player, driven by the bridge', JSON.stringify(st && { s: st.s, t: +st.t.toFixed(1), bridge: st.bridge }));
  check(st && !st.ad, 'YouTube: no ad in our player');
  check(st && st.cc === null, 'YouTube: captions start off (YouTube would turn them on by itself)', JSON.stringify(st && st.cc));

  // Controls show on hover (the bridge lifts the captions above them).
  await page.bringToFront();
  await page.waitForFunction(() => {
    const frame = document.querySelector('#adnone-player iframe');
    if (!frame) return false;
    const b = frame.getBoundingClientRect();
    return b.width && b.height && document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === frame;
  }, { timeout: 8000 }).catch(async (err) => {
    await page.screenshot({ path: path.join(ROOT, 'tests', 'out-firefox-hover.png') });
    const cover = await page.evaluate(() => {
      const b = document.querySelector('#adnone-player')?.getBoundingClientRect();
      const el = b && document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      return el ? [el.tagName, el.id, el.className, el.innerText?.slice(0, 200)] : 'no player';
    });
    console.error('Cannot reach the player with the mouse', cover);
    throw err;
  });
  const box = await (await page.$('#adnone-player')).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width / 2 + 15, box.y + box.height / 2 + 10);
  await sleep(700);
  const shown = await embed().evaluate(() => document.documentElement.classList.contains('an-ctl'));
  check(shown, 'YouTube: controls appear on hover');
  if (!shown) await page.screenshot({ path: path.join(ROOT, 'tests', 'out-firefox-hover.png') });
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 3); // click on the video: pause
  await sleep(1200);
  const afterClick = await state();
  check(afterClick.s === 2, 'YouTube: clicking the video pauses it', `state ${afterClick.s}`);

  // Keyboard on the YouTube page goes to our player.
  await page.mouse.move(box.x + box.width + 150, box.y + 50); // pointer away from the player
  await press('k');
  check((await state()).s === 1, 'YouTube: k plays');
  await press('k');
  let a = (await state()).t;
  await press('ArrowRight');
  let b = (await state()).t;
  check(Math.abs(b - a - 5) < 0.3, 'YouTube: → jumps 5 s', (b - a).toFixed(2));
  a = b;
  await press('j');
  b = (await state()).t;
  // Firefox can land a long backward seek on the nearest keyframe: a few tenths off is normal.
  check(Math.abs(a - b - 10) < 0.6, 'YouTube: j goes back 10 s', (a - b).toFixed(2));
  await press('5', 1300);
  const s5 = await state();
  check(Math.abs(s5.t / s5.d - 0.5) < 0.03, 'YouTube: 5 jumps to 50%', (s5.t / s5.d).toFixed(3));
  // Captions are off: the embed turns them back on by itself after a seek; they must never show.
  const captionsShown = () => embed().evaluate(() => {
    const c = document.querySelector('.ytp-caption-window-container');
    return !!c && getComputedStyle(c).display !== 'none' && !!document.querySelector('.ytp-caption-segment');
  });
  let ccFlashes = 0;
  for (const key of ['l', 'l']) {
    await page.keyboard.press(key);
    for (let i = 0; i < 12; i++) { if (await captionsShown()) ccFlashes++; await sleep(100); }
  }
  check(ccFlashes === 0, 'YouTube: captions stay off after seeking', `${ccFlashes} samples with captions`);
  const f0 = (await state()).t;
  for (let i = 0; i < 3; i++) await press('.', 350);
  await sleep(500);
  const f3 = (await state()).t;
  await press(',');
  const f2 = (await state()).t;
  check(f3 - f0 > 0.03 && f3 - f0 < 0.16 && f3 - f2 > 0.01 && f3 - f2 < 0.06, 'YouTube: . and , step one frame', JSON.stringify({ forward3: +(f3 - f0).toFixed(3), back1: +(f3 - f2).toFixed(3) }));
  const v0 = (await state()).vol;
  await press('ArrowDown', 600);
  check((await state()).vol === v0 - 5, 'YouTube: ↓ lowers the volume');
  await press('ArrowUp', 600);
  await press('ArrowDown', 400);
  await press('ArrowDown', 700); // left at 90: checked on the next video
  await press('>', 600);
  check((await state()).rate === 1.25, 'YouTube: > speeds up');
  await press('<', 600);

  // Theater mode and fullscreen are done with YouTube's own page, without reloading our player.
  const loads = embedLoads;
  const th0 = await page.evaluate(() => document.querySelector('ytd-watch-flexy')?.hasAttribute('theater'));
  // YouTube's own size button can take a moment to be there: try again if nothing changed.
  let th1 = th0;
  for (let i = 0; i < 3 && th1 === th0; i++) {
    await press('t', 1500);
    th1 = await page.evaluate(() => document.querySelector('ytd-watch-flexy')?.hasAttribute('theater'));
  }
  await press('t', 1500);
  check(th0 !== th1 && embedLoads === loads, 'YouTube: theater mode toggles without reloading the player', `${th0} -> ${th1}, ${embedLoads - loads} reloads`);
  await press('f', 1500);
  const fs1 = await page.evaluate(() => document.fullscreenElement?.id || null);
  await press('f', 1200);
  const fs2 = await page.evaluate(() => document.fullscreenElement?.id || null);
  check(fs1 === 'adnone-player' && fs2 === null, 'YouTube: f enters and leaves fullscreen', `${fs1} -> ${fs2}`);

  // Captions: c turns them on (Italian, else English) and the choice carries to the next video.
  await press('k');
  const focus = await page.evaluate(() => `${document.activeElement?.tagName}#${document.activeElement?.id || ''}`);
  await press('c', 300);
  let ccOn = null;
  for (let i = 0; i < 10 && !ccOn; i++) { await sleep(500); ccOn = (await state()).cc; }
  if (!ccOn) console.log('      focus before c:', focus, 'state:', JSON.stringify(await state()));
  check(ccOn === 'en', 'YouTube: c turns captions on (no Italian track: English)', ccOn);

  // Quality from our settings menu (⚙ → Quality → a level), clicked with the mouse. Firefox does
  // not let the test open the popup; the popup's forced quality is covered by the Chrome test.
  const levels = (await state()).levels.filter((l) => l !== 'auto');
  const target = levels.includes('large') ? 'large' : levels[levels.length - 1];
  const pb = await (await page.$('#adnone-player')).boundingBox();
  const right = pb.x + pb.width;
  const bottom = pb.y + pb.height;
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await page.mouse.move(pb.x + pb.width / 2 + 10, pb.y + pb.height / 2);
  await sleep(500);
  await page.mouse.click(right - 128, bottom - 42); // ⚙ (3rd button from the right)
  await sleep(600);
  await page.mouse.click(right - 112, bottom - 133); // last row of the menu: Quality
  await sleep(600);
  await page.mouse.click(right - 112, bottom - 133 - (levels.length - levels.indexOf(target)) * 38);
  let q = null;
  for (let i = 0; i < 10; i++) { await sleep(800); q = await state(); if (q.q === target) break; }
  check(q.q === target, `YouTube: settings menu sets the quality (${target})`, `${q.q} of ${levels.join(',')}`);

  // Next video (a link on the page): it plays in our player, captions still on in English.
  const next = await page.evaluate(() => {
    const link = [...document.querySelectorAll('a[href^="/watch?v="]')].find((x) => !x.href.includes('dQw4w9WgXcQ') && x.offsetParent);
    if (link) { link.click(); return new URL(link.href).searchParams.get('v'); }
    return null;
  });
  let st2 = null;
  for (let i = 0; i < 12; i++) { await sleep(2000); try { st2 = await state(); } catch { st2 = null; } if (st2 && st2.id === next && st2.t > 3) break; }
  check(next && st2 && st2.id === next && st2.s === 1 && !st2.ad, 'YouTube: switching video loads it in our player', JSON.stringify(st2 && { id: st2.id, t: +st2.t.toFixed(1) }));
  check(st2 && st2.vol === v0 - 10, 'YouTube: volume is remembered on the next video', JSON.stringify(st2 && { vol: st2.vol, was: v0 - 10 }));
  const expectCc = st2 && st2.tracks.some((l) => l.split('-')[0] === 'en') ? 'en' : null;
  check(st2 && (st2.cc || '').split('-')[0] === (expectCc || ''), 'YouTube: captions choice carries to the next video', JSON.stringify(st2 && { cc: st2.cc, tracks: st2.tracks }));

  check(errors.length === 0, 'YouTube: no page errors from the extension', errors.slice(0, 3).join(' | '));
  await page.close();
}

await browser.close();
server.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
