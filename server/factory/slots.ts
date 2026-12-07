// ============================================================
// server/factory/slots.ts  (6)
// ============================================================
import { pool, tx } from './db.ts';
import type { PoolClient } from 'pg';

export interface SlotPolicy {
  times: string[]; // 'HH:MM' locais
  maxPerDay: number;
  minGapMin: number;
  leadMin: number;
  maxAheadDays: number;
}

export const DEFAULT_POLICY: SlotPolicy = {
  times: ['11:00', '15:00', '19:00'],
  maxPerDay: 2,
  minGapMin: 180,
  leadMin: 70,
  maxAheadDays: 90,
};

export class SlotTaken extends Error {}
export class SlotInvalid extends Error {}

export async function reserveSlot(c: PoolClient, videoId: string, channelId: string, publishAt: Date, visibility: 'publico' | 'privado', policy = DEFAULT_POLICY): Promise<void> {
  const now = Date.now();
  const t = publishAt.getTime();
  if (t - now < policy.leadMin * 60_000) throw new SlotInvalid(`estreia precisa de ${policy.leadMin} min de antecedência`);
  if (t - now > policy.maxAheadDays * 86_400_000) throw new SlotInvalid(`máximo ${policy.maxAheadDays} dias`);

  // a exclusion constraint cobre ±30 min; aqui garantimos o gap maior da política
  const clash = await c.query(
    `SELECT 1 FROM video_schedule
      WHERE channel_id = $1
        AND publish_at BETWEEN $2::timestamptz - ($3 || ' min')::interval
                           AND $2::timestamptz + ($3 || ' min')::interval
      FOR UPDATE`,
    [channelId, publishAt, policy.minGapMin],
  );
  if (clash.rowCount) throw new SlotTaken('já existe vídeo nessa janela');

  const perDay = await c.query(
    `SELECT count(*)::int AS n FROM video_schedule
      WHERE channel_id = $1 AND publish_at::date = $2::date`,
    [channelId, publishAt],
  );
  if (perDay.rows[0].n >= policy.maxPerDay) throw new SlotTaken('limite diário do canal atingido');

  const uploadAt = visibility === 'publico' ? new Date(t - 60 * 60_000) : publishAt;

  await c.query(
    `INSERT INTO video_schedule (video_id, channel_id, publish_at, upload_at, visibility, tz_offset_min)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [videoId, channelId, publishAt, uploadAt, visibility, publishAt.getTimezoneOffset()],
  );
}

export async function scheduleVideo(videoId: string, channelId: string, publishAt: Date, visibility: 'publico' | 'privado'): Promise<void> {
  await tx((c) => reserveSlot(c, videoId, channelId, publishAt, visibility));
}

/** Próximo slot livre, para o painel sugerir em vez de o humano digitar. */
export async function nextFreeSlot(channelId: string, policy = DEFAULT_POLICY): Promise<Date | null> {
  const now = new Date();
  for (let d = 0; d <= policy.maxAheadDays; d++) {
    for (const hhmm of policy.times) {
      const [h, m] = hhmm.split(':').map(Number);
      const cand = new Date(now);
      cand.setDate(now.getDate() + d);
      cand.setHours(h, m, 0, 0);
      if (cand.getTime() - now.getTime() < policy.leadMin * 60_000) continue;
      try {
        await tx((c) => reserveSlot(c, '00000000-0000-0000-0000-000000000000', channelId, cand, 'publico', policy));
        await pool.query(`DELETE FROM video_schedule WHERE video_id = '00000000-0000-0000-0000-000000000000'`);
        return cand;
      } catch {
        /* ocupado, tenta o próximo */
      }
    }
  }
  return null;
}
