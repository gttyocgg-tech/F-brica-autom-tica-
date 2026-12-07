#!/bin/sh
# Aplica db/migrations/*.sql uma vez cada (registra em schema_migrations). Usado pelo docker-compose.dev.yml.
set -e
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -qc "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
for f in /mig/*.sql; do
  n=$(basename "$f")
  if [ "$(psql "$DATABASE_URL" -tAc "SELECT 1 FROM schema_migrations WHERE name = '$n'")" = "1" ]; then continue; fi
  echo "-> $n"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -q -f "$f" -c "INSERT INTO schema_migrations (name) VALUES ('$n')"
done
