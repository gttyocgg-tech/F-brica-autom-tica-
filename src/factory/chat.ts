/**
 * Conversa com os agentes. Por enquanto as respostas são SIMULADAS neste aparelho;
 * as mensagens do usuário já ficam guardadas para o servidor ler quando os agentes forem reais.
 */
import { useSyncExternalStore } from 'react';
import { ROLES, type RoleId } from './roles.ts';

export type ChatTarget = RoleId | 'todos';

export interface ChatMessage {
  id: string;
  at: number;
  /** 'voce' ou o agente que falou. */
  from: 'voce' | RoleId;
  /** Para quem era a mensagem (só quando é do usuário). */
  to?: ChatTarget;
  text: string;
  /** Aviso importante de um agente (ex.: API não funciona). */
  alert?: boolean;
}

const KEY = 'fabrica:chat:v1';
const MAX = 200;
const listeners = new Set<() => void>();
let messages: ChatMessage[] = load();

function isMsg(v: unknown): v is ChatMessage {
  const m = v as Partial<ChatMessage> | null;
  return !!m && typeof m.id === 'string' && typeof m.text === 'string' && typeof m.at === 'number' && typeof m.from === 'string';
}

function load(): ChatMessage[] {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY);
    const p: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(p) ? p.filter(isMsg).slice(-MAX) : [];
  } catch {
    return [];
  }
}

function commit(next: ChatMessage[]): void {
  messages = next.slice(-MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(messages));
  } catch {
    /* só em memória */
  }
  listeners.forEach((l) => l());
}

let seq = 0;
const nid = (now: number) => `m${now.toString(36)}${(seq++).toString(36)}`;

/** Aviso inicial do Publicador, mostrado uma vez na demonstração. */
export function seedChat(now = Date.now()): void {
  if (messages.length) return;
  commit([
    {
      id: nid(now),
      at: now,
      from: 'publicador',
      alert: true,
      text: 'Aviso (exemplo): a API do YouTube ainda não está conectada, então não consigo enviar nem programar vídeos. Quando algo assim acontecer de verdade, eu aviso aqui.',
    },
  ]);
}

export function replyFor(target: ChatTarget, text: string): { from: RoleId; text: string; alert?: boolean } {
  const t = text.toLowerCase();
  const who: RoleId = target === 'todos' ? 'mordomo' : target;
  const name = ROLES.find((r) => r.id === who)?.name ?? 'Agente';
  if (who === 'publicador' && /(semana|programar|agendar|postar)/.test(t)) {
    return { from: who, text: `Entendi. Vou programar os vídeos aprovados dos próximos 7 dias: estreia às 11:00 e envio às 10:00, usando a programação do YouTube. (Simulado: o envio real depende da API do YouTube.)` };
  }
  if (who === 'publicador' && /(youtube|api)/.test(t)) {
    return { from: who, text: 'A API do YouTube ainda não está conectada. Sem ela eu só preparo título, descrição e capa.', alert: true };
  }
  if (target === 'todos') {
    return { from: 'mordomo', text: 'Recebi o seu aviso para todos. Vou repassar para cada agente do canal e organizar as pastas. (Simulado)' };
  }
  return { from: who, text: `${name} aqui. Recebi: "${text.slice(0, 80)}". No modo real eu executo e aviso quando terminar. (Simulado)` };
}

export function sendMessage(target: ChatTarget, text: string, now = Date.now()): boolean {
  const clean = text.trim().slice(0, 600);
  if (!clean) return false;
  const r = replyFor(target, clean);
  commit([...messages, { id: nid(now), at: now, from: 'voce', to: target, text: clean }, { id: nid(now + 1), at: now + 1, from: r.from, text: r.text, alert: r.alert }]);
  return true;
}

export function getMessages(): ChatMessage[] {
  return messages;
}

export function useMessages(): ChatMessage[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => messages,
    () => messages,
  );
}

/** Só para testes. */
export function resetChat(): void {
  commit([]);
}
