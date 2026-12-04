/*
 * Barra del tempo dello studio, nella vista normale e nella modalità lettura: una linea sul
 * bordo basso della barra in alto che si riempie in modo continuo fino al tempo obiettivo per
 * carta (impostazioni, 20 s di default) e lì resta piena, nel colore di avviso. Niente numeri:
 * si guarda con la coda dell'occhio. Mostrata la risposta sparisce; alla carta dopo riparte da zero.
 *
 * Il tempo vero lo misura `useCardTimer` (senza il tempo in background); qui si mostra soltanto.
 */
import { useLayoutEffect, useRef } from 'react';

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
  const barRef = useRef<HTMLDivElement>(null);
  const limitMs = targetSeconds * 1000;
  const visible = limitMs > 0 && !hidden;

  // La larghezza la scrive un ciclo di requestAnimationFrame direttamente sull'elemento: fluida
  // a ogni fotogramma, senza ridisegnare React e senza transizioni CSS (che alla carta nuova
  // farebbero tornare indietro la barra e che «Riduci animazioni» spegnerebbe).
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!visible || !bar) return;
    let frame = 0;
    const draw = () => {
      const progress = Math.min(1, cardElapsed() / limitMs);
      bar.style.width = `${progress * 100}%`;
      if (progress < 1) {
        frame = requestAnimationFrame(draw);
      } else {
        bar.classList.replace('bg-primary/60', 'bg-warning');
      }
    };
    bar.classList.replace('bg-warning', 'bg-primary/60');
    // Il layout effect del genitore azzera il cronometro dopo quello del figlio.
    // Ripartiamo subito da zero e leggiamo il tempo dal primo frame dopo il commit.
    bar.style.width = '0%';
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [visible, cardKey, limitMs, cardElapsed]);

  if (!visible) return null;
  return (
    // Sul bordo basso della barra in alto: l'header è posizionato (sticky o relative).
    <div ref={barRef} className="pointer-events-none absolute bottom-0 left-0 h-1 w-0 bg-primary/60" aria-hidden />
  );
}
