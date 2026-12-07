-- ============================================================
-- db/migrations/005_api.sql
-- ============================================================
CREATE TABLE api_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label        text NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  scopes       text[] NOT NULL DEFAULT '{read}',
  channel_id   uuid,
  expires_at   timestamptz,
  revoked_at   timestamptz,
  last_used_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE idempotency_keys (
  key          text NOT NULL,
  token_id     uuid NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
  route        text NOT NULL,
  request_hash text NOT NULL,
  status       int,
  response     jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (key, token_id)
);
CREATE INDEX idempotency_expiry_idx ON idempotency_keys (expires_at);

CREATE TABLE api_events (
  id          bigserial PRIMARY KEY,
  channel_id  uuid,
  kind        text NOT NULL,
  payload     jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);
CREATE INDEX api_events_recent_idx ON api_events (created_at DESC);
-- campos que a API de vídeos lê e o código antigo não tinha
ALTER TABLE videos
  ADD COLUMN IF NOT EXISTS state       text NOT NULL DEFAULT 'rascunho',
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS tags        text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS language    text NOT NULL DEFAULT 'pt-BR';
