import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../extension/youtube/yt.js', import.meta.url), 'utf8');
const A = 'aaaaaaaaaaa', B = 'bbbbbbbbbbb', C = 'ccccccccccc';
const origin = 'https://player.test';
const watch = (id, suffix = '') => `https://www.youtube.com/watch?v=${id}${suffix}`;

function tabStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  };
}

// Keep iframe loads and YouTube navigation independent so races are deterministic and offline.
async function page({ url = watch(A), sessionStorage = tabStorage(), now = 0 } = {}) {
  const events = {}, messages = [], frames = [], renders = new Set(), attrs = new Set();
  const location = new URL(url);
  const replacements = [];
  location.replace = href => replacements.push(href);
  const settings = { enabled: true, ytPlayer: true, hideShorts: true, allowlist: [] };
  class HTMLVideoElement {
    closest(selector) { return selector === '#movie_player' ? nodes[selector] : null; }
  }
  const video = Object.assign(new HTMLVideoElement(), {
    paused: false, duration: 300, currentTime: 0, plays: 0,
    pause() { this.paused = true; },
    play() { this.paused = false; this.plays++; return Promise.resolve(); },
  });
  const next = { clicks: 0, click() { this.clicks++; }, getAttribute() { return null; } };
  const popup = { open: false, getAttribute: () => null, getClientRects() { return this.open ? [{}] : []; } };
  const panels = [];
  class MutationObserver {
    constructor(callback) { this.callback = callback; }
    observe(target) { this.target = target; target.notify = this.callback; }
    disconnect() { if (this.target) this.target.notify = null; }
  }
  const nodes = {
    '#movie_player': {},
    '#movie_player video': video,
    '#movie_player .ytp-next-button': next,
    '#movie_player .ytp-autonav-toggle-button': { getAttribute: () => 'true' },
  };
  class Element {
    appendChild(n) { n.isConnected = true; }
    remove() { this.isConnected = false; }
    addEventListener(name, fn) { this[name] = () => fn({ target: this }); }
    closest() { return this; }
    hasAttribute(name) { return Object.hasOwn(this, name); }
    matches(selector) { return selector.split(', ').includes(this.selector); }
    scrollIntoView() {}
  }
  const addEventListener = (name, fn) => { events[name] = fn; };
  const window = { addEventListener };
  window.top = window;
  const document = {
    addEventListener, body: new Element(),
    documentElement: {
      toggleAttribute: (name, enabled) => enabled ? attrs.add(name) : attrs.delete(name),
      hasAttribute: (name) => attrs.has(name), removeAttribute: (name) => attrs.delete(name),
    },
    createElement(tag) {
      const el = new Element();
      if (tag === 'iframe') {
        el.contentWindow = { postMessage: (msg) => messages.push(structuredClone(msg)) };
        frames.push(el);
      }
      return el;
    },
    querySelector: (sel) => nodes[sel],
    querySelectorAll(sel) {
      if (sel === '#movie_player video') return [video];
      if (sel.includes('ytd-menu-popup-renderer')) return [popup];
      if (sel.includes('ytd-macro-markers-list-renderer')) return panels.filter(panel => panel.isConnected);
      return [];
    },
  };
  const api = {
    runtime: { getURL: (path) => `${origin}/${path}` },
    storage: { onChanged: { addListener: (fn) => { events.settings = fn; } } },
  };
  runInNewContext(source, {
    window, document, Element, HTMLVideoElement, location, sessionStorage, URL, URLSearchParams, MutationObserver, Date: { now: () => now },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    AdNone: { api, getSettings: async () => ({ ...settings }), hostMatches: (host, list) => list.some(d => host === d || host.endsWith('.' + d)) },
    requestAnimationFrame: () => { const id = Symbol(); renders.add(id); return id; },
    cancelAnimationFrame: (id) => renders.delete(id),
    setInterval: (fn) => { events.tick = fn; }, setTimeout() {},
  });
  await new Promise(setImmediate);
  return {
    frames, video, next, popup, attrs, renders, messages, replacements, sessionStorage, tick: events.tick,
    nativePlay() { events.play({ target: video }); },
    ad(show) { nodes['#movie_player.ad-showing'] = show ? {} : null; },
    later() { now += 2000; events.tick(); },
    panel(entries) {
      const panel = {
        isConnected: true, scans: 0, entries,
        querySelectorAll(selector) {
          assert.equal(selector, 'ytd-macro-markers-list-item-renderer');
          this.scans++;
          return this.entries.map(([href, title]) => ({
            querySelector: (sel) => sel === 'a#endpoint[href]' ? { href } : { textContent: title },
          }));
        },
      };
      panels.push(panel);
      return panel;
    },
    consent(visible) {
      const dialog = { contains: (el) => el === dialog };
      nodes['ytd-consent-bump-v2-lightbox'] = dialog;
      document.elementFromPoint = () => visible ? dialog : document.body;
      events.tick();
    },
    go(url) { location.href = url; events['yt-navigate-finish'](); },
    set(change) { Object.assign(settings, change); return events.settings(change, 'local'); },
    message(data, from = {}) { events.message({ data: { an: 1, ...data }, source: frames.at(-1).contentWindow, origin, ...from }); },
    pointer(type, clientX, pointerId) { events[type]({ type, isTrusted: true, clientX, pointerId, buttons: type === 'pointermove' ? 1 : 0 }); },
    key(key, props = {}, context = 'body') {
      let handled = false;
      const path = [new Element(), Object.assign(new Element(), { selector: context }), document, window];
      events.keydown({ key, composedPath: () => path, preventDefault() { handled = true; }, stopImmediatePropagation() {}, ...props });
      return handled;
    },
    click(href, props = {}, attrs = {}) {
      let handled = false;
      const target = Object.assign(new Element(), { href }, attrs);
      events.click({ target, button: 0, preventDefault() { handled = true; }, stopImmediatePropagation() {}, ...props });
      return handled;
    },
  };
}

test('rapid navigation during player startup loads only the latest video and timestamp', async () => {
  const p = await page();
  p.go(watch(B));
  p.go(watch(C, '&t=1m5s'));
  assert.equal(p.messages.length, 0);
  p.frames[0].load();
  p.tick();
  assert.deepEqual(p.messages.map(m => m.type), ['load', 'page']);
  assert.deepEqual(p.messages[0], { an: 1, type: 'load', id: C, t: 65 });
  p.message({ type: 'ended', id: A });
  p.message({ type: 'unplayable', id: B });
  assert.equal(p.next.clicks, 0);
  assert.ok(p.attrs.has('data-an-yt'));
  p.message({ type: 'ended', id: C });
  assert.equal(p.next.clicks, 1);
});

test('a consent dialog takes priority over playback and keyboard controls', async () => {
  const p = await page();
  p.consent(true);
  p.frames[0].load();
  p.tick();
  assert.ok(!p.attrs.has('data-an-yt'));
  assert.equal(p.renders.size, 0);
  p.consent(false);
  assert.ok(p.attrs.has('data-an-yt'));
  assert.equal(p.frames.length, 2);
});

test('chapter panels load late, deduplicate rows and update only on a real change or frame reload', async () => {
  const p = await page();
  p.frames[0].load();
  const panel = p.panel([[watch(A), ' Intro '], [watch(A, '&t=105s'), 'Tools'], [watch(A, '&t=105s'), 'Tools'],
    [watch(A, '&t=15643s'), 'Finale']]);
  const reports = () => p.messages.filter(m => m.type === 'chapters');
  p.later();
  p.later();
  assert.equal(panel.scans, 1);
  assert.deepEqual(reports(), [{ an: 1, type: 'chapters', id: A, chapters: [
    { t: 0, title: 'Intro' }, { t: 105, title: 'Tools' }, { t: 15643, title: 'Finale' },
  ] }]);
  panel.notify();
  p.tick();
  assert.equal(reports().length, 1);
  panel.entries[1][1] = 'Installation';
  panel.notify();
  p.tick();
  assert.equal(reports()[1].chapters[1].title, 'Installation');
  await p.set({ ytPlayer: false });
  assert.equal(panel.notify, null);
  await p.set({ ytPlayer: true });
  p.frames.at(-1).load();
  assert.equal(reports().length, 3);
});

test('stale or half-updated chapters never follow a SPA navigation to another playlist video', async () => {
  const p = await page();
  const old = p.panel([[watch(A), 'Intro A'], [watch(A, '&t=20'), 'A']]);
  p.frames[0].load();
  p.go(watch(B, '&list=queue'));
  p.panel([[watch(B), 'Intro B'], [watch(A, '&t=10'), 'Old chapter']]);
  p.panel([[watch(B), 'Intro B'], [watch(B, '&t=invalid'), 'Missing time']]);
  p.later();
  assert.equal(old.notify, null);
  assert.deepEqual(p.messages.filter(m => m.type === 'chapters').map(m => m.id), [A]);
  p.panel([[watch(B, '&list=queue'), 'Intro B'], [watch(B, '&list=queue&t=30s'), 'New chapter']]);
  p.later();
  const last = p.messages.at(-1);
  assert.equal(last.type, 'chapters');
  assert.equal(last.id, B);
  assert.deepEqual(last.chapters, [{ t: 0, title: 'Intro B' }, { t: 30, title: 'New chapter' }]);
});

test('only the active drag is forwarded when the pointer leaves the iframe', async () => {
  const p = await page();
  p.frames[0].load();
  p.frames[0].getBoundingClientRect = () => ({ left: 20, width: 800 });
  p.pointer('pointermove', 220, 1);
  p.message({ type: 'drag', id: A, pointerId: 1 });
  p.pointer('pointermove', 120, 2);
  p.pointer('pointermove', 220, 1);
  p.pointer('pointerup', 620, 1);
  p.pointer('pointermove', 720, 1);
  assert.deepEqual(p.messages.filter(m => m.type === 'drag').map(m => [m.event, m.pointerId, m.x]),
    [['pointermove', 1, 0.25], ['pointerup', 1, 0.75]]);
});

test('timestamps work during startup and history changes, without hijacking other links', async () => {
  const p = await page();
  assert.ok(p.click(watch(A, '&t=1h5m8s')));
  p.frames[0].load();
  p.go(watch(A, '&t=32'));
  p.tick();
  assert.ok(!p.click(watch(A, '&t=8').replace('www.youtube.com', 'other.test')));
  assert.ok(!p.click(watch(A, '&t=bogus')));
  assert.ok(!p.click(watch(A, '&t=2s'), { altKey: true }));
  assert.ok(!p.click(watch(A, '&t=2s'), {}, { target: '_blank' }));
  assert.ok(!p.click(watch(A, '&t=2s&lc=comment')));
  assert.ok(!p.click(watch(A, '&t=2s&list=another')));
  assert.ok(!p.click(watch(A, '&t=2s&index=3')));
  assert.ok(p.click(`https://www.youtube.com/live/${A}?t=5s`));
  assert.ok(p.click(watch(A, '&t=0s')));
  assert.deepEqual(p.messages.filter(m => m.type === 'seek').map(m => m.t), [3908, 32, 5, 0]);
});

test('YouTube menus, text entry, dialogs and sliders keep their keyboard controls', async () => {
  const p = await page();
  p.frames[0].load();
  assert.ok(!p.key('ArrowDown', {}, '[role="menu"]'));
  assert.ok(!p.key('Home', {}, '[role="slider"]'));
  assert.ok(!p.key('k', {}, '[role="dialog"]'));
  assert.ok(!p.key('c', {}, 'textarea'));
  assert.ok(!p.key(' ', {}, 'button'));
  assert.ok(!p.key('k', { isComposing: true }));
  p.popup.open = true;
  assert.ok(!p.key('ArrowDown'));
  p.popup.open = false;
  assert.ok(p.key('ArrowDown'));
  assert.deepEqual(p.messages.filter(m => m.type === 'key').map(m => m.key), ['ArrowDown']);
});

test('holding a key repeats seeks but never toggles twice or skips several videos', async () => {
  const p = await page();
  p.frames[0].load();
  for (const repeat of [false, true]) {
    p.key('N', { shiftKey: true, repeat });
    p.key('k', { repeat });
    p.key('ArrowLeft', { repeat });
  }
  assert.equal(p.next.clicks, 1);
  assert.deepEqual(p.messages.filter(m => m.type === 'key').map(m => m.key), ['k', 'ArrowLeft', 'ArrowLeft']);
});

test('detaching a loading frame cancels its positioning and ignores its late load event', async () => {
  const p = await page();
  await p.set({ allowlist: ['youtube.com'] });
  assert.equal(p.attrs.size, 0);
  assert.equal(p.renders.size, 0);
  await p.set({ allowlist: [] });
  p.frames[0].load();
  assert.equal(p.messages.length, 0);
  p.frames[1].load();
  assert.equal(p.messages.length, 1);
  assert.equal(p.renders.size, 1);
});

test('turning off the module hands back the playback position and respects pause', async () => {
  for (const playing of [true, false]) {
    const p = await page();
    p.frames[0].load();
    assert.ok(p.video.paused);
    p.message({ type: 'playback', id: A, t: 82, playing, vol: 35, muted: true, rate: 1.5 });
    await p.set({ ytPlayer: false });
    p.tick();
    assert.ok(!p.attrs.has('data-an-yt') && p.attrs.has('data-an-noshorts'));
    assert.equal(p.video.currentTime, 82);
    assert.equal(p.video.paused, !playing);
    assert.equal(p.video.plays, Number(playing));
    assert.deepEqual([p.video.volume, p.video.muted, p.video.playbackRate], [0.35, true, 1.5]);
    // The viewer changes time and audio while AdNone is off.
    p.video.currentTime = 113;
    p.video.volume = 0.45;
    p.video.muted = false;
    p.video.playbackRate = 1.25;
    await p.set({ ytPlayer: true });
    const url = new URL(p.frames.at(-1).src);
    assert.equal(url.searchParams.get('paused'), playing ? null : '1');
    assert.deepEqual(['t', 'vol', 'muted', 'rate'].map(k => url.searchParams.get(k)), ['113', '45', '0', '1.25']);
    p.frames.at(-1).load();
    p.tick();
    assert.ok(!p.messages.some(m => m.type === 'seek'));
  }
});

test('a site exception preserves pause but the position cannot leak to another video', async () => {
  const p = await page();
  p.frames[0].load();
  p.message({ type: 'playback', id: A, t: 85, playing: false });
  await p.set({ allowlist: ['youtube.com'] });
  await p.set({ allowlist: [] });
  assert.equal(new URL(p.frames.at(-1).src).searchParams.get('t'), '85');
  await p.set({ enabled: false });
  p.go(watch(B, '&t=35'));
  p.video.duration = NaN;
  await p.set({ enabled: true });
  assert.equal(new URL(p.frames.at(-1).src).searchParams.get('t'), '35');
});

test('a failed embed falls back once per visit, including when revisiting it via Back', async () => {
  const p = await page();
  p.frames[0].load();
  p.message({ type: 'unplayable', id: A });
  p.video.pause();
  p.tick();
  assert.equal(p.video.plays, 1);
  assert.ok(p.video.paused);
  p.go(watch(B));
  p.go(watch(A));
  p.tick();
  assert.equal(p.video.plays, 2);
  assert.ok(!p.video.paused);
});

test('a late embed failure hands the chosen chapter to the movie after a native pre-roll', async () => {
  const p = await page();
  p.frames[0].load();
  p.ad(true);
  p.message({ type: 'playback', id: A, t: 75, playing: true, vol: 40, muted: true, rate: 1.25 });
  p.message({ type: 'unplayable', id: A });
  assert.equal(p.video.currentTime, 0);
  assert.equal(p.video.muted, true);
  p.ad(false);
  p.tick();
  assert.equal(p.video.currentTime, 75);
  assert.equal(p.video.playbackRate, 1.25);
  p.video.currentTime = 81;
  p.tick();
  assert.equal(p.video.currentTime, 81);
});

test('only the current player can request a native visit at a positive integer timestamp', async () => {
  const p = await page();
  p.frames[0].load();
  const request = { type: 'resume-native', id: A, t: 75 };
  p.message(request, { origin: 'https://www.youtube.com' });
  p.message(request, { source: {} });
  p.message({ ...request, an: 0 });
  p.message({ ...request, id: B });
  for (const t of [undefined, null, '75', 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    p.message({ ...request, t });
  }
  p.go(watch(B));
  p.message(request);
  assert.deepEqual(p.replacements, []);
  assert.equal(p.sessionStorage.getItem('adnone.nativeOnce'), null);
  assert.ok(p.attrs.has('data-an-yt'));
});

test('resume-native preserves the watch URL and hands just one visit to YouTube', async () => {
  const p = await page({ url: watch(A, '&list=queue&index=3&t=4&lc=comment#chapter') });
  p.frames[0].load();
  p.message({ type: 'playback', id: A, t: 4, playing: true, vol: 35, muted: true });
  p.message({ type: 'resume-native', id: A, t: 75 });
  const url = watch(A, '&list=queue&index=3&t=75s&lc=comment#chapter');
  assert.deepEqual(p.replacements, [url]);

  const reopened = await page({ url, sessionStorage: p.sessionStorage });
  reopened.later();
  assert.equal(reopened.frames.length, 0);
  assert.equal(reopened.sessionStorage.getItem('adnone.nativeOnce'), null);
  reopened.nativePlay();
  assert.deepEqual([reopened.video.volume, reopened.video.muted], [0.35, true]);
  reopened.video.volume = 0.6;
  reopened.video.muted = false;
  reopened.nativePlay();
  assert.deepEqual([reopened.video.volume, reopened.video.muted], [0.6, false]);
  assert.ok(!reopened.video.paused && !reopened.attrs.has('data-an-yt'));
  assert.deepEqual(reopened.replacements, []);
  reopened.go(watch(B, '&list=queue&index=4'));
  assert.equal(new URL(reopened.frames[0].src).searchParams.get('v'), B);
  reopened.frames[0].load();
  reopened.go(url);
  assert.ok(reopened.messages.some(m => m.type === 'load' && m.id === A && m.t === 75));

  const reload = await page({ url, sessionStorage: p.sessionStorage });
  assert.equal(reload.frames.length, 1);
  assert.equal(new URL(reload.frames[0].src).searchParams.get('t'), '75');
});

test('stale, malformed and mismatched native visit requests are discarded on arrival', async () => {
  const url = watch(A, '&t=75s');
  for (const saved of [
    '{', 'null',
    JSON.stringify({ id: A, t: 75, until: 999 }),
    JSON.stringify({ id: A, t: 70, until: 60000 }),
    JSON.stringify({ id: B, t: 75, until: 60000 }),
  ]) {
    const sessionStorage = tabStorage();
    sessionStorage.setItem('adnone.nativeOnce', saved);
    const p = await page({ url, sessionStorage, now: 1000 });
    assert.equal(p.frames.length, 1);
    assert.equal(sessionStorage.getItem('adnone.nativeOnce'), null);
    assert.deepEqual(p.replacements, []);
  }
});

test('blocked session storage hands the requested time to the existing native player without reloading', async () => {
  const denied = () => { throw new DOMException('Site storage is disabled', 'SecurityError'); };
  const p = await page({ sessionStorage: { getItem: denied, setItem: denied, removeItem: denied } });
  p.frames[0].load();
  p.message({ type: 'playback', id: A, t: 4, playing: true, vol: 40, muted: false, rate: 1.25 });
  p.message({ type: 'resume-native', id: A, t: 75 });
  p.later();
  assert.deepEqual(p.replacements, []);
  assert.ok(!p.attrs.has('data-an-yt'));
  assert.equal(p.video.plays, 1);
  assert.equal(p.video.currentTime, 75);
  assert.equal(p.video.volume, 0.4);
  p.go(watch(B));
  p.frames.at(-1).load();
  p.go(watch(A));
  assert.ok(p.attrs.has('data-an-yt'));
  assert.ok(p.messages.some(m => m.type === 'load' && m.id === A && m.t === 0));
});
