/**
 * Programação de postagem de cada vídeo pronto (data, horário, público ou privado).
 * Fica só neste aparelho por enquanto; o envio ao YouTube vem com o Publicador real.
 */
import { useSyncExternalStore } from 'react';

export type Visibility = 'publico' | 'privado';

export interface Schedule {
  /** yyyy-mm-dd */
  date: string;
  /** hh:mm */
  time: string;
  visibility: Visibility;
}

const KEY = 'fabrica:programacao:v1';
const listeners = new Set<() => void>();
let data: Record<string, Schedule> = load();

function valid(v: unknown): v is Schedule {
  const s = v as Partial<Schedule> | null;
  return !!s && /^\d{4}-\d{2}-\d{2}$/.test(s.date ?? '') && /^\d{2}:\d{2}$/.test(s.time ?? '') && (s.visibility === 'publico' || s.visibility === 'privado');
}

function load(): Record<string, Schedule> {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter(([, v]) => valid(v))) as Record<string, Schedule>;
  } catch {
    return {};
  }
}

function commit(next: Record<string, Schedule>): void {
  data = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* sem armazenamento: mantém em memória */
  }
  listeners.forEach((l) => l());
}

export function setSchedule(videoId: string, s: Schedule): boolean {
  if (!valid(s)) return false;
  commit({ ...data, [videoId]: s });
  return true;
}

export function clearSchedule(videoId: string): void {
  const { [videoId]: _removed, ...rest } = data;
  void _removed;
  commit(rest);
}

export function getSchedules(): Record<string, Schedule> {
  return data;
}

export function useSchedules(): Record<string, Schedule> {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => data,
    () => data,
  );
}

/** "2026-12-12" + "18:00" -> "12/12 · 18:00" */
export function formatSchedule(s: Schedule): string {
  const [, m, d] = s.date.split('-');
  return `${d}/${m} · ${s.time}`;
}

/** Só para testes. */
export function resetSchedules(): void {
  commit({});
}
