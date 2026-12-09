/*
 * «Collega un'app» (#/authorize): il consenso OAuth del server MCP (backend/app/oauth.py).
 *
 * Ci si arriva dal browser, non dal menu: l'app Claude (o un altro client MCP) apre
 * `/api/oauth/authorize`, il backend controlla la richiesta e porta qui con il suo id (app/authorize.ts
 * lo ha già tolto dall'URL). Il login con Authentik, se serve, è quello normale della PWA.
 *
 * Prima di consentire si vede chi chiede (il nome lo dichiara l'app stessa: conta l'indirizzo di
 * ritorno), con quale account e con quale tag finiranno le sue note. La decisione torna al client:
 * il backend risponde con l'URL del client (con il codice o con `access_denied`) e la pagina ci va.
 */
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, Plug, X } from 'lucide-react';
import { Banner, Button, Card, Spinner } from '@anki-studio/ui-kit';
import { AppHeaderBar } from '../app/AppHeaderBar';
import { api, ApiError } from '../api/client';
import type { OAuthRequestInfo } from '../api/types';
import { useAuth } from '../app/auth';
import { forgetAuthorizeRequest, takeAuthorizeRequest } from '../app/authorize';
import { navigate } from '../app/route';

type Step =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'confirm'; requestId: string; info: OAuthRequestInfo }
  | { kind: 'leaving'; approved: boolean; name: string };

const REQUEST_ERRORS: Record<string, string> = {
  invalid_client: 'L’app non è registrata su questo server, o la registrazione non vale più. Riprova il collegamento dall’app.',
  invalid_redirect_uri: 'L’indirizzo di ritorno dell’app non è quello registrato: per sicurezza il collegamento si ferma qui.',
  invalid_request: 'La richiesta dell’app non è valida (parametri mancanti o ripetuti). Riprova il collegamento dall’app.',
  unsupported_response_type: 'L’app chiede un tipo di autorizzazione che Anki Studio non supporta.',
  invalid_pkce: 'L’app non ha mandato una richiesta protetta con PKCE (S256): Anki Studio non la accetta.',
  invalid_target: 'L’app chiede l’accesso a un server diverso da questo.',
  temporarily_unavailable: 'Troppe richieste di collegamento in attesa. Riprova tra qualche minuto.',
  slow_down: 'Troppe richieste di collegamento da questa rete. Riprova tra qualche minuto.',
};

function describe(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 404) return 'Richiesta scaduta o già usata. Riprova il collegamento dall’app: la richiesta dura 10 minuti.';
    if (err.status === 403) return 'Da questo accesso non si possono collegare app: usa un dispositivo con cui sei entrato con Authentik.';
  }
  if (err instanceof TypeError) return 'Server non raggiungibile.';
  return err instanceof Error && err.message ? err.message : 'Qualcosa è andato storto';
}

const appName = (info: OAuthRequestInfo) => info.client_name || 'Un’app senza nome';

export function AuthorizeScreen() {
  const { user } = useAuth();
  const [step, setStep] = useState<Step>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current || user?.device) return;
    started.current = true;
    const request = takeAuthorizeRequest();
    if (!request) {
      setStep({ kind: 'error', message: 'Nessuna richiesta di collegamento: avvia il collegamento dall’app.' });
      return;
    }
    if ('error' in request) {
      forgetAuthorizeRequest();
      setStep({ kind: 'error', message: REQUEST_ERRORS[request.error] ?? 'La richiesta dell’app non è valida.' });
      return;
    }
    api
      .oauthRequest(request.requestId)
      .then((info) => setStep({ kind: 'confirm', requestId: request.requestId, info }))
      .catch((err: unknown) => {
        // con la sessione scaduta (401) la richiesta resta: dopo il login si riprende da qui
        if (!(err instanceof ApiError && err.status === 401)) forgetAuthorizeRequest();
        setStep({ kind: 'error', message: describe(err) });
      });
  }, [user?.device]);

  async function decide(approve: boolean) {
    if (step.kind !== 'confirm') return;
    setBusy(true);
    setError(null);
    try {
      const out = approve ? await api.oauthApprove(step.requestId) : await api.oauthReject(step.requestId);
      forgetAuthorizeRequest();
      setStep({ kind: 'leaving', approved: approve, name: appName(step.info) });
      // si torna all'app: con il codice, o con il rifiuto
      window.location.replace(out.redirect_to);
    } catch (err) {
      setError(describe(err));
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full flex-col">
      <AppHeaderBar
        title="Collega un’app"
        leftContent={
          <Button
            variant="ghost"
            size="sm"
            icon={<ChevronLeft />}
            onClick={() => navigate({ name: 'settings', section: 'agents' })}
            className="-ml-1.5 pl-1"
          >
            Agenti
          </Button>
        }
      />
      <main className="flex flex-1 justify-center overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] sm:p-6">
        <div className="flex w-full max-w-md flex-col gap-4">
          {user?.device ? (
            <Banner variant="info">
              Questo dispositivo è collegato con un codice: per collegare un’app usa un dispositivo con cui sei entrato
              con Authentik.
            </Banner>
          ) : step.kind === 'loading' ? (
            <div className="flex justify-center p-6 text-muted-foreground">
              <Spinner />
            </div>
          ) : step.kind === 'error' ? (
            <Card className="p-5">
              <div className="flex flex-col gap-4">
                <Banner variant="error">{step.message}</Banner>
                <div className="flex justify-end">
                  <Button variant="secondary" onClick={() => navigate({ name: 'settings', section: 'agents' })} className="coarse:h-11">
                    Agenti e app collegate
                  </Button>
                </div>
              </div>
            </Card>
          ) : step.kind === 'confirm' ? (
            <Card className="p-5">
              <div className="flex flex-col gap-4">
                <div className="flex items-start gap-3">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
                    <Plug className="size-5" aria-hidden />
                  </span>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <h2 className="text-base font-semibold">Collegare {appName(step.info)} ad Anki Studio?</h2>
                    <p className="text-sm text-muted-foreground">
                      Userà la tua collezione{user?.username ? ` (${user.username})` : ''}: legge mazzi e note, crea note e
                      mazzi, modifica solo le note che ha creato e può annullare le proprie operazioni. Non cancella le
                      altre note.
                    </p>
                  </div>
                </div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
                  <dt className="text-muted-foreground">Torna a</dt>
                  <dd className="break-all font-mono font-medium">{step.info.redirect_host}</dd>
                  <dt className="text-muted-foreground">Tag</dt>
                  <dd className="font-mono">agent::{step.info.agent}</dd>
                </dl>
                <Banner variant="warning">
                  Consenti solo se hai appena avviato tu il collegamento da quest’app e se riconosci l’indirizzo qui
                  sopra: il nome lo sceglie l’app stessa. Potrai revocarla da Impostazioni → Agenti.
                </Banner>
                {error ? <Banner variant="error">{error}</Banner> : null}
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <Button variant="destructive-outline" icon={<X />} disabled={busy} onClick={() => void decide(false)} className="coarse:h-11">
                    Rifiuta
                  </Button>
                  <Button icon={<Check />} loading={busy} onClick={() => void decide(true)} className="coarse:h-11">
                    Consenti
                  </Button>
                </div>
              </div>
            </Card>
          ) : (
            <Card className="p-5">
              <div className="flex items-center gap-3 text-sm text-muted-foreground">
                <Spinner />
                {step.approved ? `Fatto: torno a ${step.name}…` : `Collegamento rifiutato: torno a ${step.name}…`}
              </div>
            </Card>
          )}
        </div>
      </main>
    </div>
  );
}
