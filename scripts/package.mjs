// Packs AdNone to share it: run after `npm run build` (npm run package does both).
//  - dist/AdNone-chrome-<version>.zip: an "AdNone" folder with the extension and LEGGIMI.txt, to load
//    unpacked in Chrome, Edge, Brave, Arc (chrome://extensions → Developer mode → Load unpacked).
//  - dist/AdNone-firefox-<version>.zip: the extension at the zip's root, as addons.mozilla.org wants it
//    to sign it (for Firefox, which only installs signed add-ons).
//  - dist/AdNone-macOS.zip: opt-in updater for the unpacked Chrome extension.
//  - dist/SHA256SUMS: checksums for the three archives in this release.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
Su macOS puoi attivare gli aggiornamenti da GitHub con AdNone-macOS.zip.
Segui il LEGGIMI incluso in quel pacchetto. Serve l’accesso al repository privato.
Per aggiornare a mano, segui queste istruzioni.
Quando ricevi una versione nuova, sostituisci il contenuto della cartella "AdNone" con quello nuovo,
poi in chrome://extensions premi la freccia circolare sulla scheda di AdNone.
`;

const MAC_README = `AdNone per Chrome su macOS

1. Verifica di avere accesso a https://github.com/dnsmzztt/adnone.
2. Installa GitHub CLI da https://cli.github.com se manca. In Terminale esegui
   gh auth login
   e scegli GitHub.com. Se hai già effettuato l’accesso puoi saltare questo passo.
3. Apri AdNone-macOS.command. Puoi anche digitare "/bin/zsh -f " in Terminale,
   trascinare il file nella finestra e premere Invio. Leggi la richiesta e conferma con s.
4. In chrome://extensions disattiva la vecchia copia di AdNone e attiva Modalità sviluppatore.
   Clicca Carica estensione non pacchettizzata, premi ⌘⇧G e incolla
   ~/Library/Application Support/AdNone/Chrome
   La prima volta potrebbe essere necessario reimpostare le preferenze della vecchia copia.

Il controllo viene eseguito all’accesso al Mac e ogni sei ore. Chrome carica la nuova versione
alla successiva riapertura completa. Se vuoi anticipare il passaggio, clicca ↻ sulla scheda
di AdNone in chrome://extensions e ricarica le pagine aperte.

Per disattivare i controlli mantenendo l’estensione, esegui in Terminale
/bin/zsh -f "$HOME/Library/Application Support/AdNone/AdNone-macOS.command" --uninstall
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
// Loading an unpacked build creates a browser-specific cache of indexed rules next to the manifest.
fs.cpSync(path.join(DIST, 'chrome'), path.join(stage, 'AdNone'), {
  recursive: true, filter: (file) => path.basename(file) !== '_metadata',
});
fs.writeFileSync(path.join(stage, 'AdNone', 'LEGGIMI.txt'), README);
const chromeZip = path.join(DIST, `AdNone-chrome-${version}.zip`);
zip(stage, chromeZip, ['AdNone']);
fs.rmSync(stage, { recursive: true, force: true });

// Firefox: the extension files at the root of the zip.
const firefoxZip = path.join(DIST, `AdNone-firefox-${version}.zip`);
zip(path.join(DIST, 'firefox'), firefoxZip, ['.']);

// A constant asset name keeps the "latest" link in the installation instructions stable.
const installer = 'AdNone-macOS.command';
const macZip = path.join(DIST, 'AdNone-macOS.zip');
fs.mkdirSync(stage);
fs.copyFileSync(path.join(ROOT, 'scripts', installer), path.join(stage, installer));
fs.chmodSync(path.join(stage, installer), 0o755);
fs.writeFileSync(path.join(stage, 'LEGGIMI.txt'), MAC_README);
zip(stage, macZip, [installer, 'LEGGIMI.txt']);
fs.rmSync(stage, { recursive: true, force: true });

const checksums = [chromeZip, firefoxZip, macZip].map((f) => {
  console.log(`${path.relative(ROOT, f)}  ${(fs.statSync(f).size / 1024 / 1024).toFixed(1)} MB`);
  const digest = createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  return `${digest}  ${path.basename(f)}\n`;
});
fs.writeFileSync(path.join(DIST, 'SHA256SUMS'), checksums.join(''));
console.log('dist/SHA256SUMS');
