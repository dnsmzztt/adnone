// Renders the Chrome Web Store images: every [data-out] element of store/images.html becomes
// store/<name>.png at the element's own size (1280×800 screenshots, 440×280 tile, 1400×560 marquee).
// The store wants 24-bit PNGs without alpha, so the page is rendered opaque.
// Run scripts/store-shots.mjs first: it takes the real screenshots these images are made of.
import puppeteer from 'puppeteer';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome } from './find-chrome.mjs';

const STORE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'store');
const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, defaultViewport: { width: 1480, height: 900, deviceScaleFactor: 1 } });
const page = await browser.newPage();
await page.goto(pathToFileURL(path.join(STORE, 'images.html')).href, { waitUntil: 'networkidle0' });
const broken = await page.evaluate(() => [...document.images].filter((i) => !i.naturalWidth).map((i) => i.getAttribute('src')));
if (broken.length) throw new Error(`missing screenshots: ${broken.join(', ')} (run scripts/store-shots.mjs)`);
for (const el of await page.$$('[data-out]')) {
  const name = await el.evaluate((e) => e.dataset.out);
  await el.screenshot({ path: path.join(STORE, `${name}.png`), omitBackground: false });
  const box = await el.boundingBox();
  console.log(`store/${name}.png  ${box.width}×${box.height}`);
}
await browser.close();
