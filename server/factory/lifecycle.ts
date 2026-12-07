// ============================================================
// server/factory/lifecycle.ts  (21)
// ============================================================
import { pool } from './db.ts';
import { del } from './s3.ts';

const RETAIN_DAYS: Record<string, number> = {
  intermediate: 30,
  thumb: 180,
  final: 365,
  manifest: 3650,
};

export async function trackObject(key: string, videoId: string | null, tier: keyof typeof RETAIN_DAYS, bytes: number, sha256: string | null = null) {
  const days = RETAIN_DAYS[tier];
  await pool.query(
    `INSERT INTO storage_objects (key, video_id, tier, bytes, sha256, delete_after)
     VALUES ($1,$2,$3,$4,$6, now() + ($5 || ' days')::interval)
     ON CONFLICT (key) DO UPDATE SET bytes = EXCLUDED.bytes, sha256 = COALESCE(EXCLUDED.sha256, storage_objects.sha256)`,
    [key, videoId, tier, bytes, days, sha256],
  );
}

/** Promove intermediário para final (não apaga mais). */
export async function promoteFinal(key: string) {
  await pool.query(`UPDATE storage_objects SET tier = 'final', delete_after = now() + interval '365 days' WHERE key = $1`, [key]);
}

export interface SweepResult {
  deleted: number;
  bytes: number;
  failed: string[];
}

export async function sweep(limit = 200): Promise<SweepResult> {
  const { rows } = await pool.query<{ key: string; bytes: string }>(
    `SELECT key, bytes FROM storage_objects
      WHERE deleted_at IS NULL AND delete_after IS NOT NULL AND delete_after < now()
      ORDER BY delete_after LIMIT $1`,
    [limit],
  );
  const failed: string[] = [];
  let deleted = 0,
    bytes = 0;

  for (const r of rows) {
    try {
      await deleteRemote(r.key);
      await pool.query(`UPDATE storage_objects SET deleted_at = now() WHERE key = $1`, [r.key]);
      deleted++;
      bytes += Number(r.bytes);
    } catch {
      failed.push(r.key);
    }
  }
  return { deleted, bytes, failed };
}

async function deleteRemote(key: string) {
  const existia = await del(key);
  if (!existia) console.warn(`[sweep] ${key} ja nao existia no storage`);
}

export async function storageReport() {
  const { rows } = await pool.query<{ tier: string; n: string; bytes: string }>(
    `SELECT tier, count(*) AS n, COALESCE(SUM(bytes),0) AS bytes FROM storage_objects
      WHERE deleted_at IS NULL GROUP BY tier`,
  );
  return rows.map((r) => ({ tier: r.tier, count: Number(r.n), gb: +(Number(r.bytes) / 1024 ** 3).toFixed(2) }));
}
