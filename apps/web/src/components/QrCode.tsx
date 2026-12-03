/*
 * QR come SVG disegnato da React: niente <img> con un data: URL né script, quindi nessun
 * problema con la CSP della shell (backend/app/web.py), e nitido a ogni grandezza della TV.
 * Sempre nero su bianco, anche col tema scuro: le fotocamere leggono male un QR invertito.
 */
import { useMemo } from 'react';
import { encode } from 'uqr';

export function QrCode({ value, className, label }: { value: string; className?: string; label: string }) {
  const { path, size } = useMemo(() => {
    // M: regge un riflesso sullo schermo senza far crescere troppo il QR
    const qr = encode(value, { ecc: 'M', border: 2 });
    const d: string[] = [];
    qr.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) d.push(`M${x} ${y}h1v1h-1z`);
      }),
    );
    return { path: d.join(''), size: qr.size };
  }, [value]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className={className}
    >
      {/* colori letterali di proposito: un QR deve restare nero su bianco con ogni tema */}
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
