// Usage: node tests/e2e-update.mjs (after npm run build). No network or personal Chrome profile.
// Simulate a local updater replacing the unpacked extension while Chrome is closed or running.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { findChrome } from '../scripts/find-chrome.mjs';

const source = fileURLToPath(new URL('../dist/chrome/', import.meta.url));
const whileOpen = process.argv.includes('--while-open');
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
const next = manifest.version.split('.').map(Number);
next[next.length - 1]++;
const version = next.join('.');
const currentWorker = manifest.background.service_worker;
const nextWorker = currentWorker.replace(manifest.version, version);
assert.notEqual(nextWorker, currentWorker, 'expected a versioned Chrome worker in dist/chrome (run npm run build)');
const settings = { hideShorts: true, ytVolume: 51, privacy: false, allowlist: ['news.example.test'] };
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'adnone-update-'));
const installed = path.join(temp, 'AdNone');
const staged = path.join(temp, 'staged');
const copy = (dest) => fs.cpSync(source, dest, { recursive: true, filter: (p) => path.basename(p) !== '_metadata' });
const options = {
  executablePath: findChrome(), headless: true, userDataDir: path.join(temp, 'profile'),
  args: ['--disable-background-networking'],
};

let browser;
try {
  copy(installed);
  browser = await puppeteer.launch({ ...options, pipe: true, enableExtensions: true });
  const manager = await browser.newPage();
  await manager.goto('chrome://extensions/');
  const devMode = await manager.waitForSelector('pierce/#devMode', { visible: true });
  if (!await devMode.evaluate((el) => el.checked)) await devMode.click();
  await manager.waitForSelector('pierce/#devMode[aria-checked="true"]');

  // Puppeteer's installExtension alone is a temporary debug load. Reload it once through
  // Chrome's own extensions page to register a persistent unpacked install in this profile.
  const id = await browser.installExtension(installed);
  const isWorker = (t, file) => t.type() === 'service_worker' && t.url() === `chrome-extension://${id}/${file}`;
  const initial = await browser.waitForTarget((t) => isWorker(t, currentWorker));
  const card = await manager.waitForSelector(`pierce/extensions-item#${id}`);
  const reload = await card.waitForSelector('pierce/#dev-reload-button', { visible: true });
  const [registered] = await Promise.all([
    browser.waitForTarget((t) => t !== initial && isWorker(t, currentWorker)),
    reload.click(),
  ]);
  const worker = await registered.worker();
  const current = await worker.evaluate(async (values) => {
    await chrome.storage.local.set(values);
    return { version: chrome.runtime.getManifest().version, settings: await chrome.storage.local.get(Object.keys(values)) };
  }, settings);
  assert.deepEqual(current, { version: manifest.version, settings });
  console.log(`PASS  ${await browser.version()} registered ${id} at ${current.version} and saved settings`);
  if (!whileOpen) {
    await browser.close();
    browser = null;
  }

  // The staged version and code marker exist only in the temporary copy. Check both so a
  // refreshed manifest cannot hide a service worker still running the previous script.
  copy(staged);
  fs.writeFileSync(path.join(staged, 'manifest.json'), JSON.stringify({
    ...manifest, version, background: { ...manifest.background, service_worker: nextWorker },
  }));
  fs.renameSync(path.join(staged, currentWorker), path.join(staged, nextWorker));
  fs.appendFileSync(path.join(staged, nextWorker), `\nglobalThis.updateTestVersion = ${JSON.stringify(version)};\n`);
  fs.renameSync(installed, path.join(temp, 'previous'));
  fs.renameSync(staged, installed);
  if (whileOpen) {
    assert.equal(await worker.evaluate(() => chrome.runtime.id), id);
    await browser.close();
    browser = null;
  }

  // Normal restart: no installExtension, --load-extension or extension debugging flag.
  browser = await puppeteer.launch({ ...options, ignoreDefaultArgs: ['--disable-extensions'] });
  const restarted = await (await browser.waitForTarget((t) => isWorker(t, nextWorker), { timeout: 15000 })).worker();
  const updated = await restarted.evaluate(async (keys) => ({
    id: chrome.runtime.id, version: chrome.runtime.getManifest().version,
    code: globalThis.updateTestVersion, settings: await chrome.storage.local.get(keys),
  }), Object.keys(settings));
  assert.deepEqual(updated, { id, version, code: version, settings });
  console.log(`PASS  restart picked up simulated ${version}, new worker code, same ID and settings without reinstalling`);

  // A package update can reset enabled rulesets to the manifest defaults. Check that the
  // worker reapplies the stored choices unaided, including the exception and tracker switch.
  let applied = false;
  for (let i = 0; i < 50 && !applied; i++) {
    applied = await restarted.evaluate(async (site) => {
      const dnr = chrome.declarativeNetRequest;
      const enabled = await dnr.getEnabledRulesets();
      const rules = await dnr.getDynamicRules();
      return enabled.includes('ads') && !enabled.includes('privacy') &&
        rules.some((r) => r.action.type === 'allowAllRequests' && r.condition.requestDomains?.includes(site));
    }, settings.allowlist[0]);
    if (!applied) await sleep(100);
  }
  assert.ok(applied, 'stored network preferences were not applied after restart');
  console.log('PASS  tracker switch and site exception are active after restart');
} finally {
  await browser?.close();
  fs.rmSync(temp, { recursive: true, force: true });
}
