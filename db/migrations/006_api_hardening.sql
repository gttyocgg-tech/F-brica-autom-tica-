-- ============================================================
-- db/migrations/006_api_hardening.sql
-- ============================================================
CREATE TABLE rate_buckets (
  token_id    uuid NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
  classe      text NOT NULL,
  tokens      numeric(12,3) NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (token_id, classe)
);

CREATE TABLE legacy_hits (
  rota        text NOT NULL,
  dia         date NOT NULL DEFAULT current_date,
  n           bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (rota, dia)
);

INSERT INTO settings (key, value) VALUES
  ('api_sunset_at', '"2027-06-01T00:00:00Z"'::jsonb)
ON CONFLICT (key) DO NOTHING;