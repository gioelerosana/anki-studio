/*
 * Barra superiore dell'app (barra del titolo disegnata dall'app nel desktop Electron,
 * normale nel browser e nella PWA).
 *
 * Tre colonne: i lati sono larghi uguali finché c'è spazio, così il titolo sta
 * al centro della finestra anche se a destra ci sono più pulsanti che a sinistra.
 * I lati non scendono mai sotto il loro contenuto: se lo spazio non basta il
 * titolo si sposta e poi si tronca, ma nessun pulsante si sovrappone a un altro.
 * Chi usa la barra può leggere l'overflow con `headerRef` (scrollWidth >
 * clientWidth) e spostare azioni in un menu.
 * Le regioni trascinabili sono gestite da `.app-drag-region` (theme.css): i
 * gruppi interattivi sono `app-no-drag`, lo spazio vuoto in mezzo trascina.
 */
import type { ReactNode, Ref } from 'react';
import { cn } from './utils.js';
import { WindowControls, type WindowControlsProps } from './WindowControls.js';

export interface HeaderBarProps {
  title?: ReactNode;
  subtitle?: ReactNode;
  leftContent?: ReactNode;
  centerContent?: ReactNode;
  rightContent?: ReactNode;
  showWindowControls?: boolean;
  windowControlProps?: WindowControlsProps;
  className?: string;
  headerRef?: Ref<HTMLElement>;
}

export function HeaderBar({
  title,
  subtitle,
  leftContent,
  centerContent,
  rightContent,
  showWindowControls = false,
  windowControlProps,
  className,
  headerRef,
}: HeaderBarProps) {
  return (
    <header
      ref={headerRef}
      className={cn(
        'app-drag-region app-header sticky top-0 z-40 grid h-[calc(var(--topbar-height)+env(safe-area-inset-top))] shrink-0 select-none grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-2 overflow-x-clip border-b bg-background pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-[env(safe-area-inset-top)] text-foreground',
        className,
      )}
    >
      {/* Sinistra: identità file + azioni primarie. La cella resta trascinabile, i pulsanti no. */}
      <div className="flex min-w-0 justify-start">
        <div className="app-no-drag flex items-center gap-1.5">{leftContent}</div>
      </div>

      {/* Titolo nel flusso: occupa lo spazio libero e si tronca */}
      {/* Con un titolo la colonna ha una larghezza minima: se manca spazio l'header va in overflow e chi lo usa può decidere di toglierlo. */}
      <div className={cn('pointer-events-none flex min-w-0 flex-col items-center px-2', title && 'min-w-24')}>
        {title ? <span className="max-w-full truncate text-sm font-medium">{title}</span> : null}
        {subtitle ? <span className="max-w-full truncate text-2xs text-muted-foreground">{subtitle}</span> : null}
      </div>

      {/* Destra: switcher, azioni secondarie, controlli finestra */}
      <div className="flex min-w-0 justify-end">
        <div className="app-no-drag flex items-center gap-1.5">
          {centerContent}
          {rightContent}
          {showWindowControls && <WindowControls {...windowControlProps} />}
        </div>
      </div>
    </header>
  );
}
