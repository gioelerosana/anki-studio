/*
 * La richiesta di un'app che si collega al server MCP con OAuth (`/#/authorize?request=…`).
 *
 * `GET /api/oauth/authorize` del backend valida la richiesta del client (es. l'app Claude), la
 * tiene in memoria e porta il browser qui (`/?oauth#/authorize?request=…`) con il suo id, oppure
 * con `?error=…` se la richiesta non va: gli errori il backend non li rimanda mai al client.
 * `?oauth` serve solo a scavalcare la shell in cache dei service worker vecchi: si toglie anche
 * quello.
 *
 * Come il codice della TV (app/link.ts): lo si toglie subito dall'URL, prima del controllo della
 * sessione, così non finisce nel `next` del login né nei log del proxy, e resta qualche minuto in
 * sessionStorage della scheda, che sopravvive al giro su Authentik. Ci resta fino alla decisione:
 * se la sessione scade a metà, dopo il nuovo login la richiesta è ancora lì.
 */

const KEY = 'anki-studio.authorize';
// la richiesta scade in 10 minuti sul server
const MAX_AGE_MS = 10 * 60_000;
const ID_RE = /^[A-Za-z0-9_-]{20,100}$/;
const ERROR_RE = /^[a-z_]{1,40}$/;

export type AuthorizeRequest = { requestId: string } | { error: string };

let pending: AuthorizeRequest | null = null;

/** All'avvio: se l'hash è `#/authorize?…` mette da parte la richiesta e lascia `#/authorize`. */
export function captureAuthorizeRequest(): void {
  const match = /^#\/authorize\?(.*)$/.exec(window.location.hash);
  if (!match) return;
  const params = new URLSearchParams(match[1]);
  const search = new URLSearchParams(window.location.search);
  search.delete('oauth');
  const query = search.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}#/authorize`);
  const id = params.get('request') ?? '';
  const error = params.get('error') ?? '';
  const found: AuthorizeRequest | null = ID_RE.test(id) ? { requestId: id } : ERROR_RE.test(error) ? { error } : null;
  if (!found) return;
  pending = found;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...found, at: Date.now() }));
  } catch {
    // resta `pending`
  }
}

/** La richiesta messa da parte, o null. Resta (in memoria e nello storage) fino a `forgetAuthorizeRequest`. */
export function takeAuthorizeRequest(): AuthorizeRequest | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw) as { requestId?: unknown; error?: unknown; at?: unknown };
      if (typeof saved.at === 'number' && Date.now() - saved.at < MAX_AGE_MS) {
        if (typeof saved.requestId === 'string' && ID_RE.test(saved.requestId)) pending = { requestId: saved.requestId };
        else if (typeof saved.error === 'string' && ERROR_RE.test(saved.error)) pending = { error: saved.error };
      }
    }
  } catch {
    // storage bloccato o contenuto non valido: resta quella in memoria
  }
  return pending;
}

/** Dopo la decisione: la richiesta non serve più. */
export function forgetAuthorizeRequest(): void {
  pending = null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // storage bloccato: scade da sé
  }
}
