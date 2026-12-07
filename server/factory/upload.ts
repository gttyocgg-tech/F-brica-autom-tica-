// ============================================================
// server/factory/upload.ts — versão com projeto e trava
// (o envio em si, retomável e sem duplicar, está em uploadBase.ts)
// ============================================================
import { withQuota, UNITS } from './quota.ts';
import { withChannelLock } from './locks.ts';
import { uploadResumable, reserveUpload, AlreadyUploaded, fileHash, type UploadOpts } from './uploadBase.ts';

export { fileHash, AlreadyUploaded };

export async function publishVideo(o: {
  channelId: string;
  filePath: string;
  videoId: string;
  meta: { title: string; description: string; tags: string[]; language: string };
  publishAtIso?: string | null;
}) {
  const hash = fileHash(o.filePath);
  const slot = await reserveUpload(hash, o.videoId, o.channelId);
  if (slot.state === 'done' && slot.youtube_id) throw new AlreadyUploaded(slot.youtube_id);

  return withChannelLock(o.channelId, () => withQuota(o.channelId, UNITS.videos_insert, (token) => uploadResumable({ ...o, accessToken: token, contentHash: hash })));
}

/** Envio com a trava do canal, sem reservar cota (quem chama já reservou). */
export async function uploadLocked(o: UploadOpts & { channelId: string }) {
  return withChannelLock(o.channelId, () => uploadResumable(o));
}
