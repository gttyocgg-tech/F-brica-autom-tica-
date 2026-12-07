/**
 * Envio de vídeo ao YouTube (Data API v3, upload resumível).
 * Com `publishAtIso` o vídeo sobe como privado e o próprio YouTube o torna público na hora marcada.
 */
import { Readable } from 'node:stream';

const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos';

export class UploadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function uploadVideo(opts: {
  accessToken: string;
  stream: Readable;
  bytes: number;
  meta: { title: string; description: string; tags: string[]; language?: string };
  publishAtIso?: string | null;
}): Promise<string> {
  const lang = opts.meta.language ?? 'pt-BR';
  const body = {
    snippet: {
      title: opts.meta.title.slice(0, 100),
      description: opts.meta.description.slice(0, 5000),
      tags: opts.meta.tags.slice(0, 30),
      categoryId: '22',
      defaultLanguage: lang,
      defaultAudioLanguage: lang,
    },
    status: {
      privacyStatus: 'private', // obrigatório quando há publishAt
      selfDeclaredMadeForKids: false,
      embeddable: true,
      ...(opts.publishAtIso ? { publishAt: opts.publishAtIso } : {}),
    },
  };

  const init = await fetch(`${UPLOAD}?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${opts.accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(opts.bytes),
      'X-Upload-Content-Type': 'video/mp4',
    },
    body: JSON.stringify(body),
  });
  if (!init.ok) throw new UploadError(await init.text(), init.status);

  const session = init.headers.get('location');
  if (!session) throw new UploadError('sessão resumível sem URL', 500);

  const put = await fetch(session, {
    method: 'PUT',
    headers: {
      'Content-Type': 'video/mp4',
      'Content-Length': String(opts.bytes),
      Authorization: `Bearer ${opts.accessToken}`,
    },
    body: Readable.toWeb(opts.stream) as ReadableStream,
    duplex: 'half',
  } as RequestInit);

  if (!put.ok) throw new UploadError(await put.text(), put.status);
  const json = (await put.json()) as { id?: string };
  if (!json.id) throw new UploadError('resposta sem id', 500);
  return json.id;
}
