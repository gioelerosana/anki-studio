"""Authorization server di /mcp (app/oauth.py): scoperta, registrazione dinamica, consenso nella
PWA, codice con PKCE, refresh con rotazione, revoca, persistenza e identità su /mcp."""

import base64
import hashlib
import secrets
import time
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from app.main import create_app

from .conftest import TOKEN
from .test_mcp import call, note_args, rpc

PUBLIC = "https://anki.test"
CALLBACK = "https://claude.ai/api/mcp/auth_callback"


def make_client(seeded, **overrides):
    settings, _ = seeded
    values = {"anki_public_url": PUBLIC, "anki_dev_login": True, **overrides}
    return TestClient(create_app(settings.model_copy(update=values)), base_url=PUBLIC)


@pytest.fixture
def c(seeded):
    with make_client(seeded) as client:
        # la sessione della PWA con cui si approva (login di sviluppo)
        client.get("/api/auth/login", follow_redirects=False)
        yield client


def pkce():
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


def register(client, name="Claude", uris=(CALLBACK,), **extra):
    r = client.post("/api/oauth/register", json={"client_name": name, "redirect_uris": list(uris), **extra})
    assert r.status_code == 201, r.text
    return r.json()["client_id"]


def authorize(client, client_id, challenge, **params):
    query = {
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": CALLBACK,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "state": "st-123",
        "resource": f"{PUBLIC}/mcp",
        **params,
    }
    query = {k: v for k, v in query.items() if v is not None}
    return client.get("/api/oauth/authorize", params=query, follow_redirects=False)


def request_id(response) -> str:
    assert response.status_code == 302, response.text
    location = response.headers["location"]
    assert location.startswith("/?oauth#/authorize?"), location
    return parse_qs(location.split("#/authorize?", 1)[1])["request"][0]


def pwa_error(response) -> str:
    """Gli errori di authorize portano nella PWA, mai al client."""
    assert response.status_code == 302, response.text
    location = response.headers["location"]
    assert location.startswith("/?oauth#/authorize?error="), location
    return parse_qs(location.split("#/authorize?", 1)[1])["error"][0]


def callback_params(url: str) -> dict[str, str]:
    assert url.startswith(CALLBACK + "?"), url
    return {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}


def approve(client, rid):
    r = client.post(f"/api/oauth/requests/{rid}/approve")
    assert r.status_code == 200, r.text
    return callback_params(r.json()["redirect_to"])


def exchange(client, client_id, code, verifier, **extra):
    data = {
        "grant_type": "authorization_code",
        "client_id": client_id,
        "code": code,
        "redirect_uri": CALLBACK,
        "code_verifier": verifier,
        "resource": f"{PUBLIC}/mcp",
        **extra,
    }
    return client.post("/api/oauth/token", data={k: v for k, v in data.items() if v is not None})


def refresh(client, client_id, token):
    return client.post(
        "/api/oauth/token", data={"grant_type": "refresh_token", "client_id": client_id, "refresh_token": token}
    )


def connect(client, name="Claude"):
    """Il collegamento completo, come lo fa Claude: client_id e risposta del token endpoint."""
    client_id = register(client, name)
    verifier, challenge = pkce()
    params = approve(client, request_id(authorize(client, client_id, challenge)))
    r = exchange(client, client_id, params["code"], verifier)
    assert r.status_code == 200, r.text
    return client_id, r.json()


# ---- scoperta ------------------------------------------------------------------------------------


def test_metadata(c):
    for path in ("/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"):
        r = c.get(path)
        assert r.status_code == 200 and r.headers["access-control-allow-origin"] == "*"
        assert r.json()["resource"] == f"{PUBLIC}/mcp"
        assert r.json()["authorization_servers"] == [PUBLIC]
    meta = c.get("/.well-known/oauth-authorization-server").json()
    assert meta["issuer"] == PUBLIC
    assert meta["authorization_endpoint"] == f"{PUBLIC}/api/oauth/authorize"
    assert meta["token_endpoint"] == f"{PUBLIC}/api/oauth/token"
    assert meta["registration_endpoint"] == f"{PUBLIC}/api/oauth/register"
    assert meta["code_challenge_methods_supported"] == ["S256"]
    assert meta["token_endpoint_auth_methods_supported"] == ["none", "client_secret_post", "client_secret_basic"]
    # niente Authentik di mezzo: il challenge di /mcp porta ai nostri metadati
    r = c.post("/mcp", json={}, headers={"Authorization": ""})
    assert r.status_code == 401
    assert r.headers["www-authenticate"] == f'Bearer resource_metadata="{PUBLIC}/.well-known/oauth-protected-resource/mcp"'


def test_oauth_needs_public_url_and_a_login(seeded):
    settings, _ = seeded
    for overrides in ({"anki_dev_login": True}, {"anki_public_url": PUBLIC}, {"anki_public_url": PUBLIC, "anki_dev_login": True, "anki_mcp_oauth": False}):
        with TestClient(create_app(settings.model_copy(update=overrides))) as client:
            assert client.get("/.well-known/oauth-authorization-server").status_code == 404, overrides
            assert client.post("/api/oauth/token", data={}).status_code == 404
            assert client.post("/mcp", json={}).headers["www-authenticate"] == "Bearer"


# ---- registrazione -------------------------------------------------------------------------------


def test_register_public_client(c):
    r = c.post(
        "/api/oauth/register",
        json={"client_name": "  Claude  ", "redirect_uris": [CALLBACK], "token_endpoint_auth_method": "none"},
    )
    assert r.status_code == 201
    body = r.json()
    assert body["client_name"] == "Claude" and body["redirect_uris"] == [CALLBACK]
    # client pubblico: nessun secret
    assert body["token_endpoint_auth_method"] == "none" and "client_secret" not in body
    assert r.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    "uris",
    [
        [],
        ["http://evil.test/cb"],
        ["https://x.test/cb#frag"],
        ["javascript:alert(1)"],
        ["https://user:pw@x.test/cb"],
        ["/relativo"],
        "https://x.test/cb",
    ],
)
def test_register_rejects_bad_redirect_uris(c, uris):
    r = c.post("/api/oauth/register", json={"redirect_uris": uris})
    assert r.status_code == 400 and r.json()["error"] == "invalid_redirect_uri"


def test_register_accepts_loopback_for_native_clients(c):
    for uri in ("http://localhost:33418/callback", "http://127.0.0.1:9/cb"):
        assert c.post("/api/oauth/register", json={"redirect_uris": [uri]}).status_code == 201


def test_register_rejects_other_grant_types_and_bad_json(c):
    r = c.post("/api/oauth/register", json={"redirect_uris": [CALLBACK], "grant_types": ["client_credentials"]})
    assert r.status_code == 400 and r.json()["error"] == "invalid_client_metadata"
    r = c.post("/api/oauth/register", content=b"non json", headers={"Content-Type": "application/json"})
    assert r.status_code == 400


def test_register_is_rate_limited(c):
    for _ in range(30):
        c.post("/api/oauth/register", json={"redirect_uris": [CALLBACK]})
    assert c.post("/api/oauth/register", json={"redirect_uris": [CALLBACK]}).status_code == 429


# ---- autorizzazione e consenso ----------------------------------------------------------------------


def test_full_flow_and_identity_on_mcp(c):
    client_id, tokens = connect(c)
    assert tokens["token_type"] == "Bearer" and tokens["expires_in"] == 3600
    assert tokens["access_token"].startswith("aso_") and tokens["refresh_token"].startswith("asr_")
    token = tokens["access_token"]
    r, msg = rpc(c, "tools/list", token=token)
    assert r.status_code == 200 and len(msg["result"]["tools"]) == 12
    # le note di Claude hanno il tag agent::claude, come prima con Authentik
    out = call(c, "add_notes", {"notes": [note_args("oauth", external_id="o-1")]}, token=token)["structuredContent"]
    note = call(c, "get_note", {"note_id": out["results"][0]["note_id"]}, token=token)["structuredContent"]
    assert set(note["tags"]) == {"agent::claude", "ext::o-1"}
    ops = call(c, "list_operations", token=token)["structuredContent"]["operations"]
    assert ops[0]["agent"] == "claude"
    # vale come un token `write`: non modifica le note degli altri
    seed = call(c, "search_notes", {"query": "ser"}, token=token)["structuredContent"]["notes"][0]["id"]
    assert call(c, "update_note", {"note_id": seed, "fields": {"Back": "x"}}, token=token)["isError"]
    # e non esiste sulla REST
    assert c.get("/api/decks", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_consent_shows_who_asks(c):
    client_id = register(c, "Claude")
    _, challenge = pkce()
    rid = request_id(authorize(c, client_id, challenge))
    info = c.get(f"/api/oauth/requests/{rid}").json()
    assert info["client_name"] == "Claude" and info["redirect_host"] == "claude.ai"
    assert info["redirect_uri"] == CALLBACK and info["agent"] == "claude" and info["expires_in"] > 500


def test_approve_returns_code_state_and_iss_once(c):
    client_id = register(c)
    _, challenge = pkce()
    rid = request_id(authorize(c, client_id, challenge))
    params = approve(c, rid)
    assert params["state"] == "st-123" and params["iss"] == PUBLIC and params["code"]
    # la richiesta è monouso
    assert c.post(f"/api/oauth/requests/{rid}/approve").status_code == 404
    assert c.get(f"/api/oauth/requests/{rid}").status_code == 404


def test_reject_returns_access_denied(c):
    client_id = register(c)
    _, challenge = pkce()
    rid = request_id(authorize(c, client_id, challenge))
    r = c.post(f"/api/oauth/requests/{rid}/reject")
    params = callback_params(r.json()["redirect_to"])
    assert params["error"] == "access_denied" and params["state"] == "st-123"


def test_unknown_client_or_redirect_never_redirects_to_it(c):
    client_id = register(c)
    _, challenge = pkce()
    assert pwa_error(authorize(c, "sconosciuto", challenge)) == "invalid_client"
    assert pwa_error(authorize(c, client_id, challenge, redirect_uri="https://evil.test/cb")) == "invalid_redirect_uri"


@pytest.mark.parametrize(
    "params, error",
    [
        ({"response_type": "token"}, "unsupported_response_type"),
        ({"code_challenge": None}, "invalid_pkce"),
        ({"code_challenge": "corto"}, "invalid_pkce"),
        ({"code_challenge_method": "plain"}, "invalid_pkce"),
        ({"resource": "https://altro.test/mcp"}, "invalid_target"),
        ({"state": "x" * 3000}, "invalid_request"),
    ],
)
def test_authorize_errors_stay_in_the_pwa(c, params, error):
    """Anche con client e redirect_uri validi: la registrazione è aperta, e rimandare l'errore
    al client farebbe di authorize un open redirect verso qualunque URL registrato."""
    client_id = register(c)
    _, challenge = pkce()
    assert pwa_error(authorize(c, client_id, challenge, **params)) == error


def test_repeated_parameters_are_refused(c):
    client_id = register(c)
    _, challenge = pkce()
    query = f"response_type=code&client_id={client_id}&redirect_uri={CALLBACK}&code_challenge={challenge}&code_challenge_method=S256&state=a&state=b"
    r = c.get(f"/api/oauth/authorize?{query}", follow_redirects=False)
    assert pwa_error(r) == "invalid_request"


def test_resource_is_optional_and_trailing_slash_is_tolerated(c):
    client_id = register(c)
    verifier, challenge = pkce()
    params = approve(c, request_id(authorize(c, client_id, challenge, resource=None)))
    assert exchange(c, client_id, params["code"], verifier, resource=f"{PUBLIC}/mcp/").status_code == 200


def test_consent_needs_a_person_session(c):
    client_id = register(c)
    _, challenge = pkce()
    rid = request_id(authorize(c, client_id, challenge))
    # un agente con un token non approva niente, nemmeno l'amministratore
    r = c.post(f"/api/oauth/requests/{rid}/approve", headers={"Authorization": f"Bearer {TOKEN}"})
    assert r.status_code == 403
    # senza sessione: 401
    saved = dict(c.cookies)
    c.cookies.clear()
    assert c.post(f"/api/oauth/requests/{rid}/approve").status_code == 401
    c.cookies.update(saved)
    # da un'altra origine: 403 (CSRF)
    r = c.post(f"/api/oauth/requests/{rid}/approve", headers={"Origin": "https://evil.test"})
    assert r.status_code == 403
    # la richiesta non è stata consumata da nessuno di questi
    assert c.get(f"/api/oauth/requests/{rid}").status_code == 200


# ---- token endpoint ------------------------------------------------------------------------------


def test_code_needs_the_right_verifier_client_and_redirect(c):
    client_id = register(c)
    other = register(c, "Altro")
    verifier, challenge = pkce()
    for who, wrong in (
        (client_id, {"code_verifier": pkce()[0]}),
        (other, {}),
        (client_id, {"redirect_uri": "https://claude.ai/altro"}),
    ):
        params = approve(c, request_id(authorize(c, client_id, challenge)))
        r = exchange(c, who, params["code"], verifier, **wrong)
        assert r.status_code == 400 and r.json()["error"] == "invalid_grant", wrong
        # il codice è bruciato anche dal tentativo sbagliato
        assert exchange(c, client_id, params["code"], verifier).status_code == 400


def test_code_is_single_use(c):
    client_id = register(c)
    verifier, challenge = pkce()
    params = approve(c, request_id(authorize(c, client_id, challenge)))
    assert exchange(c, client_id, params["code"], verifier).status_code == 200
    assert exchange(c, client_id, params["code"], verifier).json()["error"] == "invalid_grant"


def test_token_endpoint_errors(c):
    client_id = register(c)
    assert c.post("/api/oauth/token", data={"grant_type": "password", "client_id": client_id}).json()["error"] == "unsupported_grant_type"
    r = c.post("/api/oauth/token", data={"grant_type": "authorization_code", "client_id": "nessuno"})
    assert r.status_code == 401 and r.json()["error"] == "invalid_client"
    r = c.post("/api/oauth/token", json={"grant_type": "authorization_code"})
    assert r.status_code == 400 and r.json()["error"] == "invalid_request"
    r = exchange(c, client_id, "x", pkce()[0], resource="https://altro.test/mcp")
    assert r.json()["error"] == "invalid_target"


def test_refresh_rotates_and_detects_reuse(c):
    client_id, tokens = connect(c)
    first = tokens["refresh_token"]
    r = refresh(c, client_id, first)
    assert r.status_code == 200
    second = r.json()
    assert second["refresh_token"] != first and second["access_token"] != tokens["access_token"]
    # il nuovo access token funziona, e anche quello di prima finché non scade
    assert rpc(c, "tools/list", token=second["access_token"])[0].status_code == 200
    third = refresh(c, client_id, second["refresh_token"]).json()
    # il primo refresh token, ruotato due volte: riuso → il collegamento si chiude
    r = refresh(c, client_id, first)
    assert r.status_code == 400 and r.json()["error"] == "invalid_grant"
    assert rpc(c, "tools/list", token=third["access_token"])[0].status_code == 401
    assert refresh(c, client_id, third["refresh_token"]).status_code == 400


def test_lost_refresh_response_is_retried_within_the_grace(c):
    client_id, tokens = connect(c)
    refresh(c, client_id, tokens["refresh_token"])  # risposta "persa"
    r = refresh(c, client_id, tokens["refresh_token"])
    assert r.status_code == 200
    assert rpc(c, "tools/list", token=r.json()["access_token"])[0].status_code == 200
    assert refresh(c, client_id, r.json()["refresh_token"]).status_code == 200


def test_refresh_from_another_client_is_refused(c):
    client_id, tokens = connect(c)
    other = register(c, "Altro")
    assert refresh(c, other, tokens["refresh_token"]).json()["error"] == "invalid_grant"
    assert refresh(c, client_id, tokens["refresh_token"]).status_code == 200


def test_expired_access_token_is_401_and_not_a_failed_attempt(seeded):
    with make_client(seeded, anki_token_max_failures=2) as c:
        c.get("/api/auth/login", follow_redirects=False)
        client_id, tokens = connect(c)
        store = c.app.state.oauth
        for grant in store._grants.values():
            grant.access = {h: int(time.time()) - 1 for h in grant.access}
        for _ in range(5):
            r = c.post("/mcp", json={}, headers={"Authorization": f"Bearer {tokens['access_token']}"})
            assert r.status_code == 401 and 'error="invalid_token"' in r.headers["www-authenticate"]
        # nessun blocco per IP: gli altri agenti continuano a entrare
        assert rpc(c, "tools/list", token=TOKEN)[0].status_code == 200
        new = refresh(c, client_id, tokens["refresh_token"]).json()
        assert rpc(c, "tools/list", token=new["access_token"])[0].status_code == 200


def test_oauth_tokens_skip_the_ip_block(seeded):
    with make_client(seeded, anki_token_max_failures=2) as c:
        c.get("/api/auth/login", follow_redirects=False)
        _, tokens = connect(c)
        for _ in range(3):
            c.post("/mcp", json={}, headers={"Authorization": "Bearer ask_sbagliato"})
        assert rpc(c, "tools/list", token=TOKEN)[0].status_code == 429
        assert rpc(c, "tools/list", token=tokens["access_token"])[0].status_code == 200


# ---- revoca e app collegate --------------------------------------------------------------------------


def test_grants_list_and_revoke_from_the_pwa(c):
    _, tokens = connect(c)
    grants = c.get("/api/oauth/grants").json()
    assert len(grants) == 1 and grants[0]["client_name"] == "Claude" and grants[0]["agent"] == "claude"
    assert grants[0]["username"] == "Sviluppo"  # chi ha approvato (la sessione di sviluppo)
    # un agente non vede né revoca i collegamenti
    assert c.get("/api/oauth/grants", headers={"Authorization": f"Bearer {TOKEN}"}).status_code == 403
    assert c.delete(f"/api/oauth/grants/{grants[0]['id']}").status_code == 204
    assert rpc(c, "tools/list", token=tokens["access_token"])[0].status_code == 401
    assert c.get("/api/oauth/grants").json() == []
    assert c.delete(f"/api/oauth/grants/{grants[0]['id']}").status_code == 404


def test_revocation_endpoint(c):
    client_id, tokens = connect(c)
    # un access token revoca solo se stesso
    assert c.post("/api/oauth/revoke", data={"token": tokens["access_token"]}).status_code == 200
    assert rpc(c, "tools/list", token=tokens["access_token"])[0].status_code == 401
    # il refresh token chiude il collegamento
    assert c.post("/api/oauth/revoke", data={"token": tokens["refresh_token"]}).status_code == 200
    assert refresh(c, client_id, tokens["refresh_token"]).status_code == 400
    # un token sconosciuto: 200 lo stesso (RFC 7009)
    assert c.post("/api/oauth/revoke", data={"token": "boh"}).status_code == 200
    # senza token: errore (§2.2.1)
    r = c.post("/api/oauth/revoke", data={"token_type_hint": "access_token"})
    assert r.status_code == 400 and r.json()["error"] == "invalid_request"


def test_revocation_with_another_client_id_does_nothing(c):
    client_id, tokens = connect(c)
    other = register(c, "Altro")
    assert c.post("/api/oauth/revoke", data={"token": tokens["refresh_token"], "client_id": other}).status_code == 200
    assert refresh(c, client_id, tokens["refresh_token"]).status_code == 200


def test_connection_survives_a_restart(seeded):
    with make_client(seeded) as c:
        c.get("/api/auth/login", follow_redirects=False)
        client_id, tokens = connect(c)
    with make_client(seeded) as c:
        assert rpc(c, "tools/list", token=tokens["access_token"])[0].status_code == 200
        assert refresh(c, client_id, tokens["refresh_token"]).status_code == 200
    stored = (seeded[0].anki_data_dir / "oauth.json").read_text()
    # su disco solo hash
    assert tokens["access_token"] not in stored and tokens["refresh_token"] not in stored
    assert oct((seeded[0].anki_data_dir / "oauth.json").stat().st_mode & 0o777) == "0o600"


# ---- nome dell'agente ---------------------------------------------------------------------------------


def test_agent_name_never_takes_over_a_token(c):
    """Un client che si chiama come un token `ask_…` non ne eredita le note."""
    created = c.post("/api/tokens", json={"name": "claude"}).json()
    note = call(c, "add_notes", {"notes": [note_args("del token")]}, token=created["token"])["structuredContent"]
    nid = note["results"][0]["note_id"]
    _, tokens = connect(c, "Claude")
    assert c.get("/api/oauth/grants").json()[0]["agent"] == "claude-app"
    out = call(c, "update_note", {"note_id": nid, "fields": {"Back": "rubato"}}, token=tokens["access_token"])
    assert out["isError"]
    # e un token nuovo non prende il nome di un'app collegata
    assert c.post("/api/tokens", json={"name": "Claude App"}).status_code == 409


def test_client_without_a_name_is_oauth(c):
    client_id = c.post("/api/oauth/register", json={"redirect_uris": [CALLBACK]}).json()["client_id"]
    _, challenge = pkce()
    rid = request_id(authorize(c, client_id, challenge))
    assert c.get(f"/api/oauth/requests/{rid}").json()["agent"] == "oauth"


def test_agent_suffix_skips_names_already_taken(c):
    for name in ("claude", "claude app"):
        assert c.post("/api/tokens", json={"name": name}).status_code == 201
    connect(c, "Claude")
    assert c.get("/api/oauth/grants").json()[0]["agent"] == "claude-app-2"


def test_token_cannot_take_the_name_of_an_approved_code(c):
    """Fra approvazione e scambio del codice il nome è già preso: un token creato in mezzo non
    deve ereditare le note dell'app."""
    client_id = register(c, "Hermes")
    _, challenge = pkce()
    approve(c, request_id(authorize(c, client_id, challenge)))
    assert c.post("/api/tokens", json={"name": "hermes"}).status_code == 409


# ---- correzioni della revisione ------------------------------------------------------------------


def test_authorize_redirect_loads_the_shell_from_the_network(c):
    """`/?oauth`: i service worker vecchi servono dalla cache solo `/` senza query."""
    client_id = register(c)
    _, challenge = pkce()
    assert authorize(c, client_id, challenge).headers["location"].startswith("/?oauth#/authorize?request=")


def test_concurrent_refreshes_do_not_revoke_each_other(c):
    """Due rinnovi con lo stesso token (il secondo nella finestra di grazia): valgono entrambi i
    successori, e il primo che si usa chiude l'altro senza revocare il collegamento."""
    client_id, tokens = connect(c)
    first = refresh(c, client_id, tokens["refresh_token"]).json()
    second = refresh(c, client_id, tokens["refresh_token"]).json()
    assert first["refresh_token"] != second["refresh_token"]
    # il client ha tenuto la prima risposta
    third = refresh(c, client_id, first["refresh_token"])
    assert third.status_code == 200
    # il fratello, ora ruotato: un riuso → revoca
    assert refresh(c, client_id, second["refresh_token"]).json()["error"] == "invalid_grant"
    assert refresh(c, client_id, third.json()["refresh_token"]).status_code == 400


def test_concurrent_refreshes_either_successor_works(c):
    client_id, tokens = connect(c)
    refresh(c, client_id, tokens["refresh_token"])
    second = refresh(c, client_id, tokens["refresh_token"]).json()
    r = refresh(c, client_id, second["refresh_token"])
    assert r.status_code == 200
    assert refresh(c, client_id, r.json()["refresh_token"]).status_code == 200


def test_reuse_is_detected_after_many_rotations(c):
    client_id, tokens = connect(c)
    first = current = tokens["refresh_token"]
    for _ in range(30):
        current = refresh(c, client_id, current).json()["refresh_token"]
    assert refresh(c, client_id, first).json()["error"] == "invalid_grant"
    assert refresh(c, client_id, current).status_code == 400


def test_code_replay_revokes_the_grant(c):
    client_id = register(c)
    verifier, challenge = pkce()
    params = approve(c, request_id(authorize(c, client_id, challenge)))
    tokens = exchange(c, client_id, params["code"], verifier).json()
    assert exchange(c, client_id, params["code"], verifier).json()["error"] == "invalid_grant"
    assert rpc(c, "tools/list", token=tokens["access_token"])[0].status_code == 401
    assert refresh(c, client_id, tokens["refresh_token"]).status_code == 400


def test_loopback_redirect_ignores_the_port(c):
    registered = "http://127.0.0.1:33418/callback"
    client_id = register(c, "Nativa", uris=(registered,))
    verifier, challenge = pkce()
    presented = "http://127.0.0.1:51234/callback"
    rid = request_id(authorize(c, client_id, challenge, redirect_uri=presented))
    r = c.post(f"/api/oauth/requests/{rid}/approve")
    out = r.json()["redirect_to"]
    assert out.startswith(presented + "?")
    code = parse_qs(urlsplit(out).query)["code"][0]
    # il codice è legato all'indirizzo usato davvero
    assert exchange(c, client_id, code, verifier, redirect_uri=presented).status_code == 200
    # ma il percorso conta, e per https anche la porta
    assert pwa_error(authorize(c, client_id, challenge, redirect_uri="http://127.0.0.1:51234/altro")) == "invalid_redirect_uri"
    https_client = register(c, "Web", uris=("https://app.test:8443/cb",))
    assert pwa_error(authorize(c, https_client, challenge, redirect_uri="https://app.test:9443/cb")) == "invalid_redirect_uri"


def test_refresh_checks_the_resource(c):
    client_id, tokens = connect(c)
    r = c.post(
        "/api/oauth/token",
        data={
            "grant_type": "refresh_token",
            "client_id": client_id,
            "refresh_token": tokens["refresh_token"],
            "resource": "https://altro.test/mcp",
        },
    )
    assert r.json()["error"] == "invalid_target"
    assert refresh(c, client_id, tokens["refresh_token"]).status_code == 200


@pytest.mark.parametrize("field", ["grant_types", "response_types"])
def test_register_rejects_non_string_items(c, field):
    r = c.post("/api/oauth/register", json={"redirect_uris": [CALLBACK], field: [{"a": 1}]})
    assert r.status_code == 400 and r.json()["error"] == "invalid_client_metadata"


def test_register_omits_a_missing_client_name(c):
    r = c.post("/api/oauth/register", json={"redirect_uris": [CALLBACK]})
    assert r.status_code == 201 and "client_name" not in r.json()


def test_pending_requests_are_not_evicted_when_full(c, monkeypatch):
    monkeypatch.setattr("app.oauth.MAX_PENDING", 2)
    client_id = register(c)
    _, challenge = pkce()
    first = request_id(authorize(c, client_id, challenge))
    request_id(authorize(c, client_id, challenge))
    assert pwa_error(authorize(c, client_id, challenge)) == "temporarily_unavailable"
    assert c.get(f"/api/oauth/requests/{first}").status_code == 200


def test_authorize_is_rate_limited(c):
    client_id = register(c)
    _, challenge = pkce()
    errors = {pwa_error(r) for r in (authorize(c, "nessuno", challenge) for _ in range(31))}
    assert "slow_down" in errors


def test_registration_keeps_clients_halfway_through_a_connection(c, monkeypatch):
    monkeypatch.setattr("app.oauth.MAX_CLIENTS", 2)
    client_id = register(c)
    _, challenge = pkce()
    rid = request_id(authorize(c, client_id, challenge))
    register(c, "Altro")
    register(c, "Altro ancora")  # espelle "Altro", non il client con la richiesta in corso
    assert c.get(f"/api/oauth/requests/{rid}").status_code == 200


def test_revoke_is_not_lost_when_the_disk_fails(c, monkeypatch):
    client_id, tokens = connect(c)
    store = c.app.state.oauth
    grant_id = c.get("/api/oauth/grants").json()[0]["id"]

    def broken():
        raise OSError("disco pieno")

    monkeypatch.setattr(store, "_save", broken)
    with pytest.raises(OSError):
        store.revoke_grant(grant_id)
    # in memoria è ancora lì, come su disco: niente revoca che riappare al riavvio
    assert grant_id in store._grants
    with pytest.raises(OSError):
        store.refresh(client_id, tokens["refresh_token"])
    monkeypatch.undo()
    assert refresh(c, client_id, tokens["refresh_token"]).status_code == 200


def test_confidential_client_secret_post_flow(c):
    """Come il connettore MCP di Gemini via DCR: `client_secret_post` + PKCE."""
    r = c.post(
        "/api/oauth/register",
        json={
            "client_name": "Google",
            "redirect_uris": [CALLBACK],
            "token_endpoint_auth_method": "client_secret_post",
        },
    )
    assert r.status_code == 201, r.text
    reg = r.json()
    client_id = reg["client_id"]
    client_secret = reg["client_secret"]
    assert reg["token_endpoint_auth_method"] == "client_secret_post"
    assert reg["client_secret_expires_at"] == 0 and len(client_secret) >= 32
    # su disco c'è solo l'hash del secret, mai il chiaro
    saved = c.app.state.oauth.path.read_text()
    assert client_secret not in saved

    verifier, challenge = pkce()
    params = approve(c, request_id(authorize(c, client_id, challenge)))

    # senza secret o con secret sbagliato → 401 invalid_client (il codice resta integro)
    assert exchange(c, client_id, params["code"], verifier).status_code == 401
    assert exchange(c, client_id, params["code"], verifier, client_secret="sbagliato").status_code == 401

    # metodo sbagliato (Basic invece di post) → 401
    basic = base64.b64encode(f"{client_id}:{client_secret}".encode()).decode()
    r = c.post(
        "/api/oauth/token",
        headers={"Authorization": f"Basic {basic}"},
        data={
            "grant_type": "authorization_code",
            "code": params["code"],
            "redirect_uri": CALLBACK,
            "code_verifier": verifier,
        },
    )
    assert r.status_code == 401

    # con client_secret nel body → 200
    r = exchange(c, client_id, params["code"], verifier, client_secret=client_secret)
    assert r.status_code == 200, r.text
    tokens = r.json()
    assert tokens["access_token"].startswith("aso_") and tokens["refresh_token"].startswith("asr_")

    # anche il refresh richiede client_secret
    assert refresh(c, client_id, tokens["refresh_token"]).status_code == 401
    r = c.post(
        "/api/oauth/token",
        data={
            "grant_type": "refresh_token",
            "client_id": client_id,
            "client_secret": client_secret,
            "refresh_token": tokens["refresh_token"],
        },
    )
    assert r.status_code == 200, r.text
    new_refresh = r.json()["refresh_token"]

    # revoca con client_secret sbagliato → 401; con quello giusto → 200
    assert (
        c.post("/api/oauth/revoke", data={"token": new_refresh, "client_id": client_id, "client_secret": "no"}).status_code
        == 401
    )
    assert (
        c.post(
            "/api/oauth/revoke",
            data={"token": new_refresh, "client_id": client_id, "client_secret": client_secret},
        ).status_code
        == 200
    )


def test_confidential_client_secret_basic_flow(c):
    r = c.post(
        "/api/oauth/register",
        json={
            "client_name": "BasicApp",
            "redirect_uris": [CALLBACK],
            "token_endpoint_auth_method": "client_secret_basic",
        },
    )
    assert r.status_code == 201, r.text
    reg = r.json()
    client_id, client_secret = reg["client_id"], reg["client_secret"]
    assert reg["token_endpoint_auth_method"] == "client_secret_basic"

    verifier, challenge = pkce()
    params = approve(c, request_id(authorize(c, client_id, challenge)))

    # client_secret_post non vale per un client registrato come client_secret_basic
    assert exchange(c, client_id, params["code"], verifier, client_secret=client_secret).status_code == 401

    basic = base64.b64encode(f"{client_id}:{client_secret}".encode()).decode()
    # doppio metodo (Basic + client_secret nel body) → 400 invalid_request
    r = c.post(
        "/api/oauth/token",
        headers={"Authorization": f"Basic {basic}"},
        data={
            "grant_type": "authorization_code",
            "code": params["code"],
            "redirect_uri": CALLBACK,
            "code_verifier": verifier,
            "client_secret": client_secret,
        },
    )
    assert r.status_code == 400 and r.json()["error"] == "invalid_request"

    # con Basic → 200
    r = c.post(
        "/api/oauth/token",
        headers={"Authorization": f"Basic {basic}"},
        data={
            "grant_type": "authorization_code",
            "code": params["code"],
            "redirect_uri": CALLBACK,
            "code_verifier": verifier,
        },
    )
    assert r.status_code == 200, r.text
    # refresh con Basic → 200
    r = c.post(
        "/api/oauth/token",
        headers={"Authorization": f"Basic {basic}"},
        data={"grant_type": "refresh_token", "refresh_token": r.json()["refresh_token"]},
    )
    assert r.status_code == 200, r.text


def test_register_rejects_unsupported_auth_method(c):
    r = c.post(
        "/api/oauth/register",
        json={"redirect_uris": [CALLBACK], "token_endpoint_auth_method": "private_key_jwt"},
    )
    assert r.status_code == 400 and r.json()["error"] == "invalid_client_metadata"
