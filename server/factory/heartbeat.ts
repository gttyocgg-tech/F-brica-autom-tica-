// ============================================================
// server/factory/heartbeat.ts
// ============================================================
import { hostname } from 'node:os';
import { pool } from './db.ts';

export const WORKER_ID = `${hostname()}:${process.pid}`;

export function bater(papel: 'render' | 'outbox' | 'web') {
  const tick = () =>
    pool.query(
      `INSERT INTO worker_heartbeats (id, papel, at) VALUES ($1,$2, now())
       ON CONFLICT (id) DO UPDATE SET at = now(), papel = EXCLUDED.papel`,
      [WORKER_ID, papel],
    ).catch(() => {});

  void tick();
  const t = setInterval(tick, 20_000);
  t.unref();

  const sair = () => {
    clearInterval(t);
    void pool.query(`DELETE FROM worker_heartbeats WHERE id = $1`, [WORKER_ID]).catch(() => {});
  };
  process.on('SIGTERM', sair);
  process.on('SIGINT', sair);
}

export async function saudeWorkers() {
  const { rows: cfg } = await pool.query<{ value: number }>(
    `SELECT value FROM settings WHERE key = 'worker_stale_sec'`,
  );
  const limite = Number(cfg[0]?.value ?? 120);

  const { rows } = await pool.query<{ papel: string; vivos: string }>(
    `SELECT papel, count(*) FILTER (WHERE at > now() - ($1 || ' sec')::interval) AS vivos
       FROM worker_heartbeats GROUP BY papel`, [limite],
  );

  const mapa = Object.fromEntries(rows.map((r) => [r.papel, Number(r.vivos)]));
  return {
    render: mapa.render ?? 0,
    outbox: mapa.outbox ?? 0,
    ok: (mapa.render ?? 0) > 0 && (mapa.outbox ?? 0) > 0,
    limiteSec: limite,
  };
}