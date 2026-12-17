#!/bin/zsh -f
# Installs the Chrome ZIP from the latest stable GitHub release. The updater
# itself is only installed by the user, never replaced by a downloaded script.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin
export GH_PROMPT_DISABLED=1
repo=github.com/dnsmzztt/adnone
root="$HOME/Library/Application Support/AdNone"
target="$root/Chrome"
previous="$root/Previous"
agent=it.adnone.chrome-update
plist="$HOME/Library/LaunchAgents/$agent.plist"
updater="$root/AdNone-macOS.command"
domain="gui/$UID"
versionRE='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'

fail() { print -ru2 -- "$*"; exit 1; }
field() { plutil -extract "$2" raw -o - "$1/manifest.json"; }
managed() { [[ -d "$1" && ! -L "$1" && -f "$1/.adnone-managed" ]]; }

case ${1:-} in
  --uninstall)
    launchctl bootout "$domain/$agent" 2>/dev/null || true
    rm -f -- "$plist"
    print 'Controlli automatici disattivati. La cartella di Chrome è rimasta al suo posto.'
    exit 0 ;;
  --update) ;;
  '')
    print 'AdNone per Chrome · macOS'
    print "Installerò l’estensione in $target"
    print 'Un agente del tuo utente controllerà GitHub all’accesso e ogni 6 ore.'
    print 'Serve GitHub CLI (gh) con accesso al repository privato dnsmzztt/adnone.'
    read -r 'answer?Attivare gli aggiornamenti automatici? [s/N] '
    [[ "$answer" == [sS] ]] || exit 0 ;;
  *) fail 'Usa --update per un solo controllo o --uninstall per disattivare i controlli.' ;;
esac
command -v gh >/dev/null || fail 'Installa GitHub CLI da https://cli.github.com e accedi con gh auth login.'
[[ ! -L "$root" ]] || fail 'La cartella AdNone è un collegamento. Operazione interrotta.'
mkdir -p "$root"
zmodload zsh/system
touch "$root/update.lock"
zsystem flock -t 0 -f lock "$root/update.lock" || fail 'Aggiornamento già in corso.'
work=$(mktemp -d "$root/.download.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT

update_chrome() {
  local tag version installed archive expected actual folder
  tag=$(gh release view -R "$repo" --json tagName --jq .tagName) ||
    fail 'Release non disponibile. Controlla la rete e l’accesso al repository con gh auth status.'
  [[ "$tag" =~ $versionRE ]] || fail "Tag non valido: $tag"
  version=${tag#v}
  if [[ ! -e "$target" ]] && managed "$previous"; then mv "$previous" "$target"; fi
  if [[ -e "$target" || -L "$target" ]]; then
    managed "$target" || fail "La cartella $target non è gestita da AdNone."
    installed=$(field "$target" version)
    [[ "v$installed" =~ $versionRE ]] || fail 'Versione installata non valida.'
    autoload -Uz is-at-least
    if is-at-least "$version" "$installed"; then
      print "AdNone $installed è già aggiornato."
      return
    fi
  fi
  archive="AdNone-chrome-$version.zip"
  gh release download "$tag" -R "$repo" --dir "$work" --pattern "$archive" --pattern SHA256SUMS
  expected=$(awk -v file="$archive" '$2 == file { print $1 }' "$work/SHA256SUMS")
  actual=$(shasum -a 256 "$work/$archive" | awk '{print $1}')
  [[ "$expected" == "$actual" && ${#actual} == 64 ]] || fail 'Verifica SHA-256 fallita.'
  # Allow only ordinary files and directories under the single AdNone root.
  unzip -Z -1 "$work/$archive" | awk '
    !/^AdNone\/[a-zA-Z0-9_.\/-]*$/ || /\/\.\.?($|\/)/ { bad=1 }
    END { exit bad || !NR }' || fail 'Percorso inatteso nel pacchetto.'
  zipinfo -l "$work/$archive" | awk '/^[lbcps][rwx-][rwx-]/ { bad=1 } END { exit bad }' ||
    fail 'Tipo di file inatteso nel pacchetto.'
  unzip -q "$work/$archive" -d "$work"
  folder="$work/AdNone"
  [[ "$(field "$folder" name)" == AdNone && "$(field "$folder" version)" == "$version" &&
     "$(field "$folder" manifest_version)" == 3 &&
     "$(field "$folder" background.service_worker)" == "background-$version.js" &&
     -f "$folder/background-$version.js" &&
     -f "$folder/player/player.html" ]] || fail 'Pacchetto Chrome non valido.'
  touch "$folder/.adnone-managed"
  if [[ -e "$previous" || -L "$previous" ]]; then
    managed "$previous" || fail 'Copia precedente non riconosciuta.'
    mv "$previous" "$work/older"
  fi
  if [[ -d "$target" ]]; then mv "$target" "$previous"; fi
  if ! mv "$folder" "$target"; then
    if managed "$previous"; then mv "$previous" "$target"; fi
    fail 'Impossibile installare il pacchetto.'
  fi
  print "AdNone $version installato. Chrome caricherà la nuova versione al prossimo avvio."
}

update_chrome
zsystem flock -u "$lock"
if [[ ${1:-} == --update ]]; then exit 0; fi

mkdir -p "${plist:h}"
cp "$0" "$work/installer"
chmod 700 "$work/installer"
mv -f "$work/installer" "$updater"
config="$work/agent.plist"
plutil -create xml1 "$config"
plutil -insert Label -string "$agent" "$config"
plutil -insert ProgramArguments -array "$config"
for arg in /bin/zsh -f "$updater" --update; do
  plutil -insert ProgramArguments -string "$arg" -append "$config"
done
plutil -insert StartInterval -integer 21600 "$config"
plutil -insert RunAtLoad -bool true "$config"
plutil -insert StandardErrorPath -string "$root/update-errors.log" "$config"
plutil -lint "$config"
launchctl bootout "$domain/$agent" 2>/dev/null || true
mv -f "$config" "$plist"
launchctl bootstrap "$domain" "$plist"
print 'Aggiornamenti attivi. Una sola volta, apri chrome://extensions e disattiva la vecchia copia.'
print 'Attiva Modalità sviluppatore, scegli Carica estensione non pacchettizzata e premi ⌘⇧G.'
print -r -- "Incolla questo percorso: $target"
print -r -- "Per disattivare i controlli: /bin/zsh -f \"$updater\" --uninstall"
