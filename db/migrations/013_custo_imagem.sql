-- Custo de imagem gerada (cost_entries.kind aceitava so cinco tipos).
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'cost_entries'::regclass AND contype = 'c'
              AND pg_get_constraintdef(oid) ILIKE '%tts_char%' LOOP
    EXECUTE format('ALTER TABLE cost_entries DROP CONSTRAINT %I', c.conname);
  END LOOP;
  ALTER TABLE cost_entries ADD CONSTRAINT cost_entries_kind_check
    CHECK (kind IN ('cpu_min','egress_gb','quota_unit','tts_char','storage_gb_day','imagem'));
END $$;
