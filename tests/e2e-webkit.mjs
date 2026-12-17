// macOS 15.4+ with Xcode. Runs entirely on loopback, without installing anything in Safari.
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adnone-webkit-'));
const binary = path.join(dir, 'test');
const scripts = { '/88/tag.min.js': 'ad', '/__utm.js': 'tracker', '/regular.js': 'regular' };
const server = http.createServer((req, res) => {
  if (Object.hasOwn(scripts, req.url)) {
    res.setHeader('content-type', 'text/javascript');
    res.end(`window.${scripts[req.url]}=1;`);
    return;
  }
  // Deliberately no style tag: WebKit can skip extension CSS on an unstyled document.
  res.setHeader('content-type', 'text/html');
  res.end('<!doctype html><div id="AD_300">ad</div><div id="content">content</div>'
    + Object.keys(scripts).map((src) => `<script src="${src}"></script>`).join(''));
});

try {
  execFileSync('xcrun', ['clang', '-fobjc-arc', '-framework', 'AppKit', '-framework', 'WebKit',
    path.join(root, 'tests/e2e-webkit.m'), '-o', binary], { stdio: 'inherit' });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const result = await promisify(execFile)(binary, [path.join(root, 'dist/safari'), `http://127.0.0.1:${server.address().port}/`], { timeout: 75000 });
  console.log(result.stderr.trim());
  console.log('PASS  Safari build on WebKit blocks ad and tracking scripts, hides the ad box and keeps normal content');
} finally {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
