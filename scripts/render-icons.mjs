// Renders assets/icon.svg to the PNG icons of the extension and of the Safari app (Chrome, puppeteer).
// Usage: npm run icons
import puppeteer from 'puppeteer';
import fs from 'node:fs';

const svg = fs.readFileSync('assets/icon.svg', 'utf8');
// Toolbar sizes get their own drawing (bolder mark): black tile for light toolbars, white tile for
// dark ones (the extension switches between them with the browser's theme).
const small = fs.readFileSync('assets/icon-toolbar.svg', 'utf8');
const smallWhite = fs.readFileSync('assets/icon-toolbar-white.svg', 'utf8');
// The full logo in white, for dark surfaces (the popup's header in the dark theme).
const white = fs.readFileSync('assets/icon-white.svg', 'utf8');
// iOS masks the app icon itself: it wants an opaque, square, full-bleed image.
const fullBleed = svg.replace('rx="28.6"', 'rx="0"').replace('rx="27.8"', 'rx="0"');
const APP = 'safari/AdNone/Shared (App)';
const MAC = `${APP}/Assets.xcassets/AppIcon.appiconset`;

const outputs = [
  ...[16, 32].map((s) => [s, `extension/icons/icon-${s}.png`, small]),
  ...[16, 32].map((s) => [s, `extension/icons/toolbar-white-${s}.png`, smallWhite]),
  [96, 'extension/icons/logo-white-96.png', white],
  ...[48, 96, 128, 256, 512].map((s) => [s, `extension/icons/icon-${s}.png`]),
  [1024, 'assets/icon-1024.png'],
  [128, `${APP}/Resources/Icon.png`],
  [128, `${APP}/Assets.xcassets/LargeIcon.imageset/icon-128.png`],
  ...[16, 32].flatMap((s) => [[s, `${MAC}/mac-icon-${s}@1x.png`, small], [s * 2, `${MAC}/mac-icon-${s}@2x.png`, small]]),
  ...[128, 256, 512].flatMap((s) => [[s, `${MAC}/mac-icon-${s}@1x.png`], [s * 2, `${MAC}/mac-icon-${s}@2x.png`]]),
  [1024, `${MAC}/universal-icon-1024@1x.png`, fullBleed],
];

const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
for (const [size, out, source = svg] of outputs) {
  await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
  await page.setContent(`<html><body style="margin:0;background:transparent">${source.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  await page.screenshot({ path: out, omitBackground: source !== fullBleed, clip: { x: 0, y: 0, width: size, height: size } });
}
await browser.close();
console.log(`rendered ${outputs.length} icons`);
