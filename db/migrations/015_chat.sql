-- Conversa com os agentes (uma conversa por canal e por agente) e ideias de video do Pauteiro.
CREATE TABLE IF NOT EXISTS chat_messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id  uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  agent       text NOT NULL CHECK (agent IN ('designer','pauteiro','roteirista','narrador','editor','auditor','publicador','mordomo')),
  role        text NOT NULL CHECK (role IN ('voce','agente')),
  text        text NOT NULL,
  meta        jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_messages_thread_idx ON chat_messages (channel_id, agent, created_at);

CREATE TABLE IF NOT EXISTS video_ideas (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id  uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  title       text NOT NULL,
  pitch       text NOT NULL DEFAULT '',
  source_url  text,
  status      text NOT NULL DEFAULT 'proposta' CHECK (status IN ('proposta','aprovada','rejeitada','criada')),
  video_id    uuid REFERENCES videos(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS video_ideas_channel_idx ON video_ideas (channel_id, created_at DESC);
