// Renders the AdNone icon (a target, with an arrow in the bullseye while AdNone is on) to the PNG
// icons of the extension and of the Safari app.
// Usage: npm run icons
//  - Toolbar (16/32 px): with the arrow when AdNone is on, without it when it is off; a grey gradient for
//    light toolbars ("black" files) and white to palest grey for dark ones ("white" files):
//    background.js picks one of the four.
//  - 48 px and up, store, Safari app: assets/icon.svg (grey gradient).
import puppeteer from 'puppeteer';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(f, 'utf8');
const on = read('assets/mark-on.svg');
const off = read('assets/mark-off.svg');
const sticker = read('assets/icon.svg');
const app = read('assets/icon-app.svg'); // iOS masks the app icon itself: opaque, square, full bleed
const APP = 'safari/AdNone/Shared (App)';
const MAC = `${APP}/Assets.xcassets/AppIcon.appiconset`;
// The two colours of the diagonal gradient (assets/mark-*.svg read them from --ink-1 / --ink-2).
const BLACK = ['#7a7a80', '#18181a'];
const WHITE = ['#ffffff', '#c6c6cc'];

const outputs = [];
for (const size of [16, 32]) {
  for (const [state, svg] of [['on', on], ['off', off]]) {
    outputs.push([size, `extension/icons/toolbar-${state}-black-${size}.png`, svg, BLACK]);
    outputs.push([size, `extension/icons/toolbar-${state}-white-${size}.png`, svg, WHITE]);
  }
  outputs.push([size, `extension/icons/icon-${size}.png`, on, BLACK]); // manifest default
}
outputs.push(
  ...[48, 96, 128, 256, 512].map((s) => [s, `extension/icons/icon-${s}.png`, sticker]),
  [1024, 'assets/icon-1024.png', sticker],
  [128, `${APP}/Resources/Icon.png`, sticker],
  [128, `${APP}/Assets.xcassets/LargeIcon.imageset/icon-128.png`, sticker],
  ...[16, 32, 128, 256, 512].flatMap((s) => [[s, `${MAC}/mac-icon-${s}@1x.png`, sticker], [s * 2, `${MAC}/mac-icon-${s}@2x.png`, sticker]]),
  [1024, `${MAC}/universal-icon-1024@1x.png`, app],
);

const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
for (const [size, out, svg, color = BLACK] of outputs) {
  await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
  await page.setContent(`<html><body style="margin:0;background:transparent;--ink-1:${color[0]};--ink-2:${color[1]}">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  await page.screenshot({ path: out, omitBackground: svg !== app, clip: { x: 0, y: 0, width: size, height: size } });
}
await browser.close();
console.log(`rendered ${outputs.length} icons`);
