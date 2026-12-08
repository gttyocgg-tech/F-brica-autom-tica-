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
export type CanalCriado = {
  id: string; vozOk: boolean;
  pauteiro: 'iniciado' | 'sem_ia' | 'ja_existia';
  designer: 'iniciado' | 'sem_chave' | 'nao_se_aplica' | 'ja_existia';
};
export const criarCanal = (nome: string, vozId: string, nicho = '', origem: 'novo' | 'importado' = 'novo') =>
  call<CanalCriado>('POST', '/canais', { nome, vozId, nicho, origem });

export interface PIdentidade {
  perfil: { url: string; criadaEm: string } | null;
  banner: { url: string; criadaEm: string } | null;
  estado: 'gerando' | 'erro' | 'ok' | null;
  erro: string | null;
}
export const verIdentidade = (canalId: string) => call<PIdentidade>('GET', `/canais/${encodeURIComponent(canalId)}/identidade`);
export const refazerIdentidade = (canalId: string, tipo?: 'perfil' | 'banner') =>
  call<{ ok: boolean }>('POST', `/canais/${encodeURIComponent(canalId)}/identidade`, { tipo });

/** Texto para o aviso depois de criar o canal (o que começou e o que falta). */
export function resumoDaEquipe(r: Pick<CanalCriado, 'pauteiro' | 'designer'>): string {
  if (r.pauteiro === 'ja_existia') return 'Esse canal já existia no servidor; usei o que estava lá.';
  const partes: string[] = [];
  if (r.designer === 'iniciado') partes.push('O Designer já começou a foto de perfil e o banner.');
  else if (r.designer === 'sem_chave') partes.push('Para o Designer criar a foto de perfil e o banner, falta a chave de imagens (GEMINI_API_KEY) no Railway.');
  if (r.pauteiro === 'iniciado') partes.push('O Pauteiro já começou a buscar as 10 primeiras ideias.');
  else partes.push('Para o Pauteiro buscar ideias, falta a chave de IA (uma destas: qualquer uma, ex.: GEMINI_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, ou IA_1_URL + IA_1_KEY) no Railway.');
  if (r.designer === 'iniciado' || r.pauteiro === 'iniciado') partes.push('Acompanhe no escritório; as imagens aparecem no cartão do canal e as ideias no chat.');
  if (r.pauteiro === 'iniciado') partes.push('Piloto automático ligado: o Pauteiro manda as ideias no chat; cada ideia que você aprovar vira vídeo sozinha (roteiro, narração, imagens, montagem e auditoria) e para em "Aguardando você" para você publicar.');
  return partes.join(' ');
}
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

export interface DItem { id: string; nome: string; ok: boolean; detalhe: string }
export interface DCanal {
  id: string; nome: string; vozOk: boolean;
  ideias: { propostas: number; aprovadas: number; viraramVideo: number };
  videos: Record<string, number>;
  ultimoAviso: string | null;
}
/** O que falta para os agentes trabalharem (só administrador). */
export const diagnostico = () => call<{ itens: DItem[]; canais: DCanal[] }>('GET', '/diagnostico');

/** Para a produção e apaga o vídeo (menos os que já foram para o YouTube). */
export const cancelarVideo = (id: string) => call<{ apagado: boolean; titulo: string }>('POST', `/videos/${encodeURIComponent(id)}/cancelar`);
export const podeCancelar = (v: PVideo): boolean => !['enviando', 'enviado', 'publicado'].includes(v.estado);

// ---------- APIs de IA (qualquer site que venda API) ----------
export type IaFormato = 'openai' | 'anthropic' | 'gemini' | 'elevenlabs' | 'beatapi';
export type IaServico = 'texto' | 'voz' | 'imagem';
export interface IaApi {
  id: string; nome: string; descricao: string; formato: IaFormato; url: string; chaveFim: string; servicos: IaServico[];
  modelos: string[]; modelosVoz: string[]; voz: string; modelosImagem: string[]; ativa: boolean; chaveOk: boolean;
}
export interface IaDoAmbiente { id: string; nome: string; formato: IaFormato; modelos: string[] }
export interface IaSalvar {
  id?: string; nome: string; descricao: string; formato: IaFormato; url: string; chave: string; servicos: IaServico[];
  modelos: string; modelosVoz: string; voz: string; modelosImagem: string; ativa: boolean;
}
export const listarIas = () => call<{ apis: IaApi[]; doAmbiente: IaDoAmbiente[] }>('GET', '/ias');
export const salvarIa = (b: IaSalvar) => call<IaApi>('POST', '/ias', b);
export const apagarIa = (id: string) => call<{ ok: true }>('POST', `/ias/${encodeURIComponent(id)}/apagar`);
export const subirIa = (id: string) => call<{ ok: true }>('POST', `/ias/${encodeURIComponent(id)}/subir`);
export const testarIa = (id: string) => call<{ resultados: { modelo: string; ok: boolean; detalhe: string }[] }>('POST', `/ias/${encodeURIComponent(id)}/testar`);
