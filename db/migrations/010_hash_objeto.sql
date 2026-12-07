-- Hash do conteudo guardado junto do objeto: o upload ao YouTube usa o mesmo hash como chave de idempotencia.
ALTER TABLE storage_objects ADD COLUMN IF NOT EXISTS sha256 text;
CREATE INDEX IF NOT EXISTS storage_sha_idx ON storage_objects (sha256) WHERE sha256 IS NOT NULL;

-- Chave do render final no storage (preenchida por renderParaStorage). Publicar sem arquivo local le daqui.
ALTER TABLE videos ADD COLUMN IF NOT EXISTS rendered_key text;
