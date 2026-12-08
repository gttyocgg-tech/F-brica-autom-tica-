-- APIs de IA cadastradas pelo painel (qualquer site que venda API). A chave fica cifrada (AES-256-GCM).
CREATE TABLE IF NOT EXISTS ia_apis (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome           text NOT NULL,
  descricao      text NOT NULL DEFAULT '',
  formato        text NOT NULL DEFAULT 'openai' CHECK (formato IN ('openai','anthropic','gemini')),
  url            text NOT NULL,
  chave_cifrada  text NOT NULL,
  chave_fim      text NOT NULL DEFAULT '',
  modelos        text[] NOT NULL DEFAULT '{}',
  ativa          boolean NOT NULL DEFAULT true,
  ordem          integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ia_apis_ordem_idx ON ia_apis (ordem, created_at);
