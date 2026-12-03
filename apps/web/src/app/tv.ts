/*
 * Smart TV: niente login con Authentik sullo schermo (scrivere una password col telecomando è
 * una tortura), ma un QR e un codice da approvare dal telefono (screens/TvLoginScreen.tsx,
 * backend/app/devices.py).
 *
 * Si riconosce la TV dallo User-Agent oppure dal percorso `/tv`, da salvare nei preferiti del
 * browser della TV quando lo User-Agent non basta (alcuni modelli si presentano come un
 * browser desktop qualunque). Il percorso resta nell'URL: le schermate usano l'hash, quindi
 * l'app funziona uguale anche da `/tv`, e il backend serve la stessa shell.
 */

/**
 * LG (webOS, prima NetCast), Samsung (Tizen), HbbTV (Philips, Panasonic…), Android/Google TV,
 * Fire TV (`AFT…`), Sony BRAVIA, e chi si dichiara genericamente SmartTV. Tizen anche sugli
 * orologi Samsung: lì serve "TV" accanto. Su un falso positivo resta il pulsante «Accedi con
 * Authentik»; su un falso negativo, `/tv`.
 */
const TV_UA =
  /Web0S|webOS|NetCast|HbbTV|SmartTV|SMART-TV|Android TV|GoogleTV|BRAVIA|\bAFT[A-Z]|\bCrKey\b|Tizen[^)]*\bTV\b/i;

export function isTvUserAgent(userAgent: string): boolean {
  return TV_UA.test(userAgent);
}

export function isTvPath(pathname: string): boolean {
  return /^\/tv\/?$/.test(pathname);
}

/** Questa pagina è su una TV: sul 401 mostra il QR invece di andare su Authentik. */
export const tvMode: boolean =
  typeof window !== 'undefined' && (isTvPath(window.location.pathname) || isTvUserAgent(navigator.userAgent));

/** `ABCD1234` → `ABCD-1234`: si legge da lontano e si ricopia senza perdere il segno. */
export function formatCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/** Il codice come lo digita una persona: maiuscole, senza trattini né spazi. */
export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** L'URL nel QR: apre «Collega un dispositivo» sul telefono con il codice già scritto. */
export function linkUrl(origin: string, code: string): string {
  return `${origin}/#/link?code=${encodeURIComponent(code)}`;
}
