// ============================================================
// tests/outbox-drain.test.ts
// ============================================================
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pool } from '../server/factory/db.ts';
import { drenar, pendentes, reabilitarMortos } from '../server/factory/outbox.ts';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL; // sem banco de teste, os testes ficam pulados

beforeAll(async () => {
  if (!DB) return;
  await pool.query(`
    CREATE OR REPLACE FUNCTION boom() RETURNS trigger AS $$
    BEGIN
      IF NEW.payload->>'boom' = 'sim' THEN RAISE EXCEPTION 'falha injetada'; END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
  `);
  await pool.query(`DROP TRIGGER IF EXISTS t_boom ON api_events`);
  await pool.query(`CREATE TRIGGER t_boom BEFORE INSERT ON api_events FOR EACH ROW EXECUTE FUNCTION boom()`);
});

afterAll(async () => {
  if (DB) await pool.query(`DROP TRIGGER IF EXISTS t_boom ON api_events`);
});

beforeEach(async () => {
  await pool.query(`TRUNCATE outbox, api_events`);
});

async function semear(kind: string, payload: Record<string, unknown>) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO outbox (kind, payload) VALUES ($1,$2) RETURNING id`, [kind, JSON.stringify(payload)],
  );
  return rows[0].id;
}

describe.skipIf(!DB)('drenar', () => {
  it('publica lote limpo', async () => {
    await semear('a', {});
    await semear('b', {});
    expect(await drenar()).toBe(2);
    const { rows } = await pool.query(`SELECT 1 FROM api_events`);
    expect(rows).toHaveLength(2);
    expect((await pendentes()).pendentes).toBe(0);
  });

  it('lote com falha volta inteiro e incrementa tentativas só do lote', async () => {
    const bom = await semear('a', {});
    const ruim = await semear('b', { boom: 'sim' });

    await expect(drenar()).rejects.toThrow('falha injetada');

    const { rows: ev } = await pool.query(`SELECT 1 FROM api_events`);
    expect(ev).toHaveLength(0);

    const { rows } = await pool.query<{ id: string; attempts: number; published_at: Date | null }>(
      `SELECT id, attempts, published_at FROM outbox ORDER BY id`,
    );
    expect(rows.every((r) => r.published_at === null)).toBe(true);
    expect(rows.find((r) => r.id === bom)?.attempts).toBe(1);
    expect(rows.find((r) => r.id === ruim)?.attempts).toBe(1);
  });

  it('não incrementa tentativa de linha fora do lote', async () => {
    await semear('a', { boom: 'sim' });
    const fora = await semear('b', {});
    await expect(drenar(1)).rejects.toThrow(); // o lote de 1 pega só o primeiro, que falha

    const { rows } = await pool.query<{ attempts: number }>(`SELECT attempts FROM outbox WHERE id = $1`, [fora]);
    expect(rows[0].attempts).toBe(0);
  });

  it('após 8 tentativas a linha vira morta e sai do lote', async () => {
    await semear('x', { boom: 'sim' });
    for (let i = 0; i < 8; i++) await drenar().catch(() => {});

    const { pendentes: n, mortos } = await pendentes();
    expect(mortos).toBe(1);
    expect(n).toBe(1);

    await expect(drenar()).resolves.toBe(0);
  });

  it('reabilitarMortos devolve a linha ao lote', async () => {
    await semear('x', { boom: 'sim' });
    for (let i = 0; i < 8; i++) await drenar().catch(() => {});

    expect(await reabilitarMortos()).toBe(1);
    await expect(drenar()).rejects.toThrow();
    const { rows } = await pool.query<{ attempts: number }>(`SELECT attempts FROM outbox`);
    expect(rows[0].attempts).toBe(1);
  });

  it('SKIP LOCKED permite dois drenadores em paralelo sem repetir evento', async () => {
    for (let i = 0; i < 20; i++) await semear('a', { i });
    const [a, b] = await Promise.all([drenar(10), drenar(10)]);

    expect(a + b).toBe(20);
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM api_events WHERE kind = 'a'`,
    );
    expect(Number(rows[0].n)).toBe(20);
  });
});