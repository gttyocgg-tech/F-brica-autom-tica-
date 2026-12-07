-- Integridade: apagar um video apaga o que depende dele. Antes, so audit_issues e scripts tinham chave estrangeira.
-- Se houver linhas orfas (video_id sem video), esta migracao falha de proposito: limpe-as e rode de novo.
DO $$
DECLARE t text; c record;
BEGIN
  FOREACH t IN ARRAY ARRAY['assets','compliance_runs','originality_runs','audit_issues','retention_drops',
                           'render_jobs','video_schedule','uploads'] LOOP
    FOR c IN SELECT conname FROM pg_constraint
              WHERE conrelid = t::regclass AND contype = 'f' AND confrelid = 'videos'::regclass LOOP
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, c.conname);
    END LOOP;
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE',
                   t, t || '_video_cascade_fk');
  END LOOP;
END $$;

-- flags que algum dia foram gravadas como texto viram booleano de verdade
UPDATE settings SET value = to_jsonb((value #>> '{}') = 'true')
 WHERE key IN ('originality_block', 'compliance_block') AND jsonb_typeof(value) = 'string';

CREATE INDEX IF NOT EXISTS idempotency_limpeza_idx ON idempotency_keys (expires_at);

-- render no storage: o job guarda a semente, o proximo horario de tentativa e onde ficou o resultado
ALTER TABLE render_jobs ADD COLUMN IF NOT EXISTS seed bigint NOT NULL DEFAULT 0;
ALTER TABLE render_jobs ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz;
ALTER TABLE render_jobs ADD COLUMN IF NOT EXISTS output_key text;
