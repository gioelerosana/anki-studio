/*
 * Plugin nativi dell'app Android (apps/android). Questo modulo lo carica solo `app/native.ts`,
 * e solo dentro l'app: il browser non lo scarica.
 *
 * Perché `registerPlugin` con interfacce scritte qui e non i pacchetti dei plugin: la parte
 * nativa (e quindi le versioni) la decide apps/android/package.json; alla PWA basta
 * @capacitor/core, che parla con il bridge iniettato dall'app. Nomi e metodi sono quelli del
 * codice Java dei plugin (@capacitor/splash-screen, @capacitor-community/keep-awake,
 * @capacitor-community/text-to-speech; SystemBars è di Capacitor).
 */
import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle } from '@capacitor/core';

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

const SplashScreen = registerPlugin<SplashScreenPlugin>('SplashScreen');
const KeepAwake = registerPlugin<KeepAwakePlugin>('KeepAwake');
const TextToSpeech = registerPlugin<TextToSpeechPlugin>('TextToSpeech');

/*
 * La PWA si aggiorna dal server, l'APK no: una PWA nuova può girare in un APK che non ha ancora
 * un plugin. Prima di ogni uso si chiede al bridge se c'è; se manca, la funzione non fa niente.
 */
const has = (plugin: string): boolean => Capacitor.isPluginAvailable(plugin);
const ignore = () => {};

/*
 * Icone di status bar e barra di navigazione chiare o scure secondo il tema dell'app (classe
 * `dark` su <html>, settings.ts), che può non essere quello del sistema. Vale quando la pagina
 * disegna sotto le barre, cioè con WebView ≥ 140 (SystemBars, capacitor.config.ts). Con WebView
 * più vecchie Capacitor mette margini e sotto le barre c'è lo sfondo della finestra, che segue il
 * sistema: allora le icone seguono il sistema anche loro.
 */
function followTheme(): void {
  const chrome = Number(/\bChrome\/(\d+)/.exec(navigator.userAgent)?.[1] ?? 0);
  if (chrome < 140) {
    // SystemBars traduce Default nel tema del momento e lo ricorda: a ogni cambio di tema del
    // sistema va richiesto di nuovo
    const system = () => SystemBars.setStyle({ style: SystemBarsStyle.Default }).catch(ignore);
    system();
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', system);
    return;
  }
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
/** Chiude la lettura in corso (ne risolve la promessa); null se non ce n'è. */
let finishSpeaking: (() => void) | null = null;
const delay = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export const android = {
  /** All'avvio della pagina (app/native.ts). */
  start(): void {
    if (started) return;
    started = true;
    if (has('SystemBars')) followTheme();
  },

  /**
   * Quando la shell React è montata (effetto in App.tsx): lo splash lascia il posto alla
   * schermata vera, non a una pagina vuota. Il limite di sicurezza, per le pagine che non
   * arrivano qui, è launchShowDuration in capacitor.config.ts.
   */
  hideSplash(): void {
    if (has('SplashScreen')) SplashScreen.hide({ fadeOutDuration: 150 }).catch(ignore);
  },

  /**
   * Sintesi vocale del sistema per `{{tts …}}`: la WebView di Android non ha speechSynthesis.
   * Si risolve a fine lettura, e sempre: il plugin non completa le letture interrotte da stop()
   * e non segnala ogni errore del motore TTS. Per questo c'è un limite di tempo generoso per
   * lunghezza e velocità del testo, dopo il quale si ferma la voce (aspettando stop() al massimo
   * un secondo) e si va avanti: la coda dell'audio della carta non resta bloccata e non si
   * sovrappone al file successivo.
   */
  speak(text: string, lang: string | null | undefined, rate: number | null | undefined): Promise<void> {
    if (!has('TextToSpeech')) return Promise.resolve();
    // una lettura nuova sostituisce quella in corso (queueStrategy 0), che si chiude qui
    finishSpeaking?.();
    const speed = rate ? Math.min(Math.max(rate, 0.1), 4) : 1;
    // ~5 caratteri al secondo a velocità 1 sono già lenti; tetto di dieci minuti
    const limit = Math.min(600_000, 8_000 + (text.length * 200) / speed);
    return new Promise<void>((resolve) => {
      let done = false;
      let timer = 0;
      const finish = () => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        if (finishSpeaking === finish) finishSpeaking = null;
        resolve();
      };
      finishSpeaking = finish;
      timer = window.setTimeout(() => {
        Promise.race([TextToSpeech.stop(), delay(1000)]).catch(ignore).finally(finish);
      }, limit);
      TextToSpeech.speak({
        text,
        // Anki scrive en_US, Android vuole un tag BCP 47 (en-US)
        ...(lang ? { lang: lang.replace('_', '-') } : {}),
        rate: speed,
        queueStrategy: 0,
      }).then(finish, finish);
    });
  },

  /** Ferma la lettura in corso e ne chiude la promessa; chi la aspetta controlla la propria
   * generazione (study/audio.ts) e non va avanti. */
  stopSpeaking(): Promise<void> {
    finishSpeaking?.();
    return has('TextToSpeech') ? TextToSpeech.stop() : Promise.resolve();
  },

  /** Schermo sempre acceso (telecomando): FLAG_KEEP_SCREEN_ON della finestra. */
  keepAwake(on: boolean): Promise<void> {
    if (!has('KeepAwake')) return Promise.resolve();
    return on ? KeepAwake.keepAwake() : KeepAwake.allowSleep();
  },
};

export type AndroidNative = typeof android;
