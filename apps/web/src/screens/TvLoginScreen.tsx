/*
 * Accesso su una Smart TV (app/tv.ts): QR grande e codice breve, da approvare dal telefono già
 * collegato. Sotto, il login normale con Authentik per chi preferisce il telecomando.
 *
 * La TV chiede un codice al backend (POST /api/auth/pair) e poi, ogni `interval` secondi, com'è
 * andata (POST /api/auth/pair/poll, una richiesta alla volta). Approvata, la risposta stessa
 * imposta il cookie di sessione e si entra. Il segreto del controllo resta in questa schermata,
 * in memoria: non va a schermo, nel QR né nello storage.
 *
 * Un codice dura 2 minuti: scaduto se ne chiede un altro da sé, ma non all'infinito (una TV
 * accesa tutta la notte su questa schermata non deve chiedere codici fino al mattino): dopo
 * `MAX_AUTO_RENEWALS` serve un tocco. Con la scheda nascosta (TV in standby) non si interroga.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { LogIn, RefreshCw } from 'lucide-react';
import { Banner, Button, Spinner } from '@anki-studio/ui-kit';
import { api, ApiError } from '../api/client';
import type { AuthUser, PairingCreated } from '../api/types';
import { formatCode, linkUrl } from '../app/tv';
import { QrCode } from '../components/QrCode';

// 15 rinnovi da 2 minuti: mezz'ora di schermata ferma, poi «Mostra un nuovo codice»
const MAX_AUTO_RENEWALS = 15;
const RETRY_OFFLINE_MS = 5_000;

type Phase =
  | { kind: 'loading' }
  | { kind: 'showing'; pairing: PairingCreated; expiresAt: number }
  | { kind: 'stopped'; reason: 'rejected' | 'idle' | 'error'; message: string };

interface TvLoginScreenProps {
  error: string | null;
  onSignedIn: (user: AuthUser) => void;
  onAuthentik: () => void;
}

export function TvLoginScreen({ error, onSignedIn, onAuthentik }: TvLoginScreenProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [now, setNow] = useState(() => Date.now());
  // il giro in corso: ogni nuovo codice ne apre uno, e quello vecchio smette da sé
  const runRef = useRef(0);
  const renewalsRef = useRef(0);
  const signedInRef = useRef(onSignedIn);
  signedInRef.current = onSignedIn;

  const start = useCallback(async (manual: boolean) => {
    const run = ++runRef.current;
    if (manual) renewalsRef.current = 0;
    setPhase({ kind: 'loading' });
    let pairing: PairingCreated;
    for (;;) {
      try {
        pairing = await api.pairStart();
        break;
      } catch (err) {
        if (run !== runRef.current) return;
        if (err instanceof ApiError && err.status === 429) {
          // troppe richieste da questo IP: si aspetta quanto dice il server e si riprova da sé
          setPhase({ kind: 'stopped', reason: 'error', message: 'Troppi codici richiesti da questa rete: ne preparo uno tra poco.' });
          await sleep((err.retryAfter ?? 30) * 1000);
          if (run !== runRef.current) return;
          setPhase({ kind: 'loading' });
          continue;
        }
        if (err instanceof ApiError && err.status === 404) {
          setPhase({ kind: 'stopped', reason: 'error', message: 'Il collegamento con il telefono è spento su questo server.' });
          return;
        }
        await sleep(RETRY_OFFLINE_MS);
        if (run !== runRef.current) return;
      }
    }
    if (run !== runRef.current) return;
    setPhase({ kind: 'showing', pairing, expiresAt: Date.now() + pairing.expires_in * 1000 });
    void pollLoop(run, pairing);
  }, []);

  // usa solo ref e setState: va bene anche la versione del primo render
  async function pollLoop(run: number, pairing: PairingCreated) {
    let delay = pairing.interval * 1000;
    for (;;) {
      await sleep(delay);
      if (run !== runRef.current) return;
      if (document.hidden) {
        delay = 1_000;
        continue;
      }
      delay = pairing.interval * 1000;
      try {
        const res = await api.pairPoll(pairing.secret);
        if (run !== runRef.current) return;
        if (res.status === 'approved' && res.user) {
          runRef.current++;
          signedInRef.current(res.user);
          return;
        }
        if (res.status === 'rejected') {
          setPhase({ kind: 'stopped', reason: 'rejected', message: 'Il telefono ha rifiutato l’accesso.' });
          return;
        }
        if (res.status === 'expired') {
          if (renewalsRef.current >= MAX_AUTO_RENEWALS) {
            setPhase({ kind: 'stopped', reason: 'idle', message: 'Il codice è scaduto.' });
            return;
          }
          renewalsRef.current++;
          void start(false);
          return;
        }
      } catch (err) {
        if (run !== runRef.current) return;
        // 429: si rispetta Retry-After; rete assente: si riprova con calma
        delay = err instanceof ApiError && err.retryAfter ? err.retryAfter * 1000 : RETRY_OFFLINE_MS;
      }
    }
  }

  useEffect(() => {
    // Aspetta il montaggio effettivo: in sviluppo StrictMode ripete questo effetto.
    const timer = window.setTimeout(() => void start(true), 0);
    return () => {
      window.clearTimeout(timer);
      runRef.current++;
    };
  }, [start]);

  // il conto alla rovescia sotto il codice
  useEffect(() => {
    if (phase.kind !== 'showing') return;
    const id = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [phase.kind]);

  const host = window.location.host;

  return (
    <main className="flex flex-1 items-center justify-center overflow-y-auto p-8">
      <div className="flex w-full max-w-4xl flex-col items-center gap-10 md:flex-row md:items-center md:gap-14">
        <div className="flex size-72 shrink-0 items-center justify-center rounded-xl border bg-card p-3 lg:size-80">
          {phase.kind === 'showing' ? (
            <QrCode
              value={linkUrl(window.location.origin, phase.pairing.code)}
              label="QR per collegare questa TV dal telefono"
              className="size-full rounded-md"
            />
          ) : phase.kind === 'loading' ? (
            <Spinner className="size-6 text-muted-foreground" label="Preparo il codice" />
          ) : (
            <Button size="lg" icon={<RefreshCw />} onClick={() => void start(true)}>
              Mostra un nuovo codice
            </Button>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-6">
          <div className="flex flex-col gap-2">
            <h1 className="text-2xl font-semibold">Accedi ad Anki Studio</h1>
            <p className="text-lg text-muted-foreground">
              Inquadra il QR con il telefono, oppure apri Anki Studio sul telefono e vai su Impostazioni → Dispositivi →
              Collega un dispositivo.
            </p>
          </div>

          {phase.kind === 'showing' ? (
            <div className="flex flex-col gap-1">
              <span className="text-sm uppercase tracking-wide text-muted-foreground">Codice</span>
              <span className="font-mono text-5xl font-semibold tracking-[0.2em] tabular-nums" aria-live="polite">
                {formatCode(phase.pairing.code)}
              </span>
              <span className="text-base text-muted-foreground">
                Scade tra {formatLeft(phase.expiresAt - now)} · si rinnova da solo · {host}
              </span>
            </div>
          ) : null}

          {phase.kind === 'stopped' ? (
            <Banner variant={phase.reason === 'idle' ? 'info' : 'error'} className="text-base">
              {phase.message}
            </Banner>
          ) : null}
          {error ? (
            <Banner variant="error" className="text-base">
              {error}
            </Banner>
          ) : null}

          <div>
            <Button variant="outline" size="lg" icon={<LogIn />} onClick={onAuthentik}>
              Accedi con Authentik
            </Button>
          </div>
        </div>
      </div>
    </main>
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function formatLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
