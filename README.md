# AdNone

Adblocker per Chrome, Firefox e Safari. Su Chrome e Firefox la versione desktop di YouTube
usa il player di AdNone. Safari mantiene il player originale.

**Priorità attuale:** computer (Chrome → Firefox → Safari Mac). Il modulo YouTube è solo per il
sito desktop (`www.youtube.com`); su telefono (`m.youtube.com`) è disattivato. Il progetto
iPhone resta nel repository per il futuro (solo adblocker).

## Aggiornamenti automatici per Chrome su macOS

Per chi ha accesso al [repository privato](https://github.com/dnsmzztt/adnone),
il Mac può scaricare la versione stabile più recente da GitHub. Serve [GitHub CLI](https://cli.github.com)
con l'account abilitato. Puoi controllare l'accesso con `gh auth status` ed effettuarlo con
`gh auth login`. Le credenziali restano in GitHub CLI.

1. Scarica [AdNone-macOS.zip](https://github.com/dnsmzztt/adnone/releases/latest/download/AdNone-macOS.zip)
   ed estrailo. Apri `AdNone-macOS.command` e conferma con **s**. Dal repository puoi eseguire
   direttamente `/bin/zsh -f scripts/AdNone-macOS.command`.
2. In `chrome://extensions` disattiva la vecchia copia di AdNone e attiva **Modalità sviluppatore**.
3. Premi **Carica estensione non pacchettizzata**, poi **⌘⇧G** e incolla
   `~/Library/Application Support/AdNone/Chrome`. Il percorso cambia rispetto a una vecchia
   installazione manuale, quindi la prima volta potrebbe essere necessario reimpostare le preferenze.

Il controllo avviene all'accesso al Mac e ogni sei ore tramite un LaunchAgent del tuo utente.
L'aggiornamento verifica il file ZIP con SHA-256 e controlla la versione del manifest. Conserva
una copia della versione precedente in `~/Library/Application Support/AdNone/Previous`. Chrome applica
la nuova versione al successivo avvio completo. Per anticiparlo, premi ↻ in `chrome://extensions`
e ricarica le pagine aperte. Gli errori del controllo automatico sono in
`~/Library/Application Support/AdNone/update-errors.log`.

Per forzare un controllo o disattivare la pianificazione lasciando l'estensione installata,
usa rispettivamente uno dei comandi seguenti.

```bash
/bin/zsh -f "$HOME/Library/Application Support/AdNone/AdNone-macOS.command" --update
/bin/zsh -f "$HOME/Library/Application Support/AdNone/AdNone-macOS.command" --uninstall
```

Il programma aggiorna solo la cartella dedicata a Chrome su macOS. Per Windows resta disponibile
lo ZIP manuale. Per Firefox serve la firma di Mozilla. Safari usa l'app costruita con Xcode.

## Aggiornare dopo una modifica locale

Dopo `npm run build`, in `chrome://extensions` premi l'icona ↻ sulla scheda di AdNone e ricarica
le pagine aperte.

## Provarlo su Chrome (Mac/PC)

1. `npm run build` (crea `dist/chrome`, `dist/firefox`, `dist/safari`).
2. Apri `chrome://extensions`, attiva **Modalità sviluppatore** in alto a destra.
3. **Carica estensione non pacchettizzata** → scegli la cartella `dist/chrome`.
4. Disattiva GoodTube e uBlock mentre provi AdNone, così vedi cosa fa davvero.

## Condividerlo con gli amici

```bash
npm run package
```

Crea in `dist/`:
- `AdNone-chrome-<versione>.zip`: una cartella "AdNone" con l'estensione e `LEGGIMI.txt` (istruzioni
  in italiano). Si installa in Chrome, Edge, Brave, Arc con "Carica estensione non pacchettizzata".
- `AdNone-firefox-<versione>.zip`: da caricare su addons.mozilla.org come estensione "non elencata"
  per farla firmare; Mozilla restituisce un `.xpi` installabile con un clic in Firefox.
- `AdNone-macOS.zip` contiene il programma facoltativo di aggiornamento di Chrome e le istruzioni.
- `SHA256SUMS` contiene le impronte dei tre archivi.

Per distribuire un aggiornamento, pubblica una release stabile di GitHub con tag
`v<versione>` corrispondente a `package.json`, allega i tre ZIP appena generati e
`SHA256SUMS`, poi contrassegnala come più recente. Un push su GitHub da solo non aggiorna i Mac.

## Scheda per il Chrome Web Store

```bash
npm run store
```

Rigenera in `store/` le immagini della scheda a partire da schermate vere di AdNone: cinque
schermate 1280×800, il riquadro 440×280 e quello largo 1400×560. Servono Chrome for Testing e la
connessione (il player viene ripreso su YouTube).

- `store/listing.md`: titolo, riga breve, descrizione e risposte della scheda privacy, in inglese.
- `store/preview.html`: anteprima della scheda con testi e immagini (va aperta da un server locale,
  per esempio `python3 -m http.server 8770` e poi `http://localhost:8770/store/preview.html`).
- `store/images.html`: l'impaginazione delle immagini; `store/raw/`: le schermate di partenza.
- `store/demo-site.html`: sito di notizie inventato per l'immagine "prima / dopo". I suoi spazi
  pubblicitari sono del tipo che hanno i siti veri, quindi li tolgono i filtri di AdNone.
- Il video delle schermate è Big Buck Bunny (Blender Foundation, Creative Commons Attribution); per
  usarne un altro: `node scripts/store-shots.mjs --video=<id> --at=<secondi>`.

## Struttura

| Percorso | Cosa contiene |
| --- | --- |
| `extension/` | Codice comune a tutti i browser |
| `extension/youtube/` | Modulo YouTube (copre il player di YouTube con il nostro) |
| `extension/player/` | Pagina che ospita il player incorporato di YouTube |
| `extension/content/cosmetic.js` | Nasconde gli spazi pubblicitari |
| `scripts/build-filters.mjs` | Converte EasyList & co. in regole del browser (`npm run filters`) |
| `scripts/build.mjs` | Crea le versioni per Chrome, Firefox e Safari |
| `safari/AdNone/` | Progetto Xcode (app iPhone/Mac che contiene l'estensione Safari) |
| `store/` | Testi e immagini della scheda per il Chrome Web Store |
| `tests/` | Test offline, prove su Chrome, Firefox e WebKit, controllo crash su simulatore iOS |

## Comandi

```bash
npm run filters   # scarica e converte le liste di filtri aggiornate
npm run build     # crea dist/<browser>
npm run test:unit     # test offline di filtri, pacchetti, impostazioni e player
npm test              # test offline e Chrome for Testing (cercato in ~/.cache/puppeteer)
npm run test:usage    # mouse, tastiera e monitor verticali su YouTube in Chrome
npm run test:update   # nuova versione in una cartella fissa e riavvio di Chrome con profilo temporaneo
npm run test:firefox  # test automatici su Firefox (vedi sotto)
npm run test:webkit   # verifica locale della versione Safari su macOS 15.4+ con Xcode
npm run package       # zip da condividere
npm run store         # immagini della scheda per lo store
tests/ios-crash-check.sh <udid-simulatore>
```

## Note tecniche

- **Pausa ed esclusioni**. I filtri visivi si aggiornano anche nelle schede aperte e nei frame.
  Quando si modifica l'esclusione di un sito, la scheda corrente si ricarica dopo l'aggiornamento
  delle regole di rete. Su `www.youtube.com` il cambio avviene senza ricaricare la pagina.
  Se l'esclusione deriva da un dominio superiore, il popup mostra il dominio
  interessato. Riattivare il blocco da lì rimuove l'esclusione anche per i suoi sottodomini.
- **Prove nei browser**. Le suite Chrome e Firefox usano profili temporanei e richiedono la rete
  per YouTube. Solo nei test viene scelto “Rifiuta tutto”. La prova WebKit carica `dist/safari`
  in una finestra di test non persistente, senza modificare Safari. Verifica annunci, tracker e
  contenuti normali su una pagina locale priva di stili.
- **YouTube su Chrome/Firefox**: il player incorporato viene caricato da una pagina dell'estensione;
  una regola `declarativeNetRequest` gli assegna un referrer (senza, YouTube dà l'errore 153).
- **Player AdNone**: il player incorporato si carica senza i suoi comandi (`controls=0`) e
  `player/player.js` disegna i nostri sopra (bianco e nero, pannello in vetro). Dentro il player
  incorporato gira `youtube/bridge.js` (`world: MAIN`, solo Chrome/Firefox): riporta lo stato e
  esegue i comandi con i metodi interni del player, compresa la qualità forzata dal popup (il
  player incorporato ignora `vq=`). Se il bridge non risponde si torna ai comandi del player incorporato.
- **Lingua**: l'interfaccia (popup e player) è in inglese.
- **Interfaccia del player incorporato**: `bridge.js` la nasconde tutta, compreso il livello nuovo
  (`.ytPlayerControlsContainerHost`: titolo, pulsante centrale, "More videos", logo) che compare dopo
  ogni salto anche con `controls=0`. Con quel livello sparisce anche la rotellina di caricamento di
  YouTube, quindi il nostro player disegna la sua quando il video è in attesa di dati.
- **Pagina di YouTube** (`youtube/yt.js`): il nostro player sta in `<body>` e segue la posizione di
  `#movie_player`, perché YouTube sposta il suo player nella pagina e spostare un iframe lo
  ricarica. Modalità cinema, video successivo/precedente e riproduzione automatica usano i
  pulsanti originali (nascosti) di YouTube; le scorciatoie da tastiera e i timestamp cliccati
  nella pagina vanno al nostro player.
- **Riquadri pubblicitari su YouTube**: non vengono nascosti (banner in home, video sponsorizzati,
  riquadro accanto al player). YouTube controlla che siano visibili e, se non lo sono, mostra
  l'avviso "blocco degli annunci rilevato" (visto su un account con la 0.2.2). Su `youtube.com`
  `content/cosmetic.js` non applica né le regole generiche né quelle del sito, e `yt.css` non ne
  ha di proprie; senza pubblicità resta solo il video, grazie al nostro player.
- **Volume**: il player incorporato lo dimentica a ogni video (ogni video è un nuovo embed). Il
  nostro player lo ricorda (`ytVolume`, `ytMuted`) e lo passa al video successivo.
- **Riproduzione su YouTube**. Disattivando e riattivando AdNone su un video normale si conservano
  posizione, pausa e audio. La velocità scelta si mantiene sui video compatibili finché resta
  aperto lo stesso player, anche tornando indietro. Nel player, Spazio mette in pausa o riprende
  il video anche dopo aver usato i pulsanti. Invio attiva il comando selezionato. Nei menu si
  usano le frecce. Esc chiude il menu o annulla il trascinamento di un cursore. Se si rilascia
  il mouse sotto il video, la posizione orizzontale indica comunque il punto da riprodurre.
- **Capitoli**. Le tacche sulla barra separano i capitoli. Passando il mouse si vedono titolo,
  minuto di inizio e tempo sotto il puntatore. Il pulsante con l’elenco, accanto al tempo,
  permette di scegliere un capitolo con il mouse o con frecce e Invio. Se manca l’elenco di
  YouTube, AdNone cerca nella descrizione almeno tre titoli con orari crescenti a partire da
  0:00. Sulle dirette e sui video privi di capitoli il pulsante resta nascosto.
- **Ripresa dopo un salto**. Se il player resta in caricamento per quattro secondi dopo un salto,
  compare **Continue on YouTube** con il minuto richiesto. Il clic riapre la pagina nello stesso
  punto con il player originale di YouTube per quella visita. Possono comparire pubblicità.
  Con la riproduzione in pausa il controllo resta sospeso. Un altro salto aggiorna il punto di ripresa.
- **Video non incorporabili** (il proprietario vieta l'incorporamento, limiti d'età: per esempio i
  video NFL): il player incorporato dà errore; il nostro player lo segnala e `yt.js` si fa da parte
  per quel video, che parte nel player originale di YouTube (lì possono comparire pubblicità).
- **Cronologia**: il cambio video nel player sostituisce l'indirizzo dell'embed senza creare voci di
  cronologia; altrimenti il tasto Indietro tornerebbe indietro solo dentro il player. Ogni
  caricamento ha un numero (`an_n`) e gli stati di un embed precedente vengono scartati.
- **Sottotitoli**: il player incorporato li accende da solo quando la lingua del video è diversa da
  quella del browser (scegliendo una traccia qualsiasi), anche alla ripresa dopo una pausa. Il bridge
  mantiene invece l'ultima scelta fatta nel nostro player (`ytCaptions`, spenti all'inizio).
- **Logo e icone**: l'icona di AdNone è una O sbarrata (Ø) piena, con la barra più sottile
  dell'anello e corta, così il segno riempie l'icona. Quando la protezione è attiva c'è la barra;
  quando è spenta (ovunque o sul sito della scheda) resta la O. Gradiente grigio sui temi chiari, da
  bianco a grigio chiaro sugli scuri (`assets/mark-on.svg`, `assets/mark-off.svg`). Firefox e Safari
  leggono il tema dalla pagina di background; il service worker di Chrome lo riceve da
  `content/state.js` e dal popup, che segnalano anche i siti esclusi. Dai 48 px in su (pagina
  estensioni, store, app Safari) si usa `assets/icon.svg`. Nel popup la barra si ritira verso il
  centro quando si spegne e ricresce quando si riaccende. `npm run icons` rigenera tutte le PNG.
- **Test su Firefox**: `npx @puppeteer/browsers install firefox@stable` (una volta), poi
  `npm run test:firefox`. AdNone viene installata come estensione temporanea; Firefox non lascia
  ispezionare le pagine `moz-extension://`, quindi il test verifica l'effetto sul video.
- **YouTube su Safari**. Safari non applica la regola del referrer necessaria al player incorporato.
  Finché manca una pagina web che lo ospiti, il popup offre solo “Hide Shorts” per YouTube.
- **Limiti di Safari**: Safari converte le regole in un content blocker e va in crash oltre un certo
  numero di domini (≈90k). La versione Safari usa al massimo 20k domini pubblicitari e 10k tracker
  e scarta i pattern con `*` nel mezzo (vedi `makeSafariSafe` in `scripts/build.mjs`).

## Licenze dei filtri

EasyList, EasyList Italy ed EasyPrivacy sono pubblicate dagli autori di EasyList sotto
GPLv3 / CC BY-SA 3.0 (https://easylist.to/pages/licence.html). Vanno citate nell'app.
