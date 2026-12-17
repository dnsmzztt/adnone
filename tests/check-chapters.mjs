import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

// A long tutorial with creator-written chapters. Use the same tab for wide and narrow layouts.
export async function checkChapters({ page, player, key, click, point, playback, expectPlayback }) {
  await page.goto('https://www.youtube.com/watch?v=kqtD5dpn9C8', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#adnone-player iframe');
  await expectPlayback('Chaptered video loaded', p => p.d > 3400 && [1, 2, 5].includes(p.state));
  const frame = player();
  await frame.waitForSelector('.chapters:not([hidden])', { timeout: 15000 });
  if ((await playback()).state === 5) {
    await click('.play');
    await expectPlayback('Start chaptered video', p => p.state === 1);
  }
  if ((await playback()).state === 1) await key('k');
  const current = await expectPlayback('Paused at opening chapter', p => p.state === 2);
  const marker = await frame.evaluate(() => ({
    count: document.querySelectorAll('.chapter-ticks i').length,
    start: parseFloat(document.querySelector('.chapter-ticks i').style.left),
    chapter: document.querySelector('.chapter-title').innerText,
  }));
  assert.ok(marker.count >= 17 && Math.abs(marker.start * current.d / 100 - 30) < 1);
  assert.match(marker.chapter, /Introduction/i);
  // The watch page can still shift the whole iframe as the description loads.
  for (let i = 0; i < 5; i++) {
    await point('.progress', (54 + i) / current.d);
    if (await frame.$('.progress:hover .tip-chapter:not(:empty)')) break;
  }
  const tip = await frame.evaluate(() => ({
    label: document.querySelector('.tip-chapter').innerText,
    time: document.querySelector('.tip-time').innerText,
    left: document.querySelector('.tip').getBoundingClientRect().left,
  }));
  assert.match(tip.label, /0:30.*What You Can Do/i);
  assert.ok(tip.left >= 0);
  assert.match(tip.time, /^\d+:\d\d$/);
  console.log('PASS Chapter dividers and hover title with start and pointer times', marker.count + 1);
  await click('.chapters');
  await frame.waitForSelector('.chapter-list:not([hidden])');
  assert.match(await frame.$eval('.chapter-list .item:last-child .stamp', el => el.innerText), /^57:43$/);
  await key('ArrowDown');
  await key('Enter');
  await expectPlayback('Select a chapter with Enter, preserving pause', p => Math.abs(p.t - 30) < 1 && p.state === 2);
  await frame.waitForFunction(() => /What You Can Do/.test(document.querySelector('.chapter-title').textContent));
  await key('Space');
  await expectPlayback('Space plays from the selected chapter', p => p.state === 1 && p.t > 30.5 && p.t < 40);
  await key('Space');
  await expectPlayback('Pause before moving to portrait', p => p.state === 2);
  await page.setViewport({ width: 420, height: 850, deviceScaleFactor: 1 });
  await sleep(900);
  await click('.chapters');
  await frame.waitForSelector('.chapter-list:not([hidden])');
  await key('End');
  await sleep(300);
  const bounds = await frame.evaluate(() => {
    const menu = document.querySelector('.chapter-list').getBoundingClientRect();
    const row = document.activeElement.getBoundingClientRect();
    const buttons = [...document.querySelectorAll('.controls button')].map(e => e.getBoundingClientRect()).filter(r => r.width);
    return {
      reachable: menu.x >= 0 && menu.right <= innerWidth && menu.y >= 0 && row.top >= menu.top - 1 && row.bottom <= menu.bottom + 1,
      overlap: buttons.some((b, i) => b.x < 0 || b.right > innerWidth || (i && b.x < buttons[i - 1].right - 1)),
    };
  });
  assert.ok(bounds.reachable && !bounds.overlap, JSON.stringify(bounds));
  await key('Escape');
  await click('.chapters');
  await click('.chapter-list .item:nth-child(3)');
  await expectPlayback('Select a chapter with the mouse in portrait', p => Math.abs(p.t - 75) < 1 && p.state === 2);
  await key('Space');
  // A timestamp alone can be misleading: the media may have no frames at that point.
  // Require three seconds of actual playback, excluding any ads in the native player.
  for (let i = 0; i < 50; i++) {
    await sleep(200);
    const state = await playback();
    if (state?.state === 1 && state.t >= 78 && state.t < 90) {
      console.log('PASS Playback progresses after the second jump');
      return;
    }
    if (await frame.$('.resume-native:not([hidden])')) break;
  }
  assert.match(await frame.$eval('.resume-native:not([hidden])', el => el.textContent), /1:15/);
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), click('.resume-native')]);
  assert.equal(new URL(page.url()).searchParams.get('t'), '75s');
  await page.waitForFunction(() => {
    const ad = document.querySelector('#movie_player.ad-showing');
    if (ad) {
      // Use the ordinary skip button when it becomes available, as a viewer would.
      const skip = ad.querySelector('button.ytp-skip-ad-button, button.ytp-ad-skip-button');
      if (skip?.offsetWidth && !skip.disabled) skip.click();
      return false;
    }
    const v = document.querySelector('#movie_player:not(.ad-showing) video.html5-main-video');
    return !document.querySelector('#adnone-player') && v && !v.paused && v.readyState >= 2 &&
      v.currentTime >= 78 && v.currentTime < 95;
  }, { timeout: 150000, polling: 250 });
  console.log('PASS YouTube resumed from 1:15 and delivered at least three seconds of video');
}
