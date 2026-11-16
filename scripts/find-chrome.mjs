// The newest complete Chrome for Testing in Puppeteer's cache (a half-downloaded one has no framework).
// PUPPETEER_EXECUTABLE_PATH wins; undefined means Puppeteer's own default.
// Install one with: npx @puppeteer/browsers install chrome@stable
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function findChrome() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
  const dir = path.join(os.homedir(), '.cache', 'puppeteer', 'chrome');
  const num = (v) => (v.match(/\d+/g) || []).map(Number);
  const newestFirst = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0); return 0; };
  for (const v of fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => !f.endsWith('.zip')).sort(newestFirst) : []) {
    for (const arch of ['chrome-mac-arm64', 'chrome-mac-x64']) {
      const app = path.join(dir, v, arch, 'Google Chrome for Testing.app', 'Contents');
      if (fs.existsSync(path.join(app, 'Frameworks')) && fs.existsSync(path.join(app, 'MacOS', 'Google Chrome for Testing'))) return path.join(app, 'MacOS', 'Google Chrome for Testing');
    }
    for (const bin of ['chrome-linux64/chrome', 'chrome-win64/chrome.exe']) {
      if (fs.existsSync(path.join(dir, v, bin))) return path.join(dir, v, bin);
    }
  }
  return undefined;
}
