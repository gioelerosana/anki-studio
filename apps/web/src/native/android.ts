/*
 * Plugin nativi dell'app Android (apps/android). Questo modulo lo carica solo `app/native.ts`,
 * e solo dentro l'app: il browser non lo scarica.
 *
 * Perché `registerPlugin` con interfacce scritte qui e non i pacchetti dei plugin: la parte
 * nativa (e quindi le versioni) la decide apps/android/package.json; alla PWA basta
 * @capacitor/core, che parla con il bridge iniettato dall'app. Nomi e metodi sono quelli del
 * codice Java dei plugin (@capacitor/app, @capacitor/splash-screen,
 * @capacitor-community/keep-awake, @capacitor-community/text-to-speech).
 */
import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle, type PluginListenerHandle } from '@capacitor/core';
import { currentRoute, navigate, parentRoute } from '../app/route';

interface AppPlugin {
  addListener(event: 'backButton', listener: (event: { canGoBack: boolean }) => void): Promise<PluginListenerHandle>;
  /** Manda l'app in secondo piano, come il tasto indietro sulla home di un'app nativa. */
  minimizeApp(): Promise<void>;
}

interface SplashScreenPlugin {
  hide(options?: { fadeOutDuration?: number }): Promise<void>;
}

interface KeepAwakePlugin {
  keepAwake(): Promise<void>;
  allowSleep(): Promise<void>;
}

interface TextToSpeechPlugin {
  /** Si risolve a fine lettura; fallisce se il motore TTS dà errore. */
  speak(options: { text: string; lang?: string; rate?: number; queueStrategy?: 0 | 1 }): Promise<void>;
  stop(): Promise<void>;
}

const App = registerPlugin<AppPlugin>('App');
const SplashScreen = registerPlugin<SplashScreenPlugin>('SplashScreen');
const KeepAwake = registerPlugin<KeepAwakePlugin>('KeepAwake');
const TextToSpeech = registerPlugin<TextToSpeechPlugin>('TextToSpeech');

/*
 * La PWA si aggiorna dal server, l'APK no: una PWA nuova può girare in un APK che non ha ancora
 * un plugin. Prima di ogni uso si chiede al bridge se c'è; se manca, la funzione non fa niente.
 */
const has = (plugin: string): boolean => Capacitor.isPluginAvailable(plugin);
const ignore = () => {};

// Elementi in primo piano che si chiudono con Esc: dialog (ui-kit Modal, Sheet) e menu
// (ui-kit Menu, menu contestuale dei mazzi). Ognuno ha già il suo gestore di Esc.
const OVERLAY = '[role="dialog"], [role="menu"]';

/*
 * Tasto (o gesto) indietro di Android. Prima chiude ciò che sta in primo piano, con lo stesso
 * Esc della tastiera: così vale la logica che i componenti hanno già (il dialog più in alto,
 * i menu in cattura). Poi torna alla schermata madre, come il pulsante in alto a sinistra.
 * Dalla home manda l'app in secondo piano invece di chiuderla: alla riapertura si ritrova
 * tutto com'era, senza ricaricare la pagina.
 */
function onBack(): void {
  if (document.querySelector(OVERLAY)) {
    const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    return;
  }
  const parent = parentRoute(currentRoute());
  if (parent) navigate(parent, { replace: true });
  else App.minimizeApp().catch(ignore);
}

/*
 * Icone di status bar e barra di navigazione chiare o scure secondo il tema dell'app (classe
 * `dark` su <html>, settings.ts), che può non essere quello del sistema. Con WebView ≥ 140 la
 * pagina disegna anche sotto le barre (SystemBars, capacitor.config.ts): lo sfondo è il suo.
 */
function followTheme(): void {
  const root = document.documentElement;
  let dark: boolean | null = null;
  const apply = () => {
    const next = root.classList.contains('dark');
    if (next === dark) return;
    dark = next;
    SystemBars.setStyle({ style: next ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(ignore);
  };
  apply();
  new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ['class'] });
}

let started = false;

export const android = {
  start(): void {
    if (started) return;
    started = true;
    if (has('SystemBars')) followTheme();
    if (has('App')) App.addListener('backButton', onBack).catch(ignore);
    // React ha già montato la shell (main.tsx chiama start dopo il render): lo splash lascia il
    // posto alla schermata vera, non a una pagina vuota. Niente requestAnimationFrame: finché
    // lo splash è su, Android non disegna la WebView e i frame potrebbero non arrivare mai.
    // Il limite di sicurezza è launchShowDuration in capacitor.config.ts.
    if (has('SplashScreen')) setTimeout(() => SplashScreen.hide({ fadeOutDuration: 150 }).catch(ignore), 0);
  },

  /**
   * Sintesi vocale del sistema per `{{tts …}}`: la WebView di Android non ha speechSynthesis.
   * Si risolve a fine lettura. Il plugin non segnala ogni errore del motore TTS: dopo un tempo
   * generoso per la lunghezza del testo si va avanti comunque, così la coda dell'audio della
   * carta non resta ferma.
   */
  speak(text: string, lang: string | null | undefined, rate: number | null | undefined): Promise<void> {
    if (!has('TextToSpeech')) return Promise.resolve();
    const spoken = TextToSpeech.speak({
      text,
      // Anki scrive en_US, Android vuole un tag BCP 47 (en-US)
      ...(lang ? { lang: lang.replace('_', '-') } : {}),
      rate: rate ? Math.min(Math.max(rate, 0.1), 4) : 1,
      queueStrategy: 0,
    });
    const limit = Math.min(120_000, 8_000 + text.length * 200);
    let timer = 0;
    const timeout = new Promise<void>((resolve) => {
      timer = window.setTimeout(resolve, limit);
    });
    return Promise.race([spoken, timeout]).finally(() => window.clearTimeout(timer));
  },

  stopSpeaking(): Promise<void> {
    return has('TextToSpeech') ? TextToSpeech.stop() : Promise.resolve();
  },

  /** Schermo sempre acceso (telecomando): FLAG_KEEP_SCREEN_ON della finestra, sicuro nella WebView. */
  keepAwake(on: boolean): Promise<void> {
    if (!has('KeepAwake')) return Promise.resolve();
    return on ? KeepAwake.keepAwake() : KeepAwake.allowSleep();
  },
};

export type AndroidNative = typeof android;
