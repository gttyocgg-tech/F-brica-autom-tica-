// ============================================================
// server/factory/health.ts — diagnóstico para o painel
// ============================================================
import { diskReport } from './disk.ts';
import { locksHeld } from './locks.ts';
import { storageReport } from './lifecycle.ts';
import { pool } from './db.ts';
import { saudeWorkers } from './heartbeat.ts';
import { pendentes } from './outbox.ts';

export const healthExtra = async () => ({
  disco: await diskReport(),
  travas: await locksHeld(),
  storage: await storageReport(),
});

export async function health() {
  const [db, workers, disco, out] = await Promise.all([
    pool.query('SELECT 1').then(() => true).catch(() => false),
    saudeWorkers().catch(() => ({ ok: false, render: 0, outbox: 0, limiteSec: 0 })),
    diskReport().catch(() => ({ ok: false, freeGb: 0, reserveGb: 0 })),
    pendentes().catch(() => ({ pendentes: -1, mortos: -1 })),
  ]);

  const ok = db && workers.ok && disco.ok;
  return {
    status: ok ? 200 : 503,
    corpo: {
      ok, db, workers, disco, outbox: out,
      versao: process.env.APP_VERSION ?? 'dev',
      em: new Date().toISOString(),
    },
  };
}

/** Liveness: só o processo respondeu. */
export function live() {
  return { status: 200, corpo: { ok: true } };
}
