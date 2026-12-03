/*
 * Il codice di una TV che arriva dal QR (`https://…/#/link?code=ABCD1234`).
 *
 * Lo si toglie subito dall'URL, prima del controllo della sessione: se il telefono deve ancora
 * fare il login, `auth.tsx` passa l'URL corrente al backend come `next` (query string del login
 * e cookie del login) e il codice finirebbe lì e nei log del proxy. Resta invece qualche minuto
 * in sessionStorage della scheda, che sopravvive al giro su Authentik.
 */
import { normalizeCode } from './tv';

const KEY = 'anki-studio.link-code';
// il codice scade in 2 minuti sul server: oltre i 10 non serve tenerlo
const MAX_AGE_MS = 10 * 60_000;
// in memoria per questa pagina (e se sessionStorage è bloccato)
let pending: string | null = null;

/** All'avvio: se l'hash è `#/link?code=…` mette da parte il codice e lascia `#/link`. */
export function captureLinkCode(): void {
  const match = /^#\/link\?(.*)$/.exec(window.location.hash);
  if (!match) return;
  const code = normalizeCode(new URLSearchParams(match[1]).get('code') ?? '');
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/link`);
  if (!code) return;
  pending = code;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ code, at: Date.now() }));
  } catch {
    // resta `pending`
  }
}

/**
 * Il codice messo da parte, o null. Lo si toglie dallo storage alla prima lettura ma resta in
 * memoria finché non si chiama `forgetLinkCode` (StrictMode e i re-render lo leggono più volte).
 */
export function takeLinkCode(): string | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw) as { code?: unknown; at?: unknown };
      if (typeof saved.code === 'string' && typeof saved.at === 'number' && Date.now() - saved.at < MAX_AGE_MS) {
        pending = saved.code;
      }
    }
  } catch {
    // storage bloccato o contenuto non valido: resta quello in memoria
  }
  return pending;
}

/** Dopo la decisione: il codice non serve più. */
export function forgetLinkCode(): void {
  pending = null;
}
