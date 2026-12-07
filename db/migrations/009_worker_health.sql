-- ============================================================
-- db/migrations/009_worker_health.sql
-- ============================================================
CREATE TABLE worker_heartbeats (
  id       text PRIMARY KEY,
  papel    text NOT NULL CHECK (papel IN ('render','outbox','web')),
  at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX worker_heartbeats_at_idx ON worker_heartbeats (at DESC);

INSERT INTO settings (key, value) VALUES ('worker_stale_sec', '120'::jsonb)
ON CONFLICT (key) DO NOTHING;