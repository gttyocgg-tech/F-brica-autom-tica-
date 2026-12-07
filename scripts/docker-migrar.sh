#!/bin/sh
# Aplica db/migrations/*.sql uma vez cada, no mesmo formato do db/migrate.mjs (arquivo, hash, aplicado_at).
# Usado pelo docker-compose. Arquivo já aplicado e depois editado = divergente: para sem aplicar mais nada.
set -e
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -qc "CREATE TABLE IF NOT EXISTS schema_migrations (arquivo text PRIMARY KEY, hash text NOT NULL, aplicado_at timestamptz NOT NULL DEFAULT now())"

# 1) divergência: confere tudo antes de aplicar qualquer coisa
div=0
for f in /mig/*.sql; do
  n=$(basename "$f")
  h=$(sha256sum "$f" | cut -d' ' -f1)
  antes=$(psql "$DATABASE_URL" -tAc "SELECT hash FROM schema_migrations WHERE arquivo = '$n'")
  if [ -n "$antes" ] && [ "$antes" != "$h" ]; then echo "DIVERGENTE $n — ja aplicado com outro conteudo"; div=1; fi
done
if [ "$div" = "1" ]; then exit 2; fi

# 2) aplica o que falta
for f in /mig/*.sql; do
  n=$(basename "$f")
  h=$(sha256sum "$f" | cut -d' ' -f1)
  if [ "$(psql "$DATABASE_URL" -tAc "SELECT 1 FROM schema_migrations WHERE arquivo = '$n'")" = "1" ]; then continue; fi
  echo "-> $n"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -q -f "$f" -c "INSERT INTO schema_migrations (arquivo, hash) VALUES ('$n', '$h')"
done
