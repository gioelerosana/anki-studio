"""Accesso dai dispositivi senza tastiera (Smart TV) con un codice approvato dal telefono.

Il flusso, nell'ordine:

1. la TV chiede un collegamento (`POST /api/auth/pair`, anonimo) e riceve due valori: un
   **segreto** che tiene per sé e usa per chiedere com'è andata, e un **codice** breve che mostra
   a schermo (anche nel QR). Il segreto non compare mai a schermo né nel QR: chi fotografa la TV
   vede solo il codice, e il codice da solo non apre niente.
2. dal telefono, con una sessione OIDC già valida, l'utente inserisce il codice (o apre l'URL del
   QR), vede che dispositivo lo chiede (etichetta dallo User-Agent, IP) e approva o rifiuta.
3. la TV, al primo controllo dopo l'approvazione, consuma la richiesta (uso singolo) e riceve il
   cookie di una **sessione del dispositivo**: stessa identità di chi ha approvato, durata
   `ANKI_TV_SESSION_DAYS`, registrata sul server e quindi revocabile una per una.

Le richieste vivono solo in memoria (`PairingStore`): durano `PAIRING_TTL_S` e un riavvio le
chiude, che va bene. Le sessioni dei dispositivi invece stanno su disco (`DeviceStore`,
`<ANKI_DATA_DIR>/devices.json`, 0600, scrittura atomica come `tokens.json`), nei dati già
coperti dal backup: dopo un riavvio la TV resta collegata, e «Scollega» vale subito.

Il cookie della sessione del dispositivo è lo stesso cookie firmato delle sessioni OIDC, con in
più `sid`: un valore casuale di cui sul disco resta solo l'hash. Una sessione OIDC non ha `sid`
e resta stateless come prima; una con `sid` vale solo se lo store la conosce
(`security.read_session`).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import threading
import time
from dataclasses import asdict, dataclass, fields
from pathlib import Path
from typing import Literal

log = logging.getLogger(__name__)

# 2 minuti: il tempo di prendere il telefono e inquadrare. Più lungo allargherebbe la finestra
# per farsi approvare un codice altrui (phishing del QR).
PAIRING_TTL_S = 120
# Niente caratteri che sulla TV, da lontano, si confondono (0/O, 1/I/L, 2/Z, 5/S, 8/B, 6/G).
# 23^8 ≈ 7,8·10^10 combinazioni: con al massimo `MAX_OPEN` codici validi per 2 minuti e i
# tentativi sbagliati limitati per IP (e possibili solo da una sessione), indovinarne uno non è
# un'opzione.
CODE_ALPHABET = "ACDEFHJKMNPQRTUVWXY3479"
CODE_LENGTH = 8
# richieste in attesa: in tutto (l'app è di una persona) e per IP (una TV ne mostra una alla volta;
# qualcuna in più per i ricaricamenti della pagina e per più TV dietro lo stesso router)
MAX_OPEN = 20
MAX_OPEN_PER_IP = 5
# Le richieste decise possono restare fino alla scadenza per consegnare l'esito.
MAX_RETAINED = 2 * MAX_OPEN
# dispositivi collegati al massimo: ognuno è passato da un'approvazione, ma il file non deve
# crescere senza limite
MAX_DEVICES = 50
# `last_used_at` si aggiorna in memoria a ogni richiesta, su disco al massimo così spesso
_PERSIST_EVERY_S = 60
_UA_MAX = 256

PairingStatus = Literal["pending", "approved", "rejected", "expired"]


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def normalize_code(code: str) -> str:
    """Il codice come lo digita una persona: minuscole, trattini e spazi non contano."""
    return re.sub(r"[^A-Z0-9]", "", code.upper())


def device_label(user_agent: str) -> str:
    """Un nome leggibile per il telefono e per l'elenco dei dispositivi, dallo User-Agent.

    Solo un'indicazione per chi approva (lo User-Agent lo sceglie il client): l'elenco mostra
    anche l'IP e lo User-Agent intero."""
    ua = user_agent or ""
    if re.search(r"Web0S|webOS|NetCast", ua, re.I):
        return "TV LG (webOS)"
    if re.search(r"Tizen", ua, re.I) and re.search(r"TV|SMART-TV", ua, re.I):
        return "TV Samsung (Tizen)"
    if re.search(r"Android TV|GoogleTV|BRAVIA|AFT[A-Z]", ua):
        return "Android TV"
    if re.search(r"HbbTV", ua, re.I):
        return "TV (HbbTV)"
    if re.search(r"SmartTV|SMART-TV|\bTV\b", ua):
        return "Smart TV"
    if re.search(r"Android", ua):
        return "Browser Android"
    if re.search(r"iPhone|iPad", ua):
        return "Browser iOS"
    if re.search(r"Macintosh|Windows|Linux|CrOS", ua):
        return "Browser del computer"
    return "Dispositivo sconosciuto"


# ---- richieste di collegamento (in memoria) ---------------------------------------------------


class PairingFull(Exception):
    """Troppe richieste aperte (in tutto o da questo IP)."""


@dataclass
class PairingRequest:
    # pubblico, solo per i log: né il segreto né il codice finiscono nei log
    id: str
    secret_hash: str
    code: str
    created_at: float
    expires_at: float
    ip: str
    user_agent: str
    label: str
    status: Literal["pending", "approved", "rejected"] = "pending"
    # chi ha approvato: {"sub", "name", "username"}
    user: dict | None = None
    # la sessione emessa per questa richiesta (una sola): finché la richiesta non scade, lo
    # stesso segreto riceve di nuovo il cookie della STESSA sessione, se la prima risposta si è
    # persa per strada. Il `sid` in chiaro resta solo qui, in memoria, per al massimo il TTL.
    device_id: str | None = None
    sid: str | None = None

    @property
    def expires_in(self) -> int:
        return max(0, int(self.expires_at - time.time()))


class PairingStore:
    def __init__(self, ttl_s: float = PAIRING_TTL_S) -> None:
        self.ttl_s = ttl_s
        self._lock = threading.Lock()
        self._requests: list[PairingRequest] = []

    def _prune(self, now: float) -> None:
        keep = []
        for r in self._requests:
            if r.expires_at > now:
                keep.append(r)
            else:
                log.info(
                    "Collegamento scaduto",
                    extra={"pairing_id": r.id, "status": r.status, "client": r.ip},
                )
        self._requests = keep

    def create(self, ip: str, user_agent: str) -> tuple[PairingRequest, str]:
        """La richiesta e il segreto in chiaro (lo riceve solo la TV, qui resta l'hash)."""
        now = time.time()
        secret = secrets.token_urlsafe(32)
        user_agent = (user_agent or "")[:_UA_MAX]
        with self._lock:
            self._prune(now)
            # quelle già decise non contano: aspettano solo la scadenza (consegna ritentabile)
            pending = [r for r in self._requests if r.status == "pending"]
            if (
                len(self._requests) >= MAX_RETAINED
                or len(pending) >= MAX_OPEN
                or sum(1 for r in pending if r.ip == ip) >= MAX_OPEN_PER_IP
            ):
                raise PairingFull()
            existing = {r.code for r in self._requests}
            while True:
                code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))
                if code not in existing:
                    break
            req = PairingRequest(
                id=secrets.token_hex(4),
                secret_hash=_hash(secret),
                code=code,
                created_at=now,
                expires_at=now + self.ttl_s,
                ip=ip,
                user_agent=user_agent,
                label=device_label(user_agent),
            )
            self._requests.append(req)
        log.info(
            "Collegamento richiesto",
            extra={"pairing_id": req.id, "client": ip, "device": req.label},
        )
        return req, secret

    def _by_secret(self, secret: str) -> PairingRequest | None:
        digest = _hash(secret)
        found = None
        # a tempo costante su tutte le voci, come TokenStore.verify
        for r in self._requests:
            if hmac.compare_digest(r.secret_hash, digest):
                found = r
        return found

    def _by_code(self, code: str) -> PairingRequest | None:
        code = normalize_code(code)
        found = None
        for r in self._requests:
            if hmac.compare_digest(r.code.encode(), code.encode()) and r.status == "pending":
                found = r
        return found

    def poll(
        self, secret: str, devices: DeviceStore, days: float
    ) -> tuple[PairingStatus, PairingRequest | None, DeviceSession | None, str | None]:
        """Com'è andata, per la TV: stato, richiesta e, se approvata, la sessione del dispositivo
        con il suo `sid` in chiaro (per il cookie).

        Una richiesta approvata emette UNA sola sessione, alla prima domanda dopo l'approvazione
        (sotto il lock: due domande insieme non ne creano due). Fino alla scadenza della
        richiesta la stessa sessione si può ricevere di nuovo, a meno che nel frattempo non sia
        stata scollegata. Un rifiuto si comunica una volta e chiude la richiesta.
        Ordine dei lock: richieste → dispositivi, mai al contrario."""
        with self._lock:
            self._prune(time.time())
            req = self._by_secret(secret)
            if req is None:
                return "expired", None, None, None
            if req.status == "pending":
                return "pending", req, None, None
            if req.status == "rejected":
                self._requests.remove(req)
                return "rejected", req, None, None
            assert req.user is not None
            if req.device_id is None:
                device, sid = devices.create(
                    req.user, label=req.label, user_agent=req.user_agent, ip=req.ip, days=days
                )
                req.device_id, req.sid = device.id, sid
                return "approved", req, device, sid
            device = devices.get(req.device_id)
            if device is None or req.sid is None:
                # scollegata prima che la TV la ricevesse: la richiesta non vale più
                self._requests.remove(req)
                return "expired", None, None, None
            return "approved", req, device, req.sid

    def find(self, code: str) -> PairingRequest | None:
        """La richiesta in attesa con questo codice, o None (sbagliato, scaduto o già usato)."""
        with self._lock:
            self._prune(time.time())
            return self._by_code(code)

    def decide(
        self, code: str, request_id: str, user: dict | None, approver_ip: str
    ) -> PairingRequest | None:
        """Approva (`user` = chi approva) o rifiuta (`user` None). `request_id` è quello che il
        telefono ha visto nel lookup: la decisione vale per quella richiesta e non per un'altra
        che nel frattempo avesse lo stesso codice. None se il codice non è (più) in attesa: si
        decide una volta sola."""
        with self._lock:
            self._prune(time.time())
            req = self._by_code(code)
            if req is None or not hmac.compare_digest(req.id.encode(), request_id.encode()):
                return None
            req.status = "approved" if user is not None else "rejected"
            req.user = user
        log.info(
            "Collegamento approvato" if user is not None else "Collegamento rifiutato",
            extra={
                "pairing_id": req.id,
                "client": approver_ip,
                "device": req.label,
                "user": (user or {}).get("username") or (user or {}).get("sub"),
            },
        )
        return req

# ---- sessioni dei dispositivi (su disco) ------------------------------------------------------


class TooManyDevices(Exception):
    """`MAX_DEVICES` già collegati: prima se ne scollega uno."""


@dataclass
class DeviceSession:
    id: str
    sid_hash: str
    # identità di chi ha approvato: la sessione del dispositivo è "sua"
    sub: str
    name: str
    username: str | None
    label: str
    user_agent: str
    ip: str
    created_at: int
    expires_at: int
    last_used_at: int | None = None
    last_ip: str | None = None

    def expired(self, now: float) -> bool:
        return self.expires_at <= now


class DeviceStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()
        self._save_blocked = False
        self._persisted_at: dict[str, float] = {}
        self._devices: list[DeviceSession] = self._load()

    # ---- disco -------------------------------------------------------------

    def _load(self) -> list[DeviceSession]:
        try:
            raw = json.loads(self.path.read_text())
            known = {f.name for f in fields(DeviceSession)}
            devices = [
                DeviceSession(**{k: v for k, v in d.items() if k in known}) for d in raw["devices"]
            ]
        except FileNotFoundError:
            return []
        except (ValueError, TypeError, KeyError, AttributeError, OSError):
            self._set_aside()
            return []
        now = time.time()
        alive = [d for d in devices if not d.expired(now)]
        for d in devices:
            if d.expired(now):
                log.info("Sessione del dispositivo scaduta", extra={"device_id": d.id})
        if len(alive) != len(devices):
            try:
                self._save(alive)
            except OSError:
                log.warning("Impossibile salvare devices.json", exc_info=True)
        return alive

    def _set_aside(self) -> None:
        backup = self.path.with_name(f"{self.path.name}.bak-{time.strftime('%Y%m%d-%H%M%S')}")
        try:
            os.replace(self.path, backup)
            os.chmod(backup, 0o600)
        except OSError:
            log.error("devices.json non leggibile e non spostabile: non lo scrivo")
            self._save_blocked = True
        else:
            # ripartire vuoti scollega i dispositivi (la TV torna al codice): mai il contrario
            log.warning(
                "devices.json non leggibile: salvato come %s, dispositivi scollegati", backup.name
            )

    def _save(self, devices: list[DeviceSession] | None = None) -> None:
        """Scrive `devices` (default: quelli in memoria). Chi crea o scollega passa l'elenco
        nuovo e lo adotta solo se la scrittura riesce: una revoca che non arriva sul disco non
        deve sembrare fatta, e tornerebbe valida al riavvio."""
        if self._save_blocked:
            raise OSError("devices.json non leggibile: non lo sovrascrivo")
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump({"devices": [asdict(d) for d in (self._devices if devices is None else devices)]}, f)
        tmp.replace(self.path)

    # ---- gestione ----------------------------------------------------------

    def _prune(self, now: float) -> bool:
        gone = [d for d in self._devices if d.expired(now)]
        for d in gone:
            log.info("Sessione del dispositivo scaduta", extra={"device_id": d.id})
            self._persisted_at.pop(d.id, None)
        self._devices = [d for d in self._devices if not d.expired(now)]
        return bool(gone)

    def all(self) -> list[DeviceSession]:
        with self._lock:
            if self._prune(time.time()):
                self._try_save()
            return list(self._devices)

    def get(self, device_id: str) -> DeviceSession | None:
        with self._lock:
            now = time.time()
            return next((d for d in self._devices if d.id == device_id and not d.expired(now)), None)

    def full(self) -> bool:
        with self._lock:
            self._prune(time.time())
            return len(self._devices) >= MAX_DEVICES

    def create(
        self, user: dict, *, label: str, user_agent: str, ip: str, days: float
    ) -> tuple[DeviceSession, str]:
        """La sessione e il `sid` in chiaro, che va solo nel cookie firmato della TV."""
        sid = secrets.token_urlsafe(32)
        now = int(time.time())
        with self._lock:
            self._prune(now)
            if len(self._devices) >= MAX_DEVICES:
                raise TooManyDevices()
            device = DeviceSession(
                id=secrets.token_hex(6),
                sid_hash=_hash(sid),
                sub=str(user.get("sub") or ""),
                name=str(user.get("name") or ""),
                username=user.get("username"),
                label=label,
                user_agent=user_agent[:_UA_MAX],
                ip=ip,
                created_at=now,
                expires_at=now + max(1, int(days * 86400)),
                last_used_at=now,
                last_ip=ip,
            )
            devices = [*self._devices, device]
            self._save(devices)
            self._devices = devices
            self._persisted_at[device.id] = now
        log.info(
            "Dispositivo collegato",
            extra={"device_id": device.id, "device": label, "client": ip, "user": device.username or device.sub},
        )
        return device, sid

    def revoke(self, device_id: str, *, sub: str | None = None, by: str | None = None) -> bool:
        """Scollega. Con `sub`, solo un dispositivo di quell'utente (gli altri non esistono)."""
        with self._lock:
            gone = next((d for d in self._devices if d.id == device_id), None)
            if gone is None or (sub is not None and gone.sub != sub):
                return False
            devices = [d for d in self._devices if d.id != device_id]
            self._save(devices)
            self._devices = devices
            self._persisted_at.pop(device_id, None)
        log.info("Dispositivo scollegato", extra={"device_id": device_id, "by": by})
        return True

    # ---- verifica ----------------------------------------------------------

    def verify(self, sid: str, sub: str, ip: str | None = None) -> DeviceSession | None:
        """La sessione se `sid` è ancora collegato (non revocato né scaduto) ed è di `sub`.
        Confronto a tempo costante su tutte le voci."""
        digest = _hash(sid)
        now = time.time()
        found = None
        with self._lock:
            for d in self._devices:
                if hmac.compare_digest(d.sid_hash, digest):
                    found = d
            if found is None or found.expired(now) or not hmac.compare_digest(found.sub.encode(), sub.encode()):
                return None
            found.last_used_at = int(now)
            if ip:
                found.last_ip = ip
            if now - self._persisted_at.get(found.id, 0) >= _PERSIST_EVERY_S:
                self._persisted_at[found.id] = now
                self._try_save()
        return found

    def _try_save(self) -> None:
        try:
            self._save()
        except OSError:  # l'uso della sessione non deve fallire per un disco pieno
            log.warning("Impossibile salvare devices.json", exc_info=True)
