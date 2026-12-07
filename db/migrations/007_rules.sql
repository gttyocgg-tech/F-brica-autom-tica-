-- ============================================================
-- db/migrations/007_rules.sql
-- ============================================================
CREATE TABLE strikes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id   uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('copyright','comunidade','reuso')),
  youtube_id   text,
  at           timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz
);
CREATE INDEX strikes_channel_idx ON strikes (channel_id, at DESC);


INSERT INTO settings (key, value) VALUES ('strike_block_at', '2'::jsonb)
ON CONFLICT (key) DO NOTHING;
-- estados oficiais do vídeo. A 005 criou a coluna com padrão 'rascunho': converte antes de travar.
ALTER TABLE videos ALTER COLUMN state SET DEFAULT 'pauta';
UPDATE videos SET state = 'pauta' WHERE state = 'rascunho';
ALTER TABLE videos ADD CONSTRAINT videos_state_check CHECK (state IN (
  'pauta','roteiro','assets','render','auditoria','revisao','aprovado','enviado','publicado','falhou'
));
