// ============================================================
// server/factory/audioTracks.ts  (21)
// ============================================================
import { pool } from './db.ts';

export type TargetLang = 'en' | 'es';

/** Traduz título/descrição e publica localizações via videos.update. */
export async function pushLocalizations(accessToken: string, youtubeId: string, translations: Partial<Record<TargetLang, { title: string; description: string }>>) {
  const localizations: Record<string, { title: string; description: string }> = {};
  for (const [lang, t] of Object.entries(translations)) {
    if (t) localizations[lang] = { title: t.title.slice(0, 100), description: t.description.slice(0, 5000) };
  }
  const r = await fetch('https://www.googleapis.com/youtube/v3/videos?part=localizations', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: youtubeId, localizations }),
  });
  if (!r.ok) throw new Error(`localizations ${r.status}: ${await r.text()}`);
}

/** Sobe legenda traduzida (SRT) como faixa do idioma alvo. */
export async function uploadSubtitle(accessToken: string, videoId: string, youtubeId: string, lang: TargetLang, srt: string, name: string) {
  const init = await fetch('https://www.googleapis.com/upload/youtube/v3/captions?part=snippet&uploadType=resumable', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ snippet: { videoId: youtubeId, language: lang, name, isDraft: false } }),
  });
  if (!init.ok) throw new Error(`captions init ${init.status}`);
  const session = init.headers.get('location');
  if (!session) throw new Error('captions sem location');

  const put = await fetch(session, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/octet-stream' },
    body: Buffer.from(srt, 'utf8'),
  });
  if (!put.ok) throw new Error(`captions put ${put.status}: ${await put.text()}`);

  await pool.query(
    `INSERT INTO audio_tracks (video_id, lang, kind, storage_key, uploaded_at)
     VALUES ($1,$2,'subtitle',$3, now())
     ON CONFLICT (video_id, lang, kind) DO UPDATE SET uploaded_at = now()`,
    [videoId, lang, `captions/${videoId}/${lang}.srt`],
  );
}

export async function tracks(videoId: string) {
  const { rows } = await pool.query(`SELECT lang, kind, uploaded_at FROM audio_tracks WHERE video_id = $1`, [videoId]);
  return rows;
}
