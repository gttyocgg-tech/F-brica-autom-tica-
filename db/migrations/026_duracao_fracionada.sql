-- Duração do vídeo em fração de minuto (ex.: 0,33 = 20 s), para testes curtos.
ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_minutos_check;
ALTER TABLE channels ALTER COLUMN minutos TYPE numeric(7,3);
ALTER TABLE channels ADD CONSTRAINT channels_minutos_check CHECK (minutos IS NULL OR (minutos >= 0.08 AND minutos <= 180));
