// ============================================================
// server/presenca.ts — mostra no escritório 3D os agentes do SERVIDOR trabalhando
//
// Os agentes da fábrica (Pauteiro, Roteirista, Narrador, Designer, Auditor...) rodam no servidor, não em
// sessões do Claude Code. Quando um deles começa um trabalho, aqui entra um evento igual ao dos hooks:
// o personagem aparece, fica "trabalhando" (o cronômetro roda) e termina quando o trabalho acaba.
// Sem ligar() (processos que não têm o painel, como os workers) tudo isto é um no-op.
// ============================================================
import type { NormalizedEvent } from '../shared/protocol.ts';

type Ingest = (e: NormalizedEvent) => void;
let ingest: Ingest | null = null;

/** Chamado uma vez pelo servidor do painel, com a função que entrega eventos ao motor. */
export function ligar(fn: Ingest | null): void {
  ingest = fn;
  iniciadas.clear();
}

export type Papel = 'modelagem' | 'designer' | 'pauteiro' | 'roteirista' | 'narrador' | 'editor' | 'auditor' | 'publicador' | 'mordomo';

const PAPEIS: Record<Papel, { nome: string; funcao: string; cor: string }> = {
  modelagem: { nome: 'Modelagem', funcao: 'DNA do canal', cor: '#F43F5E' },
  designer: { nome: 'Designer', funcao: 'Capa · Banner', cor: '#E879A6' },
  pauteiro: { nome: 'Pauteiro', funcao: 'Pesquisa · Pauta', cor: '#F2C14E' },
  roteirista: { nome: 'Roteirista', funcao: 'Roteiro', cor: '#A78BFA' },
  narrador: { nome: 'Narrador', funcao: 'Narração', cor: '#F59E6B' },
  editor: { nome: 'Editor', funcao: 'Edição · Render', cor: '#3CC9B0' },
  auditor: { nome: 'Auditor', funcao: 'Revisão', cor: '#6FA8DC' },
  publicador: { nome: 'Publicador', funcao: 'Título · Descrição', cor: '#8FC167' },
  mordomo: { nome: 'Mordomo', funcao: 'Organização', cor: '#B0B7C3' },
};

/** Papéis do banco (chaves dos agentes de IA) → personagem do escritório. */
export const PAPEL_DO_AGENTE: Record<string, Papel> = {
  modelagem: 'modelagem', pauteiro: 'pauteiro', roteirista: 'roteirista', auditor: 'auditor', juiz: 'auditor', publicador: 'publicador', mordomo: 'mordomo',
};

const iniciadas = new Set<string>();
let seq = 0;

function emitir(e: Omit<NormalizedEvent, 'provider' | 'ts'>): void {
  try {
    ingest?.({ provider: 'claude-code', ts: Date.now(), ...e });
  } catch {
    /* a presença é enfeite: nunca pode derrubar o trabalho de verdade */
  }
}

/** Ordem em que a equipe entra pela porta quando o canal é criado. */
export const EQUIPE: Papel[] = ['mordomo', 'modelagem', 'designer', 'pauteiro', 'roteirista', 'auditor', 'narrador', 'editor', 'publicador'];

/** Identidade do personagem no escritório e, na primeira vez, a chegada dele (entra pela porta). */
function entrar(papel: Papel, canal: string) {
  const p = PAPEIS[papel];
  // uma equipe só para a fábrica toda (9 personagens), não uma por canal: o canal em que ela trabalha vai no nome do projeto
  const projectName = canal.slice(0, 80) || 'Fábrica';
  const sessionId = `fab-${papel}`;
  const base = { sessionId, projectName, projectPath: `/fabrica/${projectName}`, agentName: p.nome, agentRole: p.funcao, agentColor: p.cor };
  if (!iniciadas.has(sessionId)) {
    iniciadas.add(sessionId);
    emitir({ ...base, kind: 'session.start', reason: 'startup' });
  }
  return base;
}

/** A equipe do canal chega ao escritório (cada um entra pela porta). Repetir não faz nada. */
export function chegarEquipe(canal = 'Fábrica'): void {
  if (!ingest) return;
  for (const papel of EQUIPE) entrar(papel, canal);
}

/**
 * Roda `fn` mostrando o agente `papel` do canal `canal` trabalhando em `tarefa`.
 * O resultado (ou o erro) de `fn` passa intacto.
 */
export async function trabalhando<T>(papel: Papel, canal: string, tarefa: string, fn: () => Promise<T>): Promise<T> {
  if (!ingest) return fn();
  const p = PAPEIS[papel];
  const base = entrar(papel, canal);
  const toolUseId = `fab${Date.now().toString(36)}${(seq++).toString(36)}`;
  emitir({ ...base, kind: 'prompt.submit' });
  emitir({ ...base, kind: 'tool.start', toolName: 'IA', toolUseId, detail: tarefa.slice(0, 100) });
  try {
    const r = await fn();
    emitir({ ...base, kind: 'tool.end', toolName: 'IA', toolUseId });
    emitir({ ...base, kind: 'turn.stop' });
    return r;
  } catch (e) {
    // o motivo vai para o registro do servidor (Railway): sem isso o painel só mostra "IA falhou"
    console.error(`[agente] ${p.nome} (${base.projectName}) falhou em "${tarefa.slice(0, 60)}": ${String((e as Error)?.message ?? e).replace(/(sk-[A-Za-z0-9_-]{6})[A-Za-z0-9_-]+/g, '$1…').slice(0, 400)}`);
    emitir({ ...base, kind: 'tool.error', toolName: 'IA', toolUseId, errorKind: 'failed' });
    emitir({ ...base, kind: 'turn.stop' });
    throw e;
  }
}
