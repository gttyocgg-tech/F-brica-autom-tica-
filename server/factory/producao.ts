// ============================================================
// server/factory/producao.ts — "produzir vídeo": narração -> imagens -> render, em segundo plano
//
// - roda dentro do servidor (uma instância); cada passo é idempotente, então refazer continua de onde parou
// - uma produção ativa por vídeo (índice único); produção "running" parada há mais de STALE_MIN vira falha e pode recomeçar
// - o render é só enfileirado: quem acompanha é o job (GET /api/v1/jobs/:id)
// ============================================================
import { trabalhando } from '../presenca.ts';
import { pool } from './db.ts';
import { narrarVideo } from './narracao.ts';
import { ilustrarVideo } from './imagens.ts';
import { enqueue } from './render.ts';
import { RuleError, assertPodeRender } from './asserts.ts';
import { emitir } from './routes-events.ts';

const STALE_MIN = 30;
type Passo = 'narracao' | 'imagens' | 'render' | 'fim';

export interface Passos {
  narrar: (video: string) => Promise<unknown>;
  ilustrar: (video: string) => Promise<unknown>;
  /** Designer: storyboard pelo DNA (antes das imagens) e capa (depois). Opcionais: falha neles não derruba a produção. */
  storyboard?: (video: string) => Promise<unknown>;
  capa?: (video: string) => Promise<unknown>;
}
const padrao: Passos = {
  narrar: (v) => narrarVideo(v),
  ilustrar: (v) => ilustrarVideo(v),
  storyboard: async (v) => {
    const { rows } = await pool.query<{ ok: boolean }>(`SELECT storyboard IS NOT NULL AS ok FROM videos WHERE id = $1`, [v]);
    if (rows[0]?.ok) return null;
    return (await import('./designer.ts')).fazerStoryboard(v);
  },
  capa: async (v) => {
    const { rows } = await pool.query(`SELECT 1 FROM assets WHERE video_id = $1 AND role = 'capa'`, [v]);
    if (rows[0]) return null;
    return (await import('./designer.ts')).fazerCapa(v);
  },
};

export interface Producao {
  id: string; video_id: string; status: 'running' | 'done' | 'failed'; step: Passo;
  detail: Record<string, unknown>; error: string | null; job_id: string | null; created_at: Date; updated_at: Date;
}

const COLS = 'id, video_id, status, step, detail, error, job_id, created_at, updated_at';

export async function statusProducao(id: string): Promise<Producao | null> {
  const { rows } = await pool.query<Producao>(`SELECT ${COLS} FROM producoes WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function producaoAtiva(videoId: string): Promise<Producao | null> {
  const { rows } = await pool.query<Producao>(`SELECT ${COLS} FROM producoes WHERE video_id = $1 AND status = 'running'`, [videoId]);
  return rows[0] ?? null;
}

async function marcar(id: string, set: Partial<{ step: Passo; status: string; error: string | null; job_id: string }>, detail?: Record<string, unknown>) {
  await pool.query(
    `UPDATE producoes SET step = COALESCE($2, step), status = COALESCE($3, status), error = $4,
            job_id = COALESCE($5, job_id), detail = detail || $6::jsonb, updated_at = now() WHERE id = $1`,
    [id, set.step ?? null, set.status ?? null, set.error ?? null, set.job_id ?? null, JSON.stringify(detail ?? {})],
  );
}

/** Confere, antes de começar, o que dá para saber sem gastar nada. */
async function conferirInicio(videoId: string): Promise<{ channel_id: string; template_id: string; voice_profile_id: string }> {
  const { rows } = await pool.query<{ channel_id: string; state: string; template_id: string | null; voice_profile_id: string | null; tem_roteiro: boolean }>(
    `SELECT channel_id, state, template_id, voice_profile_id,
            EXISTS (SELECT 1 FROM scripts WHERE video_id = $1) AS tem_roteiro
       FROM videos WHERE id = $1`, [videoId]);
  const v = rows[0];
  if (!v) throw new RuleError('NOT_FOUND', 'video inexistente');
  if (!['roteiro', 'assets', 'render'].includes(v.state)) throw new RuleError('CONFLICT', `nao da para produzir um video em "${v.state}"`);
  if (!v.template_id || !v.voice_profile_id) throw new RuleError('INVALID', 'video sem template ou voz');
  if (!v.tem_roteiro) throw new RuleError('INVALID', 'video sem roteiro');
  return { channel_id: v.channel_id, template_id: v.template_id, voice_profile_id: v.voice_profile_id };
}

export interface Inicio { producao: Producao; nova: boolean; channel_id: string; pronta: Promise<void> }

/** Começa (ou devolve a que já está rodando). `pronta` resolve quando a produção termina — a rota não espera por ela. */
export async function iniciarProducao(videoId: string, passos: Passos = padrao): Promise<Inicio> {
  const v = await conferirInicio(videoId);

  const ativa = await producaoAtiva(videoId);
  if (ativa) {
    const idadeMin = (Date.now() - new Date(ativa.updated_at).getTime()) / 60_000;
    if (idadeMin < STALE_MIN) return { producao: ativa, nova: false, channel_id: v.channel_id, pronta: Promise.resolve() };
    await marcar(ativa.id, { status: 'failed', error: 'interrompida (servidor reiniciou ou travou); recomecando' });
  }

  const { rows } = await pool.query<Producao>(`INSERT INTO producoes (video_id) VALUES ($1) RETURNING ${COLS}`, [videoId]);
  const producao = rows[0];
  await emitir(v.channel_id, 'producao.iniciada', { videoId, producaoId: producao.id });
  const pronta = executar(producao.id, videoId, v, passos);
  return { producao, nova: true, channel_id: v.channel_id, pronta };
}

async function executar(id: string, videoId: string, v: { channel_id: string; template_id: string; voice_profile_id: string }, passos: Passos): Promise<void> {
  let passo: Passo = 'narracao';
  try {
    const { rows: cn } = await pool.query<{ canal: string; titulo: string }>(`SELECT c.name AS canal, v.title AS titulo FROM videos v JOIN channels c ON c.id = v.channel_id WHERE v.id = $1`, [videoId]);
    const canal = cn[0]?.canal ?? 'canal';
    const titulo = cn[0]?.titulo ?? 'vídeo';
    const n = await trabalhando('narrador', canal, `Narrando: ${titulo}`, () => passos.narrar(videoId));
    passo = 'imagens';
    await marcar(id, { step: 'imagens' }, { narracao: n });

    if (passos.storyboard) await passos.storyboard(videoId).catch((e: unknown) => console.error(`[producao] storyboard ${videoId.slice(0, 8)}: ${(e as Error).message}`));
    const im = await trabalhando('designer', canal, `Ilustrando: ${titulo}`, () => passos.ilustrar(videoId));
    if (passos.capa) {
      const capa = await passos.capa(videoId).catch((e: unknown) => ({ erro: (e as Error).message.slice(0, 300) }));
      await marcar(id, {}, { capa });
    }
    passo = 'render';
    await marcar(id, { step: 'render' }, { imagens: im });

    // passou por narração e imagens: o vídeo já tem o que o render exige
    await pool.query(`UPDATE videos SET state = 'assets' WHERE id = $1 AND state = 'roteiro'`, [videoId]);
    await assertPodeRender(videoId);
    const { rows: ativo } = await pool.query<{ id: string }>(
      `SELECT id FROM render_jobs WHERE video_id = $1 AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1`, [videoId]);
    const jobId = ativo[0]?.id ?? await enqueue({ videoId, templateId: v.template_id, voiceProfileId: v.voice_profile_id, args: [] });
    await pool.query(`UPDATE videos SET state = 'render' WHERE id = $1`, [videoId]);
    await marcar(id, { step: 'fim', status: 'done', job_id: jobId });
    await emitir(v.channel_id, 'producao.concluida', { videoId, producaoId: id, jobId });
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    await marcar(id, { status: 'failed', error: `${passo}: ${msg}` }).catch(() => {});
    await emitir(v.channel_id, 'producao.falhou', { videoId, producaoId: id, passo, erro: msg }).catch(() => {});
  }
}
