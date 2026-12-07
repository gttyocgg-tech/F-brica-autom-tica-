/** Conversa de verdade com os agentes (cliente): /api/painel/chat, /api/painel/ideias. Usa a senha de administrador desta aba. */
import { getAdminToken } from './keysApi.ts';
import { PainelError } from './productionApi.ts';

export interface CMsg { id: string; role: 'voce' | 'agente'; text: string; meta: { ideaIds?: string[]; aviso?: boolean }; criadaEm: string }
export interface CIdeia { id: string; titulo: string; gancho: string; fonte: string | null; status: 'proposta' | 'aprovada' | 'criada'; videoId: string | null }
export interface CConversa { mensagens: CMsg[]; ideias: CIdeia[]; ia: 'gemini' | 'anthropic' | null }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/painel${path}`, {
      method,
      cache: 'no-store',
      headers: { 'x-agent-office-token': getAdminToken(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new PainelError('rede', 'Sem conexão com o servidor.');
  }
  if (res.status === 401 || res.status === 403) throw new PainelError('senha', 'Entre como administrador em Configurações → Ferramentas.');
  const j = (await res.json().catch(() => ({}))) as { erro?: { detail?: string } } & T;
  if (res.status === 503 && !path.startsWith('/videos/')) throw new PainelError('banco', j.erro?.detail ?? 'O banco de dados não está ligado.');
  if (!res.ok) throw new PainelError('recusado', j.erro?.detail ?? 'O servidor não aceitou.');
  return j;
}

export const conversa = (canalId: string, agente: string) => call<CConversa>('GET', `/chat?canalId=${encodeURIComponent(canalId)}&agente=${encodeURIComponent(agente)}`);
export const enviar = (canalId: string, agente: string, texto: string) => call<{ resposta: CMsg }>('POST', '/chat', { canalId, agente, texto });
export const marcar = (id: string, acao: 'aprovar' | 'rejeitar') => call<{ ok: true }>('POST', `/ideias/${encodeURIComponent(id)}/${acao}`);
export const criarVideos = (canalId: string, ids: string[]) => call<{ criados: { videoId: string; titulo: string }[]; semVoz: boolean }>('POST', '/ideias/criar', { canalId, ids });
