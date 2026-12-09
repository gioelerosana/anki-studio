"""Accesso a `/mcp` (docs/PIANO-HUB.md, «Autenticazione di /mcp»).

Due modi, in un solo posto:

1. **Bearer `ask_…`** (token degli agenti) e il vecchio `ANKI_API_TOKEN`: gli stessi di `/api`,
   con gli stessi scope e lo stesso limite ai tentativi sbagliati (`check_bearer_blocked`,
   `record_bearer_failure`).
2. **OAuth**: un access token `aso_…` emesso dall'authorization server di Anki Studio stesso
   (app/oauth.py) a un client che l'utente ha approvato nella PWA, come l'app Claude.

Il cookie di sessione della PWA NON vale su `/mcp`: qui non si leggono nemmeno i cookie (niente
CSRF da gestire, nessuna autorità implicita), e un token nella query string si ignora.

Un `401` porta sempre `WWW-Authenticate` con `resource_metadata` (RFC 9728), quando l'OAuth è
attivo: è così che il client scopre l'authorization server. Mai un redirect: il client lo
seguirebbe verso una pagina HTML.

Gli access token OAuth non passano dal limite ai tentativi sbagliati, né per il conteggio né per
il blocco: sono casuali a 256 bit (niente da indovinare), un token scaduto è normale (il client
lo rinnova quando riceve il 401) e gli IP di uscita di Claude sono pochi e condivisi. Il blocco
per IP risponderebbe 429 dove il client si aspetta il 401 che fa partire il rinnovo.
"""

from __future__ import annotations

import logging

from fastapi import HTTPException
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

from .config import Settings
from .oauth import ACCESS_PREFIX, OAuthStore
from .security import (
    Identity,
    _bearer,
    check_bearer_blocked,
    is_revoked_bearer,
    match_bearer,
    record_bearer_failure,
)

log = logging.getLogger(__name__)


def metadata_url(settings: Settings) -> str:
    assert settings.anki_public_url
    return settings.anki_public_url.rstrip("/") + "/.well-known/oauth-protected-resource/mcp"


def www_authenticate(settings: Settings, *, invalid: bool) -> str:
    """Il challenge del 401. Con l'OAuth attivo punta ai metadati; senza, ci sono solo i token
    statici e non c'è niente da scoprire."""
    params = ['error="invalid_token"'] if invalid else []
    if settings.mcp_oauth_enabled:
        params.append(f'resource_metadata="{metadata_url(settings)}"')
    return "Bearer " + ", ".join(params) if params else "Bearer"


class McpAuth:
    """Middleware ASGI davanti all'app MCP dell'SDK: autentica, mette l'identità in
    `scope["state"]["identity"]` (gli strumenti la leggono da lì) e inoltra.

    Fatto a mano e non con il `TokenVerifier` dell'SDK perché qui servono i nostri scope, il
    rate limit e un challenge esatto; e perché l'identità deve essere un `Identity`, la stessa
    della REST. Un cookie non è mai una credenziale: non si guarda."""

    def __init__(self, app: ASGIApp, settings: Settings, store: OAuthStore | None) -> None:
        self.app = app
        self.settings = settings
        self.store = store

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return  # lifespan e websocket non passano da qui
        request = Request(scope, receive)
        outcome = await self._authenticate(request)
        if isinstance(outcome, Response):
            await outcome(scope, receive, send)
            return
        scope.setdefault("state", {})["identity"] = outcome
        await self.app(scope, receive, send)

    def _reject(self, status: int, detail: str, *, invalid: bool = False) -> Response:
        body: dict[str, str] = {"detail": detail}
        if invalid:
            body["error"] = "invalid_token"
        headers = {"WWW-Authenticate": www_authenticate(self.settings, invalid=invalid)}
        return JSONResponse(body, status_code=status, headers=headers)

    async def _authenticate(self, request: Request) -> Identity | Response:
        token = _bearer(request)
        if token is not None and token.startswith(ACCESS_PREFIX):
            return self._oauth(token)
        try:
            check_bearer_blocked(request)
        except HTTPException as e:
            return JSONResponse({"detail": e.detail}, status_code=e.status_code, headers=e.headers)
        if token is None:
            return self._reject(401, "Accesso richiesto")

        identity = match_bearer(request, token, self.settings)
        if identity is not None and identity.scope == "remote":
            # il token del ponte del telecomando non è un agente: niente /mcp, neanche l'elenco
            # degli strumenti (token_may lo fermerebbe comunque a ogni chiamata)
            log.warning("Token del telecomando su /mcp rifiutato", extra={"client": _client(request)})
            return JSONResponse({"detail": "Questo token serve solo al telecomando"}, status_code=403)
        if identity is None:
            # un token revocato è 401 ma non un tentativo di indovinare (l'agente ritenta)
            if not is_revoked_bearer(request, token):
                record_bearer_failure(request, "Token di /mcp")
            return self._reject(401, "Token non valido", invalid=True)
        return identity

    def _oauth(self, token: str) -> Identity | Response:
        info = self.store.verify_access(token) if self.store is not None else None
        if info is None:
            return self._reject(401, "Token scaduto o revocato", invalid=True)
        return Identity(kind="oauth", name=info.agent, scope="write", username=info.username)


def _client(request: Request) -> str | None:
    return request.client.host if request.client else None
