// Exercise the real frame scripts with deterministic YouTube messages, storage and timers.
// No network, installed browser or extension build is needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const YT = 'https://www.youtube.com';
const EXT = 'chrome-extension://test';
const first = 'aaaaaaaaaaa';
const next = 'bbbbbbbbbbb';
const source = (file) => readFileSync(new URL('../extension/' + file, import.meta.url), 'utf8');

function fixture() {
  const timers = new Set();
  let now = Date.now();
  const elements = new Map();
  const node = () => {
    const listeners = {};
    const classes = new Set();
    return {
      dataset: {}, style: {}, children: [],
      replaceChildren(...children) { this.children = children; },
      classList: {
        add: (k) => classes.add(k), remove: (k) => classes.delete(k),
        contains: (k) => classes.has(k), toggle: (k, on) => on ? classes.add(k) : classes.delete(k),
      },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      emit(type, e) { for (const fn of listeners[type] || []) fn(e); },
      querySelector: () => node(), setAttribute() {}, getAttribute() {}, setPointerCapture() {},
      getBoundingClientRect: () => ({ left: 0, width: 100 }),
    };
  };
  const element = (s) => {
    if (!elements.has(s)) elements.set(s, node());
    return elements.get(s);
  };
  const document = { ...node(), createElement: node, documentElement: node(), querySelector: element, querySelectorAll: () => [] };
  const messages = [];
  const window = { ...node(), parent: { postMessage: (msg) => messages.push(structuredClone(msg)) } };
  const context = {
    URL, URLSearchParams, document, window, performance, requestAnimationFrame() {},
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, delay) {
      const timer = { fn, at: now + delay };
      timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => timers.delete(timer),
    setInterval() {}, clearInterval() {},
  };
  // Advance wall time and deadlines together so overlapping seeks can be tested without sleeps.
  function fire(ms) {
    const until = now + ms;
    while (timers.size) {
      const timer = [...timers].sort((a, b) => a.at - b.at)[0];
      if (timer.at > until) break;
      now = timer.at;
      timers.delete(timer);
      timer.fn();
    }
    now = until;
  }
  return { context, element, window, document, messages, fire };
}

function player(query = '') {
  const f = fixture();
  const { context, element, window } = f;
  const yt = element('#yt');
  const commands = [];
  const stored = {};
  yt.contentWindow = {
    location: { replace: (url) => { yt.src = url; } },
    postMessage: (msg) => commands.push(structuredClone(msg)),
  };
  context.location = { search: `?v=${first}&origin=${YT}${query}` };
  context.chrome = { runtime: { getURL: (file) => EXT + '/' + file }, storage: {
    local: { get: async () => stored, set: (data) => Object.assign(stored, data) },
    onChanged: { addListener() {} },
  } };
  runInNewContext(source('common.js'), context);
  runInNewContext(source('player/player.js'), context);
  const fromPage = (data) => window.emit('message', { source: window.parent, origin: YT, data: { an: 1, ...data } });
  const fromEmbed = (data) => window.emit('message', { source: yt.contentWindow, origin: YT, data });
  const state = (props = {}) => fromEmbed({
    an: 1, type: 'state', n: '1', id: first, t: 10, d: 100, rate: 1, state: 2,
    vol: 50, muted: false, loaded: 0.6, tracks: [], ...props,
  });
  const ready = new Promise((resolve) => setImmediate(resolve));
  return { ...f, ready, yt, fromPage, fromEmbed, state, commands, stored, url: () => new URL(yt.src) };
}

test('navigation and timestamp changes win against initial settings and stale bridge states', async () => {
  const p = player();
  p.fromPage({ type: 'load', id: next, t: 32 });
  await p.ready;
  assert.equal(p.url().pathname, '/embed/' + next);
  assert.equal(p.url().searchParams.get('start'), '32');
  p.fromPage({ type: 'seek', t: 50 });
  p.state({ id: next, state: -1 });
  p.state({ id: next });
  p.state({ id: next, t: 12 });
  assert.equal(p.element('.cur').textContent, '0:50');
  assert.deepEqual(p.commands.filter((c) => c.fn === 'seek').map((c) => c.args), [[50]]);
  p.state({ id: next, t: 50 });
  p.state({ id: next, t: 51 });
  assert.equal(p.element('.cur').textContent, '0:51');
  p.fromPage({ type: 'load', id: first });
  p.state({ id: next, n: '1', state: 0 });
  assert.equal(p.messages.some((m) => m.type === 'ended'), false);
});

test('native fallback keeps the new timestamp and announces the end only once', async () => {
  const p = player();
  await p.ready;
  p.yt.emit('load');
  p.fromPage({ type: 'load', id: next, t: 53 });
  p.fire(10000);
  assert.equal(p.url().searchParams.get('controls'), '0');
  p.yt.emit('load');
  p.fire(10000);
  assert.equal(p.url().searchParams.get('controls'), '1');
  assert.equal(p.url().searchParams.get('start'), '53');
  assert.equal(p.element('#ui').hidden, true);
  const nativeUrl = p.url().href;
  p.yt.emit('load');
  p.fire(10000);
  p.state({ id: next, n: '3' }); // a late bridge message cannot re-enable the overlay
  assert.equal(p.url().href, nativeUrl);
  assert.equal(p.element('#ui').hidden, true);
  p.fromEmbed({ event: 'onStateChange', info: 0 });
  p.fromEmbed({ event: 'infoDelivery', info: { playerState: 0 } });
  assert.deepEqual(p.messages, [{ an: 1, type: 'ended', id: next }]);
});

test('volume, mute and pointer drags do not leak across fast video switches', async () => {
  const p = player();
  await p.ready;
  p.state();
  p.fromPage({ type: 'key', key: 'ArrowDown' });
  p.fromPage({ type: 'key', key: 'm' });
  const bar = p.element('.progress');
  bar.emit('pointerdown', { button: 0, clientX: 75 });
  p.fromPage({ type: 'load', id: next });
  bar.emit('pointerup');
  assert.equal(bar.classList.contains('drag'), false);
  assert.equal(p.url().searchParams.get('an_vol'), '45');
  assert.equal(p.url().searchParams.get('an_m'), '1');
  p.fire(300);
  assert.deepEqual(p.stored, { ytVolume: 45, ytMuted: true });
});

test('playback messages carry the current video and report pause changes within a second', async () => {
  const p = player();
  await p.ready;
  p.state({ state: 1 });
  p.state({ state: 1, t: 10.1 });
  p.state({ state: 2, t: 10.2 });
  p.state({ state: 0, t: 100 });
  assert.deepEqual(p.messages.filter((m) => m.type === 'playback').map((m) => [m.id, m.t, m.playing]),
    [[first, 10, true], [first, 10.2, false], [first, 100, false]]);
  assert.deepEqual(p.messages.at(-1), { an: 1, type: 'ended', id: first });
});

test('a paused handoff cues the correct time and passes audio and speed to the embed', async () => {
  const p = player('&paused=1&t=72.6&vol=45&muted=1&rate=1.5');
  await p.ready;
  const q = p.url().searchParams;
  assert.deepEqual(['autoplay', 'start', 'an_vol', 'an_m'].map(k => q.get(k)), ['0', '72', '45', '1']);
  p.state({ state: 5, t: 0 });
  assert.equal(p.element('.cur').textContent, '1:12');
  assert.ok(!p.commands.some(c => c.fn === 'play'));
  p.state({ state: 1, rates: [1, 1.5] });
  assert.deepEqual(p.commands.filter(c => c.fn === 'rate').map(c => c.args), [[1.5]]);
  p.state({ state: 1, t: 10.1, muted: true, rate: 1.5 });
  assert.deepEqual(p.messages.at(-1), {
    an: 1, type: 'playback', id: first, playing: true, t: 10.1, vol: 50, muted: true, rate: 1.5,
  });
});

const nativeRequests = p => p.messages.filter(m => m.type === 'resume-native');

test('a stalled seek offers the chosen time after four seconds and only a click requests YouTube', async () => {
  const p = player();
  await p.ready;
  const button = p.element('.resume-native');
  const bar = p.element('.progress');
  p.state({ state: 1, t: 30 });
  bar.emit('pointerdown', { button: 0, pointerId: 1, clientX: 30 });
  bar.emit('pointerup', { pointerId: 1, clientX: 75.8 });
  p.state({ state: 3, t: 75.8 });
  p.fire(2000);
  p.state({ state: 3, t: 75.8 }); // repeated bridge reports must not reset the clock
  p.fire(1999);
  assert.equal(button.hidden, true);
  button.emit('click');
  p.fire(1);
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, 'Continue on YouTube at 1:15');
  assert.deepEqual(nativeRequests(p), []);
  button.emit('click');
  button.emit('click');
  assert.deepEqual(nativeRequests(p), [{ an: 1, type: 'resume-native', id: first, t: 75 }]);
});

test('a second jump gets a new deadline and ignores a late report from the previous position', async () => {
  const p = player();
  await p.ready;
  const button = p.element('.resume-native');
  p.state({ state: 1 });
  p.fromPage({ type: 'seek', t: 75 });
  p.state({ state: 3, t: 75 });
  p.fire(3000);
  p.fromPage({ type: 'seek', t: 30 });
  p.state({ state: 1, t: 75.4 }); // the old position is ahead of the new target
  p.state({ state: 3, t: 30 });
  p.fire(3999);
  assert.equal(button.hidden, true);
  p.fire(1);
  assert.equal(button.textContent, 'Continue on YouTube at 0:30');
  button.emit('click');
  assert.deepEqual(nativeRequests(p), [{ an: 1, type: 'resume-native', id: first, t: 30 }]);
});

test('paused and cued videos wait for play, and a manual pause cancels the pending offer', async () => {
  const p = player('&paused=1&t=75');
  await p.ready;
  const button = p.element('.resume-native');
  p.state({ state: -1, t: 0 });
  p.fire(5000);
  assert.equal(button.hidden, true);
  p.state({ state: 5, t: 0 });
  p.element('.play').emit('click');
  p.state({ state: 3, t: 75 });
  p.fire(3900);
  p.fromPage({ type: 'key', key: 'k' });
  p.state({ state: 2, t: 75 });
  p.fire(5000);
  assert.equal(button.hidden, true);
  p.fromPage({ type: 'key', key: ' ' });
  p.state({ state: 3, t: 75 });
  p.fire(4000);
  assert.equal(button.hidden, false);
  p.element('.play').emit('click');
  assert.equal(button.hidden, true);
  assert.deepEqual(nativeRequests(p), []);
});

test('real progress retires the offer even if the same video buffers again', async () => {
  const p = player('&t=75');
  await p.ready;
  const button = p.element('.resume-native');
  p.state({ state: -1, t: 0 });
  p.fire(4000);
  assert.equal(button.hidden, false);
  p.state({ state: 1, t: 75.6 });
  assert.equal(button.hidden, true);
  p.state({ state: 3, t: 76 });
  p.fire(5000);
  button.emit('click');
  assert.equal(button.hidden, true);
  assert.deepEqual(nativeRequests(p), []);
});

test('switching videos clears both a pending timeout and an already visible offer', async () => {
  const p = player('&t=30');
  await p.ready;
  const button = p.element('.resume-native');
  p.state({ state: 3, t: 30 });
  p.fire(3500);
  p.fromPage({ type: 'load', id: next, t: 75 });
  p.state({ state: 3, id: next, n: '2', t: 75 });
  p.state({ state: 3, n: '1', t: 30 });
  p.fire(500);
  assert.equal(button.hidden, true);
  p.fire(3500);
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, 'Continue on YouTube at 1:15');
  p.fromPage({ type: 'load', id: first, t: 0 });
  p.state({ state: 3, n: '3', t: 0 });
  p.fire(5000);
  assert.equal(button.hidden, true);
  button.emit('click');
  assert.deepEqual(nativeRequests(p), []);
});

test('no native offer for subsecond seeks, live streams, completed videos or embed errors', async () => {
  const p = player();
  await p.ready;
  p.state({ state: 1 });
  for (const props of [{ t: 0.8 }, { live: true }, { state: 0 }, { error: 'unavailable' }]) {
    p.fromPage({ type: 'seek', t: props.t ?? 75 });
    p.state({ state: 3, t: 75, ...props });
    p.fire(4000);
    assert.equal(p.element('.resume-native').hidden, true, JSON.stringify(props));
    p.state({ state: 1 });
  }
  assert.deepEqual(nativeRequests(p), []);
});

test('chapter ticks and titles follow the pointer, playback position and current video', async () => {
  const p = player();
  await p.ready;
  const chapters = [{ t: 0, title: 'Intro' }, { t: 20, title: 'Setup' }, { t: 70, title: 'Tests' }];
  const fallback = { an: 1, type: 'chapters', id: first, n: '1', chapters };
  p.fromEmbed(fallback);
  p.state();
  assert.deepEqual(p.element('.chapter-ticks').children.map(c => c.style.left), ['20%', '70%']);
  assert.equal(p.element('.chapter-title').textContent, 'Intro');
  p.element('.progress').emit('pointermove', { clientX: 75 });
  assert.equal(p.element('.tip-chapter').textContent, '1:10 · Tests');
  assert.equal(p.element('.tip-time').textContent, '1:15');
  p.state({ t: 20 });
  assert.equal(p.element('.chapter-title').textContent, 'Setup');
  p.fromPage({ type: 'chapters', id: first, chapters: [chapters[0], { t: 20, title: 'Official title' }] });
  p.fromEmbed(fallback);
  assert.equal(p.element('.chapter-title').textContent, 'Official title');
  p.fromPage({ type: 'load', id: next });
  p.state({ id: next, n: '2' });
  p.fromEmbed(fallback);
  p.fromPage({ type: 'chapters', id: first, chapters });
  assert.equal(p.element('.chapters').hidden, true);
  assert.equal(p.element('.chapter-ticks').children.length, 0);
  assert.equal(p.element('.chapter-title').textContent, '');
});

test('no chapter controls for live streams, malformed lists or out-of-range timestamps', async () => {
  const p = player();
  await p.ready;
  p.state();
  for (const times of [[5], [0, 0, 8], [0, 8, 2], [-1, 0, 3], [0, 200, 300]]) {
    p.fromPage({ type: 'chapters', id: first, chapters: times.map(t => ({ t, title: 'Chapter' })) });
    assert.equal(p.element('.chapters').hidden, true);
  }
  p.state({ live: true });
  p.fromPage({ type: 'chapters', id: first, chapters: [0, 20, 30].map(t => ({ t, title: 'Chapter' })) });
  assert.equal(p.element('.chapters').hidden, true);
});

test('the chosen rate survives incompatible videos and is applied once on a compatible video', async () => {
  const p = player();
  await p.ready;
  const rates = [1, 1.25, 1.5];
  p.state({ rates });
  p.fromPage({ type: 'key', key: '>' });
  p.fromPage({ type: 'load', id: next });
  p.state({ id: next, n: '2', state: 1, rates: [1] });
  assert.equal(p.commands.filter(c => c.fn === 'rate').length, 1);
  p.fromPage({ type: 'load', id: first });
  p.state({ n: '3', state: 1, rates });
  p.state({ n: '3', state: 1, rates, rate: 1.25 });
  assert.deepEqual(p.commands.filter(c => c.fn === 'rate').map(c => c.args), [[1.25], [1.25]]);
});

test('a cancelled seek, horizontal scroll and repeated toggle keys have no side effects', async () => {
  const p = player();
  await p.ready;
  p.state();
  const bar = p.element('.progress');
  const start = p.commands.length;
  for (const key of ['m', 'k', 'N']) {
    p.document.emit('keydown', { key, repeat: true, shiftKey: true, preventDefault() {} });
  }
  p.element('.volume').emit('wheel', { deltaX: 60, deltaY: 1, preventDefault: assert.fail });
  for (const cancel of ['Escape', 'pointercancel', 'lostpointercapture', 'blur']) {
    bar.emit('pointerdown', { button: 0, clientX: 75 });
    if (cancel === 'Escape') p.fromPage({ type: 'key', key: cancel });
    else if (cancel === 'blur') p.window.emit(cancel);
    else bar.emit(cancel, {});
    bar.emit('pointerup');
    assert.ok(!bar.classList.contains('drag'));
  }
  assert.equal(p.commands.length, start);
  assert.ok(!p.messages.some(m => m.type === 'action'));
});

test('Space controls playback even with focus on a button, while Enter activates that control', async () => {
  const p = player();
  await p.ready;
  p.state({ state: 1 });
  const pressed = key => {
    let consumed = false;
    p.document.emit('keydown', { key, target: { closest: () => p.element('.mute') }, preventDefault() { consumed = true; } });
    return consumed;
  };
  assert.ok(pressed(' '));
  assert.equal(p.commands.at(-1).fn, 'pause');
  assert.ok(!pressed('Enter'));
  assert.ok(pressed(' '));
  assert.equal(p.commands.at(-1).fn, 'play');
});

test('releasing over the outer page uses the new bounds and commits the seek exactly once', async () => {
  const p = player();
  await p.ready;
  p.window.innerWidth = 500;
  p.state();
  const bar = p.element('.progress');
  const drag = (event, x, pointerId = 7) => p.fromPage({ type: 'drag', event, pointerId, x });
  bar.emit('pointerdown', { button: 0, pointerId: 7, clientX: 80 });
  bar.getBoundingClientRect = () => ({ left: 50, width: 400 });
  drag('pointermove', 0.3);
  assert.equal(p.element('.cur').textContent, '0:25');
  drag('pointerup', 0.8, 8);
  assert.ok(bar.classList.contains('drag'));
  drag('pointerup', 0.58);
  bar.emit('pointerup', { pointerId: 7, clientX: 400 });
  assert.ok(!bar.classList.contains('drag'));
  assert.deepEqual(p.commands.filter(c => c.fn === 'seek').map(c => c.args), [[60]]);
  bar.emit('pointerdown', { button: 0, pointerId: 7, clientX: 350 });
  drag('pointercancel', 0.9);
  drag('pointerup', 0.9);
  assert.equal(p.commands.filter(c => c.fn === 'seek').length, 1);
});

test('dragging to zero remembers the original volume, cancelling restores even a muted level', async () => {
  const p = player();
  await p.ready;
  p.state();
  const slider = p.element('.vol-slider');
  slider.emit('pointerdown', { button: 0, clientX: 50 });
  slider.emit('pointermove', { clientX: 3 });
  slider.emit('pointermove', { clientX: 0 });
  slider.emit('pointerup', { clientX: 0 });
  assert.deepEqual(p.commands.at(-1).args, [true, 50]);
  p.fire(300);
  assert.deepEqual(p.stored, { ytVolume: 50, ytMuted: true });
  slider.emit('pointerdown', { button: 0, clientX: 0 });
  slider.emit('pointermove', { clientX: 95 });
  slider.emit('pointercancel', {});
  slider.emit('pointerup');
  p.fire(300);
  assert.deepEqual(p.stored, { ytVolume: 50, ytMuted: true });
});

test('bridge leaves native controls intact after a fallback', () => {
  const { context, document } = fixture();
  context.location = { search: '?an_embed=1&controls=1', ancestorOrigins: [EXT] };
  runInNewContext(source('youtube/bridge.js'), context);
  assert.equal(document.documentElement.classList.contains('an-embed'), false);
});

test('a late caption track cannot undo a newer selection or turn captions back on', () => {
  const { context, document, window, fire } = fixture();
  context.location = { search: '?an_embed=1&controls=0', ancestorOrigins: [EXT] };
  context.CSSStyleSheet = class { replaceSync() {} };
  document.adoptedStyleSheets = [];
  const chosen = [];
  let tracks = [];
  const movie = {
    getPlayerState: () => 1,
    getOption: (_, option) => option === 'tracklist' ? tracks : null,
    setOption: (_, __, track) => chosen.push(track.languageCode),
  };
  document.getElementById = () => movie;
  runInNewContext(source('youtube/bridge.js'), context);
  const captions = (lang) => window.emit('message', {
    source: window.parent, origin: EXT,
    data: { an: 1, type: 'cmd', fn: 'captions', args: [lang ? { lang, kind: '' } : null] },
  });
  captions('en');
  captions('it');
  tracks = [{ languageCode: 'it' }, { languageCode: 'en' }];
  fire(150);
  assert.deepEqual(chosen, ['it']);
  tracks = [];
  captions('en');
  captions(null);
  tracks = [{ languageCode: 'en' }];
  fire(150);
  assert.deepEqual(chosen, ['it']);
});
