-- Novo formato de API cadastrada: BeatAPI (texto, imagens e voz numa chave só; imagens e voz são tarefas assíncronas).
ALTER TABLE ia_apis DROP CONSTRAINT IF EXISTS ia_apis_formato_check;
ALTER TABLE ia_apis ADD CONSTRAINT ia_apis_formato_check CHECK (formato IN ('openai','anthropic','gemini','elevenlabs','beatapi'));
