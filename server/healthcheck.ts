// ============================================================
// server/healthcheck.ts — usado pelo HEALTHCHECK dos workers
// ============================================================
import { pool } from './factory/db.ts';

const papel = process.argv[2] as 'render' | 'outbox';

const { rows } = await pool.query<{ n: string }>(
  `SELECT count(*) AS n FROM worker_heartbeats
    WHERE papel = $1 AND at > now() - interval '90 seconds'`, [papel],
).catch(() => ({ rows: [{ n: '0' }] }));

process.exit(Number(rows[0]?.n ?? 0) > 0 ? 0 : 1);