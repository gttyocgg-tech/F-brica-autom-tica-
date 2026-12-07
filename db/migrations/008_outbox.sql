-- ============================================================
-- db/migrations/008_outbox.sql
-- ============================================================
-- colunas que as regras de estado leem
ALTER TABLE videos
  ADD COLUMN IF NOT EXISTS template_id      uuid REFERENCES templates(id),
  ADD COLUMN IF NOT EXISTS voice_profile_id uuid REFERENCES voice_profiles(id),
  ADD COLUMN IF NOT EXISTS approved_at      timestamptz,
  ADD COLUMN IF NOT EXISTS sent_at          timestamptz;

CREATE TABLE audit_issues (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id    uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  sev         text NOT NULL CHECK (sev IN ('grave','media','leve')),
  at_sec      int,
  text        text NOT NULL,
  resolved_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_issues_open_idx ON audit_issues (video_id) WHERE resolved_at IS NULL;

ALTER TABLE videos DROP CONSTRAINT videos_state_check;
ALTER TABLE videos ADD CONSTRAINT videos_state_check CHECK (state IN (
  'pauta','roteiro','assets','render','auditoria','revisao','aprovado','enviando','enviado','publicado','falhou'
));

CREATE TABLE outbox (
  id           bigserial PRIMARY KEY,
  channel_id   uuid,
  kind         text NOT NULL,
  payload      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts     int NOT NULL DEFAULT 0,
  last_error   text
);
CREATE INDEX outbox_pendente_idx ON outbox (id) WHERE published_at IS NULL;

ALTER TABLE uploads ADD COLUMN IF NOT EXISTS last_error text;
