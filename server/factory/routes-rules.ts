// ============================================================
// server/factory/routes-rules.ts — handlers usando guard
// ============================================================
import { guard, assertPodePublicar, assertPodeRender, assertPodeAprovar, RuleError, type Video } from './asserts.ts';
import { ok, accepted, channelScope, type Auth } from './http-kit.ts';
import { pool } from './db.ts';
import { enqueue } from './render.ts';
import { publicarCompleto, publicarDoStorage } from './publish-tx.ts';
import { emitir } from './routes-events.ts';
import { narrarVideo, NarracaoError } from './narracao.ts';
import { ilustrarVideo, ImagensError } from './imagens.ts';
import { iniciarProducao, statusProducao } from './producao.ts';
import { prepararMetadados } from './metadados.ts';

interface Ctx { body: Record<string, unknown> }

function checarCanal(v: Video, auth?: Auth) {
  if (auth && !channelScope(auth, v.channel_id)) throw new RuleError('FORBIDDEN', 'token de outro canal');
}

export async function render(video: string, _ctx: Ctx, auth?: Auth) {
  return guard(async () => {
    const v = await assertPodeRender(video);
    checarCanal(v, auth);

    const jobId = await enqueue({
      videoId: video,
      templateId: v.template_id!,
      voiceProfileId: v.voice_profile_id!,
      args: [],
    });
    await pool.query(`UPDATE videos SET state = 'render' WHERE id = $1`, [video]);
    await emitir(v.channel_id, 'render.iniciado', { videoId: video, jobId });
    return accepted(`/api/v1/jobs/${jobId}`, 3);
  });
}

export async function aprovar(video: string, auth?: Auth) {
  return guard(async () => {
    const v = await assertPodeAprovar(video);
    checarCanal(v, auth);
    await pool.query(`UPDATE videos SET state = 'aprovado', approved_at = now() WHERE id = $1`, [video]);
    await emitir(v.channel_id, 'video.aprovado', { videoId: video });
    return ok({ estado: 'aprovado' });
  });
}

/** Se faltam metadados válidos, o Publicador gera antes de publicar. */
async function garantirMetadados(video: string): Promise<void> {
  const { rows } = await pool.query<{ metadata_ok: boolean; channel_id: string; state: string }>(
    `SELECT metadata_ok, channel_id, state FROM videos WHERE id = $1`, [video]);
  if (!rows[0] || rows[0].metadata_ok || rows[0].state !== 'aprovado') return; // o assert devolve o erro certo
  const r = await prepararMetadados(video, rows[0].channel_id);
  if (!r.ok) throw new RuleError('CONFLICT', `metadados reprovados: ${r.problemas.map((p) => `${p.campo} ${p.motivo}`).join('; ')}`);
}

export async function publicar(video: string, ctx: Ctx, auth?: Auth) {
  return guard(async () => {
    await garantirMetadados(video);
    const v = await assertPodePublicar(video);
    checarCanal(v, auth);
    // sem filePath, publica o render que está no storage
    const filePath = String(ctx.body.filePath ?? '');
    const publishAt = (ctx.body.publishAt as string | undefined) ?? null;

    try {
      const { youtubeId } = filePath.length >= 3
        ? await publicarCompleto(video, filePath, publishAt)
        : await publicarDoStorage(video, publishAt);
      return ok({ youtubeId }, { status: 201 });
    } catch (e) {
      if (e instanceof RuleError) throw e;
      const msg = (e as Error).message;
      if (/unidades livres|quota/i.test(msg)) throw new RuleError('QUOTA', 'cota diaria esgotada nos projetos do canal');
      throw e;
    }
  });
}

/** POST /api/v1/videos/:video/narrar — gera a narração do roteiro com a voz do canal e guarda como asset de áudio. */
export async function narrar(video: string, auth?: Auth) {
  return guard(async () => {
    const { rows } = await pool.query<{ channel_id: string }>(`SELECT channel_id FROM videos WHERE id = $1`, [video]);
    if (!rows[0]) throw new RuleError('NOT_FOUND', 'video inexistente');
    if (auth && !channelScope(auth, rows[0].channel_id)) throw new RuleError('FORBIDDEN', 'token de outro canal');
    try {
      const n = await narrarVideo(video);
      return ok(n, { status: n.reaproveitada ? 200 : 201 });
    } catch (e) {
      if (e instanceof NarracaoError) throw new RuleError(e.code === 'UNAVAILABLE' ? 'UNAVAILABLE' : e.code, e.message);
      if (/^tts \d+/.test((e as Error).message)) throw new RuleError('UNAVAILABLE', 'o provedor de voz recusou ou falhou; tente de novo');
      if (/APIs? de narração/.test((e as Error).message)) throw new RuleError('UNAVAILABLE', (e as Error).message.slice(0, 600));
      if ((e as Error).name === 'BudgetExceeded') throw new RuleError('QUOTA', (e as Error).message);
      throw e;
    }
  });
}

/** POST /api/v1/videos/:video/imagens — gera uma imagem por cena do roteiro e guarda como assets. */
export async function ilustrar(video: string, auth?: Auth) {
  return guard(async () => {
    const { rows } = await pool.query<{ channel_id: string }>(`SELECT channel_id FROM videos WHERE id = $1`, [video]);
    if (!rows[0]) throw new RuleError('NOT_FOUND', 'video inexistente');
    if (auth && !channelScope(auth, rows[0].channel_id)) throw new RuleError('FORBIDDEN', 'token de outro canal');
    try {
      return ok(await ilustrarVideo(video), { status: 201 });
    } catch (e) {
      if (e instanceof ImagensError) throw new RuleError(e.code, e.message);
      if (/APIs de imagem falharam/.test((e as Error).message)) throw new RuleError('UNAVAILABLE', (e as Error).message.slice(0, 600));
      if (/^img /.test((e as Error).message)) throw new RuleError('UNAVAILABLE', 'o gerador de imagens recusou ou falhou; tente de novo (o que já foi gerado fica guardado)');
      if ((e as Error).name === 'BudgetExceeded') throw new RuleError('QUOTA', (e as Error).message);
      throw e;
    }
  });
}

/** POST /api/v1/videos/:video/produzir — narração + imagens + render em segundo plano. Responde na hora. */
export async function produzir(video: string, auth?: Auth) {
  return guard(async () => {
    const { rows } = await pool.query<{ channel_id: string }>(`SELECT channel_id FROM videos WHERE id = $1`, [video]);
    if (!rows[0]) throw new RuleError('NOT_FOUND', 'video inexistente');
    if (auth && !channelScope(auth, rows[0].channel_id)) throw new RuleError('FORBIDDEN', 'token de outro canal');
    const { producao } = await iniciarProducao(video);
    return accepted(`/api/v1/producoes/${producao.id}`, 5);
  });
}

/** GET /api/v1/producoes/:id */
export async function verProducao(id: string, auth?: Auth) {
  return guard(async () => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new RuleError('NOT_FOUND', 'producao inexistente');
    const p = await statusProducao(id);
    if (!p) throw new RuleError('NOT_FOUND', 'producao inexistente');
    const { rows } = await pool.query<{ channel_id: string }>(`SELECT channel_id FROM videos WHERE id = $1`, [p.video_id]);
    if (auth && rows[0] && !channelScope(auth, rows[0].channel_id)) throw new RuleError('FORBIDDEN', 'token de outro canal');
    return ok({
      id: p.id, videoId: p.video_id, status: p.status, passo: p.step, erro: p.error, jobId: p.job_id,
      jobUrl: p.job_id ? `/api/v1/jobs/${p.job_id}` : null, atualizadoEm: p.updated_at,
    });
  });
}

/** GET /api/v1/jobs/:id — andamento do render. */
export async function verJob(id: string, auth?: Auth) {
  return guard(async () => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new RuleError('NOT_FOUND', 'job inexistente');
    const { rows } = await pool.query<{ id: string; video_id: string; status: string; progress: string; attempts: number; max_attempts: number; last_error: string | null; output_key: string | null; channel_id: string }>(
      `SELECT j.id, j.video_id, j.status, j.progress, j.attempts, j.max_attempts, j.last_error, j.output_key, v.channel_id
         FROM render_jobs j JOIN videos v ON v.id = j.video_id WHERE j.id = $1`, [id]);
    const j = rows[0];
    if (!j) throw new RuleError('NOT_FOUND', 'job inexistente');
    if (auth && !channelScope(auth, j.channel_id)) throw new RuleError('FORBIDDEN', 'token de outro canal');
    return ok({ id: j.id, videoId: j.video_id, status: j.status, progresso: Number(j.progress), tentativas: j.attempts, maxTentativas: j.max_attempts, erro: j.last_error, pronto: j.status === 'done' });
  });
}
