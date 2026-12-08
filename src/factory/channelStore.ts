/**
 * Cadastro de canais do usuário. Por enquanto fica só no navegador (localStorage);
 * quando o servidor da fábrica existir, passa a ser gravado lá (um painel por canal).
 */
import { useSyncExternalStore } from 'react';

export type ChannelFormat = 'longo' | 'shorts' | 'ambos';
export type ChannelOrigin = 'novo' | 'importado';

export interface UserChannel {
  id: string;
  name: string;
  origin: ChannelOrigin;
  niche: string;
  language: string;
  format: ChannelFormat;
  /** Link do canal existente (importar) ou canais de referência, um por linha. */
  referenceChannels: string;
  /** Links (Drive, etc.) de thumbnails de referência, um por linha. */
  referenceThumbs: string;
  editingIdea: string;
  /** Duração-alvo dos vídeos (minutos). */
  minutes?: number;
  /** Estilo da voz pedido (ex.: "homem calmo de voz grossa"). */
  voiceStyle?: string;
  color: string;
  createdAt: number;
}

export const LANGUAGES = ['Português', 'Inglês', 'Espanhol', 'Alemão', 'Francês', 'Italiano'] as const;
const PALETTE = ['#E5575B', '#F2A93B', '#3CC9B0', '#A78BFA', '#E879A6', '#6FA8DC', '#8FC167'];
const KEY = 'fabrica:canais:v1';

let channels: UserChannel[] = load();
const listeners = new Set<() => void>();

function load(): UserChannel[] {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isChannel) : [];
  } catch {
    return [];
  }
}

function isChannel(v: unknown): v is UserChannel {
  const c = v as Partial<UserChannel> | null;
  return !!c && typeof c.id === 'string' && typeof c.name === 'string' && typeof c.color === 'string';
}

function commit(next: UserChannel[]): void {
  channels = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* sem armazenamento: mantém só em memória */
  }
  listeners.forEach((l) => l());
}

export type NewChannel = Omit<UserChannel, 'id' | 'color' | 'createdAt'>;

export function addChannel(input: NewChannel, now = Date.now()): UserChannel | null {
  const name = input.name.trim().slice(0, 60);
  if (!name) return null;
  if (channels.some((c) => c.name.toLowerCase() === name.toLowerCase())) return null;
  const ch: UserChannel = {
    ...input,
    name,
    id: `canal-${now.toString(36)}-${Math.floor(Math.random() * 1296).toString(36)}`,
    color: PALETTE[channels.length % PALETTE.length],
    createdAt: now,
  };
  commit([...channels, ch]);
  return ch;
}

export function removeChannel(id: string): void {
  commit(channels.filter((c) => c.id !== id));
}

export function getChannels(): UserChannel[] {
  return channels;
}

export function useChannels(): UserChannel[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => channels,
    () => channels,
  );
}

/** Só para testes. */
export function resetChannels(): void {
  commit([]);
}
