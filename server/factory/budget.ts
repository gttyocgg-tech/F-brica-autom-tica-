// ============================================================
// server/factory/budget.ts  (22)
// ============================================================
import { pool } from './db.ts';
import { videoCostCents } from './cost.ts';

export class BudgetExceeded extends Error {
  constructor(
    readonly spent: number,
    readonly ceiling: number,
  ) {
    super(`custo ${spent.toFixed(2)}c passou do teto ${ceiling.toFixed(2)}c`);
  }
}

export async function setCeiling(videoId: string, cents: number) {
  await pool.query(
    `INSERT INTO video_budgets (video_id, ceiling_cents) VALUES ($1,$2)
     ON CONFLICT (video_id) DO UPDATE SET ceiling_cents = EXCLUDED.ceiling_cents, canceled_at = NULL`,
    [videoId, cents],
  );
}

export async function ceilingFor(videoId: string): Promise<number> {
  const { rows } = await pool.query<{ ceiling_cents: string }>(
    `SELECT COALESCE(
       (SELECT ceiling_cents FROM video_budgets WHERE video_id = $1),
       (SELECT (value)::text::numeric FROM settings WHERE key = 'default_video_ceiling_cents')
     ) AS ceiling_cents`,
    [videoId],
  );
  return Number(rows[0]?.ceiling_cents ?? 45);
}

export async function assertBudget(videoId: string): Promise<void> {
  const [spent, ceiling] = [await videoCostCents(videoId), await ceilingFor(videoId)];
  if (spent >= ceiling) {
    await pool.query(`UPDATE video_budgets SET canceled_at = now() WHERE video_id = $1`, [videoId]);
    throw new BudgetExceeded(spent, ceiling);
  }
}

export async function budgetStatus(videoId: string) {
  const [spent, ceiling] = [await videoCostCents(videoId), await ceilingFor(videoId)];
  return { spentCents: +spent.toFixed(2), ceilingCents: ceiling, pct: Math.min(100, (spent / ceiling) * 100) };
}
