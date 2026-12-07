-- ============================================================
-- db/migrations/000_controle.sql
-- O executor (db/migrate.mjs) já cria esta tabela sozinho; ela fica aqui para documentar o formato.
-- ============================================================
CREATE TABLE IF NOT EXISTS schema_migrations (
  arquivo     text PRIMARY KEY,
  hash        text NOT NULL,
  aplicado_at timestamptz NOT NULL DEFAULT now()
);

-- Padrão para as migrações novas: tudo com guarda, para ser seguro rodar de novo.
--   CREATE TABLE IF NOT EXISTS
--   ALTER TABLE ... ADD COLUMN IF NOT EXISTS
--   DO $$ BEGIN ... EXCEPTION WHEN duplicate_object THEN NULL; END $$;   (constraints)
--
-- Regra de ouro: migração que já rodou NUNCA se edita (o hash muda e o executor recusa).
-- Para mudar algo, crie uma migração nova.
