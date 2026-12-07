// ============================================================
// server/factory/cost.ts  (17)
// ============================================================
import { pool } from './db.ts';

export const PRICE_CENTS: Record<string, number> = {
  cpu_min: 0.06,
  egress_gb: 5.0,
  quota_unit: 0,
  tts_char: 0.0016,
  storage_gb_day: 0.02,
  imagem: 4.0, // ~US$ 0,04 por imagem gerada
};

export async function recordCost(videoId: string | null, channelId: string | null, kind: keyof typeof PRICE_CENTS, qty: number): Promise<void> {
  await pool.query(
    `INSERT INTO cost_entries (video_id, channel_id, kind, qty, unit_cents)
     VALUES ($1,$2,$3,$4,$5)`,
    [videoId, channelId, kind, qty, PRICE_CENTS[kind]],
  );
}

export async function videoCostCents(videoId: string): Promise<number> {
  const { rows } = await pool.query<{ total: string }>(`SELECT COALESCE(SUM(qty * unit_cents), 0) AS total FROM cost_entries WHERE video_id = $1`, [videoId]);
  return Number(rows[0].total);
}

export async function channelCostCents(channelId: string, days = 30) {
  const { rows } = await pool.query<{ day: string; total: string }>(
    `SELECT date_trunc('day', created_at)::date AS day,
            COALESCE(SUM(qty * unit_cents), 0) AS total
       FROM cost_entries
      WHERE channel_id = $1 AND created_at > now() - ($2 || ' days')::interval
      GROUP BY 1 ORDER BY 1 DESC`,
    [channelId, days],
  );
  return rows.map((r) => ({ day: r.day, cents: Number(r.total) }));
}
