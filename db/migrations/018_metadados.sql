-- Metadados de publicacao (titulo, descricao, tags) gerados pelo Publicador e validados por regras fixas.
ALTER TABLE videos ADD COLUMN IF NOT EXISTS metadata_ok boolean NOT NULL DEFAULT false;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS metadata_hash text;

CREATE TABLE IF NOT EXISTS metadata_versions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id   uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  versao     int NOT NULL,
  titulo     text NOT NULL,
  descricao  text NOT NULL,
  tags       text[] NOT NULL,
  score      numeric(4,2),
  valido     boolean NOT NULL DEFAULT false,
  problemas  jsonb NOT NULL DEFAULT '[]',
  criado_em  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (video_id, versao)
);
