"""Rotte dell'authorization server di /mcp (il flusso e le scelte sono in app/oauth.py).

Pubbliche, senza accesso (le chiamano il client e il browser dell'utente):
- `GET /.well-known/oauth-protected-resource[/mcp]` (RFC 9728) e
  `GET /.well-known/oauth-authorization-server` (RFC 8414): la scoperta.
- `POST /api/oauth/register` (RFC 7591): registrazione dinamica, solo client pubblici.
- `GET /api/oauth/authorize`: valida e porta il browser nella PWA, su `#/authorize`.
- `POST /api/oauth/token`: codice + PKCE, o refresh token. `POST /api/oauth/revoke` (RFC 7009).

Tutto sotto `/api/`: è il prefisso che i service worker della PWA, anche quelli già installati
prima dell'OAuth, lasciano sempre alla rete. Una navigazione su `/oauth/authorize` presa dal
worker vecchio avrebbe ricevuto la shell in cache, e la richiesta dell'app sarebbe andata persa.

Della PWA, con la sessione di una persona (`require_owner_session`, CSRF di `require_auth`):
- `GET /api/oauth/requests/{id}`, `POST …/approve|reject`: il consenso.
- `GET /api/oauth/grants`, `DELETE /api/oauth/grants/{id}`: app collegate e revoca.

Gli errori di `/api/oauth/authorize` non tornano mai al client, ma portano nella PWA che spiega
(RFC 6749 §4.1.2.1 lo impone per client e redirect_uri non validi; per gli altri la RFC 9700
§4.11.2 lo consiglia): la registrazione è aperta, e un redirect_uri registrato da chiunque
farebbe di questo endpoint un open redirect con il dominio di Anki Studio davanti. Al client si
torna solo dopo che una persona ha visto la richiesta e ha scelto (approve/reject).
"""

from __future__ import annotations

import logging
import time
from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse, RedirectResponse, Response

from ..config import Settings, get_settings
from ..oauth import (
    ACCESS_TTL_S,
    MAX_CLIENT_NAME,
    MAX_REDIRECT_URIS,
    MAX_STATE_LEN,
    REQUEST_TTL_S,
    OAuthError,
    OAuthStore,
    PendingRequest,
    allowed_redirect_uri,
    client_agent,
    is_pkce_value,
    redirect_uri_matches,
)
from ..schemas import OAuthDecisionOut, OAuthGrantOut, OAuthRequestInfo
from ..security import Identity, RateLimiter, client_key, require_auth, require_owner_session, too_many

log = logging.getLogger(__name__)

public_router = APIRouter(include_in_schema=False)
router = APIRouter(prefix="/oauth", tags=["oauth"])

_NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}
# i metadati sono pubblici e un client in un browser (es. MCP Inspector) può chiederli
_PUBLIC_JSON = {
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Cache-Control": "public, max-age=300",
}
_FORM = "application/x-www-form-urlencoded"
_MAX_FORM_BYTES = 16 * 1024
# parametri che non possono comparire due volte (RFC 6749 §3.1)
_SINGLE = ("response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "resource", "scope")
# dove stanno gli endpoint (vedi la docstring: sotto /api/ per i service worker)
PREFIX = "/api/oauth"


def enabled(settings: Settings = Depends(get_settings)) -> None:
    if not settings.mcp_oauth_enabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not Found")


def _store(request: Request) -> OAuthStore:
    return request.app.state.oauth


def issuer(settings: Settings) -> str:
    assert settings.anki_public_url
    return settings.anki_public_url.rstrip("/")


def _error(err: OAuthError) -> JSONResponse:
    return JSONResponse(
        {"error": err.code, "error_description": err.description}, status_code=err.status, headers=_NO_STORE
    )


def _single(params: dict[str, list[str]], name: str) -> str | None:
    values = params.get(name, [])
    if len(values) > 1:
        raise OAuthError("invalid_request", f"Parametro ripetuto: {name}")
    return values[0] if values else None


async def _form(request: Request) -> dict[str, list[str]]:
    """Il corpo `application/x-www-form-urlencoded` del token endpoint (RFC 6749 §3.2)."""
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != _FORM:
        raise OAuthError("invalid_request", f"Serve {_FORM}")
    body = await request.body()
    if len(body) > _MAX_FORM_BYTES:
        raise OAuthError("invalid_request", "Richiesta troppo grande")
    try:
        return parse_qs(body.decode("utf-8"), keep_blank_values=True, strict_parsing=False)
    except UnicodeDecodeError:
        raise OAuthError("invalid_request", "Corpo non UTF-8") from None


def _with_query(url: str, params: list[tuple[str, str]]) -> str:
    """Aggiunge i parametri alla query del redirect_uri registrato, senza toccare il resto."""
    parts = urlsplit(url)
    query = parts.query + ("&" if parts.query else "") + urlencode(params)
    return urlunsplit((parts.scheme, parts.netloc, parts.path, query, ""))


def _pwa(**params: str) -> RedirectResponse:
    """La schermata di consenso. La richiesta va nell'hash (non arriva al server né ai log);
    `?oauth` serve ai service worker vecchi, che servono la shell in cache solo per `/` senza
    query: così si carica dalla rete la PWA che conosce `#/authorize` (app/authorize.ts lo toglie)."""
    return RedirectResponse(
        f"/?oauth#/authorize?{urlencode(params)}", status_code=status.HTTP_302_FOUND, headers=_NO_STORE
    )


# ---- scoperta ------------------------------------------------------------------------------


def protected_resource_metadata(settings: Settings) -> dict:
    """RFC 9728. `resource` è esattamente l'URL che l'utente inserisce nel client."""
    assert settings.mcp_resource_url
    return {
        "resource": settings.mcp_resource_url,
        "authorization_servers": [issuer(settings)],
        "bearer_methods_supported": ["header"],
        "resource_name": "Anki Studio",
    }


def authorization_server_metadata(settings: Settings) -> dict:
    base = issuer(settings)
    return {
        "issuer": base,
        "authorization_endpoint": f"{base}{PREFIX}/authorize",
        "token_endpoint": f"{base}{PREFIX}/token",
        "registration_endpoint": f"{base}{PREFIX}/register",
        "revocation_endpoint": f"{base}{PREFIX}/revoke",
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
        "revocation_endpoint_auth_methods_supported": ["none"],
        "authorization_response_iss_parameter_supported": True,
    }


@public_router.get("/.well-known/oauth-protected-resource", dependencies=[Depends(enabled)])
@public_router.get("/.well-known/oauth-protected-resource/mcp", dependencies=[Depends(enabled)])
def resource_metadata(settings: Settings = Depends(get_settings)):
    return JSONResponse(protected_resource_metadata(settings), headers=_PUBLIC_JSON)


@public_router.get("/.well-known/oauth-authorization-server", dependencies=[Depends(enabled)])
def server_metadata(settings: Settings = Depends(get_settings)):
    return JSONResponse(authorization_server_metadata(settings), headers=_PUBLIC_JSON)


# ---- registrazione -------------------------------------------------------------------------


def _strings(value: object, default: list[str]) -> list[str] | None:
    """Una lista di stringhe (o il default se manca), None se il tipo non va."""
    if value is None:
        return default
    if isinstance(value, list) and all(isinstance(v, str) for v in value):
        return value
    return None


@public_router.post(f"{PREFIX}/register", dependencies=[Depends(enabled)])
async def register(request: Request):
    limiter: RateLimiter = request.app.state.oauth_register_limiter
    retry = limiter.take(client_key(request))
    if retry:
        raise too_many(retry, "di registrazione")
    try:
        body = await request.json()
    except ValueError:
        body = None
    try:
        if not isinstance(body, dict):
            raise OAuthError("invalid_client_metadata", "Serve un oggetto JSON")
        uris = body.get("redirect_uris")
        if (
            not isinstance(uris, list)
            or not 1 <= len(uris) <= MAX_REDIRECT_URIS
            or not all(isinstance(u, str) for u in uris)
        ):
            raise OAuthError("invalid_redirect_uri", f"redirect_uris: da 1 a {MAX_REDIRECT_URIS} URL")
        if not all(allowed_redirect_uri(u) for u in uris):
            raise OAuthError(
                "invalid_redirect_uri",
                "redirect_uri non ammesso: https, oppure http su localhost, senza frammento",
            )
        name = body.get("client_name")
        if name is not None and not isinstance(name, str):
            raise OAuthError("invalid_client_metadata", "client_name deve essere una stringa")
        name = " ".join((name or "").split())[:MAX_CLIENT_NAME] or None
        grants = _strings(body.get("grant_types"), ["authorization_code", "refresh_token"])
        if grants is None or not set(grants) <= {"authorization_code", "refresh_token"}:
            raise OAuthError("invalid_client_metadata", "grant_types: solo authorization_code e refresh_token")
        responses = _strings(body.get("response_types"), ["code"])
        if responses is None or not set(responses) <= {"code"}:
            raise OAuthError("invalid_client_metadata", "response_types: solo code")
        # client pubblici e basta: qualunque metodo chiesto, la risposta dice `none` (RFC 7591 §3.2.1:
        # il server può sostituire i valori che non supporta) e non c'è un secret da custodire
        client = _store(request).register(name, uris)
    except OAuthError as e:
        return _error(e)
    out = {
        "client_id": client.client_id,
        "client_id_issued_at": client.created_at,
        "redirect_uris": client.redirect_uris,
        "token_endpoint_auth_method": "none",
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
    }
    if client.client_name is not None:  # RFC 7591 §3.2.1: i campi senza valore si omettono
        out["client_name"] = client.client_name
    return JSONResponse(out, status_code=status.HTTP_201_CREATED, headers=_NO_STORE)


# ---- autorizzazione ------------------------------------------------------------------------


@public_router.get(f"{PREFIX}/authorize", dependencies=[Depends(enabled)])
def authorize(request: Request, settings: Settings = Depends(get_settings)):
    limiter: RateLimiter = request.app.state.oauth_authorize_limiter
    if limiter.take(client_key(request)):
        return _pwa(error="slow_down")
    params = parse_qs(request.url.query, keep_blank_values=True)
    client_ids = params.get("client_id", [])
    redirects = params.get("redirect_uri", [])
    client = _store(request).client(client_ids[0]) if len(client_ids) == 1 else None
    if client is None:
        return _pwa(error="invalid_client")
    if len(redirects) == 1:
        redirect_uri = redirects[0]
    elif not redirects and len(client.redirect_uris) == 1:
        redirect_uri = client.redirect_uris[0]  # RFC 6749 §3.1.2.3
    else:
        return _pwa(error="invalid_redirect_uri")
    if not any(redirect_uri_matches(r, redirect_uri) for r in client.redirect_uris):
        return _pwa(error="invalid_redirect_uri")

    # da qui in poi il client è noto, ma gli errori restano nella PWA (vedi la docstring)
    if any(len(params.get(name, [])) > 1 for name in _SINGLE):
        return _pwa(error="invalid_request")
    state = params.get("state", [None])[0]
    if state is not None and len(state) > MAX_STATE_LEN:
        return _pwa(error="invalid_request")
    if params.get("response_type", [None])[0] != "code":
        return _pwa(error="unsupported_response_type")
    challenge = params.get("code_challenge", [""])[0]
    if not is_pkce_value(challenge) or params.get("code_challenge_method", [None])[0] != "S256":
        return _pwa(error="invalid_pkce")
    resource = params.get("resource", [None])[0]
    if resource is not None and resource.rstrip("/") != settings.mcp_resource_url:
        return _pwa(error="invalid_target")
    # `scope`: accettato e ignorato. Il permesso è uno solo (scrittura, come un token `write`).

    try:
        request_id = _store(request).add_request(
            PendingRequest(
                client_id=client.client_id,
                client_name=client.client_name,
                redirect_uri=redirect_uri,
                code_challenge=challenge,
                state=state,
                resource=settings.mcp_resource_url,
                expires_at=time.time() + REQUEST_TTL_S,
            )
        )
    except OAuthError as e:
        return _pwa(error=e.code)
    return _pwa(request=request_id)


# ---- token ---------------------------------------------------------------------------------


def _resource(params: dict[str, list[str]], settings: Settings) -> str | None:
    resource = _single(params, "resource")
    if resource is None:
        return None
    resource = resource.rstrip("/")
    if resource != settings.mcp_resource_url:
        raise OAuthError("invalid_target", "resource non è questo server")
    return resource


def _token_failure(request: Request) -> None:
    request.app.state.oauth_token_limiter.hit(client_key(request))


@public_router.post(f"{PREFIX}/token", dependencies=[Depends(enabled)])
async def token(request: Request, settings: Settings = Depends(get_settings)):
    limiter: RateLimiter = request.app.state.oauth_token_limiter
    retry = limiter.retry_after(client_key(request))
    if retry:
        return JSONResponse(
            {"error": "slow_down", "error_description": f"Troppi tentativi: riprova tra {retry} s"},
            status_code=429,
            headers={**_NO_STORE, "Retry-After": str(retry)},
        )
    try:
        params = await _form(request)
        grant_type = _single(params, "grant_type")
        client_id = _single(params, "client_id")
        if client_id is None:
            raise OAuthError("invalid_client", "client_id mancante", 401)
        store = _store(request)
        if store.client(client_id) is None:
            raise OAuthError("invalid_client", "Client sconosciuto", 401)
        if grant_type == "authorization_code":
            code, redirect_uri, verifier = (_single(params, n) for n in ("code", "redirect_uri", "code_verifier"))
            if not code or not redirect_uri or not verifier:
                raise OAuthError("invalid_request", "Servono code, redirect_uri e code_verifier")
            pair = store.exchange_code(client_id, code, redirect_uri, verifier, _resource(params, settings))
        elif grant_type == "refresh_token":
            presented = _single(params, "refresh_token")
            if not presented:
                raise OAuthError("invalid_request", "refresh_token mancante")
            _resource(params, settings)  # RFC 8707 §2.2: anche nel rinnovo, se c'è, è questo server
            pair = store.refresh(client_id, presented)
        elif grant_type is None:
            raise OAuthError("invalid_request", "grant_type mancante")
        else:
            raise OAuthError("unsupported_grant_type", "grant_type non supportato")
    except OAuthError as e:
        if e.code in ("invalid_grant", "invalid_client"):
            _token_failure(request)
            log.info("Token endpoint: %s", e.description, extra={"client": client_key(request)})
        return _error(e)
    return JSONResponse(
        {
            "access_token": pair.access_token,
            "token_type": "Bearer",
            "expires_in": pair.expires_in,
            "refresh_token": pair.refresh_token,
        },
        headers=_NO_STORE,
    )


@public_router.post(f"{PREFIX}/revoke", dependencies=[Depends(enabled)])
async def revoke(request: Request):
    try:
        params = await _form(request)
        value = _single(params, "token")
        client_id = _single(params, "client_id")
        _single(params, "token_type_hint")  # accettato: il prefisso dice già che token è
        if not value:
            raise OAuthError("invalid_request", "token mancante")
    except OAuthError as e:
        return _error(e)
    _store(request).revoke_token(value, client_id)
    # RFC 7009 §2.2: 200 anche per un token sconosciuto (o di un altro client: non si dice)
    return Response(status_code=200, headers=_NO_STORE)


# ---- PWA: consenso e app collegate ---------------------------------------------------------


def unique_agent(request: Request, client_name: str | None) -> str:
    """Il nome dell'agente (`agent::<nome>`) di un nuovo collegamento. Decide chi può modificare
    una nota o annullare un'operazione: non deve coincidere con lo slug di un token `ask_…`,
    altrimenti un client che si chiama come quell'agente ne erediterebbe le note. Fra app
    collegate lo stesso nome è voluto: riconnettere Claude ritrova le sue note."""
    agent = client_agent(client_name)
    taken = {t.slug for t in request.app.state.tokens.all()}
    candidate, n = agent, 1
    while candidate in taken:
        n += 1
        candidate = f"{agent}-app" if n == 2 else f"{agent}-app-{n - 1}"
    return candidate


def _pending_or_404(request: Request, request_id: str, *, take: bool) -> PendingRequest:
    store = _store(request)
    pending = store.take_request(request_id) if take else store.get_request(request_id)
    if pending is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Richiesta scaduta o già usata: riprova il collegamento dall'app")
    return pending


@router.get("/requests/{request_id}", response_model=OAuthRequestInfo, dependencies=[Depends(enabled)])
def request_info(request: Request, request_id: str, _: Identity = Depends(require_owner_session)):
    pending = _pending_or_404(request, request_id, take=False)
    return OAuthRequestInfo(
        client_name=pending.client_name,
        redirect_uri=pending.redirect_uri,
        redirect_host=urlsplit(pending.redirect_uri).netloc,
        agent=unique_agent(request, pending.client_name),
        expires_in=max(0, int(pending.expires_at - time.time())),
    )


@router.post("/requests/{request_id}/approve", response_model=OAuthDecisionOut, dependencies=[Depends(enabled)])
def approve(
    request: Request,
    request_id: str,
    identity: Identity = Depends(require_owner_session),
    settings: Settings = Depends(get_settings),
):
    pending = _pending_or_404(request, request_id, take=True)
    agent = unique_agent(request, pending.client_name)
    code = _store(request).issue_code(pending, identity.username or identity.name or None, agent)
    fields = [("code", code)]
    if pending.state is not None:
        fields.append(("state", pending.state))
    fields.append(("iss", issuer(settings)))
    log.info(
        "Collegamento OAuth approvato nella PWA",
        extra={"agent": agent, "user": identity.username},
    )
    return OAuthDecisionOut(redirect_to=_with_query(pending.redirect_uri, fields))


@router.post("/requests/{request_id}/reject", response_model=OAuthDecisionOut, dependencies=[Depends(enabled)])
def reject(
    request: Request,
    request_id: str,
    _: Identity = Depends(require_owner_session),
    settings: Settings = Depends(get_settings),
):
    pending = _pending_or_404(request, request_id, take=True)
    fields = [("error", "access_denied"), ("error_description", "Accesso negato dall'utente")]
    if pending.state is not None:
        fields.append(("state", pending.state))
    fields.append(("iss", issuer(settings)))
    return OAuthDecisionOut(redirect_to=_with_query(pending.redirect_uri, fields))


@router.get("/grants", response_model=list[OAuthGrantOut], dependencies=[Depends(enabled)])
def grants(request: Request, _: Identity = Depends(require_owner_session)):
    return [
        OAuthGrantOut(
            id=g.id,
            client_name=g.client_name,
            agent=g.agent,
            username=g.username,
            created_at=g.created_at,
            last_used_at=g.last_used_at,
        )
        for g in _store(request).grants()
    ]


@router.delete("/grants/{grant_id}", status_code=204, dependencies=[Depends(enabled)])
def revoke_grant(request: Request, grant_id: str, _: Identity = Depends(require_owner_session)):
    if not _store(request).revoke_grant(grant_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Collegamento non trovato")
    return Response(status_code=204)


__all__ = ["ACCESS_TTL_S", "PREFIX", "authorization_server_metadata", "protected_resource_metadata", "public_router", "router"]
