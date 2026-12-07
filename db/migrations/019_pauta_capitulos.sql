-- Pauta com angulos, capitulos medidos apos o render, nicho do canal e invalidacao dos metadados ao editar.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS niche text;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS angulos jsonb;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS chapters text[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION invalida_metadados() RETURNS trigger AS $$
BEGIN
  IF NEW.title IS DISTINCT FROM OLD.title
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.tags IS DISTINCT FROM OLD.tags THEN
    NEW.metadata_ok := false;
    NEW.metadata_hash := NULL;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DO $$ BEGIN
  CREATE TRIGGER videos_invalida_metadados BEFORE UPDATE ON videos
    FOR EACH ROW EXECUTE FUNCTION invalida_metadados();
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
