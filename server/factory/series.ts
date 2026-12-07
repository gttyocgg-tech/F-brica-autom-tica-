// ============================================================
// server/factory/series.ts  (12)
// ============================================================
import { pool, tx } from './db.ts';

export async function createSeries(channelId: string, name: string, playlistId?: string) {
  const { rows } = await pool.query(`INSERT INTO series (channel_id, name, playlist_id) VALUES ($1,$2,$3) RETURNING *`, [channelId, name, playlistId ?? null]);
  return rows[0];
}

/** Reserva o próximo número de episódio sem corrida. */
export async function nextEpisode(seriesId: string): Promise<number> {
  return tx(async (c) => {
    const { rows } = await c.query<{ episode_seq: number }>(`UPDATE series SET episode_seq = episode_seq + 1 WHERE id = $1 RETURNING episode_seq`, [seriesId]);
    if (!rows[0]) throw new Error('série inexistente');
    return rows[0].episode_seq;
  });
}

/** Título padronizado e ordenado. */
export function episodeTitle(seriesName: string, episodeNo: number, title: string): string {
  const base = `${seriesName} — Ep. ${episodeNo}: ${title}`;
  return base.length <= 100 ? base : base.slice(0, 97) + '...';
}

export async function addToPlaylist(accessToken: string, playlistId: string, youtubeId: string) {
  const r = await fetch('https://www.googleapis.com/youtube/v3/playlistItems?part=snippet', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId: youtubeId } },
    }),
  });
  if (!r.ok) throw new Error(`playlistItems: ${r.status} ${await r.text()}`);
}
