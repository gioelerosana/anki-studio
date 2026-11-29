# App Android

Anki Studio come app Android, fatta con [Capacitor](https://capacitorjs.com) 8. È una shell
nativa attorno alla **stessa PWA**: la WebView la apre dal server (`https://anki.jshep.xyz`), e la
parte nativa aggiunge solo ciò che una WebView da sola non sa fare bene. Si compila su GitHub
Actions ([`.github/workflows/android.yml`](../../.github/workflows/android.yml)); myserv è aarch64 e
non ha l'Android SDK.

```
telefono ── app Android (Capacitor) ── WebView ──HTTPS──▶ anki.jshep.xyz  (PWA + /api, stessa origine)
                 │                         └──── login ──▶ auth.jshep.xyz (Authentik, senza bridge)
                 └─ plugin nativi: indietro, barre di sistema, splash, sintesi vocale, schermo acceso
```

## Perché la PWA dal server e non dentro l'APK

La PWA e l'API stanno sulla stessa origine (`backend/app/web.py`) e su questo si reggono il login
con Authentik (cookie di sessione HttpOnly, `SameSite=Lax`), l'anti-CSRF sull'origine, il
WebSocket del telecomando, i media su `/api/media` e la CSP. Con gli asset nell'APK la pagina
sarebbe su `https://localhost` e l'API su un altro sito: CORS con credenziali, cookie di terze
parti, un login diverso da quello della PWA. Così invece:

- la WebView si comporta come il browser: stesso login, stessi cookie, stesse regole del backend,
  **nessuna modifica al server**;
- ogni versione nuova della PWA arriva **senza aggiornare l'APK** (che serve solo quando cambia la
  parte nativa);
- l'offline lo fa il service worker della PWA, come su iPad: dopo il primo avvio la shell parte
  anche senza rete. Al primo avvio senza rete c'è la pagina locale `offline.html` (sorgente in
  `www-src/`, l'indirizzo del server ce lo scrive `scripts/prepare-www.mjs`).

L'APK è legato al server per cui è compilato (`ANKI_SERVER_URL`, vedi sotto).

## Cosa fa la parte nativa

| | Dove |
|---|---|
| **Tasto/gesto indietro**: chiude dialog e menu (con lo stesso Esc della tastiera), poi lo stato della schermata (es. il dettaglio della Libreria, che chiede conferma se ci sono modifiche), poi torna alla schermata madre come il pulsante in alto a sinistra; dalla home manda l'app in secondo piano. Sulle pagine di Authentik e d'errore segue la cronologia | `MainActivity.java` chiede alla pagina `window.ankiStudioBack()`: `apps/web/src/app/native.ts`, `app/back.ts`, `parentRoute` in `app/route.ts` |
| **Barre di sistema**: la PWA disegna sotto status bar e barra di navigazione (edge-to-edge, `env(safe-area-inset-*)`), con icone chiare o scure secondo il tema dell'app | plugin `SystemBars` di Capacitor |
| **Splash** con l'icona sul colore dell'app (chiaro o scuro), finché la PWA non è montata | `res/values/styles.xml`, `native/android.ts` |
| **Sintesi vocale** per `{{tts …}}`: la WebView di Android non ha `speechSynthesis` | `@capacitor-community/text-to-speech`, `study/audio.ts` |
| **Schermo acceso** nel telecomando | `@capacitor-community/keep-awake`, `RemoteScreen.tsx` |
| **Audio delle carte senza gesto**: la WebView lo permette, niente «tocca per attivare l'audio» | Capacitor, `study/audio.ts` |
| **Link esterni** (anche nelle carte) nel browser o nell'app di sistema; il login di Authentik resta nell'app | `LoginNavigationPlugin.java` |

La PWA riconosce l'app da `window.Capacitor` (`apps/web/src/app/native.ts`, come `desktop.ts`
per Electron) e carica i plugin in un chunk a parte che il browser non scarica mai. Ogni plugin è
controllato prima dell'uso: una PWA nuova in un APK vecchio non si rompe.

### Sicurezza

- **Il bridge nativo solo sull'origine del server.** Capacitor lo inietta con
  `addDocumentStartJavaScript` e lo fa parlare con un `WebMessageListener`, entrambi limitati alle
  origini ammesse. Per questo Authentik non sta in `server.allowNavigation` (che darebbe anche a lui
  il bridge): restano nella WebView le sue pagine grazie a `LoginNavigationPlugin`, che risponde
  solo «questa navigazione resta qui?» (https, host esatto, porta standard).
- **Niente oggetti JavaScript globali.** `addJavascriptInterface` espone un oggetto a ogni frame
  di ogni origine e non si può limitare. Capacitor ne registra tre: quelli di `CapacitorCookies` e
  `CapacitorHttp` anche con i plugin spenti (`setCookie()` scriverebbe cookie per qualunque
  dominio) e `androidBridge` come ripiego del WebMessageListener. `AppWebView` (che sostituisce la
  WebView di Capacitor nel layout) non li registra mai. Fetch e cookie restano quelli della WebView.
- **WebView minima, controllata prima di creare il bridge.** Senza `DOCUMENT_START_SCRIPT` e
  `WEB_MESSAGE_LISTENER` Capacitor ripiegherebbe su un proxy che segue i redirect da sé e perde gli
  header (il login si romperebbe): `MainActivity` non avvia nemmeno il bridge e propone di
  aggiornare Android System WebView dal Play Store. Versione minima 120 (`minWebViewVersion`); da
  140 gli inset della safe area arrivano alla pagina, sotto Capacitor mette margini alla vista e
  le icone delle barre seguono il tema del sistema.
- **Solo HTTPS**, niente contenuto misto, niente backup dei dati dell'app (il profilo della WebView
  contiene il cookie di sessione): sul telefono nuovo si rifà il login.
- **Pagina d'errore solo per errori veri**: rete assente o 5xx del server. Le pagine d'errore di
  Authentik si vedono come sono (`AppWebViewClient.java`). Sulle pagine che non sono la PWA le
  icone delle barre tornano al tema del sistema.
- Debug remoto della WebView (`chrome://inspect`) e log dei plugin **solo nella build di prova**.

## Build e installazione

Tutto su GitHub Actions, workflow **Android**:

| Quando | Cosa esce | Dove |
|---|---|---|
| PR e push su `main` che toccano `apps/android/**` (o lockfile/workflow), avvio manuale | APK di prova «Anki Studio Dev» (`org.joel.anki_studio.debug`), si installa **accanto** all'app vera | artefatto della run (14 giorni) |
| Tag `vX.Y.Z` (gli stessi dell'immagine) | APK e AAB di release firmati, con le somme SHA-256 | allegati alla GitHub Release del tag |

Per installare: scarica l'APK sul telefono e aprilo; la prima volta Android chiede di consentire
l'installazione da quella fonte (browser o file manager). Un APK più nuovo si installa sopra il
precedente, con i dati e il login.

Le build di prova sono firmate con `android/app/debug.keystore`, una chiave di debug con le
password standard di Android (`android`): non è un segreto, serve solo perché ogni build della CI
si installi sopra la precedente.

### Avvio manuale e server di prova

*Actions → Android → Run workflow* chiede due valori, entrambi facoltativi:

- **server_url**: il server della PWA, per esempio l'ambiente di prova servito via Tailscale
  (`https://myserv.tail702c0b.ts.net:9443`, procedura in [AGENTS.md](../../AGENTS.md)); il
  telefono deve essere sul tailnet;
- **auth_hosts**: gli host del login. `-` per nessuno, quando il server di prova usa
  `ANKI_DEV_LOGIN` e non passa da Authentik.

Senza valori valgono le variabili del repository `ANKI_SERVER_URL` e `ANKI_AUTH_HOSTS`, poi
`https://anki.jshep.xyz` e `auth.jshep.xyz`.

## Chiave di firma (una volta sola)

Le release vanno firmate **sempre con la stessa chiave**: Android installa un aggiornamento solo
se la firma coincide. Se la chiave si perde, l'app va disinstallata (e rifatto il login) per
installare una versione firmata con una chiave nuova. Tienila nel gestore di password, non nel
repository.

```bash
# fuori dal repository
keytool -genkeypair -keystore anki-studio-release.jks -storetype PKCS12 \
  -alias anki-studio -keyalg RSA -keysize 4096 -validity 36500 -dname "CN=Anki Studio"
keytool -list -v -keystore anki-studio-release.jks | grep SHA256   # impronta del certificato

gh secret set ANDROID_KEYSTORE_BASE64 < <(base64 -w0 anki-studio-release.jks)
gh secret set ANDROID_KEYSTORE_PASSWORD          # chiede la password
gh secret set ANDROID_KEY_ALIAS --body anki-studio
# facoltativo, se la password della chiave è diversa da quella del keystore
gh secret set ANDROID_KEY_PASSWORD
# facoltativo: la CI controlla che l'APK sia firmato con questo certificato
gh variable set ANDROID_CERT_SHA256 --body "AA:BB:…"
```

Senza i secrets il job della release si ferma con un errore che lo dice; le build di prova non
ne hanno bisogno.

## Versione

`scripts/version.mjs` (con i test in `scripts/version.test.mjs`):

- tag `vAA.V.M` → versionName `AA.V.M`, versionCode `AA·1 000 000 + V·10 000 + M·100 + 99`
  (`v26.0.1` → 26000199); le pre-release `vAA.V.M-rc.N` usano N al posto di 99, così vengono
  prima della release e dopo la precedente;
- build di prova → `<package.json>-dev.<run>.g<commit>`, versionCode il numero della run.

La versione dell'APK compare in *Impostazioni → Informazioni* accanto a quella della PWA.

## Passkey nel login

La WebView ha il supporto WebAuthn per l'app (`WEB_AUTHENTICATION_SUPPORT_FOR_APP`), ma Android lo
concede solo se il dominio di Authentik dichiara l'app. Finché non c'è, il login funziona con
password e secondo fattore (TOTP, codice via email): una passkey dà errore e Authentik propone
gli altri metodi. Per attivarle serve, nello stack, `https://auth.jshep.xyz/.well-known/assetlinks.json`:

```json
[
  {
    "relation": ["delegate_permission/common.get_login_creds"],
    "target": {
      "namespace": "android_app",
      "package_name": "org.joel.anki_studio",
      "sha256_cert_fingerprints": ["52:E7:86:2B:20:44:6E:F5:CF:4D:0D:C2:26:71:B8:C9:B1:D8:62:8D:BF:02:72:94:51:B6:39:96:E7:7B:6E:BC"]
    }
  }
]
```

Solo il certificato di **release**, mai quello di `debug.keystore`: la chiave di debug è
pubblica, e chiunque potrebbe firmare con lei un'app che si spaccia per la build di prova e
chiedere le passkey di Authentik. Nella build di prova le passkey quindi non funzionano (o si usa
un dominio di login di prova a parte). Il riempimento automatico delle passkey nel campo utente (`mediation: "conditional"`) nella WebView
non c'è: si tocca il pulsante della passkey.

## Sviluppo in locale

```bash
pnpm install
pnpm --filter @anki-studio/android sync    # www/ da www-src/ + cap sync android
# poi Android Studio su apps/android/android, oppure con JDK 21 e l'Android SDK:
cd apps/android/android && ./gradlew assembleDebug
```

`ANKI_SERVER_URL` e `ANKI_AUTH_HOSTS` valgono anche qui, prima di `sync`. `capacitor.settings.gradle`
e `app/capacitor.build.gradle` li genera `cap sync` (contengono percorsi di `node_modules`) e non
sono nel repository. Su myserv (aarch64) la build funziona con JDK 21 e SDK scaricati a mano:
`aapt2` è solo x86_64 e gira grazie a box64.

`android/` è il progetto di `cap add android` con poche modifiche, tutte commentate:
`MainActivity`, `AppWebView` (con il layout `capacitor_bridge_layout_main.xml` che la usa),
`LoginNavigationPlugin`, `AppWebViewClient`, icone vettoriali (da
`apps/web/public/icon.svg`, con l'icona a tema di Android 13), tema chiaro/scuro, manifest e
`app/build.gradle` (versione, firma, build di prova). `minSdk` 26 (Android 8): così le icone sono
solo vettoriali.

## Prova sul telefono

1. Primo avvio con la rete: splash, login con Authentik nella app (non nel browser), poi i mazzi.
2. Chiudi l'app dal multitasking e riaprila: niente nuovo login.
3. Modalità aereo e riapertura: la PWA parte dalla cache (le schermate mostrano il loro errore);
   con l'app appena installata e senza rete, la pagina «Server non raggiungibile»: «Riprova»
   apre il server, e riprova da sola quando torna la rete.
4. Tasto indietro: chiude un menu o un dialog, dallo studio torna ai mazzi, dai mazzi manda
   l'app in secondo piano; nella pagina di login di Authentik torna indietro di una pagina.
5. Tema scuro (dell'app e del sistema): icone della status bar leggibili, niente lampo bianco.
6. Carte con audio e con `{{tts}}`: suonano da sole; cambiando carta l'audio precedente si ferma.
7. Telecomando: lo schermo resta acceso; dopo lo standby si riconnette.
8. Un link in una carta si apre nel browser; «Esci» porta al logout di Authentik.
9. Nella build di prova, da `chrome://inspect` sul computer: in console
   `typeof CapacitorCookiesAndroidInterface` e `typeof CapacitorHttpAndroidInterface` devono
   essere `"undefined"`; su una pagina di Authentik anche `typeof androidBridge` e
   `typeof Capacitor`.
