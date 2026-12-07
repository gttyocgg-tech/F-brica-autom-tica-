// ============================================================
// server/factory/quota.ts  (5)
// ============================================================
import { pool } from './db.ts';
import { dailyBudget } from './settings.ts';

export const UNITS = {
  videos_insert: 1600,
  thumbnails_set: 50,
  captions_insert: 400,
  videos_update: 50,
} as const;

export class QuotaExhausted extends Error {
  constructor(
    readonly needed: number,
    readonly left: number,
  ) {
    super(`cota: precisa ${needed}, resta ${left}`);
  }
}

/** Reserva atômica. Lança QuotaExhausted se não couber. */
export async function reserve(units: number, day = new Date()): Promise<void> {
  const key = day.toISOString().slice(0, 10);
  const budget = await dailyBudget();
  const { rows } = await pool.query<{ units: number }>(
    `INSERT INTO quota_usage (day, units) VALUES ($1, $2)
     ON CONFLICT (day) DO UPDATE
       SET units = quota_usage.units + EXCLUDED.units
       WHERE quota_usage.units + EXCLUDED.units <= $3
     RETURNING units`,
    [key, units, budget],
  );
  if (rows.length === 0) {
    const cur = await pool.query<{ units: number }>(`SELECT units FROM quota_usage WHERE day = $1`, [key]);
    throw new QuotaExhausted(units, budget - (cur.rows[0]?.units ?? 0));
  }
}

/** Devolve reserva não usada (falha antes da chamada). */
export async function refund(units: number, day = new Date()): Promise<void> {
  await pool.query(`UPDATE quota_usage SET units = GREATEST(units - $2, 0) WHERE day = $1`, [day.toISOString().slice(0, 10), units]);
}

export async function quotaToday() {
  const key = new Date().toISOString().slice(0, 10);
  const budget = await dailyBudget();
  const { rows } = await pool.query<{ units: number }>(`SELECT units FROM quota_usage WHERE day = $1`, [key]);
  const used = rows[0]?.units ?? 0;
  return { used, budget, left: budget - used, uploadsLeft: Math.floor((budget - used) / 1600) };
}
