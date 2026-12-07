// ============================================================
// server/factory/upload.ts  (4)
// ============================================================
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pool } from './db.ts';

export class AlreadyUploaded extends Error {
  constructor(readonly youtubeId: string) {
    super(`já enviado: ${youtubeId}`);
  }
}

export function fileHash(path: string): string {
  const h = createHash('sha256');
  h.update(readFileSync(path));
  return h.digest('hex');
}

/** Reserva idempotente. Se já concluído, devolve o id existente. */
export async function reserveUpload(contentHash: string, videoId: string, channelId: string) {
  const ins = await pool.query<{ state: string; youtube_id: string | null; session_uri: string | null }>(
    `INSERT INTO uploads (content_hash, video_id, channel_id) VALUES ($1,$2,$3)
     ON CONFLICT (content_hash) DO UPDATE SET updated_at = now()
     RETURNING state, youtube_id, session_uri`,
    [contentHash, videoId, channelId],
  );
  const row = ins.rows[0];
  if (row.state === 'done' && row.youtube_id) throw new AlreadyUploaded(row.youtube_id);
  return row;
}

/** De onde saem os bytes do vídeo: disco local ou storage. `open(offset)` devolve o stream a partir do byte offset. */
export interface FonteVideo {
  bytes: number;
  open: (offset: number) => Promise<ReadableStream>;
}

export const fonteDeArquivo = (path: string): FonteVideo => ({
  bytes: statSync(path).size,
  open: async (offset) => Readable.toWeb(createReadStream(path, { start: offset })) as ReadableStream,
});

export interface UploadOpts {
  accessToken: string;
  /** Use filePath OU source. */
  filePath?: string;
  source?: FonteVideo;
  contentHash: string;
  meta: { title: string; description: string; tags: string[]; language: string };
  publishAtIso?: string | null;
}

export async function uploadResumable(o: UploadOpts): Promise<string> {
  const fonte = o.source ?? (o.filePath ? fonteDeArquivo(o.filePath) : null);
  if (!fonte) throw new Error('uploadResumable precisa de filePath ou source');
  const bytes = fonte.bytes;
  const lang = o.meta.language;

  let session =
    (
      await pool.query<{ session_uri: string | null; state: string }>(`SELECT session_uri, state FROM uploads WHERE content_hash = $1`, [o.contentHash])
    ).rows[0]?.session_uri ?? null;

  if (!session) {
    const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${o.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(bytes),
        'X-Upload-Content-Type': 'video/mp4',
      },
      body: JSON.stringify({
        snippet: {
          title: o.meta.title.slice(0, 100),
          description: o.meta.description.slice(0, 5000),
          tags: o.meta.tags.slice(0, 30),
          categoryId: '22',
          defaultLanguage: lang,
          defaultAudioLanguage: lang,
        },
        status: {
          privacyStatus: 'private',
          selfDeclaredMadeForKids: false,
          embeddable: true,
          ...(o.publishAtIso ? { publishAt: o.publishAtIso } : {}),
        },
      }),
    });
    if (!init.ok) throw new Error(`init upload ${init.status}: ${await init.text()}`);
    session = init.headers.get('location');
    if (!session) throw new Error('sessão resumível sem location');
    await pool.query(`UPDATE uploads SET session_uri = $2, state = 'uploading' WHERE content_hash = $1`, [o.contentHash, session]);
  }

  const probe = await fetch(session, { method: 'PUT', headers: { 'Content-Range': `bytes */${bytes}`, 'Content-Length': '0' } });
  let offset = 0;
  if (probe.status === 308) {
    const range = probe.headers.get('range');
    if (range) offset = Number(range.split('-')[1]) + 1;
  } else if (probe.ok) {
    const j = (await probe.json()) as { id?: string };
    if (j.id) return finish(o.contentHash, j.id);
  }

  const put = await fetch(session, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${o.accessToken}`,
      'Content-Type': 'video/mp4',
      'Content-Length': String(bytes - offset),
      'Content-Range': `bytes ${offset}-${bytes - 1}/${bytes}`,
    },
    body: await fonte.open(offset),
    duplex: 'half',
  } as RequestInit);

  if (!put.ok) {
    await pool.query(`UPDATE uploads SET attempts = attempts + 1, state = 'failed' WHERE content_hash = $1`, [o.contentHash]);
    throw new Error(`upload ${put.status}: ${await put.text()}`);
  }
  const json = (await put.json()) as { id?: string };
  if (!json.id) throw new Error('resposta de upload sem id');
  return finish(o.contentHash, json.id);
}

async function finish(hash: string, youtubeId: string) {
  await pool.query(`UPDATE uploads SET state = 'done', youtube_id = $2, updated_at = now() WHERE content_hash = $1`, [hash, youtubeId]);
  return youtubeId;
}
