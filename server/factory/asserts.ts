// ============================================================
// server/factory/asserts.ts — regras de estado e de negócio
// Cada assert lê o banco (aceita o cliente da transação, para travar a linha do vídeo) e
// lança RuleError. `guard` converte RuleError em resposta problem+json.
// ============================================================
import type { QueryResult, QueryResultRow } from 'pg';
import { pool } from './db.ts';
import { problem, type Code, type Reply } from './http-kit.ts';

export class RuleError extends Error {
  constructor(readonly code: Code, detail: string) {
    super(detail);
  }
}

/** Qualquer coisa com .query: o pool ou o cliente de uma transação. */
export interface Q {
  query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => Promise<QueryResult<R>>;
}
const poolQ = pool as unknown as Q;

export interface Video {
  id: string;
  channel_id: string;
  state: string;
  youtube_id: string | null;
  series_id: string | null;
  episode_no: number | null;
  template_id: string | null;
  voice_profile_id: string | null;
  niche: string | null;
}

async function carregar(videoId: string, q: Q = poolQ, lock = false): Promise<Video> {
  const { rows } = await q.query<Video>(
    `SELECT id, channel_id, state, youtube_id, series_id, episode_no,
            template_id, voice_profile_id, niche
       FROM videos WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
    [videoId],
  );
  if (!rows[0]) throw new RuleError('NOT_FOUND', 'video inexistente');
  return rows[0];
}

async function killSwitchLigado(q: Q): Promise<boolean> {
  const { rows } = await q.query<{ value: unknown }>(`SELECT value FROM settings WHERE key = 'kill_switch'`);
  return rows[0]?.value === true;
}

export type Acao = 'render' | 'aprovar' | 'publicar';

const ESTADOS: Record<Acao, string[]> = {
  render: ['roteiro', 'assets', 'render'],
  aprovar: ['auditoria', 'revisao'],
  publicar: ['aprovado'],
};

export function assertTransicao(v: Video, acao: Acao): void {
  if (!ESTADOS[acao].includes(v.state)) {
    throw new RuleError('CONFLICT', `nao da para ${acao} um video em "${v.state}" (precisa de ${ESTADOS[acao].join(' ou ')})`);
  }
}

export async function assertPodeRender(videoId: string, q: Q = poolQ): Promise<Video> {
  const v = await carregar(videoId, q, true);
  assertTransicao(v, 'render');
  if (!v.template_id || !v.voice_profile_id) throw new RuleError('INVALID', 'video sem template ou voz');
  const { rows } = await q.query<{ n: string }>(`SELECT count(*) AS n FROM assets WHERE video_id = $1`, [videoId]);
  if (Number(rows[0].n) === 0) throw new RuleError('INVALID', 'video sem assets');
  return v;
}

export async function assertPodeAprovar(videoId: string, q: Q = poolQ): Promise<Video> {
  const v = await carregar(videoId, q, true);
  assertTransicao(v, 'aprovar');

  const aud = await q.query<{ passed: boolean }>(`SELECT passed FROM compliance_runs WHERE video_id = $1 ORDER BY created_at DESC LIMIT 1`, [videoId]);
  if (!aud.rows[0]) throw new RuleError('CONFLICT', 'video nunca auditado');
  if (!aud.rows[0].passed) throw new RuleError('CONFLICT', 'compliance reprovado');
  const md = await q.query<{ metadata_ok: boolean }>(`SELECT metadata_ok FROM videos WHERE id = $1`, [videoId]);
  if (!md.rows[0]?.metadata_ok) throw new RuleError('CONFLICT', 'metadados nao gerados (titulo, descricao e tags)');

  const graves = await q.query(`SELECT 1 FROM audit_issues WHERE video_id = $1 AND sev = 'grave' AND resolved_at IS NULL LIMIT 1`, [videoId]);
  if (graves.rowCount) throw new RuleError('CONFLICT', 'ha erro grave da auditoria em aberto');

  const orig = await q.query<{ passed: boolean }>(`SELECT passed FROM originality_runs WHERE video_id = $1 ORDER BY created_at DESC LIMIT 1`, [videoId]);
  if (!orig.rows[0]?.passed) throw new RuleError('CONFLICT', 'originalidade nao aprovada');
  return v;
}

export async function assertCanalAtivo(channelId: string, q: Q = poolQ): Promise<void> {
  const { rows } = await q.query<{ active: boolean }>(`SELECT active FROM channels WHERE id = $1`, [channelId]);
  if (!rows[0]) throw new RuleError('NOT_FOUND', 'canal inexistente');
  if (!rows[0].active) throw new RuleError('UNAVAILABLE', 'canal desativado');
}

export async function assertSemStrikeCritico(channelId: string, q: Q = poolQ): Promise<void> {
  const lim = await q.query<{ value: unknown }>(`SELECT value FROM settings WHERE key = 'strike_block_at'`);
  const limite = Number(lim.rows[0]?.value ?? 2);
  const { rows } = await q.query<{ n: string }>(
    `SELECT count(*) AS n FROM strikes WHERE channel_id = $1 AND resolved_at IS NULL AND at > now() - interval '90 days'`,
    [channelId],
  );
  if (Number(rows[0].n) >= limite) throw new RuleError('UNAVAILABLE', `canal com ${rows[0].n} strikes ativos: publicacao bloqueada`);
}

export async function assertPodePublicar(videoId: string, q: Q = poolQ): Promise<Video> {
  if (await killSwitchLigado(q)) throw new RuleError('UNAVAILABLE', 'kill switch ligado');

  const v = await carregar(videoId, q, true);
  // 'falhou' pode tentar de novo, mas só se o que falhou foi o envio
  const falhouNoEnvio =
    v.state === 'falhou' &&
    (await q.query(`SELECT 1 FROM uploads WHERE video_id = $1 AND state = 'failed' LIMIT 1`, [videoId])).rowCount;
  if (!falhouNoEnvio) assertTransicao(v, 'publicar');
  if (v.youtube_id) throw new RuleError('CONFLICT', `video ja enviado: ${v.youtube_id}`);

  await assertCanalAtivo(v.channel_id, q);
  await assertSemStrikeCritico(v.channel_id, q);

  const c = await q.query<{ passed: boolean }>(`SELECT passed FROM compliance_runs WHERE video_id = $1 ORDER BY created_at DESC LIMIT 1`, [videoId]);
  if (!c.rows[0]?.passed) throw new RuleError('CONFLICT', 'compliance nao aprovado');
  const md = await q.query<{ metadata_ok: boolean }>(`SELECT metadata_ok FROM videos WHERE id = $1`, [videoId]);
  if (!md.rows[0]?.metadata_ok) throw new RuleError('CONFLICT', 'metadados nao aprovados');
  return v;
}

/** Converte RuleError em resposta HTTP; erro inesperado sobe. */
export async function guard(fn: () => Promise<Reply>): Promise<Reply> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof RuleError) {
      const r = problem(e.code, e.message);
      return e.code === 'QUOTA' ? { ...r, headers: { 'Retry-After': '3600' } } : r;
    }
    throw e;
  }
}
