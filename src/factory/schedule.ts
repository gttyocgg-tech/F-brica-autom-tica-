/**
 * Programação de postagem de cada vídeo pronto: data e horário em que o vídeo fica PÚBLICO.
 * O Publicador envia 1 hora antes e usa a opção "Programar" do próprio YouTube (o vídeo fica privado
 * até a hora marcada e vira público sozinho). Fica só neste aparelho por enquanto; o envio real vem depois.
 */
import { useSyncExternalStore } from 'react';

/** Antecedência do envio ao YouTube, em minutos. */
export const UPLOAD_LEAD_MIN = 60;
/** Horário padrão de estreia. */
export const DEFAULT_PREMIERE = '11:00';

export type Visibility = 'publico' | 'privado';

export interface Schedule {
  /** yyyy-mm-dd */
  date: string;
  /** hh:mm */
  time: string;
  /** 'publico': envia 1 hora antes e programa a estreia no YouTube. 'privado': envia e deixa privado. */
  visibility: Visibility;
  /** Canal do YouTube que vai receber o vídeo. */
  channelId?: string;
  channelName?: string;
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

/** Quando o Publicador envia o vídeo ao YouTube: 1 hora antes da estreia. */
export function uploadAt(s: Pick<Schedule, 'date' | 'time'>): { date: string; time: string } {
  const [y, mo, d] = s.date.split('-').map(Number);
  const [h, mi] = s.time.split(':').map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi) - UPLOAD_LEAD_MIN * 60_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return { date: `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`, time: `${p(t.getUTCHours())}:${p(t.getUTCMinutes())}` };
}

/** Só para testes. */
export function resetSchedules(): void {
  commit({});
}
