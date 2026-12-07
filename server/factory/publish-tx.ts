// ============================================================
// server/factory/publish-tx.ts — publicação em três fases
//   1. preparar: regras + reserva + estado 'enviando' + evento, numa transação só
//   2. enviar:   rede (fora da transação)
//   3. confirmar / falhar: estado + evento no mesmo commit
// ============================================================
import { tx } from './db.ts';
import { assertPodePublicar, RuleError } from './asserts.ts';
import { enfileirar } from './outbox.ts';
import { withQuota, UNITS } from './quota.ts';
import { withChannelLock } from './locks.ts';
import { uploadResumable, fileHash, AlreadyUploaded } from './uploadBase.ts';

export interface Preparo {
  videoId: string;
  channelId: string;
  filePath: string;
  hash: string;
  meta: { title: string; description: string; tags: string[]; language: string };
  publishAtIso: string | null;
}

/** Fase 1. Se commitar, o vídeo está em 'enviando' e o evento está no outbox. */
export async function preparar(videoId: string, filePath: string, publishAtIso: string | null): Promise<Preparo> {
  return tx(async (c) => {
    // assertPodePublicar já confere canal ativo e strikes, e trava a linha do vídeo
    const v = await assertPodePublicar(videoId, c);

    const { rows } = await c.query<{ title: string; description: string; tags: string[]; language: string }>(
      `SELECT title, description, tags, language FROM videos WHERE id = $1`, [videoId],
    );

    const hash = fileHash(filePath);
    const res = await c.query<{ state: string; youtube_id: string | null }>(
      `INSERT INTO uploads (content_hash, video_id, channel_id, state)
       VALUES ($1,$2,$3,'reserved')
       ON CONFLICT (content_hash) DO UPDATE
         SET updated_at = now(), last_error = NULL,
             state = CASE WHEN uploads.state = 'done' THEN 'done' ELSE 'reserved' END
       RETURNING state, youtube_id`,
      [hash, videoId, v.channel_id],
    );
    if (res.rows[0].state === 'done' && res.rows[0].youtube_id) {
      throw new AlreadyUploaded(res.rows[0].youtube_id);
    }

    await c.query(`UPDATE videos SET state = 'enviando' WHERE id = $1`, [videoId]);
    await enfileirar(c, v.channel_id, 'video.enviando', { videoId });

    return { videoId, channelId: v.channel_id, filePath, hash, meta: rows[0], publishAtIso };
  });
}

/** Fase 2 — rede, fora da transação. */
export async function enviar(p: Preparo): Promise<string> {
  return withChannelLock(p.channelId, () =>
    withQuota(p.channelId, UNITS.videos_insert, (token) =>
      uploadResumable({
        accessToken: token, filePath: p.filePath, contentHash: p.hash,
        meta: p.meta, publishAtIso: p.publishAtIso,
      }),
    ),
  );
}

/** Fase 3a — confirma estado e evento no mesmo commit. */
export async function confirmar(p: Preparo, youtubeId: string) {
  await tx(async (c) => {
    const up = await c.query(
      `UPDATE videos SET state = 'enviado', youtube_id = $2, sent_at = now()
        WHERE id = $1 AND state = 'enviando'`, [p.videoId, youtubeId],
    );
    if (!up.rowCount) throw new RuleError('CONFLICT', 'estado mudou durante o envio');
    await enfileirar(c, p.channelId, 'video.enviado', { videoId: p.videoId, youtubeId });
  });
}

/** Fase 3b — marca 'falhou' com o motivo, e o evento correspondente. */
export async function falhar(p: Preparo, erro: string) {
  await tx(async (c) => {
    await c.query(`UPDATE videos SET state = 'falhou' WHERE id = $1 AND state = 'enviando'`, [p.videoId]);
    await c.query(
      `UPDATE uploads SET state = 'failed', last_error = $2 WHERE content_hash = $1`,
      [p.hash, erro.slice(0, 500)],
    );
    await enfileirar(c, p.channelId, 'video.falhou', { videoId: p.videoId, erro: erro.slice(0, 200) });
  });
}

/** Arquivo que já foi enviado antes (mesmo hash): só acerta o vídeo, sem subir de novo. */
async function adotarEnvioExistente(videoId: string, youtubeId: string) {
  await tx(async (c) => {
    const { rows } = await c.query<{ channel_id: string }>(
      `UPDATE videos SET state = 'enviado', youtube_id = $2, sent_at = now()
        WHERE id = $1 AND state IN ('aprovado','falhou') AND youtube_id IS NULL RETURNING channel_id`,
      [videoId, youtubeId],
    );
    if (rows[0]) await enfileirar(c, rows[0].channel_id, 'video.enviado', { videoId, youtubeId });
  });
}

/** Orquestra as três fases. */
export async function publicarCompleto(videoId: string, filePath: string, publishAtIso: string | null) {
  let p: Preparo;
  try {
    p = await preparar(videoId, filePath, publishAtIso);
  } catch (e) {
    if (e instanceof AlreadyUploaded) {
      await adotarEnvioExistente(videoId, e.youtubeId);
      return { youtubeId: e.youtubeId };
    }
    throw e;
  }
  try {
    const youtubeId = await enviar(p);
    await confirmar(p, youtubeId);
    return { youtubeId };
  } catch (e) {
    if (e instanceof AlreadyUploaded) {
      await confirmar(p, e.youtubeId);
      return { youtubeId: e.youtubeId };
    }
    await falhar(p, (e as Error).message);
    throw e;
  }
}
