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
import { abrirDoStorage } from './render-r2.ts';

export interface Preparo {
  videoId: string;
  channelId: string;
  /** Arquivo local (publicarCompleto) ... */
  filePath?: string;
  /** ... ou objeto no storage (publicarDoStorage): chave e tamanho vêm do registro do render. */
  key?: string;
  bytes?: number;
  hash: string;
  meta: { title: string; description: string; tags: string[]; language: string };
  publishAtIso: string | null;
}

/** Fase 1. Se commitar, o vídeo está em 'enviando' e o evento está no outbox. */
export async function preparar(videoId: string, filePath: string, publishAtIso: string | null): Promise<Preparo> {
  return prepararCom(videoId, publishAtIso, async () => ({ filePath, hash: fileHash(filePath) }));
}

/** Fase 1 sem arquivo local: usa o render registrado no storage (chave, tamanho e sha256). */
export async function prepararDoStorage(videoId: string, publishAtIso: string | null): Promise<Preparo> {
  return prepararCom(videoId, publishAtIso, async (c) => {
    const { rows } = await c.query<{ key: string | null; sha256: string | null; bytes: string | null }>(
      `SELECT v.rendered_key AS key, o.sha256, o.bytes
         FROM videos v LEFT JOIN storage_objects o ON o.key = v.rendered_key AND o.deleted_at IS NULL
        WHERE v.id = $1`, [videoId]);
    const r = rows[0];
    if (!r?.key) throw new RuleError('CONFLICT', 'video sem render no storage');
    if (!r.sha256 || !r.bytes) throw new RuleError('CONFLICT', 'render sem hash registrado');
    return { key: r.key, bytes: Number(r.bytes), hash: r.sha256 };
  });
}

type Origem = Pick<Preparo, 'filePath' | 'key' | 'bytes' | 'hash'>;

async function prepararCom(
  videoId: string, publishAtIso: string | null, origem: (c: Parameters<Parameters<typeof tx>[0]>[0]) => Promise<Origem>,
): Promise<Preparo> {
  return tx(async (c) => {
    // assertPodePublicar já confere canal ativo e strikes, e trava a linha do vídeo
    const v = await assertPodePublicar(videoId, c);

    const { rows } = await c.query<{ title: string; description: string; tags: string[]; language: string }>(
      `SELECT title, description, tags, language FROM videos WHERE id = $1`, [videoId],
    );

    const o = await origem(c);
    const hash = o.hash;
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

    return { videoId, channelId: v.channel_id, ...o, meta: rows[0], publishAtIso };
  });
}

/** Fase 2 — rede, fora da transação. */
export async function enviar(p: Preparo): Promise<string> {
  return withChannelLock(p.channelId, () =>
    withQuota(p.channelId, UNITS.videos_insert, (token) =>
      uploadResumable({
        accessToken: token, contentHash: p.hash, meta: p.meta, publishAtIso: p.publishAtIso,
        ...(p.key
          ? { source: { bytes: p.bytes!, open: async (off: number) => (await abrirDoStorage(p.key!, off)).stream } }
          : { filePath: p.filePath }),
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

/** Orquestra as três fases a partir de um arquivo local. */
export function publicarCompleto(videoId: string, filePath: string, publishAtIso: string | null) {
  return orquestrar(videoId, () => preparar(videoId, filePath, publishAtIso));
}

/** Orquestra as três fases a partir do render guardado no storage (sem arquivo local). */
export function publicarDoStorage(videoId: string, publishAtIso: string | null) {
  return orquestrar(videoId, () => prepararDoStorage(videoId, publishAtIso));
}

async function orquestrar(videoId: string, fase1: () => Promise<Preparo>): Promise<{ youtubeId: string }> {
  let p: Preparo;
  try {
    p = await fase1();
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
