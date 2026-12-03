/*
 * Modalità lettura dello studio («Leggio»): schermo intero, carta ingrandita su un foglio
 * centrale, pulsanti grandi con tasto e intervallo. Serve a studiare da più lontano, appoggiati
 * allo schienale, con la tastiera sulle ginocchia o il telefono come telecomando.
 *
 * Lo schermo intero è quello della finestra Electron nell'app desktop (`window.ankiDesktop`) e la
 * Fullscreen API nel browser; dove non c'è (Safari su iPad) la modalità resta dentro la finestra.
 * Se lo schermo intero lo chiude qualcun altro (Esc del browser, scorciatoia del window manager)
 * si esce anche dalla modalità: un'interfaccia «da lontano» in una finestra piccola non serve.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Button, IconButton, Kbd, cn } from '@anki-studio/ui-kit';
import { desktop } from '../app/desktop';
import type { Rating } from '../api/types';
import { READING_SCALE_MAX, READING_SCALE_MIN, updateSettings, getSettings } from '../settings';

const SCALE_STEP = 0.25;

function setWindowFullScreen(on: boolean): void {
  if (desktop) {
    desktop.setFullScreen(on);
    return;
  }
  const root = document.documentElement;
  if (on) {
    if (!document.fullscreenElement && typeof root.requestFullscreen === 'function') {
      // Rifiutata fuori da un gesto dell'utente o dove non è ammessa: la modalità vale lo stesso.
      root.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    }
  } else if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
}

function onWindowFullScreenChange(callback: (fullScreen: boolean) => void): () => void {
  if (desktop) return desktop.onFullScreenChange(callback);
  const handler = () => callback(!!document.fullscreenElement);
  document.addEventListener('fullscreenchange', handler);
  return () => document.removeEventListener('fullscreenchange', handler);
}

/** Stato della modalità lettura, legato allo schermo intero della finestra. */
export function useReadingMode() {
  const [reading, setReading] = useState(false);
  const readingRef = useRef(false);
  // Si esce con lo schermo intero solo dopo esserci entrati davvero: la conferma arriva dopo
  // la richiesta, e prima di lei un «non è a schermo intero» non vuol dire niente.
  const enteredFullScreen = useRef(false);

  const set = useCallback((on: boolean) => {
    if (readingRef.current === on) return;
    readingRef.current = on;
    enteredFullScreen.current = false;
    setReading(on);
    setWindowFullScreen(on);
  }, []);

  useEffect(
    () =>
      onWindowFullScreenChange((fullScreen) => {
        if (fullScreen) {
          enteredFullScreen.current = readingRef.current;
        } else if (readingRef.current && enteredFullScreen.current) {
          readingRef.current = false;
          enteredFullScreen.current = false;
          setReading(false);
        }
      }),
    [],
  );

  // Uscendo dallo studio (fine, «Aggiungi carta», un altro mazzo) la finestra torna com'era.
  useEffect(
    () => () => {
      if (readingRef.current) setWindowFullScreen(false);
    },
    [],
  );

  const toggle = useCallback(() => set(!readingRef.current), [set]);
  return { reading, setReading: set, toggleReading: toggle };
}

/** +/− sulla grandezza del testo, salvata nelle preferenze del dispositivo. */
export function changeReadingScale(direction: 1 | -1): void {
  const current = getSettings().readingScale;
  // si riparte dal gradino più vicino, anche se il valore salvato è libero
  const next = (Math.round(current / SCALE_STEP) + direction) * SCALE_STEP;
  updateSettings({ readingScale: next });
}

export function TextSizeControl({ scale, vertical, className }: { scale: number; vertical?: boolean; className?: string }) {
  return (
    <div className={cn('flex items-center gap-1', vertical && 'flex-col-reverse', className)}>
      <IconButton
        label="Testo più piccolo (−)"
        variant="outline"
        size="sm"
        className="rounded-full"
        disabled={scale <= READING_SCALE_MIN}
        onClick={() => changeReadingScale(-1)}
      >
        <Minus />
      </IconButton>
      <span className="w-9 text-center font-mono text-2xs tabular-nums text-muted-foreground" aria-live="polite">
        {Math.round(scale * 100)}%
      </span>
      <IconButton
        label="Testo più grande (+)"
        variant="outline"
        size="sm"
        className="rounded-full"
        disabled={scale >= READING_SCALE_MAX}
        onClick={() => changeReadingScale(1)}
      >
        <Plus />
      </IconButton>
    </div>
  );
}

/** Ora corrente (HH:MM), aggiornata allo scoccare del minuto. */
export function useClock(): string {
  const format = () => new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  const [time, setTime] = useState(format);
  useEffect(() => {
    let timer: number;
    const tick = () => {
      setTime(format());
      timer = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, []);
  return time;
}

/** m:ss (h:mm:ss oltre l'ora). */
export function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Ridisegna una volta al secondo finché `active`; il tempo vero lo danno i getter dei timer. */
function useSecondTick(active: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, [active]);
}

export interface ReadingTimerProps {
  /** Tempo sulla carta corrente (lo stesso che va ad Anki come `time_taken_ms`). */
  cardElapsed: () => number;
  /** Tempo della sessione di studio, senza i periodi in background. */
  sessionElapsed: () => number;
  /** Cambia a ogni carta: riparte il cronometro della carta. */
  cardKey: string | null;
  /**
   * Girata la carta il cronometro si ferma: mostra quanto ci è voluto a ricordare, come il
   * timer di Anki desktop. Il tempo mandato con la risposta resta quello completo.
   */
  frozen: boolean;
  /** «Secondi massimi di risposta» del preset: oltre, il tempo non conta più per Anki. */
  limitSeconds: number | null;
}

/**
 * Cronometro della modalità lettura: tempo sulla carta (grande) e della sessione, con una
 * linea sul bordo basso della barra che si riempie fino al limite del mazzo e poi si colora
 * di avviso. Serve a dare il giusto tempo a ogni carta senza guardare l'orologio.
 * È un componente a sé perché ridisegna ogni secondo: il resto dello studio non ne risente.
 */
export function ReadingTimer({ cardElapsed, sessionElapsed, cardKey, frozen, limitSeconds }: ReadingTimerProps) {
  const [frozenAt, setFrozenAt] = useState<number | null>(null);
  useEffect(() => {
    setFrozenAt(frozen ? cardElapsed() : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- si fissa solo al cambio di lato o di carta
  }, [frozen, cardKey]);
  useSecondTick(true);

  const cardMs = frozenAt ?? cardElapsed();
  const limitMs = limitSeconds ? limitSeconds * 1000 : null;
  const over = limitMs !== null && cardMs >= limitMs;
  const progress = limitMs ? Math.min(1, cardMs / limitMs) : 0;

  return (
    <>
      <div className="flex items-baseline gap-2 font-mono tabular-nums" role="timer" aria-label="Cronometro">
        <span
          className={cn('text-base font-medium', over ? 'text-warning-foreground' : 'text-foreground')}
          title="Tempo su questa carta"
        >
          {formatDuration(cardMs)}
        </span>
        <span className="text-xs text-muted-foreground max-sm:hidden" title="Durata della sessione">
          {formatDuration(sessionElapsed())}
        </span>
      </div>
      {/* Linea a tutta larghezza sul bordo della barra (header `relative`); senza limite noto non c'è. */}
      {limitMs !== null ? (
        <div className="absolute inset-x-0 bottom-0 h-0.5 bg-border/40" aria-hidden>
          <div
            // nuova carta = nuovo elemento: la linea riparte da zero senza scorrere all'indietro
            key={cardKey ?? undefined}
            className={cn(
              'h-full transition-[width] duration-1000 ease-linear motion-reduce:transition-none',
              over ? 'bg-warning' : 'bg-primary/60',
              frozen && 'transition-none',
            )}
            style={{ width: `${progress * 100}%` }}
          />
        </div>
      ) : null}
    </>
  );
}

/** Striscia in alto: mazzo a sinistra, contatori al centro, cronometro, ora e azioni a destra. */
export function ReadingTopBar({
  title,
  center,
  timer,
  actions,
}: {
  title: string;
  center?: ReactNode;
  timer?: ReactNode;
  actions: ReactNode;
}) {
  const time = useClock();
  return (
    <header className="relative grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 pl-[max(1.25rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-[env(safe-area-inset-top)]">
      <span className="truncate text-sm text-muted-foreground">{title}</span>
      <div className="flex justify-center">{center}</div>
      <div className="flex items-center justify-end gap-1">
        {timer ? <div className="mr-3">{timer}</div> : null}
        <span className="mr-2 font-mono text-sm tabular-nums text-muted-foreground max-lg:hidden">{time}</span>
        {actions}
      </div>
    </header>
  );
}

const RATINGS: { rating: Rating; label: string }[] = [
  { rating: 1, label: 'Di nuovo' },
  { rating: 2, label: 'Difficile' },
  { rating: 3, label: 'Bene' },
  { rating: 4, label: 'Facile' },
];

const BIG_BUTTON =
  'flex h-20 select-none items-center justify-center gap-3 rounded-xl border px-3 text-lg font-medium transition-[background-color,transform] duration-150 active:scale-[0.98] coarse:h-24 max-md:flex-col max-md:gap-0.5 max-md:text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-disabled';

/** Pulsanti grandi, sempre visibili: «Mostra risposta» e poi le quattro valutazioni. */
export function ReadingAnswerBar({
  revealed,
  labels,
  busy,
  onReveal,
  onAnswer,
  className,
}: {
  revealed: boolean;
  labels: string[];
  busy: boolean;
  onReveal: () => void;
  onAnswer: (rating: Rating) => void;
  className?: string;
}) {
  return (
    <div className={cn('shrink-0 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-4', className)}>
      {revealed ? (
        <div className="grid grid-cols-4 gap-3">
          {RATINGS.map(({ rating, label }) => (
            <button
              key={rating}
              type="button"
              disabled={busy}
              onClick={() => onAnswer(rating)}
              aria-keyshortcuts={String(rating)}
              className={cn(
                BIG_BUTTON,
                rating === 1 && 'border-transparent bg-error/8 text-error-foreground hover:bg-error/16 dark:bg-error/16 dark:hover:bg-error/24',
                (rating === 2 || rating === 4) && 'border-input bg-popover text-foreground shadow-control hover:bg-accent/50 dark:bg-input/32 dark:hover:bg-input/50',
                rating === 3 && 'border-primary bg-primary text-primary-foreground hover:bg-primary/90',
              )}
            >
              <Kbd
                className={cn(
                  'h-6 min-w-6 font-mono text-sm max-md:hidden',
                  rating === 3 && 'bg-primary-foreground/16 text-primary-foreground',
                )}
              >
                {rating}
              </Kbd>
              <span>{label}</span>
              <span className={cn('font-mono text-sm tabular-nums', rating === 3 ? 'text-primary-foreground/80' : 'text-muted-foreground')}>
                {labels[rating - 1]}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <Button onClick={onReveal} disabled={busy} className="h-20 w-full gap-3 rounded-xl text-lg coarse:h-24" aria-keyshortcuts="Space">
          Mostra risposta
          <Kbd className="h-6 bg-primary-foreground/16 text-sm text-primary-foreground max-md:hidden">Spazio</Kbd>
        </Button>
      )}
    </div>
  );
}
