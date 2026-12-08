-- Identidade visual do canal criada pelo Designer: foto de perfil e banner (imagens geradas, guardadas no storage).
CREATE TABLE IF NOT EXISTS channel_branding (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id  uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('perfil','banner')),
  storage_key text NOT NULL,
  mime        text NOT NULL,
  prompt      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS channel_branding_idx ON channel_branding (channel_id, kind, created_at DESC);
