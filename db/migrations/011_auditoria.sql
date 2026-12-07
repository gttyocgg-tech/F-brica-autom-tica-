-- Colunas que o portao (gates.ts) le para montar a Meta do compliance.
-- scripts e audit_issues ja existem (000_core, 008_outbox); aqui entra so o que faltava.
ALTER TABLE assets ADD COLUMN IF NOT EXISTS bytes bigint;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS thumbnail_key text;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS has_narration boolean NOT NULL DEFAULT false;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS synthetic boolean NOT NULL DEFAULT true;

INSERT INTO settings (key, value) VALUES ('compliance_block', 'true'::jsonb)
ON CONFLICT (key) DO NOTHING;
