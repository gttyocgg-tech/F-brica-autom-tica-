// ============================================================
// server/factory/routes-rules.ts — handlers usando guard
// ============================================================
import { guard, assertPodePublicar, assertPodeRender, assertPodeAprovar, RuleError, type Video } from './asserts.ts';
import { ok, accepted, channelScope, type Auth } from './http-kit.ts';
import { pool } from './db.ts';
import { enqueue } from './render.ts';
import { publicarCompleto, publicarDoStorage } from './publish-tx.ts';
import { emitir } from './routes-events.ts';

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

export async function publicar(video: string, ctx: Ctx, auth?: Auth) {
  return guard(async () => {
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
