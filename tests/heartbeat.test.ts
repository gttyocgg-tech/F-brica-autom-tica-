import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL; // sem banco de teste, os testes ficam pulados

import { pool } from '../server/factory/db.ts';
import { saudeWorkers } from '../server/factory/heartbeat.ts';
import { health, live } from '../server/factory/health.ts';

afterAll(async () => {
  if (DB) await pool.end();
});

describe('liveness', () => {
  it('responde 200 sem banco', () => {
    expect(live()).toEqual({ status: 200, corpo: { ok: true } });
  });
});

describe.skipIf(!DB)('heartbeat e saúde', () => {
  beforeEach(async () => {
    await pool.query(`DELETE FROM worker_heartbeats`);
  });

  const bater = (id: string, papel: string, segundosAtras: number) =>
    pool.query(`INSERT INTO worker_heartbeats (id, papel, at) VALUES ($1,$2, now() - ($3 || ' sec')::interval)`, [id, papel, segundosAtras]);

  it('sem workers: não está ok', async () => {
    expect(await saudeWorkers()).toMatchObject({ render: 0, outbox: 0, ok: false, limiteSec: 120 });
  });

  it('precisa de render e outbox vivos', async () => {
    await bater('r1', 'render', 5);
    expect((await saudeWorkers()).ok).toBe(false);
    await bater('o1', 'outbox', 5);
    expect(await saudeWorkers()).toMatchObject({ render: 1, outbox: 1, ok: true });
  });

  it('batida velha não conta', async () => {
    await bater('r1', 'render', 5);
    await bater('o1', 'outbox', 500);
    expect(await saudeWorkers()).toMatchObject({ render: 1, outbox: 0, ok: false });
  });

  it('o papel é restrito pelo banco', async () => {
    await expect(bater('x', 'outro', 1)).rejects.toThrow(/worker_heartbeats_papel_check/);
  });

  it('health: 503 sem workers, mostra db e outbox', async () => {
    const r = await health();
    expect(r.status).toBe(503);
    expect(r.corpo.db).toBe(true);
    expect(r.corpo.outbox.mortos).toBeGreaterThanOrEqual(0);
  });
});
