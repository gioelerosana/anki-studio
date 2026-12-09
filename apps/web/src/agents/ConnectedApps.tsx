/*
 * Impostazioni > Agenti > App collegate: i client che si sono collegati al server MCP con OAuth
 * (l'app Claude e simili, backend/app/oauth.py). Ognuno è un'approvazione data in #/authorize;
 * «Revoca» chiude subito il suo accesso (access e refresh token).
 *
 * Se l'OAuth è spento sul server (niente URL pubblico, o ANKI_MCP_OAUTH=false) la rotta è un
 * 404: il gruppo sparisce e restano i token.
 */
import { useCallback, useEffect, useState } from 'react';
import { Plug, Trash2 } from 'lucide-react';
import { Group } from '../components/SettingsParts';
import { IconButton, Spinner } from '@anki-studio/ui-kit';
import { api, ApiError } from '../api/client';
import type { OAuthGrant } from '../api/types';
import { formatRelative } from '../app/format';
import { useToast } from '../app/toasts';
import { ConfirmDialog } from '../hub/ConfirmDialog';
import { ErrorBanner } from '../hub/errors';

export function ConnectedApps() {
  const [grants, setGrants] = useState<OAuthGrant[] | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [revoking, setRevoking] = useState<OAuthGrant | null>(null);
  const [busy, setBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<unknown>(null);
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      setGrants(await api.oauthGrants());
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setDisabled(true);
      else setError(err);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function revoke() {
    if (!revoking) return;
    setBusy(true);
    setRevokeError(null);
    try {
      await api.revokeOAuthGrant(revoking.id);
      toast('success', `${label(revoking)} scollegata`);
      setRevoking(null);
      await load();
    } catch (err) {
      setRevokeError(err);
    } finally {
      setBusy(false);
    }
  }

  if (disabled) return null;

  return (
    <>
      <Group title="App collegate">
        {error ? <ErrorBanner error={error} onRetry={() => void load()} className="m-3" /> : null}
        {grants === null ? (
          error ? null : (
            <div className="flex justify-center p-6 text-muted-foreground">
              <Spinner />
            </div>
          )
        ) : grants.length === 0 ? (
          <p className="px-4 py-4 text-xs text-muted-foreground">
            Nessuna app collegata. Le app come Claude si collegano da sole con l’indirizzo del server MCP qui sotto: ti
            chiederanno di consentire l’accesso, e da qui potrai revocarlo.
          </p>
        ) : (
          <ul className="divide-y">
            {grants.map((g) => (
              <li key={g.id} className="flex items-center gap-3 px-4 py-3 coarse:min-h-14">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
                  <Plug className="size-4" aria-hidden />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="truncate text-sm font-medium">{label(g)}</span>
                  <span className="text-2xs text-muted-foreground">
                    agent::{g.agent} · collegata {formatRelative(g.created_at)}
                    {g.last_used_at ? ` · ultimo uso ${formatRelative(g.last_used_at)}` : ''}
                  </span>
                </div>
                <IconButton
                  label={`Scollega ${label(g)}`}
                  variant="ghost-destructive"
                  onClick={() => {
                    setRevokeError(null);
                    setRevoking(g);
                  }}
                  className="shrink-0 coarse:size-10"
                >
                  <Trash2 />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </Group>
      <ConfirmDialog
        isOpen={revoking !== null}
        title={`Scollegare ${revoking ? label(revoking) : ''}?`}
        description="Da subito l’app non può più accedere: per usarla di nuovo dovrai ricollegarla. Le note che ha già creato restano nella collezione."
        confirmLabel="Scollega"
        busy={busy}
        error={revokeError}
        onConfirm={() => void revoke()}
        onClose={() => setRevoking(null)}
      />
    </>
  );
}

const label = (g: OAuthGrant) => g.client_name || 'App senza nome';
