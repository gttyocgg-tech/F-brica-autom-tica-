-- Casos de ouro com estado e historico de avaliacoes dos agentes.
ALTER TABLE casos_ouro ADD COLUMN IF NOT EXISTS ativo boolean NOT NULL DEFAULT true;
ALTER TABLE casos_ouro ADD COLUMN IF NOT EXISTS ultima_taxa numeric(4,3);
ALTER TABLE casos_ouro ADD COLUMN IF NOT EXISTS rodado_em timestamptz;

CREATE TABLE IF NOT EXISTS evals (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agente    text NOT NULL,
  casos     int NOT NULL,
  acertos   int NOT NULL,
  taxa      numeric(4,3) NOT NULL,
  falhas    jsonb NOT NULL DEFAULT '[]',
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS evals_agente_idx ON evals (agente, criado_em DESC);
