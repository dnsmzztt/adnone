// Renders assets/icon.svg to PNG icons with Chrome (puppeteer).
import puppeteer from 'puppeteer';
import fs from 'node:fs';
const svg = fs.readFileSync('assets/icon.svg', 'utf8');
const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
for (const size of [16, 32, 48, 96, 128, 256, 512, 1024]) {
  await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  const out = size <= 512 ? `extension/icons/icon-${size}.png` : `assets/icon-${size}.png`;
  await page.screenshot({ path: out, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}
await browser.close();
