-- ============================================================
-- db/migrations/000_core.sql
-- Tabelas base que os módulos usam mas as outras migrações não criam
-- (canais, vídeos e roteiros). Rodar ANTES da 001.
-- ============================================================
CREATE TABLE channels (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE videos (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id    uuid NOT NULL REFERENCES channels(id),
  title         text NOT NULL,
  youtube_id    text UNIQUE,
  published_at  timestamptz,
  duration_sec  int,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX videos_channel_idx ON videos (channel_id, published_at DESC);

CREATE TABLE scripts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id    uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  version     int  NOT NULL,
  texto       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (video_id, version)
);
