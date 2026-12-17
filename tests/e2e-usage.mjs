// Use real mouse and keyboard events. A script calling .click() skips focus and pointer capture.
import assert from 'node:assert/strict';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer from 'puppeteer';
import { findChrome } from '../scripts/find-chrome.mjs';
import { checkChapters } from './check-chapters.mjs';
import { openYouTube } from './open-youtube.mjs';

const ext = path.resolve('dist/chrome');
const browser = await puppeteer.launch({
  executablePath: findChrome(), headless: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--mute-audio', '--lang=it-IT',
    '--window-size=1360,900', '--screen-info={1080x1920}'],
  defaultViewport: { width: 1360, height: 900 },
});
try {
  const worker = await (await browser.waitForTarget(t => t.type() === 'service_worker')).worker();
  const set = values => worker.evaluate(v => chrome.storage.local.set(v), values);
  const page = await browser.newPage();
  const key = k => page.keyboard.press(k);
  const player = () => page.frames().find(f => f.url().includes('/player/player.html'));
  const embed = () => page.frames().find(f => f.url().includes('/embed/') && f.url().includes('an_embed=1'));
  const playback = async () => embed()?.evaluate(() => {
    const p = document.getElementById('movie_player');
    if (!p?.getPlayerState) return null;
    return {
      state: p.getPlayerState(), t: p.getCurrentTime(), d: p.getDuration(),
      vol: p.getVolume(), muted: p.isMuted(), rate: p.getPlaybackRate(),
    };
  });
  async function expectPlayback(label, matches) {
    let last;
    for (let i = 0; i < 80; i++) {
      last = await playback();
      if (last && matches(last)) { console.log('PASS', label); return last; }
      await sleep(200);
    }
    assert.fail(label + ' — ' + JSON.stringify(last));
  }
  async function box(selector) {
    const rect = await (await player().$(selector)).boundingBox();
    assert.ok(rect?.width && rect.height, selector + ' is visible');
    return rect;
  }
  async function point(selector, fraction = 0.5) {
    const b = await box(selector);
    await page.mouse.move(b.x + b.width * fraction, b.y + b.height / 2);
    await sleep(250);
  }
  async function click(selector) {
    await point(selector);
    await page.mouse.down();
    await page.mouse.up();
    await sleep(250);
  }
  const focused = () => player().evaluate(() => document.activeElement.innerText);
  await openYouTube(page, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  await page.waitForSelector('#adnone-player iframe');
  await expectPlayback('Video ready', p => p.d > 0 && [1, 2, 5].includes(p.state));
  await player().waitForSelector('#ui:not(.loading)');
  if ((await playback()).state !== 1) await click('.play');
  await expectPlayback('Playing', p => p.state === 1 && p.t > 1);
  await key('k');
  await expectPlayback('Pause', p => p.state === 2);
  await key('5');
  const half = await expectPlayback('Seek while paused', p => p.state === 2 && Math.abs(p.t - p.d / 2) < 1);
  await click('.settings');
  const first = await focused();
  await key('ArrowDown');
  assert.notEqual(await focused(), first);
  await key('End');
  assert.match(await focused(), /Quality/);
  await key('ArrowRight');
  assert.match(await focused(), /Auto/);
  await key('ArrowLeft');
  assert.match(await focused(), /Quality/);
  await key('Escape');
  assert.ok(await player().evaluate(() => document.querySelector('.menu').hidden && document.activeElement.matches('.settings')));
  const afterMenu = await playback();
  assert.equal(afterMenu.vol, half.vol);
  assert.ok(Math.abs(afterMenu.t - half.t) < 1);
  console.log('PASS Menu navigation leaves volume and timeline alone');
  await key('Space');
  await expectPlayback('Space after Escape plays instead of reopening settings', p => p.state === 1);
  await click('.settings');
  await key('Space');
  await expectPlayback('Space inside settings pauses instead of selecting a row', p => p.state === 2);
  assert.ok(await player().evaluate(() => document.querySelector('.menu').hidden));
  await click('.settings');
  await key('Escape');
  await key('Tab');
  assert.ok(await player().evaluate(() => document.activeElement.matches('button')));
  await key('Space');
  await expectPlayback('Space after Tab plays instead of activating the focused button', p => p.state === 1);
  await key('Space');
  await expectPlayback('A second Space pauses', p => p.state === 2);
  await key('5');
  await expectPlayback('Seek back to half', p => Math.abs(p.t - half.t) < 1);
  await click('.settings');
  await page.mouse.click(15, 35);
  await player().waitForSelector('.menu[hidden]');
  await point('.progress', 0.75);
  await page.mouse.down();
  await key('Escape');
  await page.mouse.up();
  await sleep(500);
  assert.ok(Math.abs((await playback()).t - half.t) < 1);
  console.log('PASS Outside click closes settings and Escape cancels a seek');

  await point('.mute');
  await point('.vol-track', 0.4);
  await page.mouse.down();
  await page.mouse.up();
  const adjusted = await expectPlayback('Set volume with mouse', p => !p.muted && p.vol >= 35 && p.vol <= 45);
  await page.mouse.wheel({ deltaX: 40, deltaY: 0 });
  await sleep(400);
  assert.equal((await playback()).vol, adjusted.vol);
  const track = await box('.vol-track');
  await page.mouse.down();
  await page.mouse.move(track.x - 1, track.y + track.height / 2, { steps: 10 });
  await page.mouse.up();
  await expectPlayback('Dragging to zero mutes', p => p.muted);
  await key('m');
  await expectPlayback('Unmute restores volume before drag', p => !p.muted && p.vol === adjusted.vol);
  await click('.mute');
  await expectPlayback('Mute with mouse', p => p.muted && p.state === 2);
  await key('Space');
  await expectPlayback('Space resumes without unmuting', p => p.muted && p.state === 1);
  await key('>');
  await expectPlayback('Speed increased', p => p.rate === 1.25);
  await key('k');
  const paused = await expectPlayback('Pause before switching players', p => p.state === 2);
  await sleep(400); // Let the bridge report the paused position to the page.
  await set({ ytPlayer: false });
  await page.waitForSelector('#adnone-player', { hidden: true });
  const native = await page.evaluate(() => {
    const v = document.querySelector('#movie_player video');
    return { paused: v.paused, t: v.currentTime, muted: v.muted, ad: !!document.querySelector('#movie_player.ad-showing') };
  });
  assert.ok(native.paused && native.muted);
  if (!native.ad) assert.ok(Math.abs(native.t - paused.t) < 1);
  await set({ ytPlayer: true });
  await page.waitForSelector('#adnone-player iframe');
  await expectPlayback('Re-enable keeps pause, position and mute', p =>
    [2, 5].includes(p.state) && Math.abs(p.t - paused.t) < 1.5 && p.muted && p.vol === adjusted.vol);
  await key('k');
  await expectPlayback('Resume from the same point at the chosen speed', p =>
    p.state === 1 && p.t >= paused.t && p.t < paused.t + 8 && p.muted && p.rate === 1.25);

  // Move the same playing tab between landscape and portrait. Verify the actual
  // media time independently of the indicator, including a release below the iframe.
  async function screen(width, height, deviceScaleFactor = 1) {
    await page.setViewport({ width, height, deviceScaleFactor });
    await sleep(600);
    await page.waitForFunction(() => {
      const host = document.querySelector('#movie_player').getBoundingClientRect();
      const overlay = document.querySelector('#adnone-player iframe').getBoundingClientRect();
      return ['x', 'y', 'width', 'height'].every(k => Math.abs(host[k] - overlay[k]) <= 1);
    });
  }
  async function dragTo(target, distance, label, playing = false) {
    const r = await box('.progress');
    const y = r.y + r.height / 2;
    await page.mouse.move(r.x + (1 - target) * r.width, y);
    await sleep(150);
    await page.mouse.down();
    await page.mouse.move(r.x + target * r.width, y + distance, { steps: 9 });
    await player().waitForFunction(fraction => {
      const r = document.querySelector('.progress.drag')?.getBoundingClientRect();
      const knob = document.querySelector('.scrubber').getBoundingClientRect();
      return r && Math.abs(knob.x + knob.width / 2 - r.x - fraction * r.width) < 2;
    }, { timeout: 3500 }, target);
    await page.mouse.up();
    await player().waitForSelector('.progress:not(.drag)', { timeout: 3500 });
    await expectPlayback(label, p => p.state === (playing ? 1 : 2) && Math.abs(p.t - p.d * target) < (playing ? 3 : 1));
  }
  await screen(1080, 1920);
  await dragTo(0.65, 230, 'Portrait while playing, release below the video', true);
  await key('Space');
  await expectPlayback('Space after dragging pauses', p => p.state === 2);
  await dragTo(0.28, 0, 'Portrait while paused, drag back');
  await key('f');
  await page.waitForFunction(() => document.fullscreenElement?.id === 'adnone-player');
  await sleep(700);
  await dragTo(0.76, 0, 'Portrait fullscreen');
  await key('f');
  await page.waitForFunction(() => !document.fullscreenElement);
  await sleep(700);
  await key('t');
  await page.waitForFunction(() => document.querySelector('ytd-watch-flexy')?.hasAttribute('theater'));
  await sleep(500);
  await dragTo(0.33, 130, 'Portrait theater mode');
  await key('t');
  await page.waitForFunction(() => !document.querySelector('ytd-watch-flexy')?.hasAttribute('theater'));
  for (const [w, h, scale] of [[900, 1600, 1.25], [720, 1280, 2], [540, 960, 2], [420, 850, 1], [360, 780, 1]]) {
    await screen(w, h, scale);
    await dragTo(0.81, 0, `Drag forward at ${w}×${h} (${scale}×)`);
    await page.evaluate(() => window.scrollTo(0, 100));
    await sleep(350);
    await dragTo(0.29, 230, 'Scroll, then release below the player');
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  await screen(1080, 1920);
  const start = await box('.progress');
  const x = start.x + start.width * 0.55;
  await page.mouse.move(x, start.y + start.height / 2);
  await page.mouse.down();
  await screen(720, 1280);
  const resized = await box('.progress');
  await page.mouse.up();
  await expectPlayback('Release uses the new width after resizing', p =>
    p.state === 2 && Math.abs(p.t - p.d * (x - resized.x) / resized.width) < 1);
  const fixedX = resized.x + resized.width * 0.32;
  await page.mouse.move(fixedX, resized.y + resized.height / 2);
  await page.mouse.down();
  await screen(360, 780);
  const narrow = await box('.progress');
  await page.mouse.up();
  await expectPlayback('Resize moves the player away from the mouse before release', p =>
    p.state === 2 && Math.abs(p.t - p.d * (fixedX - narrow.x) / narrow.width) < 1);
  await screen(1360, 900);
  await dragTo(0.72, 0, 'Back to landscape');
  await checkChapters({ page, player, key, click, point, playback, expectPlayback });
} finally {
  await browser.close();
}
