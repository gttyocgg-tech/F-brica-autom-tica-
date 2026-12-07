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
  /** Instante absoluto da estreia (com fuso) — fonte da verdade. */
  publishAtIso: string;
  /** Quando o Publicador envia: estreia − 60 min (igual à estreia se for privado). */
  uploadAtIso: string;
  /** Fuso do navegador no momento (minutos), para auditoria. */
  tzOffsetMin: number;
}

export const MIN_GAP_MIN = 30; // folga mínima entre dois vídeos no mesmo canal
export const MIN_LEAD_MIN = 70; // estreia ao menos 70 min à frente (60 de envio + 10)
export const MAX_AHEAD_DAYS = 90; // limite do YouTube

const KEY = 'fabrica:programacao:v1';
const listeners = new Set<() => void>();
let data: Record<string, Schedule> = load();

function valid(v: unknown): boolean {
  const s = v as Partial<Schedule> | null;
  return !!s && /^\d{4}-\d{2}-\d{2}$/.test(s.date ?? '') && /^\d{2}:\d{2}$/.test(s.time ?? '') && (s.visibility === 'publico' || s.visibility === 'privado');
}

/** Relógio de parede local -> instante absoluto. */
export function toInstant(date: string, time: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  return new Date(y, m - 1, d, h, mi, 0, 0);
}

/** Programações salvas antes dos campos de instante ganham os campos calculados. */
function normalize(v: Schedule): Schedule {
  if (v.publishAtIso && v.uploadAtIso) return v;
  const t = toInstant(v.date, v.time);
  const up = v.visibility === 'publico' ? t.getTime() - UPLOAD_LEAD_MIN * 60_000 : t.getTime();
  return { ...v, publishAtIso: t.toISOString(), uploadAtIso: new Date(up).toISOString(), tzOffsetMin: t.getTimezoneOffset() };
}

function load(): Record<string, Schedule> {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter(([, v]) => valid(v)).map(([k, v]) => [k, normalize(v as Schedule)])) as Record<string, Schedule>;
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

function realDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function realTime(s: string): boolean {
  if (!/^\d{2}:\d{2}$/.test(s)) return false;
  const [h, mi] = s.split(':').map(Number);
  return h < 24 && mi < 60;
}

export function findCollision(videoId: string, channelId: string, iso: string, all: Record<string, Schedule> = data): string | null {
  const t = Date.parse(iso);
  for (const [id, s] of Object.entries(all)) {
    if (id === videoId || s.channelId !== channelId) continue;
    if (Math.abs(Date.parse(s.publishAtIso) - t) < MIN_GAP_MIN * 60_000) return id;
  }
  return null;
}

export interface ScheduleResult {
  ok: boolean;
  error?: string;
}

export function setSchedule(
  videoId: string,
  input: { date: string; time: string; visibility: Visibility; channelId?: string; channelName?: string },
  opts: { now?: number; hasGraveIssue?: boolean; channelConnected?: (id: string) => boolean } = {},
): ScheduleResult {
  const now = opts.now ?? Date.now();
  const { date, time, visibility, channelId, channelName } = input;

  if (!realDate(date)) return { ok: false, error: 'Data inexistente. Use o seletor.' };
  if (!realTime(time)) return { ok: false, error: 'Horário inválido.' };
  if (visibility !== 'publico' && visibility !== 'privado') return { ok: false, error: 'Escolha público ou privado.' };
  if (!channelId) return { ok: false, error: 'Escolha o canal do YouTube.' };
  if (opts.channelConnected && !opts.channelConnected(channelId)) return { ok: false, error: 'Esse canal ainda não está conectado ao YouTube.' };
  if (opts.hasGraveIssue) return { ok: false, error: 'Resolva os erros graves do Auditor antes de agendar.' };

  const publishMs = toInstant(date, time).getTime();
  if (publishMs - now < MIN_LEAD_MIN * 60_000) return { ok: false, error: `A estreia precisa estar ao menos ${MIN_LEAD_MIN} min à frente.` };
  if (publishMs - now > MAX_AHEAD_DAYS * 86_400_000) return { ok: false, error: `No máximo ${MAX_AHEAD_DAYS} dias à frente.` };

  const uploadMs = visibility === 'publico' ? publishMs - UPLOAD_LEAD_MIN * 60_000 : publishMs;
  const publishAtIso = new Date(publishMs).toISOString();
  const uploadAtIso = new Date(uploadMs).toISOString();

  const clash = findCollision(videoId, channelId, publishAtIso);
  if (clash) return { ok: false, error: `Já existe vídeo nesse canal a menos de ${MIN_GAP_MIN} min (${clash}).` };

  commit({
    ...data,
    [videoId]: { date, time, visibility, channelId, channelName, publishAtIso, uploadAtIso, tzOffsetMin: new Date(publishMs).getTimezoneOffset() },
  });
  return { ok: true };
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
