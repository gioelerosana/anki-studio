/*
 * App Android di Anki Studio: una shell nativa (Capacitor) attorno alla PWA servita dal server.
 *
 * Perché `server.url` e non la PWA dentro l'APK: la PWA e l'API stanno sulla stessa origine
 * (backend/app/web.py), e su questo si reggono il login con Authentik (cookie di sessione
 * HttpOnly, SameSite=Lax), il controllo anti-CSRF dell'origine, il WebSocket del telecomando,
 * i media delle carte su /api/media e la CSP. Con gli asset nell'APK la pagina sarebbe su
 * https://localhost e l'API su un altro sito: CORS, cookie di terze parti, token fuori dal
 * cookie HttpOnly e un login diverso da quello della PWA. Così invece la WebView si comporta
 * come il browser, e ogni versione nuova della PWA arriva senza aggiornare l'APK; l'offline lo
 * fa il service worker della PWA, come su iPad.
 *
 * Il bridge di Capacitor entra solo nell'origine di `server.url` (addDocumentStartJavaScript e
 * WebMessageListener): per questo le pagine di Authentik restano nella WebView grazie al plugin
 * LoginNavigation e non con `server.allowNavigation`, che darebbe loro anche il bridge. Il resto
 * delle richieste lo fa la WebView da sé (redirect, Set-Cookie, header). Su WebView troppo vecchie
 * Capacitor farebbe da proxy e il login si romperebbe: MainActivity le rifiuta (README).
 *
 * Server e host del login si scelgono in build (variabili d'ambiente, in CI le variabili del
 * repository): l'APK è legato al server per cui è compilato.
 */
import type { CapacitorConfig } from '@capacitor/cli';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function serverOrigin(): string {
  const raw = process.env.ANKI_SERVER_URL || 'https://anki.jshep.xyz';
  const url = new URL(raw);
  // niente http: il cookie di sessione è Secure e la WebView non deve parlare in chiaro
  if (url.protocol !== 'https:') throw new Error(`ANKI_SERVER_URL deve essere https:// (è ${raw})`);
  return url.origin;
}

/** Host del login (Authentik), che restano nella WebView senza bridge. Gli altri link, anche
 * quelli nelle carte, si aprono nel browser o nell'app di sistema. Vuoto per un server di prova
 * con ANKI_DEV_LOGIN, che non passa da Authentik. */
function loginHosts(): string[] {
  const raw = process.env.ANKI_AUTH_HOSTS ?? 'auth.jshep.xyz';
  return raw
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean)
    .map((host) => {
      // solo nomi host, https sulla porta standard: LoginNavigationPlugin.java non ammette altro
      if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(host)) {
        throw new Error(`ANKI_AUTH_HOSTS: host non valido: ${host}`);
      }
      return host.toLowerCase();
    });
}

const version: string =
  process.env.ANKI_ANDROID_VERSION_NAME ||
  // la CLI di Capacitor compila questo file in CommonJS: __dirname e non import.meta
  (JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf8')) as { version: string }).version;

const config: CapacitorConfig = {
  appId: 'org.joel.anki_studio',
  appName: 'Anki Studio',
  // solo la pagina d'errore (offline.html, da www-src/ con scripts/prepare-www.mjs): la PWA arriva dal server
  webDir: 'www',
  // log delle chiamate ai plugin solo nelle build di debug: il TTS passerebbe il testo delle carte
  loggingBehavior: 'debug',
  server: {
    url: serverOrigin(),
    // vuoto di proposito, vedi sopra e LoginNavigationPlugin.java
    allowNavigation: [],
    // pagina locale per gli errori di rete e i 5xx del server, quando la PWA non è ancora nel
    // service worker (AppWebViewClient.java)
    errorPath: 'offline.html',
    androidScheme: 'https',
    hostname: 'localhost',
    cleartext: false,
  },
  android: {
    // la PWA riconosce l'app e ne mostra la versione (src/app/native.ts); il backend la vede nei log
    appendUserAgent: `AnkiStudioAndroid/${version}`,
    allowMixedContent: false,
    captureInput: false,
    // la WebView si aggiorna dal Play Store: sotto questa versione MainActivity mostra la
    // pagina di aggiornamento (oltre a controllare le funzioni che servono al bridge)
    minWebViewVersion: 120,
    // il service worker è quello della PWA: le sue richieste le fa la WebView, non Capacitor
    resolveServiceWorkerRequests: false,
    // il debug remoto (chrome://inspect) solo nelle build di debug: default di Capacitor
  },
  plugins: {
    LoginNavigation: { hosts: loginHosts() },
    // fetch, cookie e WebSocket restano quelli della WebView: stessa origine, cookie HttpOnly.
    // I loro oggetti JavaScript li toglie MainActivity.
    CapacitorHttp: { enabled: false },
    CapacitorCookies: { enabled: false },
    SystemBars: {
      // con WebView ≥ 140 gli inset arrivano alla pagina come env(safe-area-inset-*), che la
      // PWA usa già ovunque; con WebView più vecchie Capacitor mette margini alla vista
      insetsHandling: 'css',
      style: 'DEFAULT',
      initialViewportFitValueHint: 'cover',
    },
    SplashScreen: {
      // la nasconde la PWA appena montata (App.tsx, src/native/android.ts); questo è il limite di
      // sicurezza, per la pagina d'errore e per Authentik, che non hanno il bridge.
      // Colori e icona sono nel tema (res/values*/styles.xml), chiaro o scuro col sistema.
      launchAutoHide: true,
      launchShowDuration: 4000,
      launchFadeOutDuration: 150,
      showSpinner: false,
    },
  },
};

export default config;
