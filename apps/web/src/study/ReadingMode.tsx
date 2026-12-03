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

/**
 * Striscia in alto, bilanciata come la barra della vista normale: a sinistra l'uscita (al posto
 * di «Mazzi»), il mazzo e l'ora; al centro i contatori; a destra le azioni sulla carta. La barra
 * del tempo (`timer`) corre sul bordo basso.
 */
export function ReadingTopBar({
  title,
  center,
  timer,
  exit,
  actions,
}: {
  title: string;
  center?: ReactNode;
  timer?: ReactNode;
  exit: ReactNode;
  actions: ReactNode;
}) {
  const time = useClock();
  return (
    <header className="relative grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-[env(safe-area-inset-top)]">
      <div className="flex min-w-0 items-center gap-2">
        {exit}
        <span className="truncate text-sm text-muted-foreground">{title}</span>
        <span className="shrink-0 font-mono text-sm tabular-nums text-muted-foreground/70 max-md:hidden">· {time}</span>
      </div>
      <div className="flex justify-center">{center}</div>
      <div className="flex items-center justify-end gap-1">{actions}</div>
      {timer}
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
