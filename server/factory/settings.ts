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

export async function numero(key: string, padrao: number): Promise<number> {
  const { rows } = await pool.query<{ value: unknown }>(`SELECT value FROM settings WHERE key = $1`, [key]);
  if (!rows[0]) return padrao;
  const n = Number(rows[0].value);
  return Number.isFinite(n) ? n : padrao;
}

/** Lê booleano aceitando true/false e a string "true"/"false". */
export async function booleano(key: string, padrao: boolean): Promise<boolean> {
  const { rows } = await pool.query<{ value: unknown }>(`SELECT value FROM settings WHERE key = $1`, [key]);
  if (!rows[0]) return padrao;
  const v = rows[0].value;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v === 'true';
  if (typeof v === 'number') return v !== 0;
  return padrao;
}
