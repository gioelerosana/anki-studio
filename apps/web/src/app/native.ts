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
import { dispatchBack } from './back';
import { currentRoute, navigate, parentRoute } from './route';

interface CapacitorBridge {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
}

declare global {
  interface Window {
    Capacitor?: CapacitorBridge;
    /** Lo chiama MainActivity.java al tasto indietro: "handled", oppure "exit" sulla home. */
    ankiStudioBack?: () => 'handled' | 'exit';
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

// Elementi in primo piano che si chiudono con Esc: dialog (ui-kit Modal, Sheet) e menu
// (ui-kit Menu, menu contestuale dei mazzi). Ognuno ha già il suo gestore di Esc.
const OVERLAY = '[role="dialog"], [role="menu"]';

/*
 * Tasto (o gesto) indietro di Android, nell'ordine:
 * 1. ciò che sta in primo piano, con lo stesso Esc della tastiera: così vale la logica che i
 *    componenti hanno già (il dialog più in alto, i menu in cattura, le conferme);
 * 2. lo stato della schermata che non è un dialog (app/back.ts, es. il dettaglio della Libreria);
 * 3. la schermata madre, come il pulsante in alto a sinistra;
 * 4. sulla home, "exit": MainActivity manda l'app in secondo piano, e alla riapertura tutto è
 *    com'era. Non la cronologia della WebView, che dopo il login passa da Authentik.
 * Qui e non nel chunk dei plugin: non usa plugin e deve rispondere anche prima che arrivi.
 */
function onBack(): 'handled' | 'exit' {
  if (document.querySelector(OVERLAY)) {
    const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    return 'handled';
  }
  if (dispatchBack()) return 'handled';
  const parent = parentRoute(currentRoute());
  if (!parent) return 'exit';
  navigate(parent, { replace: true });
  return 'handled';
}

const warn = (err: unknown) => console.warn('App Android: plugin non disponibile', err);

/** All'avvio (main.tsx): tasto indietro e barre di sistema. */
export function startAndroidApp(): void {
  if (!androidApp) return;
  window.ankiStudioBack = onBack;
  void androidNative()
    ?.then((native) => native.start())
    .catch(warn);
}

/** Quando la shell React è montata (App.tsx): via lo splash. */
export function androidShellMounted(): void {
  void androidNative()
    ?.then((native) => native.hideSplash())
    .catch(warn);
}
