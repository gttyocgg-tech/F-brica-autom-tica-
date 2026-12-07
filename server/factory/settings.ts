// ============================================================
// server/factory/settings.ts  — kill switch
// ============================================================
import { pool } from './db.ts';

export async function killSwitchOn(): Promise<boolean> {
  const { rows } = await pool.query<{ value: boolean }>(`SELECT value FROM settings WHERE key = 'kill_switch'`);
  return rows[0]?.value === true;
}

export async function setKillSwitch(on: boolean, actor: string): Promise<void> {
  await pool.query(`UPDATE settings SET value = $1::jsonb, updated_at = now() WHERE key = 'kill_switch'`, [JSON.stringify(on)]);
  console.log(`[kill] ${on ? 'ON' : 'OFF'} por ${actor}`);
}

export async function dailyBudget(): Promise<number> {
  const { rows } = await pool.query<{ value: number }>(`SELECT value FROM settings WHERE key = 'daily_unit_budget'`);
  return Number(rows[0]?.value ?? 10_000);
}
