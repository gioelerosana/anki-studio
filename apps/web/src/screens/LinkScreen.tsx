/*
 * «Collega un dispositivo» (#/link): dal telefono si approva l'accesso di una Smart TV.
 *
 * Il codice si scrive a mano (sempre possibile) oppure arriva dal QR della TV: la fotocamera di
 * sistema apre `…/#/link?code=…`, il login normale passa da Authentik se serve, e app/link.ts
 * ha già tolto il codice dall'URL. Prima di approvare si vede chi lo chiede (tipo di dispositivo
 * dallo User-Agent, IP, da quanto) e si chiede di confrontare il codice con quello sulla TV: è
 * la difesa contro chi fa inquadrare il QR della SUA TV per entrare con il nostro account.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, ChevronLeft, Tv, X } from 'lucide-react';
import { Banner, Button, Card, Field, Input } from '@anki-studio/ui-kit';
import { AppHeaderBar } from '../app/AppHeaderBar';
import { api, ApiError } from '../api/client';
import type { PairingInfo } from '../api/types';
import { useAuth } from '../app/auth';
import { forgetLinkCode, takeLinkCode } from '../app/link';
import { navigate } from '../app/route';
import { formatCode, normalizeCode } from '../app/tv';

const CODE_LENGTH = 8;

type Step =
  | { kind: 'enter' }
  | { kind: 'confirm'; code: string; info: PairingInfo }
  | { kind: 'done'; approved: boolean; device: string };

function describe(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 404) return 'Codice non valido o scaduto: controlla quello sulla TV (dura 2 minuti).';
    if (err.status === 429) return 'Troppi codici sbagliati: riprova tra qualche minuto.';
    if (err.status === 403) return 'Da questo accesso non si possono collegare dispositivi: usa il telefono con cui sei entrato con Authentik.';
    if (err.status === 409) return err.message;
  }
  if (err instanceof TypeError) return 'Server non raggiungibile.';
  return err instanceof Error && err.message ? err.message : 'Qualcosa è andato storto';
}

export function LinkScreen() {
  const { user } = useAuth();
  const [code, setCode] = useState(() => takeLinkCode() ?? '');
  const [step, setStep] = useState<Step>({ kind: 'enter' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoLooked = useRef(false);
  const initialCode = useRef(code);

  const lookup = useCallback(async (raw: string) => {
    const normalized = normalizeCode(raw);
    if (normalized.length !== CODE_LENGTH) {
      setError(`Il codice ha ${CODE_LENGTH} caratteri, come sulla TV.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const info = await api.pairLookup(normalized);
      setStep({ kind: 'confirm', code: normalized, info });
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  }, []);

  // dal QR: si cerca subito, senza far premere «Continua»
  useEffect(() => {
    if (autoLooked.current || normalizeCode(initialCode.current).length !== CODE_LENGTH || user?.device) return;
    autoLooked.current = true;
    void lookup(initialCode.current);
  }, [lookup, user?.device]);

  async function decide(approve: boolean) {
    if (step.kind !== 'confirm') return;
    setBusy(true);
    setError(null);
    try {
      if (approve) await api.pairApprove(step.code, step.info.request_id);
      else await api.pairReject(step.code, step.info.request_id);
      forgetLinkCode();
      setStep({ kind: 'done', approved: approve, device: step.info.device });
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void lookup(code);
  }

  function restart() {
    forgetLinkCode();
    setCode('');
    setError(null);
    setStep({ kind: 'enter' });
  }

  return (
    <div className="flex h-full flex-col">
      <AppHeaderBar
        title="Collega un dispositivo"
        leftContent={
          <Button
            variant="ghost"
            size="sm"
            icon={<ChevronLeft />}
            onClick={() => navigate({ name: 'settings', section: 'devices' })}
            className="-ml-1.5 pl-1"
          >
            Dispositivi
          </Button>
        }
      />
      <main className="flex flex-1 justify-center overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] sm:p-6">
        <div className="flex w-full max-w-md flex-col gap-4">
          {user?.device ? (
            <Banner variant="info">
              Questo dispositivo è collegato con un codice: per collegarne un altro usa il telefono con cui sei entrato
              con Authentik.
            </Banner>
          ) : step.kind === 'enter' ? (
            <Card className="p-5">
              <form onSubmit={submit} className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">
                  Sulla TV apri <code className="font-mono">{window.location.host}/tv</code> e scrivi qui il codice che
                  compare, oppure inquadra il QR con la fotocamera.
                </p>
                <Field label="Codice della TV" error={error ?? undefined}>
                  <Input
                    value={code}
                    onChange={(e) => setCode(e.target.value.toUpperCase())}
                    placeholder="ABCD-1234"
                    autoComplete="off"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    inputMode="text"
                    maxLength={12}
                    className="font-mono text-lg tracking-widest"
                  />
                </Field>
                <Button type="submit" loading={busy} disabled={normalizeCode(code).length !== CODE_LENGTH} className="coarse:h-11">
                  Continua
                </Button>
              </form>
            </Card>
          ) : step.kind === 'confirm' ? (
            <Card className="p-5">
              <div className="flex flex-col gap-4">
                <div className="flex items-start gap-3">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
                    <Tv className="size-5" aria-hidden />
                  </span>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <h2 className="text-base font-semibold">Consentire l’accesso a {step.info.device}?</h2>
                    <p className="text-sm text-muted-foreground">
                      Entrerà in Anki Studio con il tuo account{user?.username ? ` (${user.username})` : ''}. Puoi
                      scollegare il dispositivo dalle Impostazioni.
                    </p>
                  </div>
                </div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
                  <dt className="text-muted-foreground">Codice</dt>
                  <dd className="font-mono font-medium tracking-widest">{formatCode(step.code)}</dd>
                  <dt className="text-muted-foreground">IP</dt>
                  <dd className="font-mono">{step.info.ip}</dd>
                  <dt className="text-muted-foreground">Browser</dt>
                  <dd className="break-words text-2xs text-muted-foreground">{step.info.user_agent || 'sconosciuto'}</dd>
                </dl>
                <Banner variant="warning">
                  Approva solo se il codice è quello che vedi adesso sulla tua TV. Se il QR o il codice te li ha mandati
                  qualcun altro, rifiuta.
                </Banner>
                {error ? <Banner variant="error">{error}</Banner> : null}
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <Button variant="destructive-outline" icon={<X />} disabled={busy} onClick={() => void decide(false)} className="coarse:h-11">
                    Rifiuta
                  </Button>
                  <Button icon={<Check />} loading={busy} onClick={() => void decide(true)} className="coarse:h-11">
                    Consenti l’accesso
                  </Button>
                </div>
              </div>
            </Card>
          ) : (
            <Card className="p-5">
              <div className="flex flex-col gap-4">
                <Banner variant={step.approved ? 'success' : 'info'}>
                  {step.approved
                    ? `Fatto: ${step.device} entra in Anki Studio tra qualche secondo.`
                    : `Accesso rifiutato: ${step.device} resta fuori.`}
                </Banner>
                <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                  <Button variant="outline" onClick={restart} className="coarse:h-11">
                    Collega un altro dispositivo
                  </Button>
                  <Button variant="secondary" onClick={() => navigate({ name: 'settings', section: 'devices' })} className="coarse:h-11">
                    Dispositivi collegati
                  </Button>
                </div>
              </div>
            </Card>
          )}
        </div>
      </main>
    </div>
  );
}
