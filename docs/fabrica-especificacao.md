# Fábrica de vídeos: decisões do debate

Estado: **parte visual feita em modo demo (simulado)**. O servidor de agentes ainda não existe.

## Estrutura
- Uma casa-modelo igual para todos os canais (não trocar de cenário).
- **Um painel por canal** (opção A: um servidor, painéis com link, token e pastas próprios). Cada canal é criado pelo botão **+ Canal**.
- 7 personagens por canal, com cor fixa por função: Designer (rosa), Pauteiro (amarelo), Roteirista (roxo), Narrador (laranja), Editor (verde-água), Auditor (vermelho), Mordomo (cinza-azulado).
- Fluxo: Pauteiro → (ok do tema) → Roteirista → Auditor → (ok do roteiro) → Narrador → Editor → Auditor → Publicador (prepara; envio privado só depois do ok).
- Designer: salva a capa e o banner na pasta; o usuário baixa. Não é automático.
- Mordomo: cria as pastas por agente antes do trabalho, mantém a casa limpa (lixeira de 7 dias).

## Auditor (porteiro de todas as etapas)
- Devolve ao agente com o motivo, o minuto exato e a gravidade.
- Aprova só com nota **>= 9,9 / 10** e **zero erro grave**. Limite de **10 voltas**.
- No limite: **revisão manual** com a lista de erros (minutos). Erro grave **para** o fluxo (não gasta narração nem render).
- Usa modelo diferente do escritor, busca fontes e checagens por código. Checa diretrizes do YouTube e originalidade.
- Conversa por chat: transforma o feedback do usuário em tarefa para o agente certo; tudo volta a ser auditado.

## Regras de conteúdo
- **Modelagem, nunca cópia:** o Pauteiro extrai só a fórmula; o Roteirista não recebe o roteiro de referência.
- **Licença por arquivo** (`licencas.json`): livre / exige crédito / bloqueado. Sem licença provada = erro grave. Trechos de filme, notícia, música e vídeo de outro canal são bloqueados por padrão.
- Nota do Auditor aparece só no painel, nunca na descrição pública do YouTube.

## Ferramentas
- ffmpeg, Python (Pillow, NumPy, Requests), edge-tts (reserva), ElevenLabs e Gemini (já conectados), YouTube Data API v3 (no lugar do yt-dlp), banco de imagens livres, Hub de IA por API.
- Aba **Ferramentas** nas configurações: chaves só no servidor, mascaradas, token de administrador separado, várias contas por serviço.
- Publicador: API oficial com OAuth, uma conexão por canal. App não verificado envia como privado.
- Pauteiro: análise de nicho, subnicho, micronicho e dos 6 idiomas (en, pt, es, de, fr, it). Receita por idioma é só estimativa.

## Hospedagem
- Ficar na Railway. Medir o tempo de cada etapa nos primeiros vídeos; só mudar para VPS se o render ou o disco pedirem.
- Estimativa: 1 a 3 vídeos por dia por canal; recomendado 1 por dia.

## Já feito
- Personagens com nome, cor e visual por função, em demo.
- Lateral com cartões por canal e aba **Prontos** (nota, aviso do Auditor, data).
- Topo limpo no celular; seção Ferramentas (estado) nas configurações.

## Servidor de pastas (feito)
- `server/factory/store.ts` + rotas `/api/fabrica/*`. Pasta raiz: `FABRICA_DATA_DIR` (ou `/data` quando hospedado; na Railway montar um volume em `/data`).
- Estrutura: `canais/<canal>/<video>/01-pauteiro … 07-publicador` + `manifest.json`; lixeira `_lixeira` de 7 dias.
- Permissões no servidor: cada agente escreve só na própria pasta e lê só as etapas anteriores; o Mordomo cria pastas, move para a lixeira e "ajeita", mas não escreve conteúdo.
- Escrever exige o token principal (o mesmo do ingest); ler exige o token de visualização.

## Painel: pastas, programação e Publicador (feito, demo)
- Botão **Pastas** acima do zoom (com botão **Ajeitar**: o Mordomo recria pastas que faltam e esvazia a lixeira com mais de 7 dias; precisa da senha de administrador): lista as pastas por agente (só aparecem quando o agente começa; o Mordomo cria e nomeia). Filtros imagens/vídeos/roteiros/áudio e download (real só no modo ao vivo).
- Aba **Prontos**: menu **⋮** em cada vídeo → **Programar** (data e horário da estreia, padrão 11:00). Escolhe o **canal do YouTube** (entre os salvos) e **Público** (estreia programada) ou **Privado** (só envia). No Público, o Publicador envia **1 hora antes** (10:00) e usa a programação nativa do YouTube (`publishAt`: fica privado e vira público sozinho). Salvo só no aparelho por enquanto.
- Botão **Conversa** (acima de Pastas): fala com todos ou com um agente (ex.: "Publicador, programe uma semana"). Os agentes avisam no chat quando algo falha (ex.: API do YouTube). Respostas simuladas por enquanto; as mensagens ficam guardadas para o servidor ler.
- Novo agente **Publicador** (título, descrição, capa, postagem). Por enquanto só prepara; privado até o usuário liberar.

## Cofre de chaves (feito)
- Configurações → Ferramentas: entra como administrador (token principal), vê o status de cada API (só os 4 últimos caracteres), **adiciona, troca ou remove** chaves, e cadastra **outra API** com nome livre.
- Servidor: `server/factory/vault.ts`, criptografia AES-256-GCM em `<pasta da fábrica>/_cofre/chaves.json` (permissão 600). Rotas `/api/fabrica/chaves` exigem o token de administrador, inclusive para ler o status; o valor nunca volta ao painel.
- Chave de criptografia: `FABRICA_VAULT_SECRET` (se existir) ou o token principal. Se o segredo mudar, as chaves salvas não abrem mais (é preciso cadastrar de novo).
- ElevenLabs e Gemini vêm injetadas pela Railway e aparecem como "conectada na Railway".
- Falta: os agentes usarem as chaves (`KeyVault.get`) e o painel dizer qual agente usa qual.

## Contas do YouTube (feito, sem envio ainda)
- Configurações → Ferramentas → **Contas do YouTube**: por canal, **Conectar conta** (login do Google, OAuth 2.0, escopos `youtube.upload` e `youtube.readonly`), **Trocar** e **Desconectar**.
- Precisa antes cadastrar no cofre o **ID** e o **segredo** do app Google (`youtube-client-id`, `youtube-client-secret`). Endereço de retorno no Google: `<endereço do painel>/api/fabrica/youtube/retorno`.
- O token de cada canal fica no cofre criptografado (`yt-<canal>`); o painel só vê o nome do canal conectado.
- Atenção: app Google em modo "Testando" faz o token expirar em 7 dias; é preciso "Publicar o app" (pode ficar sem verificação).
- Regras da programação: data e hora reais, estreia ao menos 70 min à frente e no máximo 90 dias, 30 min de folga entre vídeos do mesmo canal, sem erro grave do Auditor. O instante fica salvo em ISO com fuso (`publishAtIso`, `uploadAtIso`).
- Pronto: módulo de envio `server/factory/ytUpload.ts` (upload resumível, privado + `publishAt`). Falta: o Publicador chamar esse módulo com o token do cofre e a hora certa.

## Módulos do servidor da fábrica (adicionados, ainda desligados)
- Em `server/factory/`: `render` (fila de render com ffmpeg), `upload` (envio resumível e idempotente), `thumbnails` (análise e variantes de capa), `audioTracks` (localizações e legendas), `templates`, `assets` (licenças e créditos), `compliance` (portão antes de postar), `voices` (voz fixa por canal), `series`, `duplicate` (simhash/dhash), `slots` (horários sem colisão), `quota` (cota do YouTube), `cost`, `settings` (kill switch), `backup` (pg_dump criptografado), `db`.
- Banco: `db/migrations/001_factory.sql` (Postgres). **Nada disso roda ainda**: o servidor principal não importa esses módulos, e eles precisam de `DATABASE_URL`, do Postgres no Railway, de `ffmpeg` e `pg_dump` na imagem, e de `BACKUP_KEY` (e, se quiser cópia fora, `R2_*`).
- Ajustes feitos ao adicionar: `upload.ts` usava `require` num módulo ESM (quebraria); `render.enqueue` enviava `args` como array do Postgres em coluna jsonb (agora vai como JSON); `backup.ts` escrevia depois de fechar o arquivo e não notava falha do `pg_dump` (agora apaga o backup ruim e dá erro); `thumbnails` dava contraste alto para imagem de um tom só (agora dá 1).
- Atenção: a política de `slots.ts` (3 horários fixos, no máximo 2 por dia, 180 min de folga) é mais rígida que a do painel (30 min de folga). Alinhar quando o painel passar a falar com o servidor.

## Falta fazer
1. Um painel por canal (link e token próprios).
2. Ligar o painel ao servidor de pastas (hoje **+ Canal** e **Prontos** ainda são locais/demo), zip de download, cofre de chaves.
3. Chat com os agentes; Auditor real; Publicador (YouTube OAuth).
4. PC por agente, TV de status e remoção das mesas sobrando.
5. Animação do Mordomo varrendo.
6. Corrigir o chão que pisca no celular e remover as chaves `?dbg`.
7. Dockerfile com ffmpeg e Python.

## Módulos da fábrica — segunda leva (inativos até ligar o Postgres)

Ficam em `server/factory/` e **não** são carregados pelo servidor do painel. Precisam de `DATABASE_URL`, `ffmpeg`, `pg_dump` e `BACKUP_KEY` (opcional `R2_*`). Migrações: `DATABASE_URL=... node scripts/migrate.mjs` (000 a 004).

- **Originalidade** (`originality.ts`): compara roteiro × fonte por 4-gramas; reprovado devolve um brief de reescrita.
- **Retenção** (`retention.ts`): quedas de audiência viram alvos de edição.
- **Multi-projeto OAuth** (`projects.ts`, `quota.ts`): cota por projeto Google, reserva com `FOR UPDATE`, PKCE; segredos via `secrets.ts` (cofre).
- **Guardas**: `locks.ts` (trava por canal), `budget.ts` (teto de custo cancela o render), `disk.ts`, `lifecycle.ts` (armazenamento por camada), `manifest.ts` (hash estável + re-render com mesma semente), `preflight.ts` (ffprobe), `cta.ts`, `voiceClone.ts` (com registro de consentimento), `competition.ts`, `gates.ts`, `health.ts`.
- **Crons**: `index.ts` → `startCrons()`.
- Testes de banco: `TEST_DATABASE_URL=... npx vitest run tests/factory-db.test.ts`.

Pontos de atenção: a política de `slots.ts` (3 horários fixos, máx. 2/dia, 180 min) é mais rígida que a do painel (30 min); `competition.gaps()` compara `script_simhash` com `topic_key` (provavelmente nunca marca "coberto").

- **Rotas de projetos OAuth** (`routes-projects.ts`): criar/ativar projeto Google, definir client secret (vai para o cofre), vincular a canal, iniciar/concluir OAuth, cota e retenção por canal. Só admin. Ainda não montadas no `http.ts` (dependem do Postgres).
- **Detecção de quedas** (`detectDrops` em `retention.ts`) agora é função pura, com testes (`tests/retention-drops.test.ts`, `tests/originality.test.ts`).

## API v1 (inativa até ligar o Postgres)

- `http-kit.ts`: erros RFC 9457 com `code`, token por escopo (`read/write/publish/admin`) e por canal, limite por minuto, `Idempotency-Key` (com `abort()` para liberar após falha), paginação por cursor, ETag/If-Match, validação de corpo (`shape`/`f`).
- `routes-v1.ts`: listar vídeos, iniciar render (202), publicar (YouTube com cota e trava), reprogramar (exige If-Match).
- `routes-tokens.ts`: emitir (o token cru aparece uma única vez) e revogar.
- `routes-events.ts`: SSE com `emitir()`.
- Migração `005_api.sql`: `api_tokens`, `idempotency_keys`, `api_events` e colunas `state/description/tags/language` em `videos`.

## API v1 — endurecimento (inativo até ligar o Postgres)

- `rate-limit.ts`: balde de fichas no Postgres por token e classe (leitura, render, publicação, oauth, admin); serializa por linha, então várias réplicas não furam o limite. Se o banco falhar, o limitador deixa passar (falha aberta). Migração `006_api_hardening.sql`.
- `compat.ts`: rotas `/api/fabrica/*` redirecionam para `/api/v1/*` (307 para leitura, 308 para o resto), contam o uso em `legacy_hits` e respondem 410 depois do Sunset (`API_SUNSET_AT`, padrão 2027-06-01). **Não ligar enquanto o painel atual ainda usa `/api/fabrica`** (pastas, chaves, YouTube): essas rotas não têm sucessora.
- `dispatch-v1.ts`: ordem legado → autenticação por escopo → limite por classe → rota.
- `shapePartial` (http-kit): validação para PATCH, com `strict` e `require`.
- Migração `007_rules.sql`: tabela `strikes`, trava de estados do vídeo (padrão `pauta`) e `strike_block_at`.

## Regras de estado, publicação em fases e outbox (inativo até ligar o Postgres)

- `asserts.ts`: `assertPodeRender / Aprovar / Publicar`, canal ativo, limite de strikes (`strike_block_at`, janela de 90 dias) e kill switch. Aceitam o cliente da transação e travam a linha do vídeo (`FOR UPDATE`). `guard()` converte `RuleError` em resposta problem+json (QUOTA ganha `Retry-After`).
- Estados do vídeo: pauta → roteiro → assets → render → auditoria → revisao → aprovado → enviando → enviado → publicado, mais `falhou`. Um envio que falhou pode ser tentado de novo.
- `publish-tx.ts`: **preparar** (regras, reserva e `enviando` numa transação), **enviar** (rede, fora da transação, com trava do canal e cota), **confirmar** ou **falhar** (estado e evento no mesmo commit). Arquivo já enviado antes (mesmo hash) é adotado sem subir de novo.
- `outbox.ts`: o evento só existe se a transação commitar; `drenar()` copia para `api_events` (roda a cada 3 s em `startCrons`). Depois de 8 tentativas o evento vira "morto" e aparece em `pendentes()`.
- `routes-rules.ts`: render, aprovar e publicar usando `guard`; checam o canal do token.
- `dispatch-v1.ts`: agora também recusa (403) token de outro canal quando a rota tem `:canal`.
- Migração `008_outbox.sql`: `outbox`, `audit_issues`, colunas `template_id/voice_profile_id/approved_at/sent_at` em `videos`, estado `enviando`.
- Testes de banco rodam um arquivo por vez quando `TEST_DATABASE_URL` existe.

## Worker e outbox por lote (inativo até ligar o Postgres)

- `worker.ts`: processo de fundo, separado do painel (`node server/factory/worker.ts`). Roda o render, o `drenar` do outbox, a manutenção (render travado, varredura de armazenamento a cada 6 h com kill switch desligado, backup diário) e a coleta de retenção. Encerra limpo em SIGTERM/SIGINT e imprime a cada minuto os eventos pendentes e mortos.
- `outbox.drenar`: o lote é tudo-ou-nada. Se um evento falha, o lote inteiro volta e só as linhas daquele lote ganham tentativa; depois de 8 viram "mortas". `reabilitarMortos()` devolve ao lote depois de corrigir a causa. Dois drenadores ao mesmo tempo não repetem evento (`SKIP LOCKED`).
- `upload.ts` reexporta `fileHash` e `AlreadyUploaded`. Um mesmo arquivo (mesmo hash) é um único envio, mesmo que apareça em outro vídeo.

## Processos separados, saúde e ambiente de desenvolvimento (inativo até ligar o Postgres)

- **Um processo por papel**: `worker-render.ts` (render, render travado, varredura de armazenamento quando há mais de 25 GB livres) e `worker-outbox.ts` (drena o outbox, backup diário, limpeza de baldes, alerta de eventos mortos). O `build:server` agora também gera `dist-server/factory/worker-render.mjs`, `worker-outbox.mjs` e `dist-server/healthcheck.mjs`. O `worker.ts` antigo ficou como marcador vazio e pode ser apagado.
- **Batimentos** (`heartbeat.ts`, tabela `worker_heartbeats`, migração `009`): cada worker bate a cada 20 s. `saudeWorkers()` exige pelo menos um render e um outbox vivos (limite `worker_stale_sec`, padrão 120 s). `server/healthcheck.ts <papel>` é o HEALTHCHECK do contêiner.
- **`health()` / `live()`** (`health.ts`): `health` devolve 200 ou 503 com banco, workers, disco e outbox; `live` só confirma que o processo responde.
- **Outbox por savepoint**: cada evento tem o seu savepoint. Um evento com problema não trava a fila: ele ganha uma tentativa e os vizinhos publicam. `drenar()` devolve `{ publicados, falhos }`.
- **Dev com Docker**: `npm run docker:dev` sobe Postgres, MinIO, migrações, web e os dois workers (`docker-compose.dev.yml` + `Dockerfile.factory`). Copia `.env.dev.example` para `.env.dev` se faltar. As migrações rodam uma vez cada (`scripts/docker-migrar.sh`). `npm run docker:dev:down` apaga os volumes.
- O `Dockerfile` da raiz continua sendo o do painel no Railway; o `Dockerfile.factory` é separado de propósito (usa usuário sem privilégios, que não conseguiria escrever num volume do Railway montado como root).

## Armazenamento S3/R2 e produção em Docker (inativo até ligar o Postgres)

- **`s3.ts`**: um único assinador SigV4 para PUT, GET, HEAD, DELETE e URL pré-assinada (`presignGet`, até 7 dias). Conferido contra a biblioteca oficial da AWS (botocore) em `tests/s3.test.ts`. O `lifecycle.ts` (apagar) e o `backup.ts` (enviar) usam esse assinador; a variável `R2_DELETE_ENDPOINT` deixou de existir. Chaves com espaço ou símbolos são codificadas como o S3 exige.
- **Produção**: `docker-compose.prod.yml` + `Caddyfile` (HTTPS automático, fluxo de eventos sem corte) + `.env.prod.example`. Passos: `cp .env.prod.example .env.prod` e preencher; criar `secrets/pg_senha.txt` com a mesma senha do `DATABASE_URL`; trocar e-mail e domínio no `Caddyfile`; `docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build`.
- O painel roda com **1 instância** (pastas e cofre ficam em arquivos em `/data`, sem trava entre processos). O render pode ter 2 réplicas.
- Os três papéis (web, render, outbox) rodam com o mesmo usuário (uid 10001), porque compartilham o volume `/data`.

## Migrações com controle de versão e render direto para o storage (inativo até ligar o Postgres)

- **`db/migrate.mjs`** (`npm run migrate`; `scripts/migrate.mjs` é só um atalho): aplica só o que falta, cada arquivo numa transação, registrando o hash em `schema_migrations (arquivo, hash, aplicado_at)`. Se um arquivo já aplicado for editado, o executor avisa `DIVERGENTE`, **não aplica nada** e sai com código 2: a correção é sempre uma migração nova. Duas execuções ao mesmo tempo não se atropelam (trava consultiva). Erro numa migração: desfaz só ela e sai com 1. Converte sozinho a tabela do formato antigo. O `scripts/docker-migrar.sh` (compose) usa o mesmo formato e o mesmo hash, e os dois executores se reconhecem.
- **Regra de ouro:** migração que já rodou nunca se edita. `000_controle.sql` documenta o padrão (`IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `duplicate_object` para constraints).
- **`render-r2.ts`**: `renderParaStorage(job, vídeo, args, prefixo, signal?)` renderiza num diretório temporário, sobe por streaming (`putFile`, memória constante, até 5 GiB por envio), registra o objeto e o custo de CPU, e apaga o temporário sempre, mesmo em erro. `args` **não** inclui o arquivo de saída. `abrirDoStorage(key)` lê como stream para alimentar o upload e promove o objeto para "final". O `render.ts` atual (que grava em disco) segue como está; ligar o novo é uma troca à parte.

## Publicar do storage, hash do objeto e portões (migrações 010 e 011)

- **010_hash_objeto.sql**: `storage_objects.sha256` e `videos.rendered_key`. `renderParaStorage` agora devolve e grava o sha256 (calculado uma vez, no próprio `putFile`, por streaming) e marca `videos.rendered_key`.
- **Publicar sem arquivo local**: `publicarDoStorage(videoId, publishAt)` usa chave, tamanho e hash do render registrado. O envio ao YouTube lê do storage com `Range`, então retoma do byte que o YouTube já recebeu (`abrirDoStorage(key, offset)`; se o storage ignorar o Range, falha em vez de mandar bytes errados). A sessão resumível continua guardada em `uploads.session_uri`. `POST .../publicar` sem `filePath` usa esse caminho; com `filePath` segue como antes.
- **011_auditoria.sql**: só o que faltava (`assets.bytes`, `videos.thumbnail_key/has_narration/synthetic`, setting `compliance_block`). `scripts` e `audit_issues` já existiam; a severidade segue `grave/media/leve`.
- **gates.ts**: `metaDoVideo` (monta a Meta do compliance a partir do banco; sem capa medida reprova), `portaoRender`, `portaoPublicar` (respeita `compliance_block`) e `auditar` (grava as falhas em `audit_issues` sem duplicar e leva `auditoria` → `revisao` quando passa).
- **thumbnails.analisarCapa(key)** e **preflight.preflightAssetPorId(assetId)**: baixam do storage, medem e não deixam temporário.
- Não substituí os módulos de compliance, originalidade, CTA, retenção e concorrência pelas versões reescritas do lote: os atuais têm checagem de duplicata e licença, refinamento por LLM e testes que a troca quebraria.

## Render no storage, integridade e acesso inicial (migração 012)

- **render.ts** agora renderiza para disco efêmero, sobe para o storage (`renderParaStorage`) e leva o vídeo para `auditoria`. `args` do job **não** traz o arquivo de saída. O manifest é gravado na primeira tentativa; nas seguintes, conferido. Falha vira nova tentativa com espera (2^n minutos, coluna `next_attempt_at`); teto de custo estourado cancela o ffmpeg (`status = canceled`). O progresso do ffmpeg usa `out_time_ms`, que na verdade é em microssegundos.
- **012_ajustes.sql**: apagar um vídeo apaga o que depende dele (assets, compliance, originalidade, auditoria, quedas de retenção, jobs, agenda, uploads); se houver linhas órfãs a migração falha de propósito. Flags `originality_block`/`compliance_block` gravadas como texto viram booleano. `render_jobs` ganha `seed`, `next_attempt_at`, `output_key`.
- **settings**: `booleano()` e `numero()`.
- **retenção**: as views vêm da API do YouTube (antes contava linhas da própria tabela, o que nunca chegava a 100 e travava a análise).
- **aprovar** passa a exigir auditoria feita e aprovada, além de originalidade e sem erro grave aberto.
- **CORS** só para as origens de `CORS_ORIGIN` (vírgula, ou `*`). Erro inesperado devolve `INTERNAL` sem expor a mensagem.
- **Primeiro admin**: `bootstrap` exige `FABRICA_BOOTSTRAP_SECRET` (16+ caracteres) no header `x-bootstrap-secret`; só cria se não houver admin e duas chamadas simultâneas criam uma só.
- Scripts: `npm run factory:migrar | factory:render | factory:outbox`.

## Banco no Railway

- Projeto `dark`: serviço **Postgres** (template oficial, volume de 5 GB) ao lado do `office3d`.
- `office3d` tem `DATABASE_URL = ${{Postgres.DATABASE_URL}}` (rede interna) e **pré-deploy** `node db/migrate.mjs`: a cada deploy as migrações pendentes rodam antes de o painel subir. Se uma falhar, o deploy não troca a versão em execução. Migração já aplicada e editada = divergência (sai com código 2, nada é aplicado).
- Os workers (`factory:render`, `factory:outbox`) rodam como serviços próprios, com o mesmo `DATABASE_URL`.

## API v1 ligada no painel

- `server/v1-bridge.ts` atende `/api/v1/*` dentro do servidor do painel. Só ativa com `DATABASE_URL`; sem ela responde 503 `UNAVAILABLE` e o resto do painel segue normal. Os módulos da fábrica são carregados na primeira chamada.
- Autenticação é por token (`Authorization: Bearer fab_...`) e o CORS é o de `CORS_ORIGIN`; por isso `/api/v1` não passa pela checagem de Origin do painel. `/api/fabrica` continua como está (o `compat.ts` NÃO está ligado).
- Rotas: `GET /canais/:canal/videos`, `POST /canais/:canal/videos/:video/render|publicar`, `PATCH .../programacao`, `POST /videos/:video/render|aprovar|publicar`, `GET /saude`, `GET /eventos` (SSE, `?canal=`), `POST /tokens`, `DELETE /tokens/:id`, `POST /bootstrap`.
- Primeiro admin: `POST /api/v1/bootstrap` com header `x-bootstrap-secret` (valor de `FABRICA_BOOTSTRAP_SECRET` nas variáveis do `office3d`) e corpo `{"label":"meu admin"}`. A resposta traz o token uma vez só. Depois disso o bootstrap responde 409.
- O corpo das requisições é limitado a 1 MB. O render ainda enfileira `args: []` (falta o montador do comando ffmpeg).

## Montador do ffmpeg

- `server/factory/ffmpeg-args.ts`: imagens em sequência com zoom lento (curva `zoom` do template, alternando aproximar/afastar), narração com `loudnorm` no alvo `loudnessLufs`, trilha opcional (`musicBed`, em volume baixo, em loop) e saída 1920x1080 a 30 fps (H.264 + AAC), duração = a da narração.
- O job pode ser enfileirado com `args: []`: o worker monta o comando na hora (assets do vídeo + template), grava em `render_jobs.args` e usa o mesmo nas novas tentativas. Sem áudio de narração, ou sem como medir a duração (ffprobe, ou `videos.duration_sec`), o job falha com a mensagem do motivo.
- As entradas vão como `storage:<chave>` e viram URL assinada só na hora de rodar; o manifest não depende de URL que expira.
- Ainda não tem: legendas (falta o texto com tempo), CTA e aplicar `font` do template.

## Narração

- `POST /api/v1/videos/:video/narrar` (escopo `write`): pega o roteiro mais recente, divide em trechos de até 2.500 caracteres, sintetiza com a voz do canal (ElevenLabs; chave em `CLONE_API_KEY` no serviço que roda o painel), junta e guarda em `narracao/<video>/<hash>.mp3`. Cria o asset de áudio (licença `own`, origem `tts:elevenlabs`), registra o custo por caractere e roda o pré-voo.
- Mesmo roteiro + mesma voz = mesmo arquivo: repetir responde 200 sem gastar de novo (201 quando gerou). Roteiro novo troca a narração (fica um só áudio de narração por vídeo).
- Recusas: sem roteiro (422), sem perfil de voz (422), roteiro com menos de 20 ou mais de 60.000 caracteres, provedor diferente de ElevenLabs, teto de custo do vídeo (429), kill switch (503), provedor com erro (503).
- A chamada é síncrona (um roteiro de 10 minutos leva alguns segundos por trecho). `rate` e `pitch` do perfil de voz ainda não são aplicados.

## Imagens

- `POST /api/v1/videos/:video/imagens` (escopo `write`): divide o roteiro em cenas (uma por ~600 caracteres, no máximo 40), gera uma imagem 16:9 por cena no Gemini e guarda como assets `imagem` (licença `own`, origem `ai:<modelo>`), na ordem do vídeo. O vídeo fica marcado como `synthetic`.
- Configuração no serviço que roda o painel: `GEMINI_API_KEY` (obrigatória) e `IMAGE_MODEL` (padrão `gemini-2.5-flash-image`). O estilo vem da setting `image_style` (texto); sem ela usa "ilustração cinematográfica escura, estilo documentário".
- O prompt de cada cena é o estilo + o trecho do roteiro (até 400 caracteres) + proibições (sem texto, sem marca d'água, sem rosto de pessoa real). Ainda não há um passo que escreva prompts visuais melhores a partir do roteiro.
- Cada imagem é guardada pelo hash (modelo + prompt): repetir não gasta de novo; se a chamada falhar no meio, o que já saiu fica e a próxima tentativa continua dali. Imagens de cenas que saíram do roteiro são removidas. Custo: `imagem`, ~4 centavos por imagem (migração `013_custo_imagem`).
- Não foi testado contra o Gemini real (a chave disponível na sessão não tem a API ligada); o formato da resposta foi coberto por teste com resposta simulada.

## Produzir vídeo

- `POST /api/v1/videos/:video/produzir` (escopo `write`): narração -> imagens -> render, em segundo plano. Responde `202` na hora com `Location: /api/v1/producoes/:id`.
- `GET /api/v1/producoes/:id` mostra `status` (`running`/`done`/`failed`), o `passo` (`narracao`/`imagens`/`render`/`fim`), o erro e, ao terminar, o `jobId`. `GET /api/v1/jobs/:id` mostra o andamento do render (progresso, tentativas, erro). Eventos no SSE: `producao.iniciada`, `producao.concluida`, `producao.falhou`.
- Antes de gastar qualquer coisa confere: vídeo existe, está em `roteiro`/`assets`/`render`, tem roteiro, template e voz.
- Uma produção ativa por vídeo: clicar de novo devolve a que está rodando. Produção parada há mais de 30 minutos (ex.: servidor reiniciou) é marcada como interrompida e a próxima chamada recomeça; como cada passo é idempotente, o que já foi gerado não é pago de novo.
- "Pronto" aqui = render enfileirado (o vídeo vai para `render`). Se já houver job na fila para o vídeo, é reaproveitado. Depois do render, o vídeo segue para `auditoria` sozinho.
- Roda dentro do servidor do painel (instância única). Migração `014_producoes`.

## Botões de produção no painel

- Botão "Produção de vídeos" nos controles da câmera (ao lado das pastas). Abre `src/factory/ProductionPanel.tsx`.
- Usa a **senha de administrador** do painel (a mesma de Configurações → Ferramentas), não a `fab_...`: o servidor do painel expõe `/api/painel/*` (`server/painel-bridge.ts`, `server/factory/painel.ts`) e chama as mesmas regras da API v1 por dentro. Sem `DATABASE_URL`: 503.
- Rotas: `GET /api/painel/producao`, `POST /api/painel/canais` (`nome`, `vozId` do ElevenLabs; cria o canal e a voz, idempotente pelo nome), `POST /api/painel/videos` (`canalId`, `titulo`, `roteiro`, `fonte?`; usa o template `padrao`, criado na primeira vez), `POST /api/painel/videos/:id/(produzir|auditar|aprovar|publicar)`.
- Botões por estado: roteiro/assets/render -> Produzir vídeo; auditoria -> Auditar; revisão -> Auditar de novo e Aprovar; aprovado -> Publicar no YouTube (pede confirmação). Atualiza sozinho (3 s com algo em andamento, 10 s parado).
- Auditar roda originalidade (só se o vídeo tem texto-fonte) e compliance. Sem texto-fonte a originalidade não é conferida e **Aprovar fica recusado** ("originalidade nao aprovada"). A checagem de capa do compliance também reprova enquanto não houver capa medida (ainda não existe gerador de capa).
- Publicar depende do YouTube estar ligado ao canal (projeto/OAuth); sem isso o servidor responde com o motivo.

## Conversa com os agentes e ideias do Pauteiro

- Botão de conversa (modo LIVE, com a senha de administrador): escolhe o **canal** e o **agente**; cada par canal+agente tem a sua conversa (tabela `chat_messages`), sem misturar. No modo DEMO continua a conversa simulada.
- **Pauteiro**: toda mensagem devolve **10 ideias novas** (`video_ideas`). Dá para **aprovar**, **descartar**, **aprovar todas**, pedir **mais 10** (ele recebe a lista do que já propôs e do que foi descartado, para não repetir) e **criar vídeo** das marcadas (ou das aprovadas). Criar = vídeo em estado `pauta`, com o template padrão, a voz do canal e a fonte (se veio de link).
- **Link do YouTube** em qualquer conversa vira uma ideia já aprovada, sem gastar IA. Título: o que o usuário escrever junto ("título: X", ou um texto de 3+ palavras) ou o que o oEmbed do YouTube devolver.
- **Roteirista**: o botão "Escrever roteiro" (em Produção, vídeo em `pauta`) escreve de 1.200 a 1.600 palavras e leva o vídeo para `roteiro`; "Reescrever roteiro" gera uma nova versão. Depois é "Produzir vídeo".
- Demais agentes: conversa livre com a persona de cada um (eles orientam, não executam; as ações continuam nos botões).
- **IA**: usa `ANTHROPIC_API_KEY` (Claude, modelo `claude-sonnet-5-5`) ou `GEMINI_API_KEY` (`gemini-2.5-flash`), o que estiver configurado (Anthropic tem prioridade). `CHAT_PROVIDER` força um, `CHAT_MODEL` troca o modelo. Sem chave, a conversa mostra o aviso e os links do YouTube continuam funcionando.
- Rotas (senha de administrador): `GET /api/painel/chat?canalId&agente`, `POST /api/painel/chat`, `POST /api/painel/ideias/:id/(aprovar|rejeitar)`, `POST /api/painel/ideias/criar`, `POST /api/painel/videos/:id/roteiro`. Migração `015_chat`.
- Não foi testado contra Gemini/Claude reais (sem chave nesta sessão); os testes usam um modelo falso e cobrem o formato esperado (JSON com `comentario` e `ideias`).

## Agentes de IA com contrato e memória (migração 016)

- Tabelas: `agentes` (papel, rubrica, ferramentas), `execucoes` (histórico), `regras_canal` (memória aprendida por canal), `casos_ouro` (avaliação).
- `server/factory/agents/`: cada agente devolve JSON validado por um contrato (`contratos.ts`); se vier inválido, há uma 2ª rodada de reparo. Ferramentas leem o banco e entram como contexto.
- Ciclo de auditoria: Auditor comenta, Juiz descarta falsos positivos, Roteirista corrige (até 3 rodadas, nota mínima 8,5). Regras novas viram memória do canal.
- Usa o mesmo modelo do chat (`llm.ts`: Claude ou Gemini conforme a chave configurada). Os agentes são semeados sozinhos na primeira chamada.
- Ainda não ligado a botões do painel: é a base para o Roteirista/Auditor reais.

## Auditoria por IA, metadados, pauta e capítulos (migrações 017–020)

- `POST /canais/:c/videos/:v/auditar`: ciclo Auditor + Juiz + correção, depois originalidade e compliance → estado `revisao`.
- `POST|GET /canais/:c/videos/:v/metadados`: o Publicador escreve título, descrição e tags; regras fixas validam (título 8–62 sem emoji/caixa alta, palavra-chave nas 5 primeiras, 3 parágrafos com fontes, 8–15 tags). Grava versão em `metadata_versions` e marca `metadata_ok`.
- **Aprovar** exige `metadata_ok`; **publicar** exige `metadata_ok` e gera os metadados sozinho se faltarem.
- Editar título, descrição ou tags derruba `metadata_ok` (gatilho). Normalização em massa usa `semInvalidar` / `fabrica.sem_invalidar` (ver `scripts/normalizar-titulos.mjs`).
- `POST /canais/:c/pauta`: o Pauteiro devolve tema, nicho e palavra-chave; cria o vídeo em `pauta`. `PATCH /canais/:c/videos/:v/editar` edita título/descrição/tags/nicho.
- Capítulos: calculados depois do render com a duração real (ffprobe). Vídeo com menos de 30 s é recusado (`RENDER_MIN_SEC`).
- Casos de ouro (`/casos`), avaliação (`/agentes/:a/avaliar`, nota mínima 0,8), lista de agentes e regras aprendidas (`/canais/:c/regras`, `/regras/:id`).
- Painel: botão "Gerar título e descrição" na revisão.

## Agentes do servidor no escritório 3D

- `server/presenca.ts`: quando um agente do servidor trabalha (chat, roteiro, narração, imagens, auditoria, metadados, pauta), o servidor manda ao escritório o mesmo tipo de evento dos hooks. O personagem aparece (Pauteiro, Roteirista, Narrador, Designer, Auditor, Publicador, Mordomo), fica "trabalhando" com o cronômetro e termina junto com o trabalho.
- Um personagem por canal e por função. Se o motor falhar, o trabalho real não é afetado. Processos sem painel (workers) ignoram.
- O render roda em outro processo e ainda não mostra o Editor trabalhando.

## Canal novo põe o Pauteiro para trabalhar

- Ao criar um canal em "+ Canal" (ou tocar em "voz" num canal que ainda não existe no servidor), com a chave de IA ligada, o servidor manda o Pauteiro buscar as 10 primeiras ideias em segundo plano. Ele aparece no escritório e deixa as ideias no chat do canal.
- Sem chave de IA: o canal é criado e o painel avisa o que falta. Canal que já existia não dispara de novo.
- Em modo ao vivo, o painel não deixa criar canal sem a senha de administrador (senão o canal ficaria só no aparelho e nenhum agente trabalharia).

## Designer abre o canal novo (migração 021) e senha lembrada

- Canal criado do zero: o **Designer** começa na hora, gera a foto de perfil (1:1) e o banner (16:9) pelo Gemini (`GEMINI_API_KEY`) e guarda no storage (`channel_branding`, retenção longa). O **Pauteiro** começa junto, com as 10 primeiras ideias. Canal importado não ganha identidade nova.
- O cartão do canal na lateral mostra as imagens quando ficam prontas (toque para abrir/baixar) e tem "refazer". Rotas: `GET|POST /api/painel/canais/:id/identidade`.
- A senha de administrador agora fica guardada no aparelho (localStorage): digita uma vez; "Sair do modo administrador" apaga.
