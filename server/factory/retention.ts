// ============================================================
// server/factory/retention.ts
// ============================================================
import { pool } from './db.ts';

export const MIN_VIEWS = 100;

export interface Drop { atSec: number; before: number; after: number; slope: number }

export interface DropOpts {
  minSlope: number;   // queda mínima por passo
  minBefore: number;  // só interessa queda partindo de retenção relevante
  minGapSec: number;  // suprime quedas vizinhas
  maxDrops: number;
}

export const DROP_OPTS: DropOpts = { minSlope: -0.12, minBefore: 0.35, minGapSec: 30, maxDrops: 3 };

/** rows = [ratioDoTempo, audienceWatchRatio, ...]. Retorna ordenado por tempo. */
export function detectDrops(
  rows: [number, number, number][],
  durationSec: number,
  opts: Partial<DropOpts> = {},
): Drop[] {
  const o = { ...DROP_OPTS, ...opts };
  if (rows.length < 2 || !(durationSec > 0)) return [];

  const candidatos: Drop[] = [];
  for (let i = 1; i < rows.length; i++) {
    const before = rows[i - 1][1];
    const after = rows[i][1];
    const slope = after - before;
    if (slope < o.minSlope && before > o.minBefore) {
      candidatos.push({ atSec: Math.round(rows[i][0] * durationSec), before, after, slope });
    }
  }

  candidatos.sort((a, b) => a.slope - b.slope);
  const mantidos: Drop[] = [];
  for (const c of candidatos) {
    if (mantidos.every((k) => Math.abs(k.atSec - c.atSec) >= o.minGapSec)) mantidos.push(c);
    if (mantidos.length >= o.maxDrops) break;
  }
  return mantidos.sort((a, b) => a.atSec - b.atSec);
}


function ymd(d: Date) {
  return d.toISOString().slice(0, 10);
}

/** Visualizações reais do vídeo (YouTube Data API). Falha de rede conta como 0 e o vídeo não é analisado ainda. */
async function viewsDoVideo(accessToken: string, youtubeId: string): Promise<number> {
  const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${encodeURIComponent(youtubeId)}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!r.ok) return 0;
  const j = (await r.json()) as { items?: { statistics?: { viewCount?: string } }[] };
  return Number(j.items?.[0]?.statistics?.viewCount ?? 0);
}

/** Puxa a curva de retenção do vídeo e grava o snapshot do dia. */
export async function collectRetention(accessToken: string, videoId: string, youtubeId: string, channelId: string) {
  const end = new Date();
  const start = new Date(end.getTime() - 7 * 86_400_000);

  const q = new URLSearchParams({
    ids: 'channel==MINE',
    startDate: ymd(start),
    endDate: ymd(end),
    metrics: 'audienceWatchRatio,relativeRetentionPerformance',
    dimensions: 'elapsedVideoTimeRatio',
    filters: `video==${youtubeId}`,
    sort: 'elapsedVideoTimeRatio',
  });

  const r = await fetch(`https://youtubeanalytics.googleapis.com/v2/reports?${q}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!r.ok) throw new Error(`analytics ${r.status}: ${await r.text()}`);
  const j = (await r.json()) as { rows?: [number, number, number][] };
  if (!j.rows?.length) return { drops: [], views: 0 };

  const views = await viewsDoVideo(accessToken, youtubeId);
  const { rows: meta } = await pool.query<{ dur: number }>(`SELECT COALESCE(duration_sec, 0) AS dur FROM videos WHERE id = $1`, [videoId]);
  const dur = Number(meta[0]?.dur ?? 0);
  // grava as views mesmo quando ainda são poucas: o histórico mostra quando o vídeo passou do mínimo
  await pool.query(
    `INSERT INTO retention_snapshots (video_id, channel_id, day, views) VALUES ($1,$2,current_date,$3)
     ON CONFLICT (video_id, day) DO UPDATE SET views = EXCLUDED.views`,
    [videoId, channelId, views],
  );
  if (views < MIN_VIEWS || !dur) return { drops: [], views };

  const kept = detectDrops(j.rows, dur);
  for (const d of kept) {
    await pool.query(
      `INSERT INTO retention_drops (video_id, channel_id, at_sec, ratio_before, ratio_after, slope)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (video_id, at_sec) DO NOTHING`,
      [videoId, channelId, d.atSec, d.before, d.after, d.slope],
    );
  }

  const avg = j.rows.reduce((s, r2) => s + r2[1], 0) / j.rows.length;
  await pool.query(`UPDATE retention_snapshots SET watched_pct = $2 WHERE video_id = $1 AND day = current_date`, [videoId, avg]);

  return { drops: kept, views };
}

/** Bloco de briefing injetado no Roteirista com as quedas reais do canal. */
export async function retentionBriefing(channelId: string, limit = 6): Promise<string> {
  const { rows } = await pool.query<{
    at_sec: number;
    slope: string;
    title: string;
    episode_no: number | null;
  }>(
    `SELECT d.at_sec, d.slope, v.title, v.episode_no
       FROM retention_drops d JOIN videos v ON v.id = d.video_id
      WHERE d.channel_id = $1 AND d.detected_at > now() - interval '60 days'
      ORDER BY d.detected_at DESC, d.slope
      LIMIT $2`,
    [channelId, limit],
  );
  if (!rows.length) return '';

  const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  const linhas = rows.map((r) => {
    const ep = r.episode_no ? `Ep. ${r.episode_no} ` : '';
    return `- ${ep}"${r.title.slice(0, 60)}": público saiu em ${mmss(r.at_sec)}`;
  });

  return [
    'ONDE O PÚBLICO DESTE CANAL SAI (dados reais, últimos 60 dias):',
    ...linhas,
    'Regra: não repita o padrão de abertura desses pontos. Antes de cada trecho,',
    'plante uma pergunta que só se resolve 20 s depois.',
  ].join('\n');
}

export interface ChannelRetention {
  avgWatchedPct: number | null;
  worstDrops: { videoTitle: string; atSec: number }[];
  verdict: 'saudavel' | 'atencao' | 'critico';
}

export async function channelRetention(channelId: string): Promise<ChannelRetention> {
  const { rows } = await pool.query<{ avg: string | null }>(
    `SELECT AVG(watched_pct)::text AS avg FROM retention_snapshots
      WHERE channel_id = $1 AND day > current_date - 30`,
    [channelId],
  );
  const avg = rows[0]?.avg ? Number(rows[0].avg) : null;

  const { rows: d } = await pool.query<{ title: string; at_sec: number }>(
    `SELECT v.title, r.at_sec FROM retention_drops r JOIN videos v ON v.id = r.video_id
      WHERE r.channel_id = $1 ORDER BY r.slope LIMIT 5`,
    [channelId],
  );

  const verdict = avg === null ? 'saudavel' : avg >= 0.4 ? 'saudavel' : avg >= 0.28 ? 'atencao' : 'critico';
  return {
    avgWatchedPct: avg,
    worstDrops: d.map((x) => ({ videoTitle: x.title, atSec: x.at_sec })),
    verdict,
  };
}

/** Série com 5+ episódios e retenção baixa é aposentada. */
export async function retireDeadSeries(channelId: string, minEpisodes = 5, floor = 0.25) {
  const { rows } = await pool.query<{ series_id: string; n: string; avg: string }>(
    `SELECT v.series_id, count(*) AS n, AVG(s.watched_pct) AS avg
       FROM videos v JOIN retention_snapshots s ON s.video_id = v.id
      WHERE v.channel_id = $1 AND v.series_id IS NOT NULL
      GROUP BY v.series_id HAVING count(*) >= $2`,
    [channelId, minEpisodes],
  );
  const mortas = rows.filter((r) => Number(r.avg) < floor).map((r) => r.series_id);
  for (const id of mortas) {
    await pool.query(`UPDATE series SET retired_at = now() WHERE id = $1 AND retired_at IS NULL`, [id]);
  }
  return mortas;
}
