#!/usr/bin/env bash
# Server e host del login della build Android, per il workflow Android: dagli input dell'avvio
# manuale (INPUT_*), poi dalle variabili del repository (VAR_*), poi dai valori di produzione.
# Finiscono in $GITHUB_ENV, dove ogni riga è una variabile: per questo si accettano solo valori
# di una riga e della forma attesa (un a capo in un input aggiungerebbe variabili a piacere).
# capacitor.config.ts e prepare-www.mjs li ricontrollano.
set -euo pipefail

server="${INPUT_SERVER_URL:-${VAR_SERVER_URL:-https://anki.jshep.xyz}}"
hosts="${INPUT_AUTH_HOSTS:-${VAR_AUTH_HOSTS:-auth.jshep.xyz}}"
# «-»: nessun host del login (server di prova con ANKI_DEV_LOGIN)
[ "$hosts" = "-" ] && hosts=""

if ! [[ "$server" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?/?$ ]]; then
  echo "::error::Server non valido: serve https://host oppure https://host:porta"
  exit 1
fi
if ! [[ "$hosts" =~ ^([A-Za-z0-9.-]+(,[A-Za-z0-9.-]+)*)?$ ]]; then
  echo "::error::Host del login non validi: nomi host separati da virgola, oppure «-»"
  exit 1
fi

{
  echo "ANKI_SERVER_URL=$server"
  echo "ANKI_AUTH_HOSTS=$hosts"
} >> "$GITHUB_ENV"
echo "Server: $server · login: ${hosts:-nessuno}"
