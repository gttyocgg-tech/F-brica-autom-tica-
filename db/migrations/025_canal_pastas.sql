-- Duração-alvo do vídeo (em minutos) e estilo de voz escolhido na criação do canal.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS minutos int CHECK (minutos IS NULL OR minutos BETWEEN 1 AND 180);
ALTER TABLE channels ADD COLUMN IF NOT EXISTS voz_estilo jsonb;
