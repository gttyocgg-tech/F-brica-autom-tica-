-- ============================================================
-- db/migrations/001_factory.sql
-- ============================================================
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO settings (key, value) VALUES
  ('kill_switch', 'false'::jsonb),
  ('daily_unit_budget', '10000'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- 16: templates versionados ---------------------------------
CREATE TABLE templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  version     int  NOT NULL,
  spec        jsonb NOT NULL,           -- fonte, posição de legenda, curva de zoom, bed
  created_at  timestamptz NOT NULL DEFAULT now(),
  retired_at  timestamptz,
  UNIQUE (name, version)
);

-- 11: perfil de voz fixo por canal --------------------------
CREATE TABLE voice_profiles (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id    uuid NOT NULL UNIQUE,
  provider      text NOT NULL,
  voice_id      text NOT NULL,
  rate          numeric(4,2) NOT NULL DEFAULT 1.00,
  pitch         numeric(4,2) NOT NULL DEFAULT 0.00,
  breath_ms     int NOT NULL DEFAULT 220,
  profile_hash  text NOT NULL,          -- sha256 do spec normalizado
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- 12: séries -------------------------------------------------
CREATE TABLE series (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id    uuid NOT NULL,
  name          text NOT NULL,
  playlist_id   text,
  episode_seq   int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel_id, name)
);

-- 2: assets e licenças --------------------------------------
CREATE TABLE assets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id      uuid NOT NULL,
  role          text NOT NULL CHECK (role IN ('imagem','audio','clipe','capa')),
  storage_key   text NOT NULL,
  content_hash  text NOT NULL,          -- sha256 do binário
  phash         text,                   -- dHash 64-bit em hex
  fetched_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assets_video_idx ON assets (video_id);
CREATE INDEX assets_hash_idx  ON assets (content_hash);

CREATE TABLE asset_licenses (
  asset_id        uuid PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  license         text NOT NULL CHECK (license IN ('public_domain','cc0','cc_by','cc_by_sa','own')),
  source_url      text NOT NULL,
  license_url     text,
  attribution     text,
  verified_at     timestamptz,
  verified_by     text
);

-- 13: índice de duplicata -----------------------------------
CREATE TABLE content_fingerprints (
  video_id      uuid PRIMARY KEY,
  channel_id    uuid NOT NULL,
  script_simhash text NOT NULL,         -- 64-bit hex
  visual_phash   text,                  -- agregado 64-bit hex
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- 3: portão de compliance -----------------------------------
CREATE TABLE compliance_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id    uuid NOT NULL,
  passed      boolean NOT NULL,
  checks      jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- 6: slots (colisão resolvida no banco) ---------------------
-- O Postgres não aceita "timestamptz - interval" direto no índice (não é IMMUTABLE).
-- Com minutos fixos o resultado é sempre o mesmo, então a função pode ser marcada IMMUTABLE.
CREATE FUNCTION slot_range(t timestamptz) RETURNS tstzrange
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT tstzrange(t - interval '30 min', t + interval '30 min') $$;

CREATE TABLE video_schedule (
  video_id      uuid PRIMARY KEY,
  channel_id    uuid NOT NULL,
  publish_at    timestamptz NOT NULL,
  upload_at     timestamptz NOT NULL,
  visibility    text NOT NULL CHECK (visibility IN ('publico','privado')),
  tz_offset_min int  NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  EXCLUDE USING gist (
    channel_id WITH =,
    slot_range(publish_at) WITH &&
  )
);
CREATE INDEX video_schedule_upload_idx ON video_schedule (upload_at);

-- 4: idempotência de upload --------------------------------
CREATE TABLE uploads (
  content_hash    text PRIMARY KEY,
  video_id        uuid NOT NULL,
  channel_id      uuid NOT NULL,
  state           text NOT NULL DEFAULT 'reserved'
                  CHECK (state IN ('reserved','uploading','done','failed')),
  youtube_id      text,
  session_uri     text,
  bytes_sent      bigint NOT NULL DEFAULT 0,
  attempts        int NOT NULL DEFAULT 0,
  reserved_at     timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uploads_youtube_idx ON uploads (youtube_id) WHERE youtube_id IS NOT NULL;

-- 5: cota ---------------------------------------------------
CREATE TABLE quota_usage (
  day    date PRIMARY KEY,
  units  int NOT NULL DEFAULT 0,
  CONSTRAINT quota_nonneg CHECK (units >= 0)
);

-- 17: custo -------------------------------------------------
CREATE TABLE cost_entries (
  id            bigserial PRIMARY KEY,
  video_id      uuid,
  channel_id    uuid,
  kind          text NOT NULL CHECK (kind IN ('cpu_min','egress_gb','quota_unit','tts_char','storage_gb_day')),
  qty           numeric(12,3) NOT NULL,
  unit_cents    numeric(12,4) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cost_video_idx   ON cost_entries (video_id);
CREATE INDEX cost_created_idx ON cost_entries (created_at);

-- 1: fila de render ----------------------------------------
CREATE TABLE render_jobs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id        uuid NOT NULL,
  template_id     uuid NOT NULL REFERENCES templates(id),
  voice_profile_id uuid NOT NULL REFERENCES voice_profiles(id),
  args            jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','running','done','failed','canceled')),
  attempts        int NOT NULL DEFAULT 0,
  max_attempts    int NOT NULL DEFAULT 3,
  progress        numeric(5,2) NOT NULL DEFAULT 0,
  locked_at       timestamptz,
  locked_by       text,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX render_jobs_pick_idx ON render_jobs (created_at)
  WHERE status = 'queued';
CREATE INDEX render_jobs_video_idx ON render_jobs (video_id);

-- 8: variantes de capa -------------------------------------
CREATE TABLE thumbnail_variants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id    uuid NOT NULL,
  variant_no  int  NOT NULL,
  storage_key text NOT NULL,
  contrast    numeric(5,2),
  ink_coverage numeric(5,4),
  small_legibility numeric(5,2),
  uploaded_at timestamptz,
  ctr_7d      numeric(6,3),
  winner      boolean NOT NULL DEFAULT false,
  UNIQUE (video_id, variant_no)
);

-- 21: faixas de idioma -------------------------------------
CREATE TABLE audio_tracks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id    uuid NOT NULL,
  lang        text NOT NULL,            -- BCP-47
  kind        text NOT NULL CHECK (kind IN ('dub','subtitle')),
  storage_key text NOT NULL,
  uploaded_at timestamptz,
  UNIQUE (video_id, lang, kind)
);
