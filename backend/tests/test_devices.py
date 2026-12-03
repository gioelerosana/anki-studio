"""Collegamento di una Smart TV con un codice approvato dal telefono (app/devices.py)."""

import json
import os
import stat
from threading import Event

import pytest
from fastapi.testclient import TestClient
from starlette.concurrency import run_in_threadpool
from starlette.websockets import WebSocket, WebSocketDisconnect

from app.devices import CODE_ALPHABET, CODE_LENGTH, MAX_OPEN_PER_IP, device_label, normalize_code
from app.main import create_app
from app.security import SESSION_COOKIE

from .test_auth import _login, _settings, provider  # noqa: F401 - fixture

TV_UA = (
    "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/108.0.0.0 Safari/537.36 WebAppManager"
)


@pytest.fixture
def app(seeded, provider):  # noqa: F811
    return create_app(_settings(seeded))


@pytest.fixture
def phone(app, provider):  # noqa: F811
    with TestClient(app, base_url="https://anki.test") as c:
        _login(c, provider)
        assert c.get("/api/auth/me").status_code == 200
        yield c


@pytest.fixture
def tv(app, phone):
    # stessa app (il lifespan lo gestisce `phone`), cookie jar separato
    c = TestClient(app, base_url="https://anki.test", headers={"User-Agent": TV_UA})
    yield c


def _pair(tv: TestClient) -> dict:
    r = tv.post("/api/auth/pair")
    assert r.status_code == 200, r.text
    return r.json()


def _approve(phone: TestClient, code: str) -> dict:
    info = phone.post("/api/auth/pair/lookup", json={"code": code})
    assert info.status_code == 200, info.text
    r = phone.post(
        "/api/auth/pair/approve", json={"code": code, "request_id": info.json()["request_id"]}
    )
    assert r.status_code == 204, r.text
    return info.json()


def _connect(phone, tv) -> None:
    pairing = _pair(tv)
    _approve(phone, pairing["code"])
    r = tv.post("/api/auth/pair/poll", json={"secret": pairing["secret"]})
    assert r.json()["status"] == "approved"


def test_full_flow(phone, tv):
    assert tv.get("/api/auth/me").status_code == 401
    pairing = _pair(tv)
    code = pairing["code"]
    assert len(code) == CODE_LENGTH and set(code) <= set(CODE_ALPHABET)
    assert pairing["secret"] != code and code not in pairing["secret"]
    assert 0 < pairing["expires_in"] <= 120 and pairing["interval"] == 2

    poll = lambda: tv.post("/api/auth/pair/poll", json={"secret": pairing["secret"]})  # noqa: E731
    assert poll().json() == {"status": "pending", "user": None}

    # il telefono vede chi chiede di entrare; il codice si può scrivere minuscolo e col trattino
    info = phone.post("/api/auth/pair/lookup", json={"code": f"{code[:4].lower()}-{code[4:]}"})
    assert info.status_code == 200
    body = info.json()
    assert body["device"] == "TV LG (webOS)" and body["ip"] == "testclient"
    assert body["user_agent"] == TV_UA and body["expires_in"] > 0
    assert "secret" not in body and "code" not in body

    assert poll().json()["status"] == "pending"
    r = phone.post("/api/auth/pair/approve", json={"code": code, "request_id": body["request_id"]})
    assert r.status_code == 204

    r = poll()
    assert r.json() == {"status": "approved", "user": {"name": "Joe", "username": "joe", "device": True}}
    cookie = next(c for c in r.headers.get_list("set-cookie") if c.startswith(f"{SESSION_COOKIE}="))
    assert "HttpOnly" in cookie and "Secure" in cookie and "samesite=lax" in cookie.lower()
    max_age = int(cookie.split("Max-Age=")[1].split(";")[0])
    assert 89 * 86400 < max_age <= 90 * 86400

    assert tv.get("/api/auth/me").json() == {"name": "Joe", "username": "joe", "device": True}
    assert tv.get("/api/decks").status_code == 200
    # il cookie del telefono resta quello OIDC
    assert phone.get("/api/auth/me").json()["device"] is False

    # la risposta col cookie si può ricevere di nuovo (stessa sessione), finché la richiesta vale
    again = poll()
    assert again.json()["status"] == "approved"
    devices = phone.get("/api/devices").json()
    assert len(devices) == 1
    assert devices[0]["device"] == "TV LG (webOS)" and devices[0]["ip"] == "testclient"
    assert devices[0]["expires_at"] - devices[0]["created_at"] == 90 * 86400

    # il codice non vale più: una richiesta si approva una volta sola
    assert phone.post("/api/auth/pair/lookup", json={"code": code}).status_code == 404


def test_reject(phone, tv):
    pairing = _pair(tv)
    info = phone.post("/api/auth/pair/lookup", json={"code": pairing["code"]}).json()
    r = phone.post(
        "/api/auth/pair/reject", json={"code": pairing["code"], "request_id": info["request_id"]}
    )
    assert r.status_code == 204
    poll = lambda: tv.post("/api/auth/pair/poll", json={"secret": pairing["secret"]})  # noqa: E731
    r = poll()
    assert r.json()["status"] == "rejected" and SESSION_COOKIE not in r.headers.get("set-cookie", "")
    # comunicato una volta, poi la richiesta non esiste più
    assert poll().json()["status"] == "expired"
    assert tv.get("/api/auth/me").status_code == 401
    assert phone.get("/api/devices").json() == []


def test_decision_is_for_the_request_that_was_shown(phone, tv):
    pairing = _pair(tv)
    r = phone.post("/api/auth/pair/approve", json={"code": pairing["code"], "request_id": "altro"})
    assert r.status_code == 409
    assert tv.post("/api/auth/pair/poll", json={"secret": pairing["secret"]}).json()["status"] == "pending"


def test_expired_request(phone, tv, app):
    app.state.pairing.ttl_s = 0
    pairing = _pair(tv)
    assert phone.post("/api/auth/pair/lookup", json={"code": pairing["code"]}).status_code == 404
    assert tv.post("/api/auth/pair/poll", json={"secret": pairing["secret"]}).json()["status"] == "expired"


def test_unknown_secret_is_expired(tv, phone):
    r = tv.post("/api/auth/pair/poll", json={"secret": "x" * 43})
    assert r.json()["status"] == "expired"


def test_wrong_codes_are_limited(phone, tv):
    for bad in ["AAAA-AAAA", "0000-0000", "corto", "A" * 30]:
        r = phone.post("/api/auth/pair/lookup", json={"code": bad})
        assert r.status_code == 404 and r.json()["detail"] == "Codice non valido o scaduto"
    for _ in range(6):
        phone.post("/api/auth/pair/approve", json={"code": "AAAAAAAA", "request_id": "x"})
    # 10 tentativi sbagliati: anche il codice giusto ora aspetta
    pairing = _pair(tv)
    r = phone.post("/api/auth/pair/lookup", json={"code": pairing["code"]})
    assert r.status_code == 429 and "Retry-After" in r.headers


def test_open_requests_per_ip(tv, phone):
    for _ in range(MAX_OPEN_PER_IP):
        _pair(tv)
    r = tv.post("/api/auth/pair")
    assert r.status_code == 429


def test_creation_rate_limit(tv, phone, app):
    app.state.pairing.ttl_s = 0  # le richieste scadono subito: conta solo il limite per IP
    for _ in range(10):
        _pair(tv)
    assert tv.post("/api/auth/pair").status_code == 429


def test_tv_routes_check_the_origin(tv, phone):
    r = tv.post("/api/auth/pair", headers={"Sec-Fetch-Site": "same-site"})
    assert r.status_code == 403
    pairing = _pair(tv)
    r = tv.post(
        "/api/auth/pair/poll",
        json={"secret": pairing["secret"]},
        headers={"Origin": "https://altro.jshep.xyz"},
    )
    assert r.status_code == 403
    assert tv.post("/api/auth/pair", headers={"Origin": "https://anki.test"}).status_code == 200


def test_only_a_person_can_approve(app, phone, tv):
    pairing = _pair(tv)
    # anonimo
    anon = TestClient(app, base_url="https://anki.test")
    assert anon.post("/api/auth/pair/lookup", json={"code": pairing["code"]}).status_code == 401
    # ANKI_API_TOKEN e token degli agenti: no
    admin = TestClient(app, base_url="https://anki.test")
    created = phone.post("/api/tokens", json={"name": "claude", "scope": "write"}).json()
    agent = {"Authorization": f"Bearer {created['token']}"}
    r = admin.post("/api/auth/pair/lookup", json={"code": pairing["code"]}, headers=agent)
    assert r.status_code == 403
    assert admin.get("/api/devices", headers=agent).status_code == 403
    # CSRF: dal telefono ma da un'altra origine
    r = phone.post(
        "/api/auth/pair/lookup", json={"code": pairing["code"]}, headers={"Sec-Fetch-Site": "same-site"}
    )
    assert r.status_code == 403


def test_admin_token_cannot_approve(seeded, provider):  # noqa: F811
    settings = _settings(seeded, anki_api_token="token-amministratore-abcdef")
    with TestClient(create_app(settings), base_url="https://anki.test") as c:
        tv = TestClient(c.app, base_url="https://anki.test", headers={"User-Agent": TV_UA})
        pairing = _pair(tv)
        h = {"Authorization": "Bearer token-amministratore-abcdef"}
        assert c.post("/api/auth/pair/lookup", json={"code": pairing["code"]}, headers=h).status_code == 403
        assert c.get("/api/devices", headers=h).status_code == 403


def test_device_session_limits(phone, tv):
    _connect(phone, tv)
    other = _pair(TestClient(tv.app, base_url="https://anki.test", headers={"User-Agent": "altra"}))
    # una TV non approva altre TV, non gestisce i dispositivi né i token, né le credenziali AnkiWeb
    assert tv.post("/api/auth/pair/lookup", json={"code": other["code"]}).status_code == 403
    assert tv.get("/api/devices").status_code == 403
    assert tv.get("/api/tokens").status_code == 403
    assert tv.post("/api/tokens", json={"name": "furbo", "scope": "write"}).status_code == 403
    assert tv.post("/api/sync/full", json={"direction": "download"}).status_code == 403
    assert tv.post("/api/sync/logout").status_code == 403
    # lo studio sì
    deck = tv.get("/api/decks").json()[0]["id"]
    assert tv.get(f"/api/decks/{deck}/study").status_code == 200


def test_revoke(phone, tv):
    _connect(phone, tv)
    device = phone.get("/api/devices").json()[0]
    assert phone.delete(f"/api/devices/{device['id']}").status_code == 204
    assert tv.get("/api/auth/me").status_code == 401
    assert tv.get("/api/decks").status_code == 401
    assert phone.get("/api/devices").json() == []
    assert phone.delete(f"/api/devices/{device['id']}").status_code == 404
    # il telefono resta collegato
    assert phone.get("/api/auth/me").status_code == 200


def test_revoke_closes_the_remote_websocket(phone, tv):
    _connect(phone, tv)
    device = phone.get("/api/devices").json()[0]
    # il client di test apre i WebSocket su ws://testserver: il cookie (di anki.test) va a mano
    cookie = {"Cookie": f"{SESSION_COOKIE}={tv.cookies.get(SESSION_COOKIE)}"}
    with tv.websocket_connect("/api/remote?role=remote", headers=cookie) as ws:
        assert ws.receive_json()["type"] == "state"
        assert phone.delete(f"/api/devices/{device['id']}").status_code == 204
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 4401


def test_revoke_during_websocket_accept(phone, tv, monkeypatch):
    _connect(phone, tv)
    device = phone.get("/api/devices").json()[0]
    cookie = {"Cookie": f"{SESSION_COOKIE}={tv.cookies.get(SESSION_COOKIE)}"}
    accepted = Event()
    resume = Event()
    original_accept = WebSocket.accept

    async def pause_accept(ws, *args, **kwargs):
        await original_accept(ws, *args, **kwargs)
        accepted.set()
        assert await run_in_threadpool(resume.wait, 5)

    monkeypatch.setattr(WebSocket, "accept", pause_accept)
    with phone.websocket_connect("/api/remote?role=remote", headers=cookie) as ws:
        try:
            assert accepted.wait(5)
            assert phone.delete(f"/api/devices/{device['id']}").status_code == 204
        finally:
            resume.set()
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 4401
        assert not phone.app.state.remote.remotes


def test_tv_logout_revokes_only_itself(phone, tv):
    _connect(phone, tv)
    owner_cookie = {"Cookie": f"{SESSION_COOKIE}={phone.cookies.get(SESSION_COOKIE)}"}
    cookie = {"Cookie": f"{SESSION_COOKIE}={tv.cookies.get(SESSION_COOKIE)}"}
    with phone.websocket_connect("/api/remote?role=remote", headers=cookie) as ws:
        assert ws.receive_json()["type"] == "state"
        r = phone.post("/api/auth/logout", headers=cookie)
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 4401
    # niente logout di Authentik: quella sessione è del telefono
    assert r.status_code == 200 and r.json() == {"logout_url": None}
    assert tv.get("/api/auth/me").status_code == 401
    assert phone.get("/api/devices", headers=owner_cookie).json() == []
    assert phone.get("/api/auth/me", headers=owner_cookie).status_code == 200


def test_forged_or_stale_device_cookies(phone, tv, app):
    signer = app.state.signer

    def me_with(value: str) -> int:
        return tv.get("/api/auth/me", headers={"Cookie": f"{SESSION_COOKIE}={value}"}).status_code

    assert me_with(signer.dumps("device", {"sub": "hash-utente", "sid": "inventato"}, 600)) == 401
    _connect(phone, tv)
    value = tv.cookies.get(SESSION_COOKIE)
    tv.cookies.clear()
    assert me_with(value) == 200
    # il sid giusto con un altro utente non vale
    payload = signer.loads("device", value)
    assert me_with(signer.dumps("device", {**payload, "sub": "altro"}, 600)) == 401
    # un cookie di un dispositivo non vale come sessione OIDC (rollback a una versione precedente)
    assert signer.loads("session", value) is None


def test_devices_survive_restart(seeded, provider):  # noqa: F811
    settings = _settings(seeded)
    with TestClient(create_app(settings), base_url="https://anki.test") as phone:
        _login(phone, provider)
        tv = TestClient(phone.app, base_url="https://anki.test", headers={"User-Agent": TV_UA})
        _connect(phone, tv)
        cookie = tv.cookies.get(SESSION_COOKIE)
    path = settings.devices_path
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    stored = json.loads(path.read_text())["devices"][0]
    # sul disco solo l'hash del sid
    assert "sid" not in stored and len(stored["sid_hash"]) == 64

    with TestClient(create_app(settings), base_url="https://anki.test") as again:
        again.cookies.set(SESSION_COOKIE, cookie)
        assert again.get("/api/auth/me").json()["device"] is True


def test_unreadable_devices_file_is_set_aside(seeded, provider):  # noqa: F811
    settings = _settings(seeded)
    settings.devices_path.write_text("{non json")
    with TestClient(create_app(settings), base_url="https://anki.test") as c:
        assert c.app.state.devices.all() == []
    assert any(p.name.startswith("devices.json.bak-") for p in settings.anki_data_dir.iterdir())


def test_pairing_can_be_turned_off(seeded, provider):  # noqa: F811
    settings = _settings(seeded, anki_pairing_enabled=False)
    with TestClient(create_app(settings), base_url="https://anki.test") as c:
        assert c.post("/api/auth/pair").status_code == 404


@pytest.mark.parametrize(
    ("ua", "label"),
    [
        (TV_UA, "TV LG (webOS)"),
        ("Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.0) AppleWebKit/537.36 SamsungBrowser/4.0 TV Safari/537.36", "TV Samsung (Tizen)"),
        ("Mozilla/5.0 (Linux; Android 12; BRAVIA 4K VH2 Build/STT1.211025.001)", "Android TV"),
        ("Opera/9.80 (Linux mips; U; HbbTV/1.1.1 (; Philips; ; ; ; ) CE-HTML/1.0)", "TV (HbbTV)"),
        ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", "Browser iOS"),
        ("", "Dispositivo sconosciuto"),
    ],
)
def test_device_label(ua, label):
    assert device_label(ua) == label


def test_normalize_code():
    assert normalize_code(" acde-fh79 ") == "ACDEFH79"
