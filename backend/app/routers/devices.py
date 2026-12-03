"""Collegamento di una Smart TV con un codice approvato dal telefono, e dispositivi collegati.

Il flusso e le scelte di sicurezza sono in app/devices.py. Qui le rotte:

- `POST /api/auth/pair` e `POST /api/auth/pair/poll`: anonime, le chiama la TV (che non ha
  una sessione). Solo dalla stessa origine, come ogni richiesta con cui il browser riceve un
  cookie di sessione: un'altra pagina non può far entrare chi la apre in un account altrui.
- `POST /api/auth/pair/lookup|approve|reject`: dal telefono, solo con la sessione OIDC di una
  persona (`require_owner_session`): niente agenti né token, niente altre TV.
- `GET /api/devices`, `DELETE /api/devices/{id}`: elenco e «Scollega», per chi li ha approvati.

Rotte di sola memoria e di un file piccolo: `def` nel threadpool come le altre, tranne lo
scollegamento, che deve anche chiudere i WebSocket del telecomando aperti da quel dispositivo.
"""

from __future__ import annotations

import logging
import re
import time

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from starlette.concurrency import run_in_threadpool

from ..config import Settings, get_settings
from ..devices import (
    CODE_ALPHABET,
    CODE_LENGTH,
    DeviceSession,
    DeviceStore,
    PairingFull,
    PairingStore,
    TooManyDevices,
    normalize_code,
)
from ..remote import RemoteHub
from ..schemas import (
    AuthUser,
    DeviceOut,
    PairingCodeIn,
    PairingCreated,
    PairingDecideIn,
    PairingInfo,
    PairingPollIn,
    PairingPollOut,
)
from ..security import (
    Identity,
    RateLimiter,
    Signer,
    client_key,
    require_auth,
    require_owner_session,
    same_origin,
    too_many,
)
from .auth import set_session_cookie

log = logging.getLogger(__name__)

# ogni quanti secondi la TV chiede com'è andata
POLL_INTERVAL_S = 2
_CODE_RE = re.compile(f"[{CODE_ALPHABET}]{{{CODE_LENGTH}}}")

pair_router = APIRouter(prefix="/auth/pair", tags=["auth"])
router = APIRouter(prefix="/devices", tags=["devices"])


def _server(settings: Settings = Depends(get_settings)) -> None:
    if settings.desktop_mode:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not Found")


def _enabled(settings: Settings = Depends(get_settings)) -> None:
    _server(settings)
    if not settings.anki_pairing_enabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Collegamento disattivato")


# le rotte del telefono: prima `require_auth` (CSRF, rate limit dei Bearer, matrice dei token:
# nessuna di queste è per i token), poi `require_owner_session` nella firma della rotta
_PHONE = [Depends(_enabled), Depends(require_auth)]
_MANAGE = [Depends(_server), Depends(require_auth)]


def _pairing(request: Request) -> PairingStore:
    return request.app.state.pairing


def _devices(request: Request) -> DeviceStore:
    return request.app.state.devices


def _check_origin(request: Request, settings: Settings) -> None:
    if not same_origin(request, settings):
        log.warning(
            "Collegamento da un'altra origine rifiutato",
            extra={"client": client_key(request), "path": request.url.path},
        )
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Richiesta da un'altra origine")


def _take(limiter: RateLimiter, keys: list[str], what: str) -> None:
    for key in keys:
        retry = limiter.take(key)
        if retry:
            raise too_many(retry, what)


# ---- la TV --------------------------------------------------------------------------------------


@pair_router.post("", response_model=PairingCreated, dependencies=[Depends(_enabled)])
def create_pairing(request: Request, settings: Settings = Depends(get_settings)):
    """Nuova richiesta di collegamento: il codice da mostrare e il segreto per `/poll`."""
    _check_origin(request, settings)
    ip = client_key(request)
    _take(request.app.state.pair_create_limiter, [ip], "di collegamento")
    try:
        req, secret = _pairing(request).create(ip, request.headers.get("user-agent", ""))
    except PairingFull:
        raise too_many(30, "di collegamento aperti") from None
    return PairingCreated(
        secret=secret, code=req.code, expires_in=req.expires_in, interval=POLL_INTERVAL_S
    )


@pair_router.post("/poll", response_model=PairingPollOut, dependencies=[Depends(_enabled)])
def poll_pairing(
    body: PairingPollIn,
    request: Request,
    response: Response,
    settings: Settings = Depends(get_settings),
):
    """Com'è andata. `approved` imposta nella risposta il cookie della sessione del dispositivo."""
    _check_origin(request, settings)
    _take(request.app.state.pair_poll_limiter, [client_key(request)], "di controllo")
    _take(request.app.state.pair_poll_global_limiter, ["*"], "di controllo")
    try:
        state, _, device, sid = _pairing(request).poll(
            body.secret, _devices(request), settings.anki_tv_session_days
        )
    except TooManyDevices:
        raise _device_limit() from None
    if state != "approved":
        return PairingPollOut(status=state)
    assert device is not None and sid is not None
    signer: Signer = request.app.state.signer
    max_age = max(1, device.expires_at - int(time.time()))
    # scopo `device`, non `session`: vale solo finché il `sid` è nello store (security.read_session)
    payload = {"sub": device.sub, "sid": sid}
    set_session_cookie(request, response, signer.dumps("device", payload, max_age), max_age)
    return PairingPollOut(
        status="approved", user=AuthUser(name=device.name, username=device.username, device=True)
    )


# ---- il telefono --------------------------------------------------------------------------------


def _code_keys(request: Request, identity: Identity) -> list[str]:
    # un budget solo per lookup, approvazione e rifiuto, per IP e per utente
    return [f"ip:{client_key(request)}", f"sub:{identity.sub}"]


def _find_or_fail(request: Request, identity: Identity, code: str):
    """La richiesta in attesa con questo codice. Un codice che non serve (sbagliato, scaduto,
    già usato, formato non valido) è sempre lo stesso 404 e conta come tentativo fallito."""
    limiter: RateLimiter = request.app.state.pair_code_limiter
    keys = _code_keys(request, identity)
    for key in keys:
        retry = limiter.retry_after(key)
        if retry:
            raise too_many(retry, "con codici sbagliati")
    normalized = normalize_code(code)
    req = _pairing(request).find(normalized) if _CODE_RE.fullmatch(normalized) else None
    if req is None:
        for key in keys:
            limiter.hit(key)
        log.warning(
            "Codice di collegamento non valido",
            extra={"client": client_key(request), "user": identity.username or identity.sub},
        )
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Codice non valido o scaduto")
    return req, normalized


@pair_router.post("/lookup", response_model=PairingInfo, dependencies=_PHONE)
def lookup_pairing(
    body: PairingCodeIn, request: Request, identity: Identity = Depends(require_owner_session)
):
    """Chi chiede di entrare, da mostrare prima di approvare."""
    req, _ = _find_or_fail(request, identity, body.code)
    return PairingInfo(
        request_id=req.id,
        device=req.label,
        user_agent=req.user_agent,
        ip=req.ip,
        created_at=int(req.created_at),
        expires_in=req.expires_in,
    )


def _decide(request: Request, identity: Identity, body: PairingDecideIn, approve: bool) -> None:
    _, code = _find_or_fail(request, identity, body.code)
    user = None
    if approve:
        if _devices(request).full():
            raise _device_limit()
        user = {"sub": identity.sub, "name": identity.name, "username": identity.username}
    if _pairing(request).decide(code, body.request_id, user, client_key(request)) is None:
        # deciso nel frattempo (da un'altra scheda) o richiesta diversa da quella mostrata
        raise HTTPException(status.HTTP_409_CONFLICT, "La richiesta è cambiata: inserisci di nuovo il codice")


def _device_limit() -> HTTPException:
    return HTTPException(
        status.HTTP_409_CONFLICT, "Troppi dispositivi collegati: scollegane uno dalle Impostazioni"
    )


@pair_router.post("/approve", status_code=204, dependencies=_PHONE)
def approve_pairing(
    body: PairingDecideIn, request: Request, identity: Identity = Depends(require_owner_session)
):
    _decide(request, identity, body, approve=True)
    return Response(status_code=204)


@pair_router.post("/reject", status_code=204, dependencies=_PHONE)
def reject_pairing(
    body: PairingDecideIn, request: Request, identity: Identity = Depends(require_owner_session)
):
    _decide(request, identity, body, approve=False)
    return Response(status_code=204)


# ---- dispositivi collegati ----------------------------------------------------------------------


def _out(d: DeviceSession) -> DeviceOut:
    return DeviceOut(
        id=d.id,
        device=d.label,
        user_agent=d.user_agent,
        ip=d.ip,
        last_ip=d.last_ip,
        created_at=d.created_at,
        expires_at=d.expires_at,
        last_used_at=d.last_used_at,
    )


@router.get("", response_model=list[DeviceOut], dependencies=_MANAGE)
def list_devices(request: Request, identity: Identity = Depends(require_owner_session)):
    """I dispositivi collegati con un codice approvato da questo utente, dal più recente."""
    devices = [d for d in _devices(request).all() if d.sub == identity.sub]
    return [_out(d) for d in sorted(devices, key=lambda d: d.created_at, reverse=True)]


@router.delete("/{device_id}", status_code=204, dependencies=_MANAGE)
async def revoke_device(
    device_id: str, request: Request, identity: Identity = Depends(require_owner_session)
):
    """Scollega: da subito ogni richiesta con quel cookie è un 401, e i suoi WebSocket del
    telecomando si chiudono."""
    store = _devices(request)
    revoked = await run_in_threadpool(
        store.revoke, device_id, sub=identity.sub, by=identity.username or identity.sub
    )
    if not revoked:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Dispositivo non trovato")
    hub: RemoteHub = request.app.state.remote
    await hub.close_device(device_id)
    return Response(status_code=204)
