/*
 * Impostazioni > Dispositivi: le Smart TV collegate con un codice approvato dal telefono
 * (backend/app/devices.py), con «Scollega», e il punto da cui collegarne una nuova.
 *
 * Su una TV collegata così la sezione mostra solo lei stessa: gestire gli accessi resta al
 * telefono (il backend nega elenco e scollegamento alle sessioni dei dispositivi).
 */
import { useCallback, useEffect, useState } from 'react';
import { MonitorSmartphone, Plus, Tv, Unplug } from 'lucide-react';
import { Button, IconButton, Spinner } from '@anki-studio/ui-kit';
import { api } from '../api/client';
import type { LinkedDevice } from '../api/types';
import { useAuth } from '../app/auth';
import { formatRelative } from '../app/format';
import { navigate } from '../app/route';
import { useToast } from '../app/toasts';
import { Group, Row } from '../components/SettingsParts';
import { ConfirmDialog } from '../hub/ConfirmDialog';
import { ErrorBanner } from '../hub/errors';

export function DevicesSection() {
  const { user, logout } = useAuth();
  if (user?.device) return <ThisDevice onUnlink={logout} />;
  return <LinkedDevices />;
}

function ThisDevice({ onUnlink }: { onUnlink: () => Promise<void> }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Group title="Questo dispositivo">
      <Row label="Collegato con un codice" hint="Approvato dal telefono. Gli altri dispositivi si gestiscono da lì.">
        <Button variant="destructive-outline" icon={<Unplug />} onClick={() => setConfirm(true)} className="coarse:h-10">
          Scollega
        </Button>
      </Row>
      <ConfirmDialog
        isOpen={confirm}
        title="Scollegare questo dispositivo?"
        description="Per rientrare servirà un codice nuovo, da approvare dal telefono."
        confirmLabel="Scollega"
        busy={busy}
        onClose={() => setConfirm(false)}
        onConfirm={() => {
          setBusy(true);
          void onUnlink();
        }}
      />
    </Group>
  );
}

function LinkedDevices() {
  const [devices, setDevices] = useState<LinkedDevice[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [revoking, setRevoking] = useState<LinkedDevice | null>(null);
  const [busy, setBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<unknown>(null);
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      setDevices(await api.devices());
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function revoke(device: LinkedDevice) {
    setBusy(true);
    setRevokeError(null);
    try {
      await api.revokeDevice(device.id);
      setRevoking(null);
      toast('success', `${device.device} scollegato`);
      await load();
    } catch (err) {
      setRevokeError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Group
        title="Dispositivi collegati"
        action={
          <Button variant="outline" size="xs" icon={<Plus />} onClick={() => navigate({ name: 'link' })} className="coarse:h-8">
            Collega un dispositivo
          </Button>
        }
      >
        {error ? <ErrorBanner error={error} onRetry={() => void load()} className="m-3" /> : null}
        {devices === null ? (
          error ? null : (
            <div className="flex justify-center p-6 text-muted-foreground">
              <Spinner />
            </div>
          )
        ) : devices.length === 0 ? (
          <p className="px-4 py-4 text-xs text-muted-foreground">
            Nessun dispositivo collegato. Sulla TV apri <code className="font-mono">{window.location.host}/tv</code>:
            compare un QR da inquadrare con il telefono, oppure un codice da scrivere in «Collega un dispositivo».
          </p>
        ) : (
          <ul className="divide-y">
            {devices.map((d) => (
              <DeviceRow
                key={d.id}
                device={d}
                onRevoke={() => {
                  setRevokeError(null);
                  setRevoking(d);
                }}
              />
            ))}
          </ul>
        )}
      </Group>
      <ConfirmDialog
        isOpen={revoking !== null}
        title={`Scollegare ${revoking?.device ?? 'il dispositivo'}?`}
        description="Esce subito da Anki Studio. Per rientrare servirà un codice nuovo, da approvare da qui."
        confirmLabel="Scollega"
        busy={busy}
        error={revokeError}
        onClose={() => setRevoking(null)}
        onConfirm={() => revoking && void revoke(revoking)}
      />
    </>
  );
}

function DeviceRow({ device, onRevoke }: { device: LinkedDevice; onRevoke: () => void }) {
  const tv = /^TV|TV$|Smart TV/.test(device.device);
  const ip = device.last_ip && device.last_ip !== device.ip ? `IP ${device.last_ip} (collegato da ${device.ip})` : `IP ${device.ip}`;
  return (
    <li className="flex items-center gap-3 px-4 py-3 coarse:min-h-14">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
        {tv ? <Tv className="size-4" aria-hidden /> : <MonitorSmartphone className="size-4" aria-hidden />}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-sm font-medium" title={device.user_agent}>
          {device.device}
        </span>
        <span className="text-2xs text-muted-foreground">
          Collegato {formatRelative(device.created_at)} · {device.last_used_at ? `ultimo uso ${formatRelative(device.last_used_at)}` : 'mai usato'} · {ip}
        </span>
        <span className="truncate text-2xs text-muted-foreground" title={device.user_agent}>
          {device.user_agent || 'User-Agent sconosciuto'}
        </span>
      </div>
      <IconButton label={`Scollega ${device.device}`} variant="ghost-destructive" onClick={onRevoke} className="shrink-0 coarse:size-10">
        <Unplug />
      </IconButton>
    </li>
  );
}
