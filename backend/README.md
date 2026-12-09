# Anki Studio – backend

Backend FastAPI che tiene una copia della tua collezione Anki, la sincronizza
con **AnkiWeb** (o con un sync server self-hosted) e la espone con un'API JSON
pensata per una PWA su iPad.

Usa il pacchetto Python ufficiale `anki` (lo stesso motore di Anki desktop),
quindi scheduler (FSRS/SM-2), rendering dei template e sync sono quelli veri.

```
iPad (PWA) ──HTTPS──▶ Traefik ──▶ anki-studio: FastAPI (/api + file della PWA) ──▶ collection.anki2 ◀──sync──▶ AnkiWeb ◀──▶ Anki desktop / AnkiMobile
```

## Avvio

In produzione gira nell'immagine Docker unica (`Dockerfile` alla radice), che serve anche la PWA
dallo stesso processo (`app/web.py`, attivo quando `ANKI_WEB_DIR` è impostata): vedi il README
principale. In sviluppo:

```bash
cd backend
uv venv && uv pip install -e ".[dev]"
ANKI_DEV_LOGIN=true ANKI_API_TOKEN=un-token-lungo-almeno-16 ANKI_DATA_DIR=./data \
  .venv/bin/uvicorn app.main:create_app --factory --reload --port 8000
```

`ANKI_DEV_LOGIN` sostituisce Authentik in sviluppo: la PWA (con `pnpm dev`) entra subito come
"Sviluppo". Il token serve solo per `curl`. Per provare il login vero in locale, configura le
variabili `ANKI_OIDC_*` (sotto) con una redirect URI `http://localhost:5173/api/auth/callback`.

> **Sempre un solo worker.** La collezione deve essere aperta da un unico processo.

Documentazione interattiva: `http://localhost:8000/docs`, solo in sviluppo. Quando il processo
serve anche la PWA (`ANKI_WEB_DIR`, cioè nell'immagine) `/docs` e `/openapi.json` sono spenti:
sarebbero pubblici sulla stessa origine dell'app.

### Collezione di prova

Per sviluppare la PWA senza un account AnkiWeb:

```bash
.venv/bin/python scripts/seed_dev.py           # crea data/collection.anki2
.venv/bin/python scripts/seed_dev.py --force   # la ricrea (la vecchia va in data/backup-seed-*)
```

Contiene mazzi annidati (`Lingue::Spagnolo::Verbi`, `Lingue::Inglese::Phrasal verbs`,
`Scienze::Chimica`, un mazzo vuoto `Archivio`), Basic, Basic con inversa (anche facoltativa),
risposta da digitare, Cloze, un tipo di nota **Vocabolo** con CSS personalizzato (anche
`.nightMode`) e TTS nel template, immagini PNG/SVG (una con spazio e accento nel nome),
audio `[sound:*.wav]`, TTS inline `[anki:tts]`, MathJax, flag e carte in tutte le code:
nuove, in apprendimento e riapprendimento, da ripassare oggi o in ritardo, future, sospese
e seppellite. Ferma l'API prima di lanciarlo; senza `--force` non tocca una collezione esistente,
e con `--force` sposta la vecchia (media e collegamento AnkiWeb compresi) in `data/backup-seed-*`.

## Configurazione

Tutto da variabili d'ambiente (o `.env`), vedi [`.env.example`](../.env.example).

| Variabile | Default | |
|---|---|---|
| `ANKI_PUBLIC_URL` | — | URL pubblico dell'app (es. `https://anki.jshep.xyz`): redirect URI `<url>/api/auth/callback` e origine attesa |
| `ANKI_OIDC_ISSUER` | — | Issuer del provider Authentik, es. `https://auth.jshep.xyz/application/o/anki-studio/` |
| `ANKI_OIDC_CLIENT_ID` | — | Client ID del provider (client confidenziale) |
| `ANKI_OIDC_CLIENT_SECRET` / `_FILE` | — | Client secret, o il file che lo contiene (Docker secret); il file vince |
| `ANKI_OIDC_SCOPES` | `openid profile email` | Scope richiesti |
| `ANKI_OIDC_ALLOWED_USERS` / `_GROUPS` | vuoti | Seconda barriera dopo le policy di Authentik: `preferred_username`/email o gruppi ammessi (virgole). Vuoti = decide Authentik |
| `ANKI_SESSION_DAYS` | `30` | Durata della sessione della PWA; scaduta, la PWA rifà il login da sola |
| `ANKI_TV_SESSION_DAYS` | `90` | Durata in giorni dei cookie dei dispositivi collegati con un codice |
| `ANKI_PAIRING_ENABLED` | `true` | Consente nuovi collegamenti con un codice. Anche con `false` si possono vedere e revocare quelli esistenti |
| `ANKI_DEV_LOGIN` | `false` | Solo sviluppo: login senza Authentik. Rifiutato insieme ad `ANKI_WEB_DIR` |
| `ANKI_DESKTOP_KEY` | — | Solo l'app desktop (`apps/desktop`), che la genera a ogni avvio: accesso con l'header `X-Anki-Desktop-Key` al posto di Authentik. Rifiutata con `ANKI_OIDC_*` e `ANKI_DEV_LOGIN`; mai su un server |
| `ANKI_MCP_ENABLED` | `true` | Server MCP su `/mcp` (e il suo OAuth). `false` = niente `/mcp`, `/api/oauth` né `.well-known` (404) |
| `ANKI_MCP_OAUTH` | `true` | Authorization server OAuth 2.1 di `/mcp` (`app/oauth.py`): si accende se ci sono anche `ANKI_PUBLIC_URL` (è l'issuer) e un login della PWA con cui approvare (OIDC, o `ANKI_DEV_LOGIN`). `false` = su `/mcp` solo token Bearer. Le vecchie `ANKI_MCP_OIDC_*` si ignorano (con un avviso nel log) |
| `ANKI_API_TOKEN` / `_FILE` | — | Facoltativo, per script e test: `Authorization: Bearer` (min. 16 caratteri). È il token "amministratore": può tutto. La PWA non lo usa. I token per gli agenti si creano dalla PWA o da `/api/tokens` (vedi "Agenti, diario e token") |
| `ANKI_WEB_DIR` | vuoto (`/srv/web` nel container) | Build della PWA da servire sulla stessa origine; vuoto = solo API |
| `ANKI_STUDIO_VERSION` / `_REVISION` | `dev` / vuoto | Versione e commit, li imposta il Dockerfile; li riporta `/api/health` |
| `ANKI_DATA_DIR` | `./data` (`/data` nel container) | Collezione, media, backup, chiave di sync |
| `ANKI_SYNC_ENDPOINT` | vuoto = AnkiWeb | URL di un sync server self-hosted |
| `ANKI_AUTO_SYNC_MINUTES` | `10` | Sync automatica (0 = solo manuale) |
| `ANKI_SYNC_ON_STARTUP` | `true` | Sync all'avvio (in background) |
| `ANKI_SYNC_AFTER_WRITE_SECONDS` | `30` | Dopo una scrittura da agente (o dalle rotte hub) la sync parte da sola dopo questi secondi, con più scritture raggruppate in una; `0` = spenta. Niente da fare se AnkiWeb non è collegato |
| `ANKI_SYNC_IO_TIMEOUT` | `60` | Secondi senza dati prima di dare la rete per persa |
| `ANKI_BUSY_TIMEOUT` | `20` | Quanto una richiesta aspetta la collezione occupata prima del 503 |
| `ANKI_LANG` | `it` | Lingua di Anki per intervalli ("4g") e messaggi |
| `ANKI_LOG_FORMAT` | `text` (`json` nel container) | Formato dei log |
| `ANKI_TOKEN_MAX_FAILURES` / `_WINDOW_S` | `20` / `600` | Bearer sbagliati (e, a parte, login OIDC falliti) per IP prima del blocco; vedi "Sicurezza" |
| `ANKI_LOGIN_MAX_FAILURES` / `_WINDOW_S` | `5` / `900` | Login AnkiWeb falliti prima del blocco |
| `ANKIWEB_USERNAME` / `ANKIWEB_PASSWORD` | — | Login automatico al primo avvio (poi si possono togliere) |

## Accesso su Smart TV

| Rotta | Accesso | Funzione |
|---|---|---|
| `POST /api/auth/pair` | Anonimo, stessa origine | Crea una richiesta di due minuti con codice da mostrare, segreto per la TV e intervallo di polling |
| `POST /api/auth/pair/poll` | Anonimo, stessa origine | Riceve `secret` nel corpo JSON. Dopo l'approvazione restituisce il cookie HttpOnly della TV |
| `POST /api/auth/pair/lookup` | Sessione OIDC | Cerca `code` e mostra IP, User-Agent e ID della richiesta da confermare |
| `POST /api/auth/pair/approve`, `/reject` | Sessione OIDC | Decide sulla richiesta identificata da `code` e `request_id` |
| `GET /api/devices`, `DELETE /api/devices/{id}` | Sessione OIDC | Elenca o scollega i dispositivi approvati da quell'utente |

Il QR contiene il codice nel frammento di un URL della stessa origine. La PWA lo rimuove
dall'indirizzo prima del redirect a Authentik. Il segreto del polling resta nella TV. Il
backend limita le richieste aperte e applica rate limit alla creazione, al polling e ai
codici errati. Le richieste restano in memoria. Ciascuna richiesta approvata crea una sola
sessione e può riconsegnare la stessa sessione fino alla scadenza del codice.

Il cookie della TV mantiene l'identità di chi ha approvato. Le sessioni della TV possono
studiare e usare il telecomando. La gestione di accessi, credenziali AnkiWeb e sync completa
resta al telefono. Il backend conserva l'hash del segreto di sessione in
`<ANKI_DATA_DIR>/devices.json` (0600). Il volume comprende il file nei backup completi dei
dati. Se ripristini un backup precedente a una revoca, controlla l'elenco dei dispositivi
prima di riaprire l'accesso. Un cookie sconosciuto o revocato restituisce 401 e lo
scollegamento chiude anche i WebSocket del dispositivo. Creazione, decisione, scadenza e
revoca vengono registrate nei log applicativi.

Il flusso usa il router HTTPS e la callback OIDC esistenti. Per mostrare l'IP della TV, il
backend usa l'indirizzo client già risolto da Uvicorn tramite gli header del proxy fidato.

## Sync

### Primo collegamento

Dalla PWA (Impostazioni → AnkiWeb) oppure, se hai impostato `ANKI_API_TOKEN`:

```bash
TOKEN=...   # quello del .env
curl -X POST localhost:8000/api/sync/login -H "Authorization: Bearer $TOKEN" \
     -H 'Content-Type: application/json' -d '{"username":"tu@mail.it","password":"..."}'
curl -X POST localhost:8000/api/sync -H "Authorization: Bearer $TOKEN"
```

- La password **non viene salvata**: resta solo la chiave di sessione in `data/sync_auth.json`
  (permessi 600), che ricorda anche il server di sync. Se cambi `ANKI_SYNC_ENDPOINT` la chiave
  non vale più (`endpoint_mismatch: true`) e serve un nuovo login; il file non viene cancellato.
- Alla prima sync il server ha una collezione vuota, quindi scarica tutto da AnkiWeb
  (`full_download`), media compresi. Se invece è AnkiWeb a essere vuoto, il server carica la sua
  (`full_upload`). In entrambi i casi un lato non ha niente da perdere.
- I media si sincronizzano in background nel motore di Anki: avanzamento in `GET /api/sync` → `media`.

### Quando parte

- All'avvio (in background: l'API risponde subito anche se AnkiWeb è lento), ogni
  `ANKI_AUTO_SYNC_MINUTES` minuti e allo spegnimento. La PWA la forza con `POST /api/sync`.
- **Una sola alla volta.** Un `POST /api/sync` durante un'altra sync aspetta che finisca e poi
  ne fa una sua (che di solito non trova niente da fare); la sync automatica invece salta il giro.
- La sync automatica e quella allo spegnimento fanno prima un controllo leggero (`sync_status`)
  che **non blocca la collezione**: se non c'è niente da fare lo studio non si accorge di niente.
  Il pulsante "Sincronizza" fa sempre la sync completa del protocollo, come Anki desktop
  (il controllo leggero usa una cache di AnkiWeb di qualche minuto).
- Errori di rete o del server: la sync automatica riprova con backoff (30 s, 1, 2, 4, 8 min… fino
  all'intervallo normale, con un po' di jitter). Conflitto o logout: niente retry, serve l'utente.
- Durante una sync normale il motore blocca la collezione per qualche secondo; durante una sync
  completa anche per minuti. Le rotte che non la ottengono entro `ANKI_BUSY_TIMEOUT` rispondono
  **503** `"Sync in corso: riprova tra poco"` con `Retry-After`, invece di restare appese.
- Allo spegnimento: si aspetta la sync in corso (fino a 30 s), poi un'ultima sync con timeout
  breve, poi la collezione viene chiusa. Il container deve avere almeno 120 s prima del SIGKILL
  (`stop_grace_period: 120s` nei file compose, `docker stop -t 120`): il default di Docker è 10 s.

### Stato (`GET /api/sync`)

Risponde subito anche durante una sync. Oltre a `logged_in`, `username`, `last_result` e `media`:

- `running`: `"normal"`, `"full_upload"`, `"full_download"` o `null`; `running_since`.
- `progress`: per la sync completa `{kind: "full_sync", transferred, total}` (byte), per quella
  normale `{kind: "normal_sync", stage, added, removed}` (testi già tradotti).
- `full_sync_required`: l'ultima sync ha trovato un conflitto (vedi sotto).
- `endpoint` (`null` = AnkiWeb), `endpoint_mismatch`, `next_auto_sync_at`, `auto_sync_failures`.
- `last_result.error_kind`: `network` (offline, si riprova da sola), `auth` (chiave revocata:
  rifai il login), `server` (AnkiWeb ha rifiutato, mostra `error`), `refused` (bloccata per non
  perdere dati), `other`.

`outcome` vale `synced` quando è stata fatta una sync normale e `no_changes` quando non c'era
niente da scambiare. Nota: se due dispositivi sincronizzano a turno, Anki fa sempre una sync
normale (si scambiano il timestamp della collezione), quindi `synced` è normale.

### Conflitti: nessun dato perso senza una scelta

Se server e AnkiWeb sono divergenti in modo inconciliabile (es. hai cambiato un tipo di nota su
desktop), `POST /api/sync` risponde **409** e `full_sync_required` diventa `true`. Non succede
niente finché l'utente non sceglie, e la PWA chiama `POST /api/sync/full`:

- `{"direction":"download"}`: vince AnkiWeb. **Prima** il backend salva un backup della
  collezione del server in `data/backups/` (se il backup fallisce il download non parte).
- `{"direction":"upload"}`: vince il server, sovrascrive AnkiWeb. Rifiutato (409,
  `error_kind: "refused"`) se la collezione del server è vuota: quasi sempre è un errore.

Una chiave revocata (password AnkiWeb cambiata) fa dimenticare solo la chiave: la collezione resta
com'è e dopo un nuovo login si sincronizza normalmente.

## Backup e ripristino

Tutto lo stato vive in `/data` nel container: il volume `anki-studio_anki-data` con il
`docker-compose.yml` del repo, `./anki-studio/data` nello stack (sotto Backrest, vedi
[`deploy/stack/README.md`](../deploy/stack/README.md)):

```
/data/collection.anki2        la collezione (SQLite in modalità WAL)
/data/collection.media/       i file dei media
/data/collection.media.db2    l'indice dei media per la sync
/data/backups/*.colpkg        backup automatici (senza media)
/data/devices.json           sessioni revocabili delle TV (hash del segreto di sessione)
/data/sync_auth.json          la chiave di sync (segreta)
```

**Backup automatici.** Il backend crea un `.colpkg` all'avvio e dopo ogni sync automatica, con la
rotazione di Anki (al massimo uno ogni 30 minuti; ne tiene un certo numero giornalieri, settimanali
e mensili), e sempre prima di un download completo. Non includono i media, che sono comunque su
AnkiWeb.

**Backup del volume** (a container fermo, così SQLite è coerente):

```bash
docker compose stop anki-studio
docker run --rm -v anki-studio_anki-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/anki-data-$(date +%F).tgz -C /data .
docker compose start anki-studio
```

**Ripristino del volume:**

```bash
docker compose stop anki-studio
docker run --rm -v anki-studio_anki-data:/data -v "$PWD":/backup alpine \
  sh -c 'rm -rf /data/* && tar xzf /backup/anki-data-AAAA-MM-GG.tgz -C /data && chown -R 1000:1000 /data'
docker compose start anki-studio
```

Ripristina sempre **insieme** `collection.media/` e `collection.media.db2`: se l'indice dice che
un file c'era e la cartella non ce l'ha, la sync dei media lo considera cancellato e lo cancella
anche da AnkiWeb (è il comportamento di Anki).

**Ripristino di un solo `.colpkg`** (es. dopo un download completo sbagliato): copialo fuori
(`docker compose cp anki-studio:/data/backups/backup-….colpkg .`) e importalo in Anki desktop
(File → Importa, sostituisce la collezione), poi sincronizza da desktop scegliendo "Carica su
AnkiWeb"; infine sul server `POST /api/sync/full {"direction":"download"}`.

Dopo un ripristino del volume il server può essere "indietro" rispetto ad AnkiWeb: la prima sync
fonde le modifiche o, se servisse, chiede di scegliere (409) senza toccare niente.

## Sicurezza

- **Accesso con Authentik (OIDC)**: tutte le rotte `/api/*` (tranne `/api/health` e
  `/api/auth/login|callback|logout`) richiedono la sessione. Il backend è un client OIDC
  *confidenziale* (Authorization Code + PKCE, `state`, `nonce`): fa lui lo scambio del codice e la
  PWA non vede mai codici né token, solo il cookie. Dell'ID token controlla `iss`, `aud`, `azp`,
  `exp`, `iat` e `nonce`; la firma no, perché arriva direttamente dal token endpoint su TLS (OIDC
  Core §3.1.3.7, punto 6), e per questo l'issuer deve essere `https://`. Chi può entrare lo
  decidono le policy dell'applicazione su Authentik, più `ANKI_OIDC_ALLOWED_USERS`/`_GROUPS`.
- **Cookie di sessione** `anki_studio_session`: `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`,
  firmato (HMAC-SHA256, chiave derivata dal client secret: sopravvive ai riavvii, e cambiare il
  secret su Authentik chiude tutte le sessioni), dura `ANKI_SESSION_DAYS`. Contiene solo `sub`,
  nome e scadenza. Vale anche per `<img>`/`<audio>` delle carte. Su `http://localhost` non è `Secure`.
  Il login in corso (`state`, `nonce`, verifier PKCE) sta 10 minuti in `anki_studio_login`
  (`Path=/api/auth`), usa e getta.
- **CSRF**: le richieste che modificano dati con il cookie devono arrivare dalla stessa origine
  (`Sec-Fetch-Site: same-origin`, o `Origin` uguale a `ANKI_PUBLIC_URL`), altrimenti **403**.
  `SameSite=Lax` da solo non basta: gli altri sottodomini di `jshep.xyz` sono lo stesso "sito".
- **Token per gli script** (facoltativo): con `ANKI_API_TOKEN` impostato vale anche
  `Authorization: Bearer <token>`. Dopo `ANKI_TOKEN_MAX_FAILURES` Bearer sbagliati nella finestra,
  quell'IP riceve **429** con `Retry-After` per le richieste **che presentano un Bearer** (REST e
  `/mcp`), anche con la credenziale giusta (altrimenti chi indovina se ne accorgerebbe). Tre
  dettagli che evitano di chiudere fuori il proprietario:
  - il blocco riguarda solo chi manda un `Authorization: Bearer`: la PWA con il cookie di sessione
    (nessun Bearer) non indovina niente e non si ferma mai;
  - un Bearer che corrisponde a un token **revocato** risponde 401 ma **non conta** come tentativo:
    è l'agente di prima che ritenta (in `tokens.json` restano solo gli hash dei revocati, mai il
    chiaro, al massimo 500). Un token che non è mai esistito conta, quindi indovinare non diventa più
    facile;
  - i login OIDC con `state`/codice non validi hanno un contatore a parte (stessa soglia) che ferma
    solo `/api/auth/callback`.
- **`/mcp`** (server MCP): non usa cookie e il cookie di sessione **non** vale come credenziale (niente CSRF,
  niente autorità implicita); i token nella query string si ignorano. Vedi "Server MCP" qui sotto.
- **Login AnkiWeb**: al massimo `ANKI_LOGIN_MAX_FAILURES` falliti nella finestra, per IP e in totale.
- **Header**: su `/api/*`, `/mcp` e `/.well-known/*` `X-Content-Type-Options`, `Referrer-Policy: no-referrer`,
  `X-Frame-Options: DENY`, `Cross-Origin-Resource-Policy`, `Cache-Control: no-store` (i media
  hanno la loro cache), una CSP restrittiva e, sui media, `sandbox`: un `.svg` o `.html` della
  collezione (per esempio arrivato con la sync) aperto direttamente non esegue script sulla nostra origine. `Strict-Transport-Security`
  se la richiesta arriva in HTTPS.
- **Log senza segreti**: token, client secret OIDC, chiave di sync e password usate per il login vengono oscurati
  (`***`) in ogni messaggio e traceback; il log di accesso registra solo metodo, path, stato e
  durata, mai query string o header.
- **Dietro proxy**: uvicorn gira con `--proxy-headers` e `FORWARDED_ALLOW_IPS` limitato alle reti
  private (vedi `Dockerfile`), quindi `X-Forwarded-For`/`-Proto` contano solo se arrivano da
  Traefik (o da un altro proxy sulla rete privata). Il proxy pubblico (Traefik) deve **sovrascrivere** l'`X-Forwarded-For` dei client
  (è il default di Traefik: non attivare `forwardedHeaders.insecure` né mettere IP pubblici in
  `trustedIPs` sull'entrypoint), altrimenti un client potrebbe fingersi un altro IP e aggirare il
  rate limit. Nello stack il container non pubblica porte: ci arriva solo Traefik, sulla sua
  rete edge dedicata.
- **Body**: al massimo 50 MB per richiesta (413 oltre), anche prima del controllo della sessione
  (era `client_max_body_size` di nginx). Su `/mcp` il tetto del trasporto è 15 MB (serve a `add_media`).
- **PWA**: sui file statici `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`,
  `Cross-Origin-Resource-Policy` e, su `index.html`, una CSP che ammette solo gli script dell'app
  (`script-src 'self'` più l'hash dello script inline di `index.html`, calcolato all'avvio).
  Immagini, font e stili restano liberi: le carte della collezione possono usarli.
- **Configurazione**: un errore di validazione delle variabili non stampa mai i valori
  (token e password AnkiWeb non finiscono nei log del container).

## Healthcheck e log

`GET /api/health` (senza sessione) risponde
`{"ok": true, "collection": "open" | "busy", "syncing": …, "version": "26.0.1", "revision": "<commit>"}`:
verifica che la collezione risponda a una query. Durante una sync lunga vale `busy` ma resta 200,
perché un riavvio del container a metà sync sarebbe la cosa peggiore. 503 se la collezione è chiusa
o illeggibile.

L'immagine ha lo stesso controllo come `HEALTHCHECK`.

Con `ANKI_LOG_FORMAT=json` ogni evento è una riga JSON (`ts`, `level`, `logger`, `msg` e campi
come `method`, `path`, `status`, `ms`, `client`, `outcome`, `error_kind`).

## HTTPS per l'iPad

Una PWA installata su iPad richiede HTTPS. In produzione lo fornisce il Traefik dello stack; per i test:

- **Tailscale** (consigliato, nessuna porta aperta su internet):
  `tailscale serve --bg 8080` (porta pubblicata dal `docker-compose.yml` del repo) →
  `https://<macchina>.<tailnet>.ts.net`

La PWA e l'API stanno **sulla stessa origine**: lo stesso processo serve i file statici
(`app/web.py`) e `/api`. Così non serve CORS e il cookie di sessione funziona senza problemi. Solo se servi la PWA da un'altra origine va aggiunta in
`ANKI_CORS_ORIGINS`.

## API

| Metodo | Rotta | Cosa fa |
|---|---|---|
| GET | `/api/health` | Stato della collezione (senza sessione) |
| GET | `/api/auth/login?next=/…` | Navigazione: porta su Authentik e poi torna a `next` (solo percorsi della PWA) |
| GET | `/api/auth/callback` | Ritorno da Authentik: apre la sessione. Errori → `/?auth_error=denied\|forbidden\|expired\|unreachable\|blocked\|failed\|unconfigured` |
| GET | `/api/auth/me` | `{name, username}` dell'utente collegato, 401 senza sessione |
| POST | `/api/auth/logout` | Chiude la sessione → `{logout_url}` (end-session di Authentik) |
| GET | `/api/decks` | Albero dei mazzi con conteggi nuove/in apprendimento/da ripassare |
| GET | `/api/stats/today` | Review di oggi, tempo, "Di nuovo" |
| GET | `/api/stats?deck_id=&days=30` | Carte per stato, review per giorno, ritenzione, previsione a 7 giorni |
| GET | `/api/decks/{id}` | `DeckInfo`: carte, note e sottomazzi (compresi) che se ne andrebbero eliminandolo, `filtered` (per la conferma) |
| DELETE | `/api/decks/{id}` | Elimina il mazzo con sottomazzi e carte come Anki desktop (un filtrato rimanda le carte a casa) → `{deleted_cards, deleted_decks}`. Solo sessione; la PWA chiede conferma, da qui non si annulla |
| GET | `/api/decks/{id}/study` | Prossima carta del mazzo (`done: true` se hai finito) |
| POST | `/api/decks/{id}/study/answer` | `{card_id, rating: 1-4, time_taken_ms}`, restituisce già la carta successiva |
| POST | `/api/decks/{id}/study/undo` | Annulla l'ultima risposta o azione **dello studio** (409 se non c'è niente: mai le modifiche di agenti, approvazioni o selezioni di mazzo) |
| GET | `/api/decks/{id}/options` | Preset del mazzo (limiti, passi, FSRS), tutti i preset, limiti propri del mazzo (`deck_limits`) |
| PUT | `/api/decks/{id}/options` | Salva come Anki desktop (`update_deck_configs`, annullabile): assegna il mazzo a `preset_id` e ne scrive i campi (valgono per tutti i mazzi che lo usano); `deck_limits.new`/`review` = «Questo mazzo», `new_today`/`review_today` = «Solo oggi», `null` = limite del preset |
| POST | `/api/decks/{id}/extend-limits` | `{new, review}`: "studia altre N carte oggi", restituisce lo StudyState |
| POST | `/api/cards/{id}/bury` · `/suspend` | Seppellisci / sospendi (204; con `?deck_id=` → StudyState) |
| POST | `/api/cards/{id}/flag` | `{flag: 0-7}` |
| POST | `/api/cards/{id}/type-answer` | `{typed}` → `{answer_html}` con il confronto di Anki |
| GET | `/api/notetypes` | Tipi di nota con i loro campi |
| POST | `/api/notes` | Crea nota `{deck_id, notetype_id, fields: {Front: …}, tags}` |
| GET/PATCH | `/api/notes/{id}` | Leggi / modifica campi e tag |
| GET | `/api/search/notes?q=&limit=&offset=` | Ricerca con la sintassi di Anki (400 se non valida) |
| GET | `/api/tags` | Tutti i tag |
| GET | `/api/media/{file}` | Immagini e audio delle carte (con il cookie di sessione) |
| POST | `/api/media` | `{filename, data_base64}` → `{filename}` (201): carica un'immagine (png, jpg, gif, webp), un audio o un mp4/webm nei media (max 10 MB decodificati, 413 oltre). **Gli SVG non sono ammessi** (422: possono contenere codice e un filtro non basta, usa PNG/JPG/WebP). Estensione e contenuto devono coincidere, il nome si sanifica e Anki può cambiarlo: usa quello restituito nei campi. Token `write` e sessione |
| GET | `/api/sync` | Stato della sync (vedi sopra) |
| POST | `/api/sync/login` · `/logout` | Collega o scollega AnkiWeb (429 dopo troppi tentativi) |
| POST | `/api/sync` | Sync normale (409 = serve la sync completa) |
| POST | `/api/sync/full` | `{direction: "upload" \| "download"}`, solo dopo conferma dell'utente |
| POST | `/api/hub/notes/batch` | Hub: fino a 100 note (`HubBatchIn` → `HubBatchOut`), `dry_run`, `create_missing_decks`; ogni nota ha il suo esito e le note entrano subito, normali e attive. `operation_id` nell'esito (null se non si è scritto niente) |
| POST | `/api/hub/decks` | `{name}` → crea il mazzo, idempotente (`created: false` se esisteva); `operation_id` se l'ha creato |
| GET | `/api/hub/operations?limit=50` | Il diario delle operazioni degli agenti → `{operations: OperationOut[]}`, dalla più recente (`limit` 1..200). Token: solo le proprie. Non tocca la collezione |
| POST | `/api/hub/operations/{id}/undo` | Annulla un'operazione → `UndoOut` (`status`, `restored`, `deleted`, `skipped[{note_id, reason}]`); 404 id inesistente (o di un altro agente), 409 già annullata, 403 a un token `read` |
| GET | `/api/cards/{id}/preview` | La carta renderizzata fuori dalla coda (`CardPreview`), anche se sospesa |
| POST | `/api/notes/{id}/move` | `{deck_id}`: sposta tutte le carte della nota |
| DELETE | `/api/notes/{id}` | Cancella la nota con le sue carte (204) |
| POST | `/api/notes/tags` | `{note_ids, add, remove}`: tag in blocco → `{updated}`; 422 se toccano `agent::`, `ext::` |
| GET/POST/PATCH/DELETE | `/api/tokens[/{id}]` | Token per gli agenti: elenco · crea (token in chiaro **solo qui**) · `scope` · revoca |
| WS | `/api/remote?role=screen&screen_id=…` · `?role=remote` | Telecomando: lo studio aperto (`screen`) e il telefono (`remote`), vedi sotto |
| GET/PUT/DELETE | `/api/desktop/remote-bridge` | **Solo app desktop** (chiave `X-Anki-Desktop-Key`, mai un Bearer): stato del ponte del telecomando (`RemoteBridgeStatus`, il token non torna mai: solo `token_set`) · `{server_url, token?, enabled}` collega o scollega subito (`token` assente = tieni quello salvato; 400 su URL non https o token non `ask_…`) · scollega e cancella il token |

Codici comuni: **401** sessione mancante o scaduta (la PWA rifà il login), **403** modifica da un'altra origine, **429** troppi tentativi (`Retry-After`),
**503** collezione occupata da una sync (`Retry-After`), **502** AnkiWeb non raggiungibile.

### Note per la PWA

- **Carta**: `question_html` / `answer_html` vanno inseriti dentro
  `<div class="{card_class}">`, con lo `css` del tipo di nota in uno `<style>` (gli `url()`
  relativi del CSS sono già riscritti in `/api/media/…`). Meglio uno Shadow DOM o un iframe,
  così il CSS della carta non tocca il resto dell'app.
- **Accesso**: all'avvio `GET /api/auth/me`; con 401 la PWA naviga (non `fetch`) su
  `/api/auth/login?next=<pagina corrente>`. Un 401 più avanti vuol dire sessione scaduta: stesso giro.
- **Media**: gli `src` sono già riscritti in `/api/media/...`; il browser manda da solo il cookie
  di sessione anche per `<img>` e `<audio>`.
- **Audio**: i `[sound:…]` diventano `<button class="anki-play" data-side="q|a" data-index="N">`.
  `question_av[N]` / `answer_av[N]` contengono l'URL del file oppure il testo da leggere con TTS
  (`speechSynthesis`). `autoplay` indica se riprodurli subito.
- **Pulsanti**: `button_labels` contiene gli intervalli dei 4 pulsanti in italiano, es.
  `["<1min","<6min","<10min","4g"]`.
- **Risposta digitata**: le carte con `{{type:Campo}}` hanno `[[type:Campo]]` nell'HTML; la PWA
  mostra un campo di testo e, girando la carta, chiede `POST /api/cards/{id}/type-answer`.
- **Annulla**: `StudyState.undo_label` dice cosa annullerebbe (es. "Rispondi alla carta"), `null`
  se niente. Dopo un cambio di mazzo è `null`: non si annulla una risposta data in un altro mazzo.
  È `null` anche se l'ultima operazione annullabile non è dello studio (un agente ha aggiornato una
  nota, un annullamento dal diario...): la pila di undo di Anki è una sola, ma lo studio tiene il conto
  delle *sue* operazioni (risposta, seppellisci, sospendi, flag) e non annulla mai quelle di altri.
- **Tempo**: misura sul client quanto ci metti a rispondere e invialo in `time_taken_ms`.
  Il server lo limita al massimo impostato nel preset del mazzo, come fa Anki desktop.
- Un **409** su `answer` significa che la coda è cambiata, per esempio dopo una sync: basta ricaricare `GET /study`.
- **Telecomando** (`app/remote.py`): WebSocket con il cookie di sessione e l'origine della PWA
  (un'altra origine viene rifiutata all'handshake). La PWA aperta (in ogni schermata tranne
  il telecomando stesso) si collega come `screen` e manda `{"type":"state","state":RemoteScreenState,"claim":bool}`; il telefono come
  `remote` riceve `{"type":"state","screen":…|null}` e manda `{"type":"command","command":RemoteCommand}`
  (`reveal`, `answer` con `rating`, `undo`, `replay`, `bury`, `suspend`, `flag` con `flag`,
  `open_deck` con `deck_id`, `close`). `view` dice cosa mostra lo schermo: `decks` (il telefono
  può aprire un mazzo), `study`, `other` (aggiungi, impostazioni: il telefono non la cambia). Il server inoltra soltanto, in memoria: lo
  studio vero resta nella schermata, che esegue il comando solo se `card_id` è ancora la carta
  mostrata. Con più schermate aperte comanda quella in primo piano per ultima (`claim`).
  Niente abbinamento: stesso account, stessa collezione. Nello stato `source` (`browser` |
  `desktop`) dice da dove studia lo schermo (sottotitolo del telefono) e, con `view == "decks"`,
  `decks` porta l'albero compatto dei mazzi (`id`, `name`, `counts`, `children`; massimo 2000 mazzi
  e 32 livelli, oltre è un messaggio non valido): il telefono lo preferisce a `/api/decks`. Uno
  schermo può mandare `"state": null` (niente da comandare). Dal telefono il server accetta anche
  un Bearer: `ANKI_API_TOKEN` per entrambi i ruoli, un token `remote` **solo** come `screen`.
- **Ponte del telecomando** (`app/remote_bridge.py`, solo app desktop): il telefono apre il server,
  l'app desktop ha un backend locale; il backend del desktop apre un WebSocket **in uscita** verso
  `wss://<server>/api/remote?role=screen&screen_id=desktop-…` con `Authorization: Bearer <token remote>`
  e ci fa passare lo stato dello schermo attivo locale (con `claim` e `source: "desktop"`), mentre
  consegna alla schermata locale i `command` del telefono e il numero di telefoni (`remotes`). La sync
  non c'entra: resta quella di Anki con AnkiWeb, il relay inoltra soltanto. Configurazione in
  `data/remote_bridge.json` (0600: URL, token, `enabled`, `screen_id` stabile per installazione così una
  riconnessione sostituisce la vecchia). Si ricollega da solo (1 s → 30 s con jitter; 5 minuti dopo un
  401/403, perché i Bearer sbagliati contano nel limite ai tentativi del server); senza rete il desktop
  funziona come sempre. Il token non va mai nei log. Lato server non serve nessuna variabile nuova.

## Agenti, diario e token

Contratto e motivazioni in [`docs/PIANO-HUB.md`](../docs/PIANO-HUB.md); la logica sta in `app/hub.py` e
`app/journal.py` (senza FastAPI, le usa anche il server MCP) e le rotte in `routers/hub.py`,
`routers/notes.py`, `routers/tokens.py`.

**Niente bozze.** Gli agenti scrivono direttamente nella collezione: le note nascono normali, con le
carte attive, e la sync (dopo la scrittura) le porta su AnkiWeb. La rete di sicurezza è il **diario delle
operazioni con annullamento** (sotto). Il vecchio tag `hub::bozza`, il flag `review` dei token, le rotte
`/api/hub/drafts*` e `/api/hub/summary` non esistono più: un `tokens.json` con
il campo `review` si legge lo stesso (il campo si ignora) e le note che avessero ancora il tag
`hub::bozza` restano com'erano (un tag come un altro; se le loro carte erano sospese le riattivi dalla
libreria di Anki).

**Token.** `ask_` + 32 byte casuali. Sul disco (`data/tokens.json`, 0600, scrittura atomica) resta
solo l'hash SHA-256: il chiaro si vede una volta sola, nella risposta di `POST /api/tokens`, e non si
recupera. Ogni token ha `scope` (`read` | `write` | `remote`) e `last_used_at`. `remote` («Solo
telecomando») non è un agente: serve al ponte dell'app desktop, apre `/api/remote` solo come `screen` e
riceve 403 su ogni rotta REST e su `/mcp` (anche `tools/list`).
Il nome diventa lo slug del tag di provenienza `agent::<slug>` (`a-z0-9-`), quindi è unico e non si
cambia. I Bearer sbagliati contano nel limite per IP di `ANKI_API_TOKEN` (429, solo per chi manda un Bearer: vedi "Sicurezza"); uno revocato risponde 401 senza contare. Se `tokens.json` non si legge (JSON rovinato, forma sbagliata) non viene sovrascritto: si rinomina in `tokens.json.bak-<data>` (0600), con un warning senza contenuti, e si riparte senza token; i campi sconosciuti nei token (file di una versione più nuova) si ignorano.

**Chi può cosa** (un solo controllo in `security.token_may`, deny-by-default: una rotta nuova è
vietata ai token con scope finché non la si elenca lì):

| | sessione e `ANKI_API_TOKEN` | token `write` | token `read` | token `remote` |
|---|---|---|---|---|
| `GET` decks, notetypes, search/notes, tags, notes/{id}, cards/{id}/preview, sync | sì | sì | sì | 403 |
| `GET` hub/operations | tutte le operazioni | solo le proprie | solo le proprie | 403 |
| `POST` hub/notes/batch, hub/decks, sync, media | sì | sì | 403 | 403 |
| `POST` hub/operations/{id}/undo | qualsiasi operazione | **solo le proprie** (le altre: 404) | 403 | 403 |
| `PATCH` notes/{id} | sì (ma non i tag riservati: 422) | **solo note col proprio tag `agent::<nome>`** (i tag riservati restano com'erano) | 403 | 403 |
| move, `DELETE` note, `GET`/`DELETE` decks/{id}, tag in blocco, `/tokens`, sync login/logout/full, studio, statistiche, `GET` media, `auth/me` | sì | 403 | 403 | 403 |
| WS `/api/remote` | `screen` e `remote` | no | no | **solo `screen`** |
| `/mcp` | sì (`ANKI_API_TOKEN`) | sì | sì | 403 |
| `/api/oauth/*` (consenso e app collegate) | solo la sessione di una persona (`ANKI_API_TOKEN`: 403) | 403 | 403 | 403 |

Un token con scope risponde 403 con "Questo token non può fare questa operazione". Un'app collegata con
OAuth (access token `aso_…`, "Server MCP" qui sotto) vale come un token `write`, ma solo su `/mcp`: sulla
REST è un 401.

**Creare note.** `POST /api/hub/notes/batch` (max 100 note, 422 oltre). Per ogni nota `deck` e
`notetype` si danno per nome o per id; l'esito è per nota e un errore non ferma le altre:
`created`, `updated`, `unchanged`, `duplicate` o `error` (campo inesistente, tipo di nota o mazzo
mancante senza `create_missing_decks`, primo campo vuoto, cloze mancante...). `dry_run` restituisce
lo stesso esito che avrebbe la scrittura senza scrivere niente (nemmeno i mazzi). Tutta la batch è
**una sola operazione** nel diario (`operation_id`) e una sola voce di undo di Anki (`col.undo()`); lo
studio non la propone mai come "Annulla".
Tetti: **200 KB per campo** e **2 MB per batch** (UTF-8, campi e tag): oltre, 422 con il motivo e
non si scrive niente (anche in `dry_run`); stessi tetti ai campi di `PATCH /notes/{id}` da token.

- **Idempotenza**: `external_id` (1-200 caratteri tra `A-Za-z0-9._:-`, altrimenti 422) → tag
  `ext::<id>`, cercato con il tag intero (niente jolly, niente figli `ext::x::y`). Rimandare la nota la
  aggiorna (campi passati, tag nuovi: quelli vecchi non si tolgono) o la lascia com'è (`unchanged`);
  il mazzo non cambia. Un token vede solo i propri `external_id`. Senza `external_id`, un primo campo uguale
  a una nota dello stesso tipo dà `duplicate` (con `note_id` di quella esistente); con `external_id`
  l'agente dice che è un'altra nota e si crea.
- **Provenienza**: le note di un token hanno `agent::<slug>`; quelle della sessione o di
  `ANKI_API_TOKEN` no. I tag `agent::` ed `ext::` passati nella richiesta si ignorano, e gli spazi
  nei tag diventano `_`.
- **Tag riservati** (`agent::…`, `ext::…`, anche con maiuscole o spazi diversi): non si aggiungono né
  si tolgono a mano. `POST /notes/tags` e `PATCH /notes/{id}` della sessione rispondono **422** (la PWA
  nel `PATCH` rimanda quelli che la nota ha già e passa). In `remove` si rifiutano anche i genitori
  `agent` ed `ext` (in Anki togliere `agent` toglie anche `agent::claude`). I token con scope nel
  `PATCH` li ignorano, come alla creazione.
- **Diario e annullamento** (`app/journal.py`): vedi sotto.
- **Anteprima**: `GET /api/cards/{id}/preview` rende la carta come lo studio (stessi media, CSS e
  `card_class`) ma senza coda: serve anche per le carte sospese.
- **Sync dopo la scrittura**: vedi `ANKI_SYNC_AFTER_WRITE_SECONDS`. Un timer a finestra fissa raggruppa le
  scritture ravvicinate in una sola sync, che aspetta il suo turno se un'altra è in corso (una alla
  volta) e non parte se AnkiWeb non è collegato o c'è un conflitto da risolvere.

**Diario delle operazioni e annullamento.** Ogni operazione che **modifica davvero** la collezione
(`add_notes` con almeno una nota creata o aggiornata o un mazzo creato, `update_note`, `create_deck`,
anche via REST: `POST /hub/notes/batch`, `PATCH /notes/{id}`, `POST /hub/decks`) lascia una voce in
`data/agent-ops.json` (0600, scrittura atomica; un file illeggibile si rinomina in
`agent-ops.json.bak-<data>` e si riparte vuoto, senza contenuti nel log). Si ricordano le ultime **200**
operazioni e al massimo **30 giorni** (più un tetto di 16 MB al file: il diario tiene il testo dei campi
*prima* di un aggiornamento, non i media). Le operazioni senza effetti (`dry_run`, tutto `unchanged`,
`duplicate` o `error`, un `PATCH` che non cambia niente, un mazzo che esisteva già) non si registrano.
`agent` è lo slug del token (`claude`), oppure `sessione` / `admin` (`ANKI_API_TOKEN`); conta il tipo di
accesso, non il nome: un token chiamato «admin» non vede le operazioni dell'amministratore.

- `GET /api/hub/operations?limit=50` → `{operations: [OperationOut]}` (`id`, `created_at`, `agent`, `kind`
  = `add_notes` \| `update_note` \| `create_deck`, `summary` in italiano come «3 note create in
  Prova::Hub», `note_count`, `status` = `applied` \| `partial` \| `undone`, `undone_at`).
- `POST /api/hub/operations/{id}/undo` → `UndoOut` (`operation_id`, `status` = `undone` \| `partial`,
  `restored`, `deleted`, `skipped: [{note_id, reason}]`). Passa sempre da `manager.use()` (503 con la
  collezione occupata) e dopo un annullamento vero parte `request_soon()`.
- **Dove esce `operation_id`**: `HubBatchOut.operation_id` (add_notes), `HubDeckOut.operation_id`
  (create_deck, solo se l'ha creato) e `NoteOut.operation_id` nella risposta di `PATCH /notes/{id}` (e
  quindi di `update_note` via MCP: è un campo opzionale, `null` altrove e quando la modifica non ha cambiato
  niente, così i client esistenti non si rompono). `list_operations` / `GET /hub/operations` restano la via
  per ritrovarlo.
- **Cosa annulla**: una nota **creata** → la cancella, solo se esiste ancora, non è cambiata dalla
  creazione (`mod` e un'impronta di campi e tag, perché `mod` è al secondo) e nessuna sua carta è stata
  studiata (`reps`, `type` non nuovo, righe in `revlog`). Una nota **aggiornata** → rimette campi e tag di
  prima (esatti: `agent::` ed `ext::` compresi), solo se non è cambiata dopo l'operazione. Un mazzo
  **creato** → lo elimina, solo se è vuoto e senza sottomazzi (i più profondi per primi). Tutto ciò che non
  si può annullare in sicurezza si **salta** con il motivo («modificata dopo l'operazione», «ha carte già
  studiate», «la nota non esiste più», «… non è vuoto»); gli altri elementi si tentano comunque, e nessun
  errore a metà interrompe l'annullamento.
- **Stato**: `applied` → `undone` se tutti gli elementi sono annullati, `partial` se qualcuno è stato
  saltato; da `partial` si può **ritentare** (gli elementi già annullati non si rifanno). Già `undone` → 409.
  Se annulli prima l'aggiornamento e poi la creazione della stessa nota funziona (il `mod` nuovo dopo il
  ripristino viene riportato sulle altre voci che si aspettavano quel contenuto). **Non** annulla i media
  caricati né la sync (la correzione viaggia con la prossima sync).
- **Permessi**: sessione e `ANKI_API_TOKEN` vedono e annullano tutto; un token `write` solo le proprie
  (l'id di un altro è 404, senza rivelare che esiste); un token `read` può solo elencare le proprie (403
  all'annullamento).
- **Lo studio non lo vede**: l'annullamento cancella o ripristina note, e quindi cambia il `last_step`
  della pila di undo di Anki: `_StudyUndo` (`routers/study.py`) offre «Annulla» solo per le *sue* operazioni,
  perciò `undo_label` resta `null`. Un'operazione annullata è la stessa voce con `undone_at`, non una nuova.
- **Lock**: ordine sempre lock della collezione → lock del diario; il diario ha un lock suo (elenco e
  registrazione), che non tiene mai fermo lo studio. Un disco che non scrive non fa fallire l'operazione
  dell'agente: il diario resta in memoria.

```bash
ADMIN=...   # ANKI_API_TOKEN
TOKEN=$(curl -s -X POST localhost:8000/api/tokens -H "Authorization: Bearer $ADMIN" \
  -H 'Content-Type: application/json' -d '{"name":"Claude","scope":"write"}' | jq -r .token)
curl -s -X POST localhost:8000/api/hub/notes/batch -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"dry_run":true,"create_missing_decks":true,"notes":[
    {"deck":"Lingue::Spagnolo","notetype":"Basic","fields":{"Front":"saltar","Back":"saltare"},"external_id":"v-saltar"}]}'
```

## Server MCP (`/mcp`)

Un server MCP **nello stesso processo** dell'API (streamable HTTP, `app/mcp_server.py`): la collezione
resta aperta una volta sola, sotto lo stesso `RLock`. Gli strumenti chiamano le funzioni delle rotte
REST (`app/hub.py` e `routers/*`): stesse regole, stesso diario, stessi errori, e dopo ogni scrittura
parte `request_soon()` (sync con AnkiWeb dopo `ANKI_SYNC_AFTER_WRITE_SECONDS`). Piano e motivazioni in
[`docs/PIANO-HUB.md`](../docs/PIANO-HUB.md).

**Strumenti** (descrizioni in italiano, con `title` e annotazioni `readOnlyHint`/`destructiveHint`/`idempotentHint`):

| Strumento | Cosa fa | Serve |
|---|---|---|
| `list_decks` | Albero dei mazzi con id, nome completo e conteggi | `read` |
| `list_notetypes` | Tipi di nota con i nomi esatti dei campi | `read` |
| `search_notes` | Ricerca con la sintassi di Anki (`query`, `limit` ≤ 100, `offset`) | `read` |
| `get_note` | Una nota intera (campi, tag, mazzo, carte) | `read` |
| `add_notes` | Fino a 100 note: `dry_run`, `create_missing_decks`, `external_id` per nota; esito per nota e `operation_id` per annullare. Le note entrano subito | `write` |
| `update_note` | Campi e tag di una nota **creata dallo stesso accesso** (tag `agent::<nome>`); `operation_id` nell'esito | `write` |
| `create_deck` | Crea un mazzo (idempotente); `operation_id` se l'ha creato | `write` |
| `list_operations` | Le **proprie** operazioni (`limit`, default 20, max 200), dalla più recente | `read` |
| `undo_operation` | Annulla un'operazione **propria** (`operation_id`): cancella le note create, ripristina le aggiornate, elimina i mazzi creati se vuoti; salta ciò che è stato toccato dopo e lo dice | `write` |
| `sync_now` | Sync normale con AnkiWeb | `write` |
| `sync_status` | Stato della sync | `read` |
| `add_media` | Immagine (png, jpg, gif, webp: **niente SVG**), audio o video breve in base64 (`filename`, `data_base64`, max 10 MB decodificati) | `write` |

**Non esistono** strumenti per cancellare note, sync completa o tipi di nota: sono gesti dell'utente
nella PWA. L'unica eccezione è `undo_operation`, che agisce solo su ciò che l'agente stesso ha registrato
nel diario (e salta ciò che l'utente ha toccato). Il testo che arriva dalla collezione (`search_notes`,
`get_note`) è dato non fidato e le descrizioni lo dicono. Hanno `destructiveHint` `update_note` (sovrascrive i
campi che passi) e `undo_operation`; `add_notes` no, anche se con lo stesso `external_id` aggiorna la *propria*
nota precedente. Le istruzioni del server (`initialize`) dicono che le note entrano subito e che dopo un
errore si usa `list_operations` e poi `undo_operation`; la descrizione di `undo_operation` avverte che
non annulla media né sync.

**Permessi.** Ogni strumento corrisponde a una rotta REST e passa da `security.token_may` (una sola
matrice): un token `read` non scrive niente e non annulla (ma elenca le proprie operazioni),
`update_note` tocca solo le note col proprio `agent::<nome>`, i tag `agent::` ed `ext::` sono
riservati, `list_operations` e `undo_operation` vedono solo le operazioni proprie. Un accesso senza identità (non passato da `/mcp`) è rifiutato. L'elenco degli strumenti è lo
stesso per tutti: uno strumento non permesso risponde con un errore che spiega cosa serve.

**Autenticazione** (`app/mcp_auth.py`), due modi:

1. **Bearer `ask_…`** (Hermes, Claude Code, script) e il vecchio `ANKI_API_TOKEN`: stessi token, scope e
   limite ai tentativi sbagliati (429) della REST.
2. **OAuth 2.1** per l'app Claude e ogni client MCP che lo sa fare: Anki Studio è l'**authorization
   server** di sé stesso (`app/oauth.py`, rotte in `app/routers/oauth.py`), come un server MCP qualunque.
   Authentik resta il login della PWA e basta: niente provider dedicato, niente client ID e secret da
   incollare. Il risultato è un'identità `oauth`: scope `write`, agente = slug del nome del client
   (`Claude` → `agent::claude`; `-app`, poi `-app-2` e così via, in coda se c'è già un token `ask_…` con
   quello slug, che altrimenti ne erediterebbe le note; e un token nuovo non può prendere il nome di
   un'app collegata o appena approvata).

Gli endpoint stanno sotto **`/api/oauth/`**: è il prefisso che ogni service worker della PWA, anche
quelli installati prima dell'OAuth, lascia alla rete. Su `/oauth/authorize` un worker vecchio avrebbe
risposto alla navigazione con la shell in cache e la richiesta dell'app sarebbe andata persa.

**Il flusso OAuth** (specifica MCP «Authorization», client pubblici con PKCE):

1. `POST /mcp` senza token → **401** con `WWW-Authenticate: Bearer resource_metadata="<ANKI_PUBLIC_URL>/.well-known/oauth-protected-resource/mcp"`.
2. `GET /.well-known/oauth-protected-resource[/mcp]` (RFC 9728): `resource = <ANKI_PUBLIC_URL>/mcp`,
   `authorization_servers = [<ANKI_PUBLIC_URL>]`. `GET /.well-known/oauth-authorization-server`
   (RFC 8414): endpoint, `S256`, `token_endpoint_auth_methods_supported: ["none"]`,
   `authorization_response_iss_parameter_supported` (RFC 9207). Pubblici, con CORS.
3. `POST /api/oauth/register` (RFC 7591, JSON): registrazione dinamica e aperta, solo client pubblici (la
   risposta dice `none` qualunque metodo si chieda: nessun secret). `redirect_uris` https, oppure http
   su `localhost`/`127.0.0.1`/`[::1]` (client nativi come Claude Code), senza frammento né credenziali.
   Al massimo 50 client: i più vecchi senza collegamenti (né richieste o codici in corso) escono; quelli
   mai approvati dopo un giorno. 30 registrazioni l'ora per IP; `grant_types` e `response_types`, se ci
   sono, devono essere liste di stringhe.
4. `GET /api/oauth/authorize` nel browser. Gli errori **non tornano mai al client**: la registrazione è
   aperta, e rimandarli a un `redirect_uri` registrato da chiunque farebbe dell'endpoint un open redirect.
   Si va alla PWA, `/?oauth#/authorize?error=…` (`invalid_client`, `invalid_redirect_uri`,
   `invalid_request` per parametri ripetuti o `state` oltre 2000 caratteri, `unsupported_response_type`,
   `invalid_pkce`, `invalid_target` per una `resource` diversa da `<url>/mcp`, `temporarily_unavailable`
   con 100 richieste già in attesa, `slow_down` oltre 30 richieste ogni 10 minuti per IP). `scope` si
   accetta e si ignora: il permesso è uno. Un `redirect_uri` loopback (`http://127.0.0.1:<porta>/…`)
   vale con qualunque porta (RFC 8252 §7.3); gli altri si confrontano esatti.
   Valida, la richiesta resta in memoria 10 minuti e il browser va alla PWA,
   `/?oauth#/authorize?request=<id>` (`?oauth` fa caricare la shell dalla rete anche ai service worker
   vecchi, che dalla cache servono solo `/` senza query; la PWA lo toglie dall'URL).
5. Nella PWA (`AuthorizeScreen`, dopo il login normale se serve) l'utente vede nome del client, host di
   ritorno e tag, e decide: `GET /api/oauth/requests/{id}`, `POST …/approve|reject`, solo con la sessione
   di una persona (`require_owner_session`: niente token, niente TV, niente app desktop) e il controllo
   d'origine di `require_auth`. La richiesta è monouso; la risposta è l'URL del client con `code`
   (60 s, monouso) o `access_denied`, più `state` e `iss`. La PWA tiene l'id nella `sessionStorage`
   della scheda fino alla decisione: se la sessione scade a metà, dopo il login si riprende da lì.
6. `POST /api/oauth/token` (form): `authorization_code` con `code_verifier` (PKCE S256), stesso client e stesso
   `redirect_uri`; il codice si brucia anche a un tentativo sbagliato, e un codice presentato di nuovo
   dopo lo scambio (entro 10 minuti) **revoca il collegamento** che aveva aperto. Risponde con `aso_…`
   (accesso, 1 ora) e `asr_…` (refresh, 90 giorni dall'ultimo rinnovo). `refresh_token` **ruota a ogni
   uso**; il precedente vale ancora 2 minuti: una risposta persa, o due rinnovi partiti insieme, ottengono
   un token "fratello" che vale insieme a quello già emesso, e il primo dei due che si usa chiude l'altro.
   Fuori da quella finestra il riuso di un token ruotato (se ne ricordano gli ultimi 1000)
   **revoca il collegamento** (furto o replay). Una `resource`, se c'è, deve essere `<url>/mcp` anche nel
   rinnovo. Codici e refresh sbagliati: 30 ogni 10 minuti per IP, poi `429`.
7. `POST /api/oauth/revoke` (RFC 7009): un refresh token chiude il collegamento, un access token solo sé
   stesso; `200` anche per un token sconosciuto o di un altro `client_id` (se lo si passa), `400` senza
   `token`. Dalla PWA: Impostazioni → Agenti → App collegate
   (`GET /api/oauth/grants`, `DELETE /api/oauth/grants/{id}`).

Su disco (`<data>/oauth.json`, 0600, scrittura atomica) ci sono client e collegamenti con gli **hash**
SHA-256 dei token, mai il chiaro: un riavvio non scollega nessuno. Se la scrittura fallisce (disco
pieno) la modifica non resta nemmeno in memoria: una revoca non riappare al riavvio e un token appena
emesso non vale "fino al prossimo riavvio". Richieste in attesa e codici stanno in
memoria. Gli access token `aso_…` **non passano dal limite ai tentativi sbagliati**, né per il conteggio
né per il blocco: sono casuali a 256 bit, uno scaduto è normale (il client lo rinnova al 401) e gli IP di
Claude sono pochi e condivisi; un blocco risponderebbe 429 dove il client aspetta il 401.

Risposte di `/mcp`: senza credenziali **401** con il challenge del punto 1 (più `error="invalid_token"` se
il token c'era ma è sbagliato o scaduto; senza OAuth solo `Bearer`). Mai redirect, né con né senza slash
finale. `/mcp`, `/api/*` e `/.well-known/*` non passano mai dal fallback della PWA né dal service worker
(un 200 HTML farebbe ignorare al client il challenge). La protezione DNS-rebinding dell'SDK ammette l'host
di `ANKI_PUBLIC_URL` e `localhost` (421 per gli altri; spenta se `ANKI_PUBLIC_URL` manca, in sviluppo:
ogni richiesta ha comunque bisogno di un Bearer).

**Collegarlo.** Hermes / script: URL `https://…/mcp` e header `Authorization: Bearer ask_…`. App Claude,
Claude Code, MCP Inspector: solo l'URL `<ANKI_PUBLIC_URL>/mcp`; il client si registra, apre il browser
e l'utente consente nella PWA.

```bash
H=(-H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream')
curl -s localhost:8000/mcp "${H[@]}" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
curl -sN localhost:8000/mcp "${H[@]}" -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_decks","arguments":{}}}'
```

**Errori comuni**

| Cosa vedi | Perché |
|---|---|
| `401` + `invalid_token` | Token sbagliato o revocato; access token OAuth scaduto (il client lo rinnova) o collegamento revocato dalla PWA |
| `429` | Troppi Bearer sbagliati da quell'IP (stesso limite della REST, solo per chi manda un Bearer; un token revocato e gli access token OAuth non contano) |
| `/#/authorize?error=invalid_client` nella PWA | Il client non è registrato (o è uscito dai 50): ricollegalo dall'app |
| `421` / `403` Invalid Host / Origin | Host o `Origin` fuori da `ANKI_PUBLIC_URL`: controlla che Traefik non riscriva l'host |
| `413` | Body oltre 15 MB (50 MB per il resto del backend) |
| Errore dello strumento "occupata… riprova" | Collezione occupata (di solito una sync): equivale al 503 della REST |
| Errore dello strumento "scope «read»…" | L'accesso è `read`: serve `write` (Impostazioni → Agenti) |

**Note di implementazione.** SDK `mcp` **2.x** (`>=2.3,<3`): la linea stabile (Production/Stable dalla 2.0,
Python ≥ 3.10; il nostro Docker usa 3.13). `FastMCP` è `MCPServer` e il lifespan dell'app che la ospita
entra in `session_manager.run()` (lo fa `app/main.py`). Il server serve sia il protocollo 2025-11-25
(con `initialize`) sia il 2026-07-28 (senza handshake): lo decide l'SDK dall'header
`MCP-Protocol-Version`. È in modalità `stateless_http`: niente sessioni, quindi un riavvio dell'immagine
non lascia i client con un `Mcp-Session-Id` che dà 404, e l'identità si legge sempre dalla richiesta
corrente. Gli strumenti sono funzioni sincrone che l'SDK esegue in un thread.

## Dipendenze

`requirements.lock` fissa versioni e hash di tutte le dipendenze per l'immagine (e per la CI).
Dopo un cambio in `pyproject.toml`:

```bash
uv pip compile pyproject.toml --universal --generate-hashes --python-version 3.13 -o requirements.lock
```

La dipendenza del server MCP è `mcp>=2.3,<3` (tetto alla 3: un salto maggiore si prova prima); l'SDK
porta con sé `httpx2`, `cryptography`, `PyJWT`, `jsonschema` e `sse-starlette`. L'OAuth di `/mcp` non ne
aggiunge: token opachi e SHA-256 della libreria standard.

## Test

```bash
.venv/bin/python -m pytest -q
```

`tests/test_web.py` copre il serving della PWA: cache, fallback SPA, confine con `/api`, header,
limite al body, token da file e versione in `/api/health`. `tests/test_auth.py` copre il login OIDC
con un provider finto: PKCE, `state`, controlli sull'ID token, utenti e gruppi ammessi, CSRF,
cookie manomessi, logout, login di sviluppo.

`tests/test_mcp.py` copre il server MCP (elenco e annotazioni degli strumenti, permessi per scope,
`update_note` solo sulle note proprie, errori chiari, collezione occupata, sync
dopo la scrittura, un client dell'SDK su un uvicorn vero con entrambe le versioni del protocollo e la
risposta in streaming); `tests/test_mcp_auth.py` l'accesso: 401 e challenge esatti, rate limit, cookie che
non valgono, Host ammessi, niente redirect; `tests/test_oauth.py` l'authorization server: metadati,
registrazione e `redirect_uri` ammessi, consenso solo dalla sessione di una persona, errori che non tornano
a un client sconosciuto, PKCE, codice monouso, rotazione e riuso dei refresh token, revoca, riavvio, nome
dell'agente; `tests/test_media.py` i media. Nessun test fa rete.

`tests/test_hub.py` copre batch, idempotenza, tag riservati, anteprima, spostamenti e tag in blocco;
`tests/test_journal.py` il diario e l'annullamento (registrazione e non registrazione, undo di note create,
aggiornate e mazzi, salti per modifica successiva o carte studiate, `partial` e nuovo tentativo, 409,
isolamento tra agenti, permessi, persistenza e file corrotto, limiti di 200 voci e 30 giorni, MCP, log
senza segreti); `test_tokens.py` i token
(hash a riposo, rate limit e blocco, revoca, file illeggibile); `test_permissions.py` la matrice dei permessi;
`test_route_matrix.py` classifica ogni rotta `/api/*` (una rotta nuova non elencata fa fallire il test);
`test_study_undo.py` l'«Annulla» dello studio; `test_busy.py` i 503 con la collezione occupata; `test_sync_after_write.py`
il debounce della sync dopo la scrittura.

`tests/test_sync_e2e.py` avvia per ogni test un sync server locale (`python -m anki.syncserver`,
lo stesso protocollo di AnkiWeb) e un secondo client che fa da "Anki desktop": login, primo full
upload/download con i media, sync normale con review da entrambi i lati, conflitto 409 →
`/sync/full` in entrambe le direzioni (con backup), media nei due sensi, cambio di endpoint e
redirect del server, chiave revocata, rete giù, una sync alla volta con 503 e stato "in corso",
sync all'avvio e allo spegnimento. Nessun test parla con il vero AnkiWeb.

### Provare con un sync server a mano

```bash
SYNC_USER1=io:segreta SYNC_BASE=/tmp/anki-sync SYNC_PORT=27701 .venv/bin/python -m anki.syncserver &
ANKI_API_TOKEN=un-token-lungo-almeno-16 ANKI_DATA_DIR=/tmp/anki-dev \
ANKI_SYNC_ENDPOINT=http://127.0.0.1:27701/ ANKIWEB_USERNAME=io ANKIWEB_PASSWORD=segreta \
  .venv/bin/uvicorn app.main:create_app --factory --port 8001
```

Anki desktop può puntare allo stesso server (Preferenze → Sync → server personalizzato) per
provare il giro completo con un client vero.
