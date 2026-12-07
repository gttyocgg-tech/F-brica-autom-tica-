-- ============================================================
-- db/migrations/003_three_pillars.sql
-- ============================================================

-- 1) cota por projeto ---------------------------------------
CREATE TABLE oauth_projects (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label         text NOT NULL UNIQUE,
  client_id     text NOT NULL,
  units_budget  int  NOT NULL DEFAULT 10000,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE channel_projects (
  channel_id  uuid NOT NULL,
  project_id  uuid NOT NULL REFERENCES oauth_projects(id) ON DELETE CASCADE,
  priority    int  NOT NULL DEFAULT 100,
  PRIMARY KEY (channel_id, project_id)
);

ALTER TABLE quota_usage ADD COLUMN project_id uuid REFERENCES oauth_projects(id) ON DELETE CASCADE;

INSERT INTO oauth_projects (label, client_id) VALUES ('padrao', 'substituir');
UPDATE quota_usage SET project_id = (SELECT id FROM oauth_projects WHERE label = 'padrao');

ALTER TABLE quota_usage ALTER COLUMN project_id SET NOT NULL;
ALTER TABLE quota_usage DROP CONSTRAINT quota_usage_pkey;
ALTER TABLE quota_usage ADD PRIMARY KEY (project_id, day);

-- 2) originalidade ------------------------------------------
CREATE TABLE originality_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id      uuid NOT NULL,
  own_ratio     numeric(5,4) NOT NULL,
  literal_ratio numeric(5,4) NOT NULL,
  score         numeric(5,2) NOT NULL,
  passed        boolean NOT NULL,
  sentences     jsonb NOT NULL,
  llm_notes     jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX originality_video_idx ON originality_runs (video_id, created_at DESC);

ALTER TABLE videos
  ADD COLUMN source_text text,
  ADD COLUMN source_url  text;

-- 3) retenção -----------------------------------------------
CREATE TABLE retention_snapshots (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id      uuid NOT NULL,
  channel_id    uuid NOT NULL,
  day           date NOT NULL,
  views         bigint NOT NULL DEFAULT 0,
  avg_view_sec  numeric(10,2),
  watched_pct   numeric(6,4),
  collected_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (video_id, day)
);

CREATE TABLE retention_drops (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id      uuid NOT NULL,
  channel_id    uuid NOT NULL,
  at_sec        int NOT NULL,
  ratio_before  numeric(6,4) NOT NULL,
  ratio_after   numeric(6,4) NOT NULL,
  slope         numeric(8,5) NOT NULL,
  detected_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (video_id, at_sec)
);
CREATE INDEX retention_drops_channel_idx ON retention_drops (channel_id, detected_at DESC);

INSERT INTO settings (key, value) VALUES
  ('originality_min', '0.25'::jsonb),
  ('originality_block', 'true'::jsonb)
ON CONFLICT (key) DO NOTHING;
