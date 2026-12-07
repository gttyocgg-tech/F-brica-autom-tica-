// ============================================================
// server/factory/locks.ts  (23)
// ============================================================
import { hostname } from 'node:os';
import { pool } from './db.ts';

const NS = 4711; // namespace do projeto
const WAIT_MS = 15 * 60_000;

const HOLDER = `${hostname()}:${process.pid}`;

function keyOf(channelId: string): number {
  let h = 0;
  for (let i = 0; i < channelId.length; i++) h = (h * 31 + channelId.charCodeAt(i)) | 0;
  return h;
}

export class LockBusy extends Error {}

/** Advisory lock de sessão; libera no finally. */
export async function withChannelLock<T>(channelId: string, fn: () => Promise<T>): Promise<T> {
  const c = await pool.connect();
  const key = keyOf(channelId);
  const deadline = Date.now() + WAIT_MS;

  try {
    for (;;) {
      const { rows } = await c.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock($1, $2) AS ok`, [NS, key]);
      if (rows[0].ok) break;
      if (Date.now() > deadline) throw new LockBusy(`canal ${channelId.slice(0, 8)} travado por outro processo`);
      await new Promise((r) => setTimeout(r, 2000));
    }

    await pool.query(
      `INSERT INTO channel_locks (channel_id, holder, acquired_at) VALUES ($1,$2, now())
       ON CONFLICT (channel_id) DO UPDATE SET holder = EXCLUDED.holder, acquired_at = now()`,
      [channelId, HOLDER],
    );

    try {
      return await fn();
    } finally {
      await pool.query(`DELETE FROM channel_locks WHERE channel_id = $1 AND holder = $2`, [channelId, HOLDER]);
      await c.query(`SELECT pg_advisory_unlock($1, $2)`, [NS, key]);
    }
  } finally {
    c.release();
  }
}

export async function locksHeld() {
  const { rows } = await pool.query(
    `SELECT channel_id, holder, acquired_at,
            EXTRACT(epoch FROM now() - acquired_at)::int AS sec
       FROM channel_locks ORDER BY acquired_at`,
  );
  return rows;
}
