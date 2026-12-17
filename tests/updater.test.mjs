// Run the real zsh installer with a private HOME. Both external services are test doubles.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const installer = fileURLToPath(new URL('../scripts/AdNone-macOS.command', import.meta.url));
const harness = `
  launchctl() { print -r -- "$@" >> "$HOME/launchctl.log"; }
  gh() {
    [[ "$1" == release && "$*" == *"github.com/dnsmzztt/adnone"* ]] || return 1
    if [[ "$2" == view ]]; then cat "$HOME/tag"; return; fi
    [[ "$2" == download && "$3" == "$(cat "$HOME/tag")" ]] || return 1
    while [[ "$1" != --dir ]]; do shift; done
    cp "$HOME/release/"* "$2/"
    print download >> "$HOME/download.log"
  }
  source "$0" "$@"
`;

function fixture(t) {
  const home = fs.mkdtempSync(path.join(tmpdir(), 'adnone test & update '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'Library/Application Support/AdNone');
  const target = path.join(root, 'Chrome');
  const pkg = path.join(home, 'AdNone');
  const release = path.join(home, 'release');
  const installed = () => JSON.parse(fs.readFileSync(path.join(target, 'manifest.json'))).version;
  const read = file => fs.readFileSync(path.join(home, file), 'utf8');
  function publish(version, { corrupt, symlink, actual = version } = {}) {
    fs.rmSync(release, { recursive: true, force: true });
    fs.mkdirSync(release);
    fs.mkdirSync(path.join(pkg, 'player'), { recursive: true });
    fs.writeFileSync(path.join(home, 'tag'), 'v' + version);
    const worker = 'background-' + version + '.js';
    fs.writeFileSync(path.join(pkg, 'manifest.json'), JSON.stringify({
      manifest_version: 3, name: 'AdNone', version: actual, background: { service_worker: worker },
    }));
    fs.writeFileSync(path.join(pkg, worker), '');
    fs.writeFileSync(path.join(pkg, 'player/player.html'), '');
    if (symlink) fs.symlinkSync(home, path.join(pkg, 'link'));
    const name = 'AdNone-chrome-' + version + '.zip';
    const zip = path.join(release, name);
    execFileSync('zip', ['-qyXr', zip, 'AdNone'], { cwd: home });
    const sha = createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
    fs.writeFileSync(path.join(release, 'SHA256SUMS'), (corrupt ? '0'.repeat(64) : sha) + '  ' + name + '\n');
  }
  function run(arg = '--update', input = '') {
    return spawnSync('/bin/zsh', ['-fc', harness, installer, ...arg ? [arg] : []],
      { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', input });
  }
  function success(result) { assert.equal(result.status, 0, result.stderr + result.stdout); }
  return { home, root, target, read, installed, publish, run, success };
}

const mac = { skip: process.platform !== 'darwin' };
test('macOS installer requires opt-in and creates a per-user schedule with a stable location', mac, t => {
  const { home, root, run, success, read, publish, installed } = fixture(t);
  success(run('', 'n\n'));
  assert.ok(!fs.existsSync(root));
  publish('0.2.9');
  success(run('', 's\n'));
  assert.equal(installed(), '0.2.9');
  const plist = path.join(home, 'Library/LaunchAgents/it.adnone.chrome-update.plist');
  const config = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plist]));
  assert.equal(config.RunAtLoad, true);
  assert.equal(config.StartInterval, 21600);
  assert.deepEqual(config.ProgramArguments, ['/bin/zsh', '-f', path.join(root, 'AdNone-macOS.command'), '--update']);
  assert.deepEqual(fs.readFileSync(config.ProgramArguments[2]), fs.readFileSync(installer));
  assert.match(read('launchctl.log'), /bootstrap gui\//);
  success(run('--uninstall'));
  assert.ok(!fs.existsSync(plist));
  assert.equal(installed(), '0.2.9');
});

test('macOS updater skips equal versions and downgrades and keeps the previous release', mac, t => {
  const { root, run, success, read, publish, installed } = fixture(t);
  publish('0.2.9');
  success(run());
  success(run());
  publish('0.2.8');
  success(run());
  assert.equal(installed(), '0.2.9');
  assert.equal(read('download.log'), 'download\n');
  publish('0.2.10');
  success(run());
  assert.equal(installed(), '0.2.10');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'Previous/manifest.json'))).version, '0.2.9');
});

test('macOS updater leaves the working copy intact on invalid release or archive', mac, t => {
  const { home, run, success, publish, installed } = fixture(t);
  publish('0.2.9');
  success(run());
  fs.writeFileSync(path.join(home, 'tag'), 'v0.3.0-beta');
  assert.match(run().stderr, /Tag non valido/);
  for (const [options, error] of [[{ corrupt: true }, /SHA-256/], [{ actual: '0.2.8' }, /Pacchetto Chrome/],
    [{ symlink: true }, /Tipo di file/]]) {
    publish('0.3.0', options);
    const result = run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, error);
    assert.equal(installed(), '0.2.9');
  }
});

test('macOS updater never replaces an unmanaged folder', mac, t => {
  const { target, run, publish } = fixture(t);
  fs.mkdirSync(target, { recursive: true });
  publish('0.3.0');
  assert.match(run().stderr, /non è gestita/);
  assert.deepEqual(fs.readdirSync(target), []);
});
