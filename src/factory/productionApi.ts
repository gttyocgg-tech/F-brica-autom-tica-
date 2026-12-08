/** Botões de produção (cliente): fala com /api/painel/* usando a senha de administrador desta aba. */
import { getAdminToken } from './keysApi.ts';

export interface PCanal { id: string; nome: string; voz_ok: boolean }
export interface PVideo {
  id: string;
  canalId: string;
  canal: string;
  titulo: string;
  estado: string;
  producao: { status: 'running' | 'done' | 'failed'; passo: string; erro: string | null; jobId: string | null } | null;
  render: { status: string; progresso: number; erro: string | null } | null;
  auditoria_ok: boolean | null;
  problemas: string[];
}
export interface PLista { canais: PCanal[]; videos: PVideo[] }
export type PAcao = 'produzir' | 'auditar' | 'metadados' | 'aprovar' | 'publicar' | 'roteiro';

export class PainelError extends Error {
  constructor(readonly kind: 'senha' | 'banco' | 'rede' | 'recusado', message: string) {
    super(message);
  }
}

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
  if (res.status === 503) throw new PainelError('banco', j.erro?.detail ?? 'O banco de dados não está ligado.');
  if (!res.ok) throw new PainelError('recusado', j.erro?.detail ?? 'O servidor não aceitou.');
  return j;
}

export const listar = () => call<PLista>('GET', '/producao');
export type CanalCriado = { id: string; vozOk: boolean; pauteiro: 'iniciado' | 'sem_ia' | 'ja_existia' };
export const criarCanal = (nome: string, vozId: string, nicho = '') => call<CanalCriado>('POST', '/canais', { nome, vozId, nicho });
export const criarVideo = (v: { canalId: string; titulo: string; roteiro: string; fonte?: string }) => call<{ id: string }>('POST', '/videos', v);
export const agir = (id: string, acao: PAcao) => call<Record<string, unknown>>('POST', `/videos/${encodeURIComponent(id)}/${acao}`);

export const ESTADO_TEXTO: Record<string, string> = {
  pauta: 'Pauta', roteiro: 'Roteiro pronto', assets: 'Materiais prontos', render: 'Montando o vídeo', auditoria: 'Na auditoria',
  revisao: 'Aguardando você', aprovado: 'Aprovado', enviando: 'Enviando', enviado: 'Enviado', publicado: 'Publicado', falhou: 'Falhou',
};

const PASSO_TEXTO: Record<string, string> = { narracao: 'Gerando a narração', imagens: 'Gerando as imagens', render: 'Preparando a montagem', fim: 'Concluído' };

/** Frase curta sobre o que está acontecendo com o vídeo agora. */
export function andamento(v: PVideo): string {
  if (v.producao?.status === 'running') return `${PASSO_TEXTO[v.producao.passo] ?? 'Produzindo'}…`;
  if (v.render && (v.render.status === 'queued' || v.render.status === 'running') && v.estado === 'render') {
    return v.render.status === 'queued' ? 'Na fila para montar o vídeo' : `Montando o vídeo: ${Math.round(v.render.progresso)}%`;
  }
  if (v.producao?.status === 'failed' && v.producao.erro) return `Não deu certo: ${v.producao.erro}`;
  if (v.render?.status === 'failed' && v.estado !== 'auditoria') return `A montagem falhou: ${v.render.erro ?? 'erro desconhecido'}`;
  return '';
}

export function botoes(v: PVideo): { acao: PAcao; texto: string }[] {
  const ocupado = v.producao?.status === 'running' || (v.estado === 'render' && (v.render?.status === 'queued' || v.render?.status === 'running'));
  if (v.estado === 'pauta') return [{ acao: 'roteiro', texto: 'Escrever roteiro' }];
  if (['roteiro', 'assets', 'render'].includes(v.estado)) {
    return ocupado ? [] : [{ acao: 'produzir', texto: v.producao || v.render ? 'Produzir de novo' : 'Produzir vídeo' }, ...(v.estado === 'roteiro' ? [{ acao: 'roteiro' as const, texto: 'Reescrever roteiro' }] : [])];
  }
  if (v.estado === 'auditoria') return [{ acao: 'auditar', texto: 'Auditar' }];
  if (v.estado === 'revisao') return [{ acao: 'auditar', texto: 'Auditar de novo' }, { acao: 'metadados', texto: 'Gerar título e descrição' }, { acao: 'aprovar', texto: 'Aprovar' }];
  if (v.estado === 'aprovado') return [{ acao: 'publicar', texto: 'Publicar no YouTube' }];
  return [];
}
