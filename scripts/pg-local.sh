#!/bin/sh
# Start (or stop) a throwaway local Postgres cluster under .task/pg for
# development and tests. Nothing here touches Neon or any shared database.
#
#   npm run db:local          start on 127.0.0.1:54329 (creates the cluster once)
#   npm run db:local -- stop  stop it
#
# Then use:
#   DATABASE_URL=postgres://postgres@127.0.0.1:54329/ssd_dev
#   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres
set -eu

PG_BIN="${PG_BIN:-}"
if [ -z "$PG_BIN" ]; then
  if command -v pg_ctl >/dev/null 2>&1; then
    PG_BIN="$(dirname "$(command -v pg_ctl)")"
  elif [ -x /opt/homebrew/opt/postgresql@18/bin/pg_ctl ]; then
    PG_BIN=/opt/homebrew/opt/postgresql@18/bin
  else
    echo "pg_ctl not found. Install Postgres 18 or set PG_BIN." >&2
    exit 1
  fi
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATA="$ROOT/.task/pg/data"
LOG="$ROOT/.task/pg/postgres.log"
PORT="${PG_LOCAL_PORT:-54329}"

if [ "${1:-start}" = "stop" ]; then
  "$PG_BIN/pg_ctl" -D "$DATA" stop -m fast
  exit 0
fi

if [ ! -f "$DATA/PG_VERSION" ]; then
  mkdir -p "$ROOT/.task/pg"
  "$PG_BIN/initdb" -D "$DATA" -U postgres --auth=trust --encoding=UTF8 --locale=C >/dev/null
fi

if "$PG_BIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; then
  echo "Postgres already running on 127.0.0.1:$PORT"
else
  "$PG_BIN/pg_ctl" -D "$DATA" -l "$LOG" -w \
    -o "-p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories= -c fsync=off" start
fi

"$PG_BIN/psql" -h 127.0.0.1 -p "$PORT" -U postgres -tAc \
  "SELECT 1 FROM pg_database WHERE datname = 'ssd_dev'" | grep -q 1 ||
  "$PG_BIN/createdb" -h 127.0.0.1 -p "$PORT" -U postgres ssd_dev

echo "DATABASE_URL=postgres://postgres@127.0.0.1:$PORT/ssd_dev"
echo "TEST_DATABASE_URL=postgres://postgres@127.0.0.1:$PORT/postgres"
