/*
 * Impostazioni > Agenti: i token con cui Hermes Agent o uno script scrivono nella collezione
 * (docs/PIANO-HUB.md), le app collegate con OAuth come Claude (ConnectedApps), le loro attività
 * recenti con «Annulla» (ActivityList) e le istruzioni per collegarli.
 *
 * Il token in chiaro esiste solo nella risposta alla creazione: lo si mostra una volta,
 * nel riquadro del dialog, e sta in uno stato locale che sparisce alla chiusura. Non va
 * mai in localStorage, nei log né in un contesto più largo del dialog (AGENTS.md, regola 2).
 * Le istruzioni sono testo statico con l'origine della pagina: non si interroga /mcp.
 *
 * Qui si crea anche il token «Solo telecomando» (scope `remote`) per l'app desktop: non è un
 * agente, serve solo al ponte con cui il computer si mostra al telefono
 * (backend/app/remote_bridge.py), e il backend gli nega ogni rotta e /mcp.
 */
import { useCallback, useEffect, useState } from 'react';
import { Bot, Check, Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { Badge, Banner, Button, Field, IconButton, Input, Modal, SegmentedControl, Spinner } from '@anki-studio/ui-kit';
import { api } from '../api/client';
import type { ApiToken, ApiTokenCreated, TokenScope } from '../api/types';
import { formatRelative } from '../app/format';
import { copyText } from '../app/text';
import { useToast } from '../app/toasts';
import { Group } from '../components/SettingsParts';
import { ActivityList } from './ActivityList';
import { ConnectedApps } from './ConnectedApps';
import { ConfirmDialog } from '../hub/ConfirmDialog';
import { ErrorBanner, describeError } from '../hub/errors';

const SCOPE_ITEMS: { id: TokenScope; label: string }[] = [
  { id: 'write', label: 'Scrittura' },
  { id: 'read', label: 'Sola lettura' },
  { id: 'remote', label: 'Solo telecomando' },
];

const SCOPE_LABEL: Record<TokenScope, string> = {
  write: 'Scrittura',
  read: 'Sola lettura',
  remote: 'Solo telecomando',
};

const SCOPE_HINT: Record<TokenScope, string> = {
  write: 'Legge, crea e modifica le proprie note. Non cancella mai e non fa la sync completa.',
  read: 'Può solo leggere mazzi, tag e note.',
  remote: 'Solo telecomando: l’app desktop si mostra al telefono. Non legge né modifica le carte.',
};

/**
 * Come il backend ricava il tag `agent::<nome>` dal nome del token (`agent_slug` in tokens.py):
 * NFKD, via tutto ciò che non è ASCII (quindi i segni diacritici: «Perché» → `perche`),
 * minuscolo, ogni sequenza fuori da `a-z0-9` diventa `-`, niente `-` ai bordi. Se cambia di là,
 * l'anteprima del tag qui sarebbe una promessa falsa.
 */
const agentSlug = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/[^\x00-\x7f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export function AgentsSection() {
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ApiToken | null>(null);
  const [revoking, setRevoking] = useState<ApiToken | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<unknown>(null);
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      setTokens(await api.tokens());
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function revoke() {
    if (!revoking) return;
    setRevokeBusy(true);
    setRevokeError(null);
    try {
      await api.deleteToken(revoking.id);
      toast('success', `Agente «${revoking.name}» revocato`);
      setRevoking(null);
      await load();
    } catch (err) {
      setRevokeError(err);
    } finally {
      setRevokeBusy(false);
    }
  }

  const origin = window.location.origin;

  return (
    <>
      <Group
        title="Agenti"
        action={
          <Button variant="outline" size="xs" icon={<Plus />} onClick={() => setCreating(true)} className="coarse:h-8">
            Nuovo agente
          </Button>
        }
      >
        {error ? <ErrorBanner error={error} onRetry={() => void load()} className="m-3" /> : null}
        {tokens === null ? (
          error ? null : (
            <div className="flex justify-center p-6 text-muted-foreground">
              <Spinner />
            </div>
          )
        ) : tokens.length === 0 ? (
          <p className="px-4 py-4 text-xs text-muted-foreground">
            Nessun token. Crea un token per far scrivere carte a Hermes Agent o a uno script (l’app Claude non ne ha bisogno: si collega da sola, vedi sotto). Le carte entrano subito nella collezione, e ogni operazione si può annullare dalle attività recenti.
          </p>
        ) : (
          <ul className="divide-y">
            {tokens.map((t) => (
              <TokenRow key={t.id} token={t} onEdit={() => setEditing(t)} onRevoke={() => { setRevokeError(null); setRevoking(t); }} />
            ))}
          </ul>
        )}
      </Group>

      <ConnectedApps />

      <Group title="Attività recenti">
        <ActivityList />
      </Group>

      <Group title="Collega Hermes Agent">
        <div className="flex flex-col gap-3 p-4">
          <p className="text-xs text-muted-foreground">
            Nella configurazione di Hermes Agent aggiungi il server MCP sotto <code className="font-mono">mcp_servers</code> e sostituisci <code className="font-mono">&lt;token&gt;</code> con un token di un agente creato qui sopra. Le carte che crea entrano subito nella collezione e nello studio, con il tag <code className="font-mono">agent::&lt;nome&gt;</code>: se qualcosa non va, annulla l’operazione dalle attività recenti.
          </p>
          <CodeBlock label="Configurazione di Hermes Agent" code={`mcp_servers:\n  anki-studio:\n    url: "${origin}/mcp"\n    headers:\n      Authorization: "Bearer <token>"`} />
        </div>
      </Group>

      <Group title="Collega l’app Claude">
        <div className="flex flex-col gap-3 p-4">
          <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
            <li>Nell’app Claude apri le impostazioni dei connettori e scegli «Aggiungi connettore personalizzato».</li>
            <li>Come URL del server incolla l’indirizzo qui sotto. Nient’altro: niente client ID né secret.</li>
            <li>Premi «Connetti»: si apre Anki Studio, che ti chiede di consentire l’accesso.</li>
          </ol>
          <CodeBlock label="URL del server MCP" code={`${origin}/mcp`} />
          <p className="text-2xs text-muted-foreground">Lo stesso indirizzo vale per ogni client MCP che sa fare OAuth (Claude Code, MCP Inspector). Le note create dall’app Claude entrano subito nella collezione, con il tag agent::claude. Ogni operazione compare nelle attività recenti, da cui si può annullare; l’app si scollega da «App collegate».</p>
        </div>
      </Group>

      <CreateTokenDialog
        isOpen={creating}
        onClose={() => setCreating(false)}
        onCreated={() => void load()}
      />
      <EditTokenDialog
        token={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          toast('success', 'Agente aggiornato');
          void load();
        }}
      />
      <ConfirmDialog
        isOpen={revoking !== null}
        title={`Revocare «${revoking?.name ?? ''}»?`}
        description="Da subito questo agente non può più accedere. Le note che ha già creato restano nella collezione."
        confirmLabel="Revoca"
        busy={revokeBusy}
        error={revokeError}
        onConfirm={() => void revoke()}
        onClose={() => setRevoking(null)}
      />
    </>
  );
}

function TokenRow({ token, onEdit, onRevoke }: { token: ApiToken; onEdit: () => void; onRevoke: () => void }) {
  return (
    <li className="flex items-center gap-3 px-4 py-3 coarse:min-h-14">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
        <Bot className="size-4" aria-hidden />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-medium">{token.name}</span>
          <Badge variant="secondary">{SCOPE_LABEL[token.scope]}</Badge>
        </div>
        <span className="text-2xs text-muted-foreground">
          Creato {formatRelative(token.created_at)} · {token.last_used_at ? `ultimo uso ${formatRelative(token.last_used_at)}` : 'mai usato'}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton label={`Modifica «${token.name}»`} onClick={onEdit} className="coarse:size-10">
          <Pencil />
        </IconButton>
        <IconButton label={`Revoca «${token.name}»`} variant="ghost-destructive" onClick={onRevoke} className="coarse:size-10">
          <Trash2 />
        </IconButton>
      </div>
    </li>
  );
}

function ScopeFields({ scope, onScope }: { scope: TokenScope; onScope: (s: TokenScope) => void }) {
  return (
    <Field label="Cosa può fare" hint={SCOPE_HINT[scope]}>
      <SegmentedControl items={SCOPE_ITEMS} activeId={scope} onChange={onScope} aria-label="Scope del token" className="self-start" />
    </Field>
  );
}

function CreateTokenDialog({ isOpen, onClose, onCreated }: { isOpen: boolean; onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<TokenScope>('write');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // Il token in chiaro vive solo qui, finché il dialog è aperto.
  const [created, setCreated] = useState<ApiTokenCreated | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setName('');
      setScope('write');
      setError(null);
      setCreated(null);
    }
  }, [isOpen]);

  const slug = agentSlug(name);

  async function create() {
    if (!slug || saving) return;
    setSaving(true);
    setError(null);
    try {
      setCreated(await api.createToken({ name: name.trim(), scope }));
      onCreated();
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  if (created) {
    return (
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title={`Token di «${created.name}»`}
        description="Copialo adesso: per sicurezza non potrai più vederlo."
        size="md"
        footer={
          <Button onClick={onClose} className="coarse:h-10">
            Fatto
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <Banner variant="warning">Questo è l’unico momento in cui il token è visibile. Se lo perdi, revoca l’agente e creane uno nuovo.</Banner>
          <TokenBox token={created.token} />
          {created.scope === 'remote' ? (
            <p className="text-xs text-muted-foreground">
              Incollalo nell’app desktop, in Impostazioni → Telecomando, con l’indirizzo <code className="font-mono">{window.location.origin}</code>.
            </p>
          ) : null}
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={saving ? () => {} : onClose}
      title="Nuovo agente"
      description="Dai un nome a chi userà il token: Claude, Hermes, uno script, o l’app desktop per il telecomando."
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving} className="coarse:h-10">
            Annulla
          </Button>
          <Button loading={saving} disabled={!slug} onClick={() => void create()} className="coarse:h-10">
            Crea token
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        {error ? <Banner variant="error">{describeError(error).message}</Banner> : null}
        <Field label="Nome" hint={slug ? (scope === 'remote' ? 'Per riconoscerlo, es. «Portatile»' : `Le sue note avranno il tag agent::${slug}`) : name.trim() ? 'Serve almeno una lettera o un numero (a-z, 0-9)' : 'Lettere, numeri e trattini'}>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} size="lg" autoFocus autoCapitalize="none" autoCorrect="off" spellCheck={false} inputClassName="coarse:text-base" />
        </Field>
        <ScopeFields scope={scope} onScope={setScope} />
        {/* invio da tastiera nel campo nome */}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

function EditTokenDialog({ token, onClose, onSaved }: { token: ApiToken | null; onClose: () => void; onSaved: () => void }) {
  const [scope, setScope] = useState<TokenScope>('write');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (token) {
      setScope(token.scope);
      setError(null);
    }
  }, [token]);

  async function save() {
    if (!token) return;
    setSaving(true);
    setError(null);
    try {
      await api.updateToken(token.id, { scope });
      onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  const dirty = !!token && (scope !== token.scope);

  return (
    <Modal
      isOpen={token !== null}
      onClose={saving ? () => {} : onClose}
      title={`Modifica «${token?.name ?? ''}»`}
      description="Il nome non cambia: è la provenienza delle note già create."
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving} className="coarse:h-10">
            Annulla
          </Button>
          <Button loading={saving} disabled={!dirty} onClick={() => void save()} className="coarse:h-10">
            Salva
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error ? <Banner variant="error">{describeError(error).message}</Banner> : null}
        <ScopeFields scope={scope} onScope={setScope} />
      </div>
    </Modal>
  );
}

/** Il token appena creato: campo di sola lettura che si seleziona con un tocco, più «Copia». */
function TokenBox({ token }: { token: string }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();

  async function copy() {
    const ok = await copyText(token);
    setCopied(ok);
    if (!ok) toast('error', 'Copia non riuscita: tieni premuto sul token e copialo a mano');
  }

  return (
    <div className="flex items-center gap-2">
      <Input
        readOnly
        mono
        size="lg"
        value={token}
        aria-label="Token dell’agente"
        onFocus={(e) => e.currentTarget.select()}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        inputClassName="coarse:text-base"
      />
      <Button variant="outline" icon={copied ? <Check /> : <Copy />} onClick={() => void copy()} className="shrink-0 coarse:h-10">
        {copied ? 'Copiato' : 'Copia'}
      </Button>
    </div>
  );
}

function CodeBlock({ label, code }: { label: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();

  async function copy() {
    const ok = await copyText(code);
    setCopied(ok);
    if (ok) window.setTimeout(() => setCopied(false), 2000);
    else toast('error', 'Copia non riuscita: seleziona il testo a mano');
  }

  return (
    <div className="relative">
      <pre role="region" aria-label={label} tabIndex={0} className="overflow-x-auto rounded-lg border bg-muted py-2.5 pl-3 pr-12 font-mono text-xs leading-5 text-foreground">
        {code}
      </pre>
      <IconButton label={copied ? 'Copiato' : `Copia: ${label}`} size="sm" onClick={() => void copy()} className="absolute right-1.5 top-1.5 coarse:size-9">
        {copied ? <Check /> : <Copy />}
      </IconButton>
    </div>
  );
}
