// Packs AdNone to share it: run after `npm run build` (npm run package does both).
//  - dist/AdNone-chrome-<version>.zip: an "AdNone" folder with the extension and LEGGIMI.txt, to load
//    unpacked in Chrome, Edge, Brave, Arc (chrome://extensions → Developer mode → Load unpacked).
//  - dist/AdNone-firefox-<version>.zip: the extension at the zip's root, as addons.mozilla.org wants it
//    to sign it (for Firefox, which only installs signed add-ons).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const README = `AdNone ${version}: blocca pubblicità e tracker, e su YouTube riproduce i video senza pubblicità.

COME INSTALLARLO (Chrome, Edge, Brave, Arc)
1. Estrai questo zip e sposta la cartella "AdNone" in un posto dove resterà
   (per esempio in Documenti). Se la cancelli o la sposti, l'estensione smette di funzionare.
2. Apri chrome://extensions (in Edge: edge://extensions, in Brave: brave://extensions).
3. Attiva "Modalità sviluppatore" (in alto a destra).
4. Clicca "Carica estensione non pacchettizzata" e scegli la cartella "AdNone"
   (quella che contiene manifest.json).
5. Fissa l'icona Ø nella barra: clicca il pezzo di puzzle in alto a destra, poi la puntina accanto ad AdNone.

COME SI USA
- Clicca la Ø nella barra per le impostazioni: accendi/spegni, blocco su un sito, qualità dei video
  di YouTube, Shorts, tracker.
- Quando la Ø perde la barra (diventa una O), AdNone è spento, ovunque o solo su quel sito.

AGGIORNARE
Quando ricevi una versione nuova, sostituisci il contenuto della cartella "AdNone" con quello nuovo,
poi in chrome://extensions premi la freccia circolare sulla scheda di AdNone.
`;

function zip(cwd, out, entries) {
  fs.rmSync(out, { force: true });
  if (process.platform === 'win32') {
    // Windows has no zip command: its bundled bsdtar writes zip files with -a.
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    // '.' would prefix every entry with './': list the folder's contents instead.
    const items = entries.flatMap((e) => (e === '.' ? fs.readdirSync(cwd) : [e]));
    execFileSync(tar, ['-a', '-c', '-f', out, '--exclude', '.DS_Store', ...items], { cwd });
    return;
  }
  execFileSync('zip', ['-q', '-r', '-X', out, ...entries, '-x', '*.DS_Store'], { cwd });
}

for (const target of ['chrome', 'firefox']) {
  if (!fs.existsSync(path.join(DIST, target, 'manifest.json'))) throw new Error(`dist/${target} is missing: run npm run build first`);
}

// Chrome: a folder named AdNone, with the instructions next to the manifest.
const stage = path.join(DIST, 'package');
fs.rmSync(stage, { recursive: true, force: true });
fs.cpSync(path.join(DIST, 'chrome'), path.join(stage, 'AdNone'), { recursive: true });
fs.writeFileSync(path.join(stage, 'AdNone', 'LEGGIMI.txt'), README);
const chromeZip = path.join(DIST, `AdNone-chrome-${version}.zip`);
zip(stage, chromeZip, ['AdNone']);
fs.rmSync(stage, { recursive: true, force: true });

// Firefox: the extension files at the root of the zip.
const firefoxZip = path.join(DIST, `AdNone-firefox-${version}.zip`);
zip(path.join(DIST, 'firefox'), firefoxZip, ['.']);

for (const f of [chromeZip, firefoxZip]) {
  console.log(`${path.relative(ROOT, f)}  ${(fs.statSync(f).size / 1024 / 1024).toFixed(1)} MB`);
}
