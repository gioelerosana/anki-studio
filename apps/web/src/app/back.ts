/*
 * «Indietro» di sistema (tasto o gesto di Android, native/android.ts) per le schermate che hanno
 * uno stato da chiudere prima di cambiare schermata e che non è un dialog o un menu (quelli si
 * chiudono già con Esc): per esempio il dettaglio della nota accanto all'elenco nella Libreria,
 * che con modifiche non salvate chiede conferma.
 *
 * L'evento è annullabile: chi lo usa chiama preventDefault, e allora non si cambia schermata.
 */
import { useEffect, useRef } from 'react';

const BACK_EVENT = 'anki-studio:back';

/** Lo manda native/android.ts; true se una schermata l'ha gestito. */
export function dispatchBack(): boolean {
  const event = new Event(BACK_EVENT, { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

/** `handler` restituisce true se ha gestito l'indietro (e allora la schermata resta). */
export function useBackHandler(handler: () => boolean): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const onBack = (event: Event) => {
      if (!event.defaultPrevented && ref.current()) event.preventDefault();
    };
    window.addEventListener(BACK_EVENT, onBack);
    return () => window.removeEventListener(BACK_EVENT, onBack);
  }, []);
}
