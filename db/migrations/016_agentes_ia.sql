-- Agentes de IA com contrato, memoria por canal e casos de ouro (a 013 original ja era de custo de imagem).
CREATE TABLE IF NOT EXISTS agentes (
  chave       text PRIMARY KEY,
  papel       text NOT NULL,
  modelo      text NOT NULL,
  temperatura numeric(3,2) NOT NULL DEFAULT 0.30,
  rubrica     text NOT NULL,
  ferramentas text[] NOT NULL DEFAULT '{}',
  ativo       boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS execucoes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agente      text NOT NULL REFERENCES agentes(chave),
  video_id    uuid,
  rodada      int NOT NULL DEFAULT 1,
  entrada     jsonb NOT NULL,
  saida       jsonb,
  valido      boolean NOT NULL DEFAULT false,
  score       numeric(4,2),
  ms          int,
  erro        text,
  criado_em   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS execucoes_video_idx ON execucoes (video_id, criado_em DESC);

CREATE TABLE IF NOT EXISTS regras_canal (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  agente     text NOT NULL,
  regra      text NOT NULL,
  origem     text NOT NULL,
  acertos    int NOT NULL DEFAULT 0,
  erros      int NOT NULL DEFAULT 0,
  peso       numeric(4,2) NOT NULL DEFAULT 1.00,
  ativa      boolean NOT NULL DEFAULT true,
  criado_em  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT regra_unica UNIQUE (channel_id, agente, regra)
);

CREATE TABLE IF NOT EXISTS casos_ouro (
  id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agente   text NOT NULL,
  entrada  jsonb NOT NULL,
  esperado jsonb NOT NULL,
  criterio text NOT NULL CHECK (criterio IN ('igual','contem','minimo','maximo')),
  criado_em timestamptz NOT NULL DEFAULT now()
);

INSERT INTO settings (key, value) VALUES
  ('agente_rodadas', '3'::jsonb),
  ('agente_nota_minima', '8.5'::jsonb),
  ('agente_tolerancia_falso', '0.25'::jsonb),
  ('agente_max_ferramentas', '6'::jsonb)
ON CONFLICT (key) DO NOTHING;
