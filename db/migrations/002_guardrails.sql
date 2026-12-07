-- ============================================================
-- db/migrations/002_guardrails.sql
-- ============================================================
INSERT INTO settings (key, value) VALUES
  ('disk_reserve_gb', '20'::jsonb),
  ('default_video_ceiling_cents', '45'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- 13: pré-voo de asset -------------------------------------
CREATE TABLE preflight_results (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id    uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  ok          boolean NOT NULL,
  checks      jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX preflight_asset_idx ON preflight_results (asset_id, created_at DESC);

-- 15: consentimento de clonagem ----------------------------
CREATE TABLE voice_consents (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id       uuid NOT NULL,
  signer           text NOT NULL,
  statement_sha256 text NOT NULL,
  audio_sha256     text NOT NULL,
  audio_sec        int  NOT NULL,
  signed_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT consent_min_audio CHECK (audio_sec >= 600)
);

-- 20: manifest de render -----------------------------------
CREATE TABLE render_manifests (
  job_id           uuid PRIMARY KEY REFERENCES render_jobs(id) ON DELETE CASCADE,
  manifest         jsonb NOT NULL,
  manifest_sha256  text NOT NULL,
  ffmpeg_version   text NOT NULL,
  seed             bigint NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- 21: ciclo de vida do storage -----------------------------
CREATE TABLE storage_objects (
  key          text PRIMARY KEY,
  video_id     uuid,
  tier         text NOT NULL CHECK (tier IN ('intermediate','final','manifest','thumb')),
  bytes        bigint NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  delete_after timestamptz,
  deleted_at   timestamptz
);
CREATE INDEX storage_sweep_idx ON storage_objects (delete_after)
  WHERE deleted_at IS NULL AND delete_after IS NOT NULL;

-- 22: teto de custo ----------------------------------------
CREATE TABLE video_budgets (
  video_id      uuid PRIMARY KEY,
  ceiling_cents numeric(10,2) NOT NULL,
  canceled_at   timestamptz
);

-- 23: trava por canal (observabilidade) --------------------
CREATE TABLE channel_locks (
  channel_id   uuid PRIMARY KEY,
  holder       text NOT NULL,
  acquired_at  timestamptz NOT NULL DEFAULT now()
);

-- 24: concorrência de nicho --------------------------------
CREATE TABLE competitors (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id  uuid NOT NULL,
  external_id text NOT NULL,
  handle      text NOT NULL,
  niche       text NOT NULL,
  UNIQUE (channel_id, external_id)
);

CREATE TABLE competitor_videos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competitor_id  uuid NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
  youtube_id     text NOT NULL UNIQUE,
  published_at   timestamptz NOT NULL,
  title          text NOT NULL,
  topic_key      text NOT NULL
);
CREATE INDEX competitor_videos_topic_idx ON competitor_videos (topic_key, published_at DESC);

CREATE TABLE niche_gaps (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  niche       text NOT NULL,
  topic_key   text NOT NULL,
  first_seen  timestamptz NOT NULL DEFAULT now(),
  covered_at  timestamptz,
  video_id    uuid,
  UNIQUE (niche, topic_key)
);
