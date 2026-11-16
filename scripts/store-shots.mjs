// Takes the real screenshots of AdNone that the store images are made of (store/raw/*.png): the
// player on a YouTube video, its quality menu and a tooltip, the popup in both themes, and a made-up
// news page (store/demo-site.html) without and with AdNone. Run after `npm run build`; then
// scripts/store-images.mjs composes the store images.
// Usage: node scripts/store-shots.mjs [--only=player|popup|site] [--video=<id>] [--at=<seconds>]
import puppeteer from 'puppeteer';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from './find-chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'dist', 'chrome');
const RAW = path.join(ROOT, 'store', 'raw');
const arg = (name, fallback) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').slice(name.length + 3) || fallback;
const only = arg('only', '');
// Big Buck Bunny, from the Blender Foundation's own channel (Creative Commons Attribution).
const VIDEO = arg('video', 'aqz-KE-bpKQ');
const AT = Number(arg('at', '236'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(RAW, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: true,
  defaultViewport: { width: 1280, height: 900, deviceScaleFactor: 2 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--lang=en-US', '--window-size=1280,900'],
});
const sw = await (await browser.waitForTarget((t) => t.type() === 'service_worker')).worker();
const extId = new URL(sw.url()).host;
const setSettings = (values) => sw.evaluate((v) => chrome.storage.local.set(v), values);
await sleep(1000);

// ---- The popup, light and dark; the active tab is said to be a YouTube tab, so the site row shows ----
if (!only || only === 'popup') {
  for (const theme of ['light', 'dark']) {
    for (const open of [false, true]) {
      await setSettings(open ? { ytForceQuality: true, ytQuality: 'hd2160' } : { ytForceQuality: false });
      const page = await browser.newPage();
      await page.setViewport({ width: 336, height: 600, deviceScaleFactor: 3 });
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
      await page.evaluateOnNewDocument(() => {
        chrome.tabs.query = async () => [{ url: 'https://www.youtube.com/watch?v=x' }];
      });
      await page.goto(`chrome-extension://${extId}/popup/popup.html`, { waitUntil: 'load' });
      await sleep(400);
      if (open) { await page.click('#qualityBtn'); await sleep(400); }
      const height = await page.evaluate(() => document.body.getBoundingClientRect().height);
      await page.screenshot({ path: path.join(RAW, `popup-${theme}${open ? '-quality' : ''}.png`), clip: { x: 0, y: 0, width: 336, height } });
      await page.close();
    }
  }
  await setSettings({ ytForceQuality: false, ytQuality: 'max' });
}

// ---- The made-up news page, without and with AdNone ----
if (!only || only === 'site') {
  const html = fs.readFileSync(path.join(ROOT, 'store', 'demo-site.html'));
  const server = http.createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(8767);
  for (const on of [false, true]) {
    await setSettings({ enabled: on });
    await sleep(800);
    const page = await browser.newPage();
    await page.setViewport({ width: 760, height: 698, deviceScaleFactor: 2 });
    await page.goto('http://localhost:8767/', { waitUntil: 'networkidle2' });
    await sleep(800);
    await page.screenshot({ path: path.join(RAW, `site-${on ? 'after' : 'before'}.png`) });
    await page.close();
  }
  server.close();
}

// ---- The player ----
if (!only || only === 'player') {
  await setSettings({ enabled: true, ytForceQuality: true, ytQuality: 'hd2160' });
  const page = await browser.newPage();
  await page.goto(`https://www.youtube.com/watch?v=${VIDEO}`, { waitUntil: 'domcontentloaded' });
  if (page.url().includes('consent.')) {
    const btn = await page.$('button[aria-label*="Reject"], button[aria-label*="Rifiuta"]');
    if (btn) { await btn.click(); await page.waitForNavigation({ waitUntil: 'domcontentloaded' }).catch(() => {}); }
  }
  for (let i = 0; i < 10; i++) {
    await sleep(1000);
    const clicked = await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => /^(Reject all|Rifiuta tutto)$/i.test(x.innerText.trim()));
      if (b) { b.click(); return true; }
      return false;
    });
    if (clicked) break;
  }
  const playerFrame = () => page.frames().find((f) => f.url().includes('/player/player.html'));
  const embedFrame = () => page.frames().find((f) => /youtube\.com\/embed\//.test(f.url()));
  const embed = async (fn, ...args) => embedFrame().evaluate(fn, ...args); // rejects while the embed is not there yet
  const video = () => embed(() => {
    const v = document.querySelector('video');
    const p = document.querySelector('#movie_player');
    return v ? { t: v.currentTime, h: v.videoHeight, paused: v.paused, q: p.getPlaybackQuality() } : null;
  }).catch(() => null);
  for (let i = 0; i < 20; i++) { await sleep(1500); const v = await video(); if (v && v.t > 2) break; }

  // Theater mode: the player takes the page's width.
  await page.keyboard.press('t');
  await sleep(2000);
  // The video keeps playing (a paused player shows the big play button): every shot starts from the same moment.
  const rewind = async () => {
    for (let i = 0; i < 10; i++) { // the embed may be reloading (theater mode, a new quality)
      try { await embed((t) => document.querySelector('#movie_player').seekTo(t, true), AT); break; } catch { await sleep(700); }
    }
    let v = null;
    for (let i = 0; i < 40; i++) { await sleep(500); v = await video(); if (v && v.h >= 1080 && v.t > AT + 0.8 && v.t < AT + 5) break; }
    return v;
  };
  console.log('video', JSON.stringify(await rewind()));
  for (let i = 0; i < 20; i++) { const v = await video(); if (v && v.h >= 2160) break; await sleep(1000); }

  const box = await page.evaluate(() => {
    scrollTo(0, 0);
    const r = document.querySelector('#adnone-player').getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  // A point of the player frame, in page coordinates.
  const at = async (selector) => {
    const r = await playerFrame().evaluate((s) => { const b = document.querySelector(s).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }, selector);
    return { x: box.x + r.x, y: box.y + r.y };
  };
  const shot = (name) => page.screenshot({ path: path.join(RAW, `${name}.png`), clip: box });

  // 1. The player with its controls.
  await rewind();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.6);
  await sleep(400);
  await shot('player');

  // 2. A tooltip with its shortcut.
  await rewind();
  const target = await at('.btn.fullscreen');
  await page.mouse.move(target.x, target.y);
  await sleep(700);
  await shot('player-tooltip');

  // 3. The quality menu.
  await rewind();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.6);
  await playerFrame().evaluate(async () => {
    document.querySelector('.btn.settings').click();
    await new Promise((r) => setTimeout(r, 300));
    [...document.querySelectorAll('.menu .item')].find((i) => /Quality/.test(i.innerText)).click();
  });
  await sleep(500);
  console.log('video', JSON.stringify(await video()));
  await shot('player-quality');
  await page.close();
  await setSettings({ ytForceQuality: false, ytQuality: 'max' });
}

await browser.close();
for (const f of fs.readdirSync(RAW).sort()) console.log(`store/raw/${f}  ${(fs.statSync(path.join(RAW, f)).size / 1024).toFixed(0)} kB`);
