"""Authorization server OAuth 2.1 di `/mcp`: Anki Studio emette da sé i token degli agenti.

È il flusso di un server MCP "normale" (specifica MCP, Authorization): l'app Claude (o un altro
client) scopre il server dai metadati, si registra da sola (RFC 7591), apre `/api/oauth/authorize`
nel browser dell'utente, l'utente approva in una schermata della PWA e il client scambia il
codice con PKCE. Nessun secondo provider su Authentik, niente client ID e secret da incollare.

Authentik resta il login della PWA, e basta: chi approva è una persona con la sessione della
PWA (`require_owner_session`), come per il collegamento delle TV. L'approvazione è il consenso.

Cosa sta dove:
- **Memoria**: le richieste di autorizzazione in attesa (10 minuti, la PWA le legge e decide) e
  i codici (60 s, monouso). Un riavvio li perde: il client rifà il collegamento.
- **Disco** (`<data>/oauth.json`, 0600, scrittura atomica come tokens.json): i client
  registrati e i *grant*, uno per ogni approvazione, con gli hash SHA-256 dei token (mai il
  chiaro). Il grant è ciò che si vede e si revoca dalle Impostazioni → Agenti.

Token opachi e casuali a 256 bit con un prefisso (`aso_` accesso, `asr_` refresh): hash veloce
come per i token `ask_` (tokens.py), perché non c'è niente da indovinare a forza bruta. Gli
access token durano un'ora e stanno su disco anche loro, così un riavvio non fa perdere la
connessione a Claude. Il refresh token ruota a ogni uso; il precedente vale ancora per
`_REFRESH_GRACE_S`, perché una risposta persa per strada non deve rompere il collegamento: dalla
finestra di grazia esce un token "fratello" che vale insieme a quello già emesso (due rinnovi
in parallelo non si invalidano a vicenda), e il primo dei due che viene usato chiude l'altro.
Un refresh token già ruotato e presentato fuori dalla finestra è un furto o un replay: il grant
si revoca (OAuth 2.1 §4.3.1, raccomandazione per i client pubblici). Lo stesso per un codice
presentato una seconda volta (RFC 6749 §4.1.2): si revoca il grant che aveva aperto.

Ogni modifica che va su disco passa da `_persisting()`: se la scrittura fallisce la memoria
torna com'era, così una revoca non riappare al riavvio e un token non vale solo fino al riavvio.
"""

from __future__ import annotations

import base64
import copy
import hashlib
import hmac
import json
import logging
import os
import secrets
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path
from urllib.parse import urlsplit

from .tokens import agent_slug

log = logging.getLogger(__name__)

ACCESS_PREFIX = "aso_"
REFRESH_PREFIX = "asr_"

ACCESS_TTL_S = 3600
# 90 giorni dall'ultimo rinnovo: chi usa Claude anche solo ogni tanto non deve ricollegarlo
REFRESH_TTL_S = 90 * 24 * 3600
_REFRESH_GRACE_S = 120
# refresh token già ruotati che si ricordano per grant: con un rinnovo all'ora sono sei settimane
_MAX_USED_REFRESH = 1000
# token fratelli emessi dalla finestra di grazia e ancora validi
_MAX_SIBLINGS = 3
CODE_TTL_S = 60
REQUEST_TTL_S = 600

MAX_CLIENTS = 50
MAX_GRANTS = 50
MAX_PENDING = 100
MAX_REDIRECT_URIS = 10
MAX_CLIENT_NAME = 100
MAX_URI_LEN = 2000
MAX_STATE_LEN = 2000
# access token vivi per grant: un client che rinnova spesso non fa crescere il file
_MAX_ACCESS_PER_GRANT = 4
_PERSIST_EVERY_S = 60
# client registrati e mai approvati: dopo un giorno si possono dimenticare
_UNUSED_CLIENT_TTL_S = 24 * 3600
# codici già scambiati: un secondo scambio in questo tempo revoca il grant che hanno aperto
_USED_CODE_TTL_S = REQUEST_TTL_S

# nome dell'agente (tag `agent::<slug>`) quando il client non dice come si chiama
DEFAULT_AGENT = "oauth"
AUTH_METHODS = ("none", "client_secret_post", "client_secret_basic")


class OAuthError(Exception):
    """Errore nel formato della RFC 6749 §5.2: `code` è il campo `error`."""

    def __init__(self, code: str, description: str, status: int = 400) -> None:
        super().__init__(description)
        self.code = code
        self.description = description
        self.status = status


def hash_secret(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def pkce_s256(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def is_pkce_value(value: str) -> bool:
    """RFC 7636 §4.1: da 43 a 128 caratteri fra lettere, cifre e `-._~`."""
    return 43 <= len(value) <= 128 and all(c.isascii() and (c.isalnum() or c in "-._~") for c in value)


def allowed_redirect_uri(value: str) -> bool:
    """https, oppure http verso localhost (client nativi, RFC 8252 §7.3); assoluto, senza
    frammento e senza credenziali nell'URL."""
    if len(value) > MAX_URI_LEN or "#" in value or any(c.isspace() for c in value):
        return False
    try:
        parts = urlsplit(value)
        host = (parts.hostname or "").lower()
        parts.port  # noqa: B018 - una porta non numerica solleva ValueError
    except ValueError:
        return False
    if not host or parts.username is not None or parts.password is not None:
        return False
    if parts.scheme == "https":
        return True
    return _is_loopback_http(value)


def _is_loopback_http(value: str) -> bool:
    try:
        parts = urlsplit(value)
        return parts.scheme == "http" and (parts.hostname or "").lower() in {"localhost", "127.0.0.1", "::1"}
    except ValueError:
        return False


def _without_port(value: str) -> tuple[str, str, str, str]:
    parts = urlsplit(value)
    host = parts.hostname or ""
    return (parts.scheme, host.lower(), parts.path, parts.query)


def redirect_uri_matches(registered: str, presented: str) -> bool:
    """Confronto esatto, tranne la porta di un redirect loopback: un'app nativa apre una porta
    libera a ogni avvio (RFC 8252 §7.3)."""
    if registered == presented:
        return True
    if not (_is_loopback_http(registered) and _is_loopback_http(presented)):
        return False
    try:
        return _without_port(registered) == _without_port(presented) and allowed_redirect_uri(presented)
    except ValueError:
        return False


def client_agent(client_name: str | None) -> str:
    """Il nome dell'agente di un client: lo slug del suo nome ("Claude" → `claude`)."""
    return agent_slug(client_name or "")[:40].strip("-") or DEFAULT_AGENT


# ---- dati ----------------------------------------------------------------------------------


@dataclass
class Client:
    client_id: str
    redirect_uris: list[str]
    created_at: int
    client_name: str | None = None
    token_endpoint_auth_method: str = "none"
    client_secret_hash: str | None = None


@dataclass
class Grant:
    """Un collegamento approvato: un client, per conto di un utente."""

    id: str
    client_id: str
    agent: str
    created_at: int
    refresh_hash: str
    refresh_expires_at: int
    client_name: str | None = None
    username: str | None = None
    last_used_at: int | None = None
    # il refresh token di prima, valido ancora per poco (vedi la docstring del modulo)
    previous_refresh_hash: str | None = None
    previous_refresh_until: int = 0
    # quelli usati ancora prima: un riuso, anche dopo più rotazioni, revoca il grant
    used_refresh_hashes: list[str] = field(default_factory=list)
    # validi insieme a `refresh_hash`: emessi dalla finestra di grazia (vedi `OAuthStore.refresh`)
    sibling_refresh_hashes: list[str] = field(default_factory=list)
    # hash → scadenza
    access: dict[str, int] = field(default_factory=dict)


@dataclass(frozen=True)
class PendingRequest:
    """Una richiesta di `/api/oauth/authorize` già validata, in attesa della decisione nella PWA."""

    client_id: str
    client_name: str | None
    redirect_uri: str
    code_challenge: str
    state: str | None
    resource: str | None
    expires_at: float


@dataclass(frozen=True)
class _Code:
    client_id: str
    agent: str
    redirect_uri: str
    code_challenge: str
    resource: str | None
    username: str | None
    expires_at: float


@dataclass(frozen=True)
class AccessInfo:
    """Chi c'è dietro un access token valido (per l'identità di /mcp)."""

    grant_id: str
    agent: str
    username: str | None


@dataclass(frozen=True)
class TokenPair:
    access_token: str
    refresh_token: str
    expires_in: int


def _known(cls, raw: dict) -> dict:
    names = {f.name for f in fields(cls)}
    return {k: v for k, v in raw.items() if k in names}


class OAuthStore:
    """Client, grant e token. Un solo lock: ogni operazione è breve e quasi tutte scrivono."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()
        self._save_blocked = False
        self._clients: dict[str, Client] = {}
        self._grants: dict[str, Grant] = {}
        self._pending: dict[str, PendingRequest] = {}
        self._codes: dict[str, _Code] = {}
        self._persisted_at: dict[str, float] = {}
        # hash di un codice già scambiato → (grant che ha aperto, fino a quando lo si ricorda)
        self._used_codes: dict[str, tuple[str, float]] = {}
        self._load()

    # ---- disco ---------------------------------------------------------------------------

    def _load(self) -> None:
        try:
            raw = json.loads(self.path.read_text())
            clients = [Client(**_known(Client, c)) for c in raw.get("clients", [])]
            grants = [Grant(**_known(Grant, g)) for g in raw.get("grants", [])]
        except FileNotFoundError:
            return
        except (ValueError, TypeError, KeyError, AttributeError, OSError):
            self._set_aside()
            return
        self._clients = {c.client_id: c for c in clients}
        self._grants = {g.id: g for g in grants if g.client_id in self._clients}

    def _set_aside(self) -> None:
        backup = self.path.with_name(f"{self.path.name}.bak-{time.strftime('%Y%m%d-%H%M%S')}")
        try:
            os.replace(self.path, backup)
            os.chmod(backup, 0o600)
        except OSError:
            log.error("oauth.json non leggibile e non spostabile: non lo scrivo")
            self._save_blocked = True
        else:
            log.warning("oauth.json non leggibile: salvato come %s, riparto senza collegamenti", backup.name)

    def _save(self) -> None:
        if self._save_blocked:
            raise OSError("oauth.json non leggibile: non lo sovrascrivo")
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(
                {
                    "clients": [asdict(c) for c in self._clients.values()],
                    "grants": [asdict(g) for g in self._grants.values()],
                },
                f,
            )
        tmp.replace(self.path)

    @contextmanager
    def _persisting(self) -> Iterator[None]:
        """Modifica + salvataggio, tutto o niente: se il disco non scrive, client e grant tornano
        com'erano e l'errore sale (a chi chiama arriva un 500, non un token che non c'è)."""
        clients = dict(self._clients)
        grants = copy.deepcopy(self._grants)
        try:
            yield
            self._save()
        except BaseException:
            self._clients = clients
            self._grants = grants
            raise

    def _prune(self, now: float) -> None:
        """Toglie ciò che è scaduto. Solo in memoria: chi chiama salva se serve."""
        for key in [k for k, p in self._pending.items() if p.expires_at <= now]:
            del self._pending[key]
        for key in [k for k, c in self._codes.items() if c.expires_at <= now]:
            del self._codes[key]
        for key in [k for k, (_, until) in self._used_codes.items() if until <= now]:
            del self._used_codes[key]
        for grant in list(self._grants.values()):
            if grant.refresh_expires_at <= now:
                del self._grants[grant.id]
                continue
            grant.access = {h: exp for h, exp in grant.access.items() if exp > now}

    # ---- registrazione (RFC 7591) ----------------------------------------------------------

    def register(
        self,
        client_name: str | None,
        redirect_uris: list[str],
        auth_method: str = "none",
    ) -> tuple[Client, str | None]:
        now = int(time.time())
        secret = secrets.token_urlsafe(32) if auth_method != "none" else None
        client = Client(
            client_id=secrets.token_urlsafe(24),
            redirect_uris=list(redirect_uris),
            created_at=now,
            client_name=client_name,
            token_endpoint_auth_method=auth_method,
            client_secret_hash=hash_secret(secret) if secret is not None else None,
        )
        with self._lock:
            self._prune(now)
            # un client con un collegamento, o a metà di uno, non si tocca
            in_use = (
                {g.client_id for g in self._grants.values()}
                | {p.client_id for p in self._pending.values()}
                | {c.client_id for c in self._codes.values()}
            )
            with self._persisting():
                # i client registrati e mai approvati invecchiano presto: la registrazione è aperta
                for c in list(self._clients.values()):
                    if c.client_id not in in_use and now - c.created_at > _UNUSED_CLIENT_TTL_S:
                        del self._clients[c.client_id]
                if len(self._clients) >= MAX_CLIENTS:
                    unused = sorted(
                        (c for c in self._clients.values() if c.client_id not in in_use),
                        key=lambda c: c.created_at,
                    )
                    if not unused:
                        raise OAuthError("invalid_client_metadata", "Troppi client collegati: revocane qualcuno")
                    del self._clients[unused[0].client_id]
                self._clients[client.client_id] = client
        log.info(
            "Client OAuth registrato",
            extra={"client_name": client_name, "auth_method": auth_method},
        )
        return client, secret

    def client(self, client_id: str) -> Client | None:
        with self._lock:
            return self._clients.get(client_id)

    @staticmethod
    def verify_client_secret(client: Client, presented: str | None) -> bool:
        if client.token_endpoint_auth_method == "none":
            return presented is None
        if not presented or not client.client_secret_hash:
            return False
        return hmac.compare_digest(hash_secret(presented), client.client_secret_hash)

    # ---- richieste in attesa (authorize → PWA) ---------------------------------------------

    def add_request(self, request: PendingRequest) -> str:
        """Con la coda piena si rifiuta, non si espelle: chi riempie la coda di richieste non
        deve poter far scadere quella che l'utente sta guardando."""
        request_id = secrets.token_urlsafe(32)
        with self._lock:
            self._prune(time.time())
            if len(self._pending) >= MAX_PENDING:
                raise OAuthError("temporarily_unavailable", "Troppe richieste di collegamento in attesa", 503)
            self._pending[request_id] = request
        return request_id

    def get_request(self, request_id: str) -> PendingRequest | None:
        with self._lock:
            self._prune(time.time())
            pending = self._pending.get(request_id)
            # il client potrebbe essere stato tolto nel frattempo
            if pending is not None and pending.client_id not in self._clients:
                return None
            return pending

    def take_request(self, request_id: str) -> PendingRequest | None:
        """Monouso: la richiesta esce dalla memoria in ogni caso."""
        with self._lock:
            self._prune(time.time())
            pending = self._pending.pop(request_id, None)
            if pending is not None and pending.client_id not in self._clients:
                return None
            return pending

    def issue_code(self, pending: PendingRequest, username: str | None, agent: str) -> str:
        """`agent` lo decide chi approva (routers/oauth.py): unico rispetto ai token `ask_…`."""
        code = secrets.token_urlsafe(32)
        with self._lock:
            self._codes[hash_secret(code)] = _Code(
                client_id=pending.client_id,
                agent=agent,
                redirect_uri=pending.redirect_uri,
                code_challenge=pending.code_challenge,
                resource=pending.resource,
                username=username,
                expires_at=time.time() + CODE_TTL_S,
            )
        return code

    def agents(self) -> set[str]:
        """I nomi d'agente presi dalle app: dei collegamenti e dei codici non ancora scambiati
        (un token `ask_…` con lo stesso nome ne erediterebbe le note)."""
        with self._lock:
            self._prune(time.time())
            return {g.agent for g in self._grants.values()} | {c.agent for c in self._codes.values()}

    # ---- token endpoint ------------------------------------------------------------------

    def exchange_code(
        self, client_id: str, code: str, redirect_uri: str, verifier: str, resource: str | None
    ) -> TokenPair:
        now = time.time()
        digest = hash_secret(code)
        with self._lock:
            self._prune(now)
            # monouso: esce subito, anche se i controlli che seguono falliscono
            record = self._codes.pop(digest, None)
            if record is None:
                replayed = self._used_codes.pop(digest, None)
                if replayed is not None and replayed[0] in self._grants:
                    # RFC 6749 §4.1.2: il codice è finito in mano ad altri, i suoi token non valgono più
                    with self._persisting():
                        del self._grants[replayed[0]]
                    log.warning("Codice OAuth riusato: collegamento revocato", extra={"grant_id": replayed[0]})
                raise OAuthError("invalid_grant", "Codice non valido o scaduto")
            if record.client_id != client_id or record.redirect_uri != redirect_uri:
                raise OAuthError("invalid_grant", "Codice emesso per un altro client o redirect_uri")
            if not is_pkce_value(verifier) or not hmac.compare_digest(pkce_s256(verifier), record.code_challenge):
                raise OAuthError("invalid_grant", "code_verifier non corrisponde al code_challenge")
            if resource is not None and record.resource is not None and resource != record.resource:
                raise OAuthError("invalid_target", "resource diversa da quella dell'autorizzazione")
            client = self._clients.get(client_id)
            if client is None:
                raise OAuthError("invalid_client", "Client sconosciuto", 401)
            refresh = REFRESH_PREFIX + secrets.token_urlsafe(32)
            grant = Grant(
                id=secrets.token_hex(6),
                client_id=client_id,
                client_name=client.client_name,
                agent=record.agent,
                username=record.username,
                created_at=int(now),
                last_used_at=int(now),
                refresh_hash=hash_secret(refresh),
                refresh_expires_at=int(now + REFRESH_TTL_S),
            )
            with self._persisting():
                if len(self._grants) >= MAX_GRANTS:
                    oldest = min(self._grants.values(), key=lambda g: g.last_used_at or g.created_at)
                    del self._grants[oldest.id]
                    log.warning("Troppi collegamenti OAuth: tolto il meno usato", extra={"grant_id": oldest.id})
                access = self._new_access(grant, now)
                self._grants[grant.id] = grant
            self._used_codes[digest] = (grant.id, now + _USED_CODE_TTL_S)
        log.info("Collegamento OAuth approvato", extra={"grant_id": grant.id, "agent": grant.agent})
        return TokenPair(access, refresh, ACCESS_TTL_S)

    def refresh(self, client_id: str, presented: str) -> TokenPair:
        """Rotazione. Controllo e sostituzione sotto lo stesso lock.

        - Token corrente (o un fratello): ruota. Diventa il "precedente" con la sua finestra di
          grazia; gli altri token validi del grant (fratelli) passano fra gli usati.
        - Il precedente, nella finestra di grazia: la risposta di prima si è persa, o due rinnovi
          sono partiti insieme. Esce un fratello del token corrente, e il corrente resta valido:
          il client tiene quello che gli arriva per ultimo e nessuno dei due revoca l'altro.
        - Un token già ruotato fuori dalla finestra: riuso, il grant si revoca.
        """
        now = time.time()
        digest = hash_secret(presented)

        def same(h: str | None) -> bool:
            return h is not None and hmac.compare_digest(h, digest)

        with self._lock:
            self._prune(now)
            grant = next(
                (
                    g
                    for g in self._grants.values()
                    if same(g.refresh_hash) or any(same(h) for h in g.sibling_refresh_hashes)
                ),
                None,
            )
            in_grace = False
            if grant is None:
                stale = next(
                    (
                        g
                        for g in self._grants.values()
                        if same(g.previous_refresh_hash) or any(same(h) for h in g.used_refresh_hashes)
                    ),
                    None,
                )
                if stale is None:
                    raise OAuthError("invalid_grant", "Refresh token non valido o scaduto")
                in_grace = same(stale.previous_refresh_hash) and stale.previous_refresh_until >= now
                if not in_grace or stale.client_id != client_id:
                    # riuso di un token già ruotato: qualcuno ne ha una copia. Si chiude tutto.
                    with self._persisting():
                        del self._grants[stale.id]
                    log.warning("Refresh token riusato: collegamento revocato", extra={"grant_id": stale.id})
                    raise OAuthError("invalid_grant", "Refresh token già usato: collegamento revocato")
                grant = stale
            elif grant.client_id != client_id:
                raise OAuthError("invalid_grant", "Refresh token di un altro client")
            if grant.client_id not in self._clients:
                raise OAuthError("invalid_client", "Client sconosciuto", 401)
            refresh = REFRESH_PREFIX + secrets.token_urlsafe(32)
            fresh = hash_secret(refresh)
            with self._persisting():
                if in_grace:
                    siblings = [*grant.sibling_refresh_hashes, fresh]
                    grant.sibling_refresh_hashes = siblings[-_MAX_SIBLINGS:]
                    self._mark_used(grant, siblings[:-_MAX_SIBLINGS])
                else:
                    others = [h for h in (grant.refresh_hash, *grant.sibling_refresh_hashes) if not same(h)]
                    self._mark_used(grant, [h for h in (grant.previous_refresh_hash, *others) if h])
                    grant.previous_refresh_hash = digest
                    grant.previous_refresh_until = int(now + _REFRESH_GRACE_S)
                    grant.refresh_hash = fresh
                    grant.sibling_refresh_hashes = []
                grant.refresh_expires_at = int(now + REFRESH_TTL_S)
                grant.last_used_at = int(now)
                access = self._new_access(grant, now)
        return TokenPair(access, refresh, ACCESS_TTL_S)

    @staticmethod
    def _mark_used(grant: Grant, hashes: list[str]) -> None:
        if hashes:
            grant.used_refresh_hashes = [*grant.used_refresh_hashes, *hashes][-_MAX_USED_REFRESH:]

    def _new_access(self, grant: Grant, now: float) -> str:
        token = ACCESS_PREFIX + secrets.token_urlsafe(32)
        live = sorted(grant.access.items(), key=lambda kv: kv[1])[-(_MAX_ACCESS_PER_GRANT - 1) :]
        grant.access = {**dict(live), hash_secret(token): int(now + ACCESS_TTL_S)}
        return token

    def revoke_token(self, token: str, client_id: str | None = None) -> None:
        """RFC 7009: un refresh token chiude il grant; un access token solo se stesso. Con
        `client_id` si revoca solo un token di quel client (§2.1); altrimenti non succede niente."""
        digest = hash_secret(token)

        def same(h: str | None) -> bool:
            return h is not None and hmac.compare_digest(h, digest)

        with self._lock:
            for grant in list(self._grants.values()):
                is_refresh = (
                    same(grant.refresh_hash)
                    or same(grant.previous_refresh_hash)
                    or any(same(h) for h in grant.sibling_refresh_hashes)
                )
                if not is_refresh and digest not in grant.access:
                    continue
                if client_id is not None and client_id != grant.client_id:
                    return
                with self._persisting():
                    if is_refresh:
                        del self._grants[grant.id]
                    else:
                        del grant.access[digest]
                if is_refresh:
                    log.info("Collegamento OAuth revocato dal client", extra={"grant_id": grant.id})
                return

    # ---- /mcp ------------------------------------------------------------------------------

    def verify_access(self, token: str) -> AccessInfo | None:
        if not token.startswith(ACCESS_PREFIX):
            return None
        digest = hash_secret(token)
        now = time.time()
        with self._lock:
            for grant in self._grants.values():
                expires = grant.access.get(digest)
                if expires is None:
                    continue
                if expires <= now or grant.refresh_expires_at <= now:
                    return None
                grant.last_used_at = int(now)
                if now - self._persisted_at.get(grant.id, 0) >= _PERSIST_EVERY_S:
                    self._persisted_at[grant.id] = now
                    try:
                        self._save()
                    except OSError:  # l'uso del token non deve fallire per un disco pieno
                        log.warning("Impossibile salvare last_used_at del collegamento", exc_info=True)
                return AccessInfo(grant.id, grant.agent, grant.username)
        return None

    # ---- PWA: elenco e revoca --------------------------------------------------------------

    def grants(self) -> list[Grant]:
        with self._lock:
            self._prune(time.time())
            return sorted(self._grants.values(), key=lambda g: g.created_at, reverse=True)

    def revoke_grant(self, grant_id: str) -> bool:
        with self._lock:
            if grant_id not in self._grants:
                return False
            with self._persisting():
                del self._grants[grant_id]
        log.info("Collegamento OAuth revocato", extra={"grant_id": grant_id})
        return True
