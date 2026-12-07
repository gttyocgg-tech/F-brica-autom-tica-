// ============================================================
// server/factory/routes-v1.ts — exemplo de rota refatorada
// ============================================================
import { pool, tx } from './db.ts';
import {
  channelScope, idempotency, rateLimit, parsePage, nextCursor,
  etagOf, notModified, shape, f, ok, problem, accepted, type Auth,
} from './http-kit.ts';
import { enqueue } from './render.ts';
import { publishVideo } from './upload.ts';

interface Ctx { url: URL; body: Record<string, unknown>; headers: Headers }

// GET /api/v1/canais/:canal/videos
export async function listarVideos(canal: string, ctx: Ctx, auth: Auth) {
  if (!channelScope(auth, canal)) return problem('FORBIDDEN', 'token de outro canal');
  if (!rateLimit(auth.tokenId, 120)) return problem('RATE_LIMITED', '120 req/min');

  const page = parsePage(ctx.url);
  if ('error' in page) return page.error;

  const { rows } = await pool.query(
    `SELECT id, title, state, created_at FROM videos
      WHERE channel_id = $1
        AND ($2::timestamptz IS NULL OR (created_at, id) < ($2, $3))
      ORDER BY created_at DESC, id DESC
      LIMIT $4`,
    [canal, page.cursor?.ts ?? null, page.cursor?.id ?? null, page.limit + 1],
  );

  const temMais = rows.length > page.limit;
  const itens = temMais ? rows.slice(0, page.limit) : rows;
  const etag = etagOf(itens);
  if (notModified(ctx.headers.get('if-none-match') ?? undefined, etag)) {
    return { status: 304, contentType: 'application/json', body: null, headers: { ETag: etag } };
  }

  const ultimo = itens.at(-1);
  return ok(
    { itens, proximo: temMais && ultimo ? nextCursor(ultimo.created_at.toISOString(), ultimo.id) : null },
    { headers: { ETag: etag, 'Cache-Control': 'private, max-age=15' } },
  );
}

// POST /api/v1/canais/:canal/videos/:video/render
export async function iniciarRender(canal: string, video: string, ctx: Ctx, auth: Auth) {
  if (!channelScope(auth, canal)) return problem('FORBIDDEN', 'token de outro canal');
  if (!rateLimit(auth.tokenId, 10)) return problem('RATE_LIMITED', '10 renders/min');

  const s = shape(ctx.body, {
    templateId: f.uuid(),
    voiceProfileId: f.uuid(),
    seed: f.int(0, 9_007_199_254_740_991),
  });
  if ('error' in s) return s.error;

  const idem = await idempotency(
    auth, ctx.headers.get('idempotency-key') ?? undefined,
    `POST /videos/${video}/render`, s.data,
  );
  if ('error' in idem) return idem.error;
  if (idem.replay) return idem.replay;

  const jobId = await enqueue({ videoId: video, ...s.data, args: [] });
  const corpo = { jobId, status: 'aceito' };
  await idem.commit(202, corpo);
  return accepted(`/api/v1/jobs/${jobId}`, 3);
}

// POST /api/v1/canais/:canal/videos/:video/publicar
export async function publicar(canal: string, video: string, ctx: Ctx, auth: Auth) {
  if (!channelScope(auth, canal)) return problem('FORBIDDEN', 'token de outro canal');
  if (!rateLimit(auth.tokenId, 20)) return problem('RATE_LIMITED', '20 publicacoes/min');

  const s = shape(ctx.body, {
    filePath: f.str(3, 500),
    publishAt: f.iso(),
    visibility: f.oneOf('publico', 'privado'),
  });
  if ('error' in s) return s.error;

  const idem = await idempotency(
    auth, ctx.headers.get('idempotency-key') ?? undefined,
    `POST /videos/${video}/publicar`, s.data,
  );
  if ('error' in idem) return idem.error;
  if (idem.replay) return idem.replay;

  const meta = await pool.query<{ title: string; description: string; tags: string[]; language: string }>(
    `SELECT title, description, tags, language FROM videos WHERE id = $1`, [video],
  );
  if (!meta.rows[0]) {
    await idem.abort();
    return problem('NOT_FOUND', 'video inexistente');
  }

  try {
    const youtubeId = await publishVideo({
      channelId: canal, videoId: video, filePath: s.data.filePath,
      meta: meta.rows[0],
      publishAtIso: s.data.visibility === 'publico' ? s.data.publishAt : null,
    });
    await idem.commit(201, { youtubeId });
    return ok({ youtubeId }, { status: 201 });
  } catch (e) {
    await idem.abort();
    const msg = (e as Error).message;
    if (msg.startsWith('quota')) {
      const r = problem('QUOTA', 'cota diaria esgotada nos projetos do canal');
      return { ...r, headers: { 'Retry-After': '3600' } };
    }
    if (msg.startsWith('ja enviado')) return problem('CONFLICT', msg);
    return problem('UNAVAILABLE', msg);
  }
}

// PATCH /api/v1/canais/:canal/videos/:video/programacao  (com If-Match)
export async function reprogramar(canal: string, video: string, ctx: Ctx, auth: Auth) {
  if (!channelScope(auth, canal)) return problem('FORBIDDEN', 'token de outro canal');

  const s = shape(ctx.body, { publishAt: f.iso(), visibility: f.oneOf('publico', 'privado') });
  if ('error' in s) return s.error;

  const atual = await pool.query<{ publish_at: Date }>(
    `SELECT publish_at FROM video_schedule WHERE video_id = $1`, [video],
  );
  if (!atual.rows[0]) return problem('NOT_FOUND', 'video sem programacao');

  const etag = etagOf(atual.rows[0].publish_at.toISOString());
  const ifMatch = ctx.headers.get('if-match');
  if (!ifMatch) return problem('PRECONDITION', 'If-Match obrigatorio');
  if (ifMatch !== etag) return problem('PRECONDITION', 'programacao mudou desde a leitura', { etagAtual: etag });

  try {
    await tx(async (c) => {
      await c.query(`DELETE FROM video_schedule WHERE video_id = $1`, [video]);
      const { reserveSlot } = await import('./slots.ts');
      await reserveSlot(c, video, canal, new Date(s.data.publishAt), s.data.visibility);
    });
    return ok({ publishAt: s.data.publishAt }, { headers: { ETag: etagOf(s.data.publishAt) } });
  } catch (e) {
    return problem('CONFLICT', (e as Error).message);
  }
}