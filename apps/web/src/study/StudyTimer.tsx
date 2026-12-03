/*
 * Barra del tempo dello studio, nella vista normale e nella modalità lettura: una linea sul
 * bordo basso della barra in alto che si riempie fino al tempo obiettivo per carta
 * (impostazioni, 20 s di default) e lì resta piena, nel colore di avviso. Niente numeri e
 * niente transizioni: si guarda con la coda dell'occhio. Girata la carta non c'è più.
 *
 * Il tempo vero lo misura `useCardTimer` (senza il tempo in background); qui si mostra soltanto.
 * È un componente a sé perché ridisegna spesso: il resto dello studio non ne risente.
 */
import { useEffect, useLayoutEffect, useState } from 'react';
import { cn } from '@anki-studio/ui-kit';

// Abbastanza spesso da far avanzare la barra a piccoli passi senza animarla (le animazioni
// le spegne «Riduci animazioni»), abbastanza di rado da non pesare.
const TICK_MS = 200;

export interface StudyTimerProps {
  /** Tempo sulla carta corrente (lo stesso che va ad Anki come `time_taken_ms`). */
  cardElapsed: () => number;
  /** Cambia a ogni presentazione di una carta: la barra riparte da zero. */
  cardKey: string | null;
  /** Risposta mostrata: la barra sparisce (il tempo mandato ad Anki continua a contare). */
  hidden: boolean;
  /** Tempo obiettivo per carta in secondi; 0 = nessuna barra. */
  targetSeconds: number;
}

export function StudyTimer({ cardElapsed, cardKey, hidden, targetSeconds }: StudyTimerProps) {
  const [, setTick] = useState(0);
  // Alla nuova carta si ridisegna subito, prima del paint: `useCardTimer` del genitore si azzera
  // in un layout effect, e questo render ripete il calcolo con il tempo già ripartito.
  useLayoutEffect(() => setTick((t) => t + 1), [cardKey, hidden]);
  const limitMs = targetSeconds * 1000;
  const progress = limitMs > 0 ? Math.min(1, cardElapsed() / limitMs) : 0;
  const running = limitMs > 0 && !hidden && progress < 1;

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setTick((t) => t + 1), TICK_MS);
    return () => window.clearInterval(id);
  }, [running, cardKey]);

  if (limitMs <= 0 || hidden) return null;
  return (
    // Sul bordo basso della barra in alto: l'header è posizionato (sticky o relative).
    <div
      className={cn('pointer-events-none absolute bottom-0 left-0 h-1', progress < 1 ? 'bg-primary/60' : 'bg-warning')}
      style={{ width: `${progress * 100}%` }}
      aria-hidden
    />
  );
}
