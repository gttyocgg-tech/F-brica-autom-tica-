// ============================================================
// server/factory/cta.ts  (16)
// ============================================================
import { pool } from './db.ts';

export const CTA_LEAD_SEC = 20;
export const CTA_MIN_SEC = 8;

export interface CtaSpec {
  text: string;
  cardVideoId: string | null;
  startAtSecFromEnd: number;
  fontFamily: string;
  fontSize: number;
  boxColor: string;
}

export function ctaSpec(spec: { fontFamily: string; fontSize: number }): CtaSpec {
  return {
    text: 'Inscreva-se e veja o próximo episódio',
    cardVideoId: null,
    startAtSecFromEnd: CTA_LEAD_SEC,
    fontFamily: spec.fontFamily,
    fontSize: Math.round(spec.fontSize * 1.05),
    boxColor: 'black@0.62',
  };
}

/** Filtros do bloco de CTA com fade de entrada. */
export function ctaFilters(cta: CtaSpec, durationSec: number): string {
  const start = Math.max(0, durationSec - cta.startAtSecFromEnd);
  const fadeIn = `if(lt(t-${start.toFixed(2)},0.5),(t-${start.toFixed(2)})/0.5,1)`;
  const safe = cta.text.replace(/'/g, "\\'").replace(/:/g, '\\:');
  return [
    `drawbox=x=0:y=ih*0.74:w=iw:h=ih*0.16:color=${cta.boxColor}:t=fill:enable='gte(t,${start.toFixed(2)})'`,
    `drawtext=text='${safe}':font='${cta.fontFamily}':fontsize=${cta.fontSize}` + `:fontcolor=white:x=(w-text_w)/2:y=h*0.80` + `:alpha='${fadeIn}':enable='gte(t,${start.toFixed(2)})'`,
  ].join(',');
}

/** Próximo episódio da série, para o card final. */
export async function nextEpisodeForCard(seriesId: string, currentEpisode: number) {
  const { rows } = await pool.query<{ youtube_id: string; episode_no: number }>(
    `SELECT v.youtube_id, v.episode_no FROM videos v
      WHERE v.series_id = $1 AND v.episode_no > $2 AND v.youtube_id IS NOT NULL
      ORDER BY v.episode_no LIMIT 1`,
    [seriesId, currentEpisode],
  );
  return rows[0] ?? null;
}

export async function assertCta(spec: CtaSpec, durationSec: number): Promise<void> {
  if (durationSec < CTA_LEAD_SEC + CTA_MIN_SEC) throw new Error(`vídeo curto demais para CTA (${durationSec.toFixed(0)}s)`);
  if (!spec.text.trim()) throw new Error('CTA sem texto');
  if (spec.text.length > 70) throw new Error('CTA acima de 70 caracteres');
  if (spec.startAtSecFromEnd > durationSec - CTA_MIN_SEC) throw new Error('CTA começa cedo demais');
}

/** Marca no vídeo que o card foi para o episódio seguinte. */
export async function linkCard(videoId: string, cardVideoId: string) {
  await pool.query(`UPDATE videos SET card_video_id = $2 WHERE id = $1`, [videoId, cardVideoId]);
}
