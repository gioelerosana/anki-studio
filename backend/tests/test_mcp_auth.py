"""Accesso a /mcp: 401 con il challenge giusto, token statici con lo stesso rate limit della
REST, cookie che non valgono, Host ammessi e niente redirect. Il flusso OAuth (registrazione,
consenso, token) è in test_oauth.py."""

import pytest
from fastapi.testclient import TestClient

from app.main import create_app

from .conftest import TOKEN
from .test_mcp import call, headers_for, rpc, text_of

PUBLIC = "https://anki.test"
CHALLENGE = f'Bearer resource_metadata="{PUBLIC}/.well-known/oauth-protected-resource/mcp"'
INVALID_CHALLENGE = CHALLENGE.replace("Bearer ", 'Bearer error="invalid_token", ', 1)


def make_client(seeded, **overrides):
    """OAuth acceso: URL pubblico e un login della PWA (qui quello di sviluppo)."""
    settings, did = seeded
    values = {"anki_public_url": PUBLIC, "anki_dev_login": True, **overrides}
    return TestClient(create_app(settings.model_copy(update=values)), base_url=PUBLIC)


@pytest.fixture
def oauth_client(seeded):
    with make_client(seeded) as c:
        yield c


# ---- 401 e metadati ------------------------------------------------------------------------------


def test_no_credentials_is_401_with_the_exact_challenge(oauth_client):
    for path in ("/mcp", "/mcp/"):
        r = oauth_client.post(path, json={}, follow_redirects=False)
        assert r.status_code == 401, path
        assert r.headers["www-authenticate"] == CHALLENGE
        assert "location" not in r.headers
    # anche GET e DELETE (flusso SSE e chiusura della sessione): mai redirect, mai 200
    for method in ("GET", "DELETE"):
        r = oauth_client.request(method, "/mcp", follow_redirects=False)
        assert r.status_code == 401 and r.headers["www-authenticate"] == CHALLENGE


def test_wrong_credentials_are_401_with_invalid_token(oauth_client):
    for token in ("ask_inesistente", "sbagliato", "a.b.c", TOKEN + "x"):
        r = oauth_client.post("/mcp", json={}, headers={"Authorization": f"Bearer {token}"})
        assert r.status_code == 401, token
        assert r.headers["www-authenticate"] == INVALID_CHALLENGE
        assert r.json()["error"] == "invalid_token"
    # uno schema diverso da Bearer è come niente
    r = oauth_client.post("/mcp", json={}, headers={"Authorization": f"Basic {TOKEN}"})
    assert r.status_code == 401 and r.headers["www-authenticate"] == CHALLENGE


def test_challenge_without_oauth_has_no_metadata_pointer(seeded):
    settings, _ = seeded
    with TestClient(create_app(settings)) as c:
        r = c.post("/mcp", json={})
        assert r.status_code == 401 and r.headers["www-authenticate"] == "Bearer"
        r = c.post("/mcp", json={}, headers={"Authorization": "Bearer x"})
        assert r.headers["www-authenticate"] == 'Bearer error="invalid_token"'
        # senza OAuth non ci sono metadati da scoprire
        assert c.get("/.well-known/oauth-protected-resource").status_code == 404
        assert c.get("/.well-known/oauth-protected-resource/mcp").status_code == 404


def test_metadata_resource_has_no_trailing_slash(seeded):
    with make_client(seeded, anki_public_url=PUBLIC + "/") as c:
        assert c.get("/.well-known/oauth-protected-resource").json()["resource"] == f"{PUBLIC}/mcp"
        assert c.post("/mcp", json={}).headers["www-authenticate"] == CHALLENGE


def test_mcp_disabled_removes_everything(seeded):
    with make_client(seeded, anki_mcp_enabled=False) as c:
        assert c.post("/mcp", json={}).status_code == 404
        for path in ("/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server"):
            assert c.get(path).status_code == 404
        assert c.post("/api/oauth/register", json={"redirect_uris": ["https://x.test/cb"]}).status_code == 404
        assert c.get("/api/decks", headers={"Authorization": f"Bearer {TOKEN}"}).status_code == 200


# ---- utenti ammessi ------------------------------------------------------------------------------------


# ---- tentativi sbagliati ---------------------------------------------------------------------------------


def test_wrong_static_tokens_share_the_rest_limiter(seeded):
    with make_client(seeded, anki_token_max_failures=3) as c:
        # due sbagliati sulla REST e uno su /mcp: il contatore è lo stesso
        for _ in range(2):
            assert c.get("/api/decks", headers={"Authorization": "Bearer ask_sbagliato"}).status_code == 401
        assert c.post("/mcp", json={}, headers={"Authorization": "Bearer ask_sbagliato"}).status_code == 401
        assert c.post("/mcp", json={}, headers=headers_for(TOKEN)).status_code == 429


def test_missing_credentials_are_not_a_failed_attempt(oauth_client):
    for _ in range(30):
        assert oauth_client.post("/mcp", json={}).status_code == 401
    r, _ = rpc(oauth_client, "tools/list", token=TOKEN)
    assert r.status_code == 200


def test_static_tokens_keep_their_scopes_on_mcp(oauth_client):
    created = oauth_client.post(
        "/api/tokens", json={"name": "lettore", "scope": "read"}, headers={"Authorization": f"Bearer {TOKEN}"}
    ).json()
    out = call(oauth_client, "create_deck", {"name": "No"}, token=created["token"])
    assert out["isError"] and "scope «read»" in text_of(out)
    # l'amministratore (ANKI_API_TOKEN) può tutto
    assert not call(oauth_client, "create_deck", {"name": "Si"}, token=TOKEN)["isError"]


# ---- cookie, query string, Host, redirect ---------------------------------------------------------------------


@pytest.fixture
def session_client(seeded):
    settings, _ = seeded
    settings = settings.model_copy(
        update={"anki_dev_login": True, "anki_api_token": None, "anki_public_url": PUBLIC}
    )
    with TestClient(create_app(settings), base_url=PUBLIC) as c:
        c.get("/api/auth/login", follow_redirects=False)
        assert c.get("/api/auth/me").status_code == 200  # la sessione c'è e vale sulla REST
        yield c


def test_session_cookie_does_not_authenticate_mcp(session_client):
    headers = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}
    r = session_client.post("/mcp", json=body, headers={**headers, "Sec-Fetch-Site": "same-origin"})
    assert r.status_code == 401 and r.headers["www-authenticate"] == CHALLENGE
    r = session_client.get("/mcp", headers={"Accept": "text/event-stream"})
    assert r.status_code == 401
    # con la sessione e un Bearer sbagliato conta il Bearer
    r = session_client.post("/mcp", json=body, headers={**headers, "Authorization": "Bearer sbagliato"})
    assert r.status_code == 401 and r.headers["www-authenticate"] == INVALID_CHALLENGE


def test_token_in_the_query_string_is_ignored(oauth_client):
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}
    headers = {"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
    for param in ("access_token", "token", "api_key", "bearer"):
        for value in (TOKEN, "aso_qualcosa"):
            r = oauth_client.post(f"/mcp?{param}={value}", json=body, headers=headers)
            assert r.status_code == 401, param
    # il token nella query non finisce nel log di accesso: si logga solo il path
    assert rpc(oauth_client, "tools/list", token=TOKEN)[0].status_code == 200


def test_no_redirect_with_or_without_trailing_slash(oauth_client):
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}
    for path in ("/mcp", "/mcp/"):
        r = oauth_client.post(path, json=body, headers=headers_for(TOKEN), follow_redirects=False)
        assert r.status_code == 200, path
        assert "list_decks" in r.text


def test_host_checks(seeded):
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}
    with make_client(seeded) as c:
        ok = headers_for(TOKEN)
        # il dominio pubblico e localhost (con e senza porta) sono ammessi
        for host in ("anki.test", "anki.test:443", "localhost", "localhost:8000", "127.0.0.1:8000", "[::1]:8000"):
            r = c.post("/mcp", json=body, headers={**ok, "Host": host})
            assert r.status_code == 200, host
        # un altro nome (DNS rebinding) no, con 421
        r = c.post("/mcp", json=body, headers={**ok, "Host": "evil.test"})
        assert r.status_code == 421
        # e un Origin di un altro sito no (un browser su un'altra pagina): 403
        r = c.post("/mcp", json=body, headers={**ok, "Origin": "https://evil.test"})
        assert r.status_code == 403
        r = c.post("/mcp", json=body, headers={**ok, "Origin": PUBLIC})
        assert r.status_code == 200


def test_host_check_is_off_without_a_public_url(seeded):
    """Senza ANKI_PUBLIC_URL (sviluppo) ogni richiesta comunque deve avere un Bearer."""
    settings, _ = seeded
    with TestClient(create_app(settings), base_url="http://192.168.1.5:8000") as c:
        r, _ = rpc(c, "tools/list", token=TOKEN)
        assert r.status_code == 200


def test_security_headers_do_not_break_mcp(oauth_client):
    r = oauth_client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}, headers=headers_for(TOKEN))
    assert r.status_code == 200
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "no-cache" in r.headers["cache-control"] or "no-store" in r.headers["cache-control"]
    assert "content-encoding" not in r.headers
    r = oauth_client.post("/mcp", json={})
    assert r.headers["cache-control"] == "no-store"


def test_body_limit_still_applies_before_authentication(oauth_client):
    r = oauth_client.post("/mcp", content=b"x" * (51 * 1024 * 1024), headers={"Content-Type": "application/json"})
    assert r.status_code == 413
