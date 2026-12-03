/*
 * Barra del tempo dello studio, nella vista normale e nella modalità lettura: una linea sul
 * bordo basso della barra in alto che si riempie fino al tempo obiettivo per carta
 * (impostazioni, 20 s di default) e oltre cambia colore. Niente numeri: serve a dare il
 * giusto tempo a ogni carta con la coda dell'occhio, senza leggere un cronometro.
 *
 * Il tempo vero lo misura `useCardTimer` (senza il tempo in background); qui si mostra soltanto.
 * È un componente a sé perché ridisegna ogni secondo: il resto dello studio non ne risente.
 */
import { useEffect, useState } from 'react';
import { cn } from '@anki-studio/ui-kit';

export interface StudyTimerProps {
  /** Tempo sulla carta corrente (lo stesso che va ad Anki come `time_taken_ms`). */
  cardElapsed: () => number;
  /** Cambia a ogni presentazione di una carta: la barra riparte da zero. */
  cardKey: string | null;
  /**
   * Girata la carta la barra si ferma e si attenua: resta il segno di quanto ci è voluto a
   * ricordare, come il timer di Anki desktop, senza attirare l'occhio. Il tempo mandato con la
   * risposta resta quello completo.
   */
  frozen: boolean;
  /** Tempo obiettivo per carta in secondi; 0 = nessuna barra. */
  targetSeconds: number;
}

export function StudyTimer({ cardElapsed, cardKey, frozen, targetSeconds }: StudyTimerProps) {
  const [frozenAt, setFrozenAt] = useState<number | null>(null);
  const [, setTick] = useState(0);
  const limitMs = targetSeconds * 1000;

  useEffect(() => {
    setFrozenAt(frozen ? cardElapsed() : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- si fissa solo al cambio di lato o di carta
  }, [frozen, cardKey]);

  const cardMs = frozenAt ?? cardElapsed();
  const over = cardMs >= limitMs;
  // Ferma o già oltre l'obiettivo, la barra non cambia più: inutile ridisegnarla.
  const ticking = limitMs > 0 && frozenAt === null && !over;
  useEffect(() => {
    if (!ticking) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, [ticking, cardKey]);

  if (limitMs <= 0) return null;
  return (
    // Sul bordo basso della barra in alto: l'header è posizionato (sticky o relative).
    // Girata la carta la barra passa in secondo piano: il tempo che conta è finito, resta solo
    // un segno tenue di quanto ci è voluto.
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 bottom-0 h-1 transition-opacity duration-300 motion-reduce:transition-none',
        frozen ? 'opacity-25' : 'bg-border/40',
      )}
      aria-hidden
    >
      <div
        // nuova carta = nuovo elemento: la barra riparte da zero senza scorrere all'indietro
        key={cardKey ?? undefined}
        className={cn(
          'h-full',
          frozen
            ? 'bg-muted-foreground'
            : cn('transition-[width] duration-1000 ease-linear motion-reduce:transition-none', over ? 'bg-warning' : 'bg-primary/60'),
        )}
        style={{ width: `${Math.min(1, cardMs / limitMs) * 100}%` }}
      />
    </div>
  );
}
