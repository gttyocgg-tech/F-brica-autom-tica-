-- Permite suspender a invalidacao em normalizacoes em massa (set_config 'fabrica.sem_invalidar' = '1').
CREATE OR REPLACE FUNCTION invalida_metadados() RETURNS trigger AS $$
BEGIN
  IF coalesce(current_setting('fabrica.sem_invalidar', true), '0') = '1' THEN
    RETURN NEW;
  END IF;

  IF NEW.title IS DISTINCT FROM OLD.title
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.tags IS DISTINCT FROM OLD.tags THEN
    NEW.metadata_ok := false;
    NEW.metadata_hash := NULL;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
