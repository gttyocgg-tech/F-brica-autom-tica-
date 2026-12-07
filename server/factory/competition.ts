// ============================================================
// server/factory/competition.ts  (24)
// ============================================================
import { pool } from './db.ts';
import { simhash64, hamming } from './duplicate.ts';

const STOP = new Set(['o', 'a', 'os', 'as', 'de', 'do', 'da', 'dos', 'das', 'e', 'em', 'um', 'uma', 'para', 'com', 'que', 'no', 'na', 'the', 'of', 'and', 'to', 'in']);

export function topicKey(title: string): string {
  const words = (title.toLowerCase().match(/[a-zà-ú0-9]+/gi) ?? []).filter((w) => w.length > 2 && !STOP.has(w));
  return simhash64(words.sort().slice(0, 8).join(' ')).toString(16);
}

export async function addCompetitor(channelId: string, handle: string, niche: string) {
  const ext = handle.replace(/^@/, '');
  const { rows } = await pool.query(
    `INSERT INTO competitors (channel_id, external_id, handle, niche)
     VALUES ($1,$2,$3,$4) ON CONFLICT (channel_id, external_id) DO NOTHING RETURNING *`,
    [channelId, ext, handle, niche],
  );
  return rows[0] ?? null;
}

/** Coleta diária: search.list por nicho (100 unidades por chamada). */
export async function collect(accessToken: string, niche: string, publishedAfter: Date) {
  const q = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    order: 'date',
    maxResults: '25',
    q: niche,
    publishedAfter: publishedAfter.toISOString(),
  });
  const r = await fetch(`https://www.googleapis.com/youtube/v3/search?${q}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!r.ok) throw new Error(`search ${r.status}: ${await r.text()}`);
  const j = (await r.json()) as { items?: { id: { videoId: string }; snippet: { title: string; publishedAt: string; channelId: string } }[] };

  const { rows: own } = await pool.query<{ external_id: string }>(`SELECT external_id FROM competitors WHERE niche = $1`, [niche]);
  const tracked = new Set(own.map((o) => o.external_id));
  let n = 0;

  for (const item of j.items ?? []) {
    if (!tracked.has(item.snippet.channelId)) continue;
    const { rows: comp } = await pool.query<{ id: string }>(`SELECT id FROM competitors WHERE niche = $1 AND external_id = $2`, [niche, item.snippet.channelId]);
    if (!comp[0]) continue;

    await pool.query(
      `INSERT INTO competitor_videos (competitor_id, youtube_id, published_at, title, topic_key)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (youtube_id) DO NOTHING`,
      [comp[0].id, item.id.videoId, item.snippet.publishedAt, item.snippet.title, topicKey(item.snippet.title)],
    );

    await pool.query(
      `INSERT INTO niche_gaps (niche, topic_key) VALUES ($1,$2)
       ON CONFLICT (niche, topic_key) DO NOTHING`,
      [niche, topicKey(item.snippet.title)],
    );
    n++;
  }
  return n;
}

export interface Gap {
  topicKey: string;
  sampleTitle: string;
  competitors: number;
  covered: boolean;
}

/** Buracos: tema quente nos concorrentes e sem cobertura nossa em 90 dias. */
export async function gaps(niche: string, limit = 10): Promise<Gap[]> {
  const { rows } = await pool.query<{ topic_key: string; sample_title: string; n: string; covered: boolean }>(
    `SELECT cv.topic_key,
            min(cv.title) AS sample_title,
            count(DISTINCT cv.competitor_id) AS n,
            EXISTS (
              SELECT 1 FROM content_fingerprints cf
                JOIN videos v ON v.id = cf.video_id
               WHERE v.niche = $1 AND cf.created_at > now() - interval '90 days'
                 AND abs(hashtext(cf.script_simhash)::bigint) >= 0
                 AND cf.script_simhash = cv.topic_key
            ) AS covered
       FROM competitor_videos cv
      WHERE cv.published_at > now() - interval '14 days'
      GROUP BY cv.topic_key
      ORDER BY n DESC, max(cv.published_at) DESC
      LIMIT $2`,
    [niche, limit],
  );
  return rows.map((r) => ({
    topicKey: r.topic_key,
    sampleTitle: r.sample_title,
    competitors: Number(r.n),
    covered: r.covered,
  }));
}

/** Fecha o buraco quando publicamos sobre o tema. */
export async function markCovered(niche: string, title: string, videoId: string) {
  await pool.query(
    `UPDATE niche_gaps SET covered_at = now(), video_id = $3
      WHERE niche = $1 AND topic_key = $2`,
    [niche, topicKey(title), videoId],
  );
}

/** Deduplica pauta contra o que já está no ar. */
export async function isFreshTopic(niche: string, title: string): Promise<boolean> {
  const k = topicKey(title);
  const { rows } = await pool.query<{ topic_key: string }>(
    `SELECT topic_key FROM niche_gaps WHERE niche = $1 AND covered_at IS NOT NULL
      AND covered_at > now() - interval '120 days'`,
    [niche],
  );
  const alvo = BigInt('0x' + k);
  return !rows.some((r) => hamming(alvo, BigInt('0x' + r.topic_key)) <= 6);
}
