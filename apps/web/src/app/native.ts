/*
 * L'app Android (apps/android, Capacitor) apre questa stessa PWA dal server e inietta nella
 * pagina il bridge di Capacitor (`window.Capacitor`), prima di ogni altro script. Qui si legge
 * solo quello, in modo sincrono: le chiamate ai plugin nativi stanno in `native/android.ts`,
 * un chunk a parte che il browser non scarica mai.
 *
 * Come `desktop.ts` per l'app Electron: il resto della PWA chiede «sono nell'app Android?» e
 * usa le poche funzioni qui sotto, che fuori dall'app non fanno niente.
 */
import type { AndroidNative } from '../native/android';

interface CapacitorBridge {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
}

declare global {
  interface Window {
    Capacitor?: CapacitorBridge;
  }
}

export const androidApp: boolean =
  typeof window !== 'undefined' &&
  window.Capacitor?.isNativePlatform?.() === true &&
  window.Capacitor.getPlatform?.() === 'android';

/** Versione dell'APK, dallo user agent (`android.appendUserAgent` in capacitor.config.ts). */
export const androidAppVersion: string | null = androidApp
  ? (/\bAnkiStudioAndroid\/(\S+)/.exec(navigator.userAgent)?.[1] ?? null)
  : null;

let loaded: Promise<AndroidNative> | null = null;

/** I plugin nativi, caricati alla prima richiesta; null fuori dall'app Android. */
export function androidNative(): Promise<AndroidNative> | null {
  if (!androidApp) return null;
  loaded ??= import('../native/android').then((m) => m.android);
  return loaded;
}

/** All'avvio, dopo il primo render: splash, barre di sistema, tasto indietro. */
export function startAndroidApp(): void {
  void androidNative()
    ?.then((native) => native.start())
    .catch((err: unknown) => console.warn('App Android: avvio dei plugin non riuscito', err));
}
