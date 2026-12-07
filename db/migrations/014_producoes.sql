-- "Produzir video": narrar -> imagens -> render, em segundo plano, com o andamento visivel.
CREATE TABLE IF NOT EXISTS producoes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id    uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed')),
  step        text NOT NULL DEFAULT 'narracao' CHECK (step IN ('narracao','imagens','render','fim')),
  detail      jsonb NOT NULL DEFAULT '{}',
  error       text,
  job_id      uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- uma producao ativa por video
CREATE UNIQUE INDEX IF NOT EXISTS producoes_ativa_idx ON producoes (video_id) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS producoes_video_idx ON producoes (video_id, created_at DESC);
