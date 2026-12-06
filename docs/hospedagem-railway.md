# Hospedagem (Railway) e PWA no celular

## Variáveis de ambiente do serviço
| Variável | Para quê |
| --- | --- |
| `AGENT_OFFICE_ALLOW_REMOTE=1` | liga o modo hospedado (escuta em `0.0.0.0`, usa `PORT` da Railway) |
| `AGENT_OFFICE_VIEW_TOKEN` | token de **leitura** (mín. 16 caracteres). Obrigatório no modo hospedado |
| `AGENT_OFFICE_TOKEN` | token de **envio** de eventos (`POST /api/events/...`). Não divulgue |
| `AGENT_OFFICE_ALLOWED_HOSTS` | domínio público, ex.: `meuapp.up.railway.app` (sem `https://`) |

Build: `npm ci && npm run build` · Start: `node dist-server/server.mjs`

## Abrir no celular
1. Abra uma vez `https://SEU-DOMINIO/?token=SEU_VIEW_TOKEN`. O token é salvo no navegador e some da barra de endereço.
2. Chrome/Android: menu > **Instalar app**. Safari/iPhone: Compartilhar > **Adicionar à Tela de Início**.

Sem `?token=` válido o painel não recebe dados (`/api/state` e `/ws` respondem 401).
