-- Configuração fixa do canal (vem do "+ Canal") e o DNA tirado do canal de referência pelo agente Modelagem.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS minutos int CHECK (minutos IS NULL OR minutos BETWEEN 1 AND 180);
ALTER TABLE channels ADD COLUMN IF NOT EXISTS voz_estilo text;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS idioma text;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS formato text;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS ref_canais text;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS ref_thumbs text;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS ideia_edicao text;
-- aprovações do dono: {"perfil":"pendente|aprovado|recusado","banner":...,"voz":...}
ALTER TABLE channels ADD COLUMN IF NOT EXISTS aprovacoes jsonb NOT NULL DEFAULT '{}'::jsonb;
-- amostras de voz geradas pelo Mordomo: [{"voiceId","nome","arquivo","lote"}]
ALTER TABLE channels ADD COLUMN IF NOT EXISTS voz_amostras jsonb NOT NULL DEFAULT '[]'::jsonb;

-- DNA do canal: o que a Modelagem extraiu (capas, títulos, cenas, personagem, edição, áudio, roteiro).
CREATE TABLE IF NOT EXISTS channel_dna (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id  uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  versao      int NOT NULL,
  dna         jsonb NOT NULL,
  biblia      text NOT NULL,
  fontes      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel_id, versao)
);

-- Revisões do roteiro pelo Auditor (cada volta fica registrada).
CREATE TABLE IF NOT EXISTS script_reviews (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id       uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  script_version int NOT NULL,
  nota           numeric(4,2) NOT NULL,
  aprovado       boolean NOT NULL,
  notas          jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS script_reviews_video_idx ON script_reviews (video_id, created_at DESC);

-- Plano de cenas (storyboard) e capa de cada vídeo.
ALTER TABLE videos ADD COLUMN IF NOT EXISTS storyboard jsonb;
-- plano do roteiro (partes) feito pelo Roteirista
ALTER TABLE videos ADD COLUMN IF NOT EXISTS plano jsonb;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS pasta text;

-- novo agente: Modelagem
ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_agent_check;
ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_agent_check CHECK (agent IN ('modelagem','designer','pauteiro','roteirista','narrador','editor','auditor','publicador','mordomo'));
