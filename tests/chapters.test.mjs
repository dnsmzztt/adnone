// Feed the embed bridge real-world description formats, without network or a browser.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../extension/youtube/bridge.js', import.meta.url), 'utf8');
const origin = 'chrome-extension://adnone';
const first = 'rfscVS0vtbw';

function bridge() {
  let tick;
  const messages = [];
  const video = { video_id: first };
  const details = { videoId: first };
  const player = {
    getPlayerState: () => 1,
    getDuration: () => 16000,
    getVideoData: () => video,
    getPlayerResponse: () => ({ videoDetails: details }),
  };
  runInNewContext(source, {
    URLSearchParams, location: { search: '?an_embed=1&an_n=7', ancestorOrigins: [origin] },
    window: {
      parent: { postMessage(data, target) {
        assert.equal(target, origin);
        messages.push(structuredClone(data));
      } },
      addEventListener() {},
    },
    document: {
      documentElement: { classList: { add() {}, toggle() {} } },
      adoptedStyleSheets: [], getElementById: () => player, querySelector: () => null, addEventListener() {},
    },
    CSSStyleSheet: class { replaceSync() {} },
    setInterval(fn) { tick = fn; },
  });
  const chapters = () => messages.filter((m) => m.type === 'chapters');
  return { tick, details, video, messages, chapters };
}

test('the bridge sends just the chapter titles and times, once, after the description arrives', () => {
  const b = bridge();
  b.tick();
  b.details.shortDescription = 'Private preamble with no timeline yet';
  b.tick();
  assert.deepEqual(b.chapters(), []);
  b.details.shortDescription += [
    '', '⌨️ (0:00) Introduction', '⌨️ (1:45) Installing Python & PyCharm',
    '⌨️ (6:40) Setup & Hello World', '⌨️ (4:20:43) Final chapter', '', 'https://example.com/private',
  ].join('\r\n');
  for (let i = 0; i < 10; i++) b.tick();
  assert.deepEqual(b.chapters(), [{
    an: 1, type: 'chapters', n: '7', id: first, chapters: [
      { t: 0, title: 'Introduction' }, { t: 105, title: 'Installing Python & PyCharm' },
      { t: 400, title: 'Setup & Hello World' }, { t: 15643, title: 'Final chapter' },
    ],
  }]);
  assert.equal(b.messages.filter((m) => m.type === 'state').length, 12);
  assert.doesNotMatch(JSON.stringify(b.messages), /Private preamble|example\.com/);
});

test('accepts title-first timestamps, Unicode, brackets, separators and long minute counts', () => {
  const b = bridge();
  b.details.shortDescription = '開始 [00:00]\nParte due — 01:22\n[03:17] | C++\n🎧 65:02 - Conclusão';
  b.tick();
  assert.deepEqual(b.chapters()[0].chapters, [
    { t: 0, title: '開始' }, { t: 82, title: 'Parte due' },
    { t: 197, title: 'C++' }, { t: 3902, title: 'Conclusão' },
  ]);
});

test('rejects isolated links, invalid times, missing titles, short or unordered lists and out-of-range markers', () => {
  const b = bridge();
  for (const text of [
    'https://example.com/0:00\nhttps://example.com/0:10\nhttps://example.com/0:30',
    '00:00 https://example.com\n00:30 www.example.com\n01:00 https://example.com',
    '0:00\n0:30\n1:00', '00:01 Start\n1:00 Mid\n2:00 End', '0:00 Start\n2:00 End',
    '0:00 Start\n0:80 Mid\n2:00 End', '0:00 Start\n1:75:03 Mid\n2:00:00 End',
    '0:00 Start\n1:00 Mid\n1:00 Duplicate', '0:00 Start\n2:00 Mid\n1:00 Earlier',
    '0:00 Start\n1:00 Mid\n5:00:00 Too late',
  ]) {
    b.details.shortDescription = text;
    b.tick();
    assert.deepEqual(b.chapters(), [], text);
  }
});

test('skips live and stale metadata, then reports each matching video separately', () => {
  const b = bridge();
  b.details.shortDescription = '0:00 Start\n1:00 Middle\n2:00 End';
  b.video.isLive = true;
  b.tick();
  b.video.isLive = false;
  b.video.video_id = 'bbbbbbbbbbb';
  b.tick();
  assert.deepEqual(b.chapters(), []);
  b.details.videoId = b.video.video_id;
  b.tick();
  b.details.videoId = b.video.video_id = first;
  b.tick();
  b.details.videoId = b.video.video_id = 'bbbbbbbbbbb';
  b.tick();
  assert.deepEqual(b.chapters().map((m) => m.id), ['bbbbbbbbbbb', first]);
});
