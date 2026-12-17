// Fresh test profiles can see either Google's consent page or a dialog over the video.
// Only the test browser chooses "Reject all". A hidden duplicate or a button that YouTube
// replaces during startup must not count as a successful click.
import { setTimeout as sleep } from 'node:timers/promises';

export async function openYouTube(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  let clicked = false;
  for (let i = 0; i < 24; i++) {
    await sleep(500);
    try {
      const target = await page.evaluate(() => {
        const label = /^(Reject all|Rifiuta tutto)$/i;
        for (const el of document.querySelectorAll('button, [role="button"]')) {
          if (el.disabled || ![el.innerText, el.getAttribute('aria-label')].some((s) => label.test(s?.trim()))) continue;
          let b = el.getBoundingClientRect();
          if (!b.width || !b.height || getComputedStyle(el).visibility !== 'visible') continue;
          if (b.top < 0 || b.bottom > innerHeight) {
            el.scrollIntoView({ block: 'center', behavior: 'instant' });
            b = el.getBoundingClientRect();
          }
          const x = b.x + b.width / 2, y = b.y + b.height / 2;
          if (el.contains(document.elementFromPoint(x, y))) return { x, y };
        }
        const dialog = document.querySelector('ytd-consent-bump-v2-lightbox');
        return { done: location.hostname === 'www.youtube.com' && !dialog?.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2)) };
      });
      if (target.x !== undefined) {
        await page.mouse.click(target.x, target.y);
        clicked = true;
        await sleep(500);
      } else if (clicked && target.done) return;
    } catch (e) {
      // The separate consent page can navigate during a query.
      if (page.isClosed() || !/context|detached|navigation/i.test(e.message)) throw e;
    }
  }
}
