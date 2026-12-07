// ============================================================
// server/factory/outbox.ts
// ============================================================
import type { PoolClient } from 'pg';
import { pool } from './db.ts';

/** Enfileira dentro da transação — só existe se a transação commitar. */
export async function enfileirar(
  c: PoolClient, channelId: string | null, kind: string, payload: Record<string, unknown>,
) {
  await c.query(
    `INSERT INTO outbox (channel_id, kind, payload) VALUES ($1,$2,$3)`,
    [channelId, kind, JSON.stringify(payload)],
  );
}

/** Drena para api_events. Roda fora de qualquer transação de negócio. Falha de um evento devolve o lote inteiro. */
const MAX_ATTEMPTS = 8;

export async function drenar(lote = 100): Promise<number> {
  const c = await pool.connect();
  let ids: string[] = [];

  try {
    await c.query('BEGIN');
    const { rows } = await c.query<{ id: string; channel_id: string | null; kind: string; payload: unknown }>(
      `SELECT id, channel_id, kind, payload FROM outbox
        WHERE published_at IS NULL AND attempts < $2
        ORDER BY id LIMIT $1
        FOR UPDATE SKIP LOCKED`,
      [lote, MAX_ATTEMPTS],
    );
    if (!rows.length) { await c.query('COMMIT'); return 0; }
    ids = rows.map((r) => r.id);

    for (const r of rows) {
      await c.query(
        `INSERT INTO api_events (channel_id, kind, payload) VALUES ($1,$2,$3)`,
        [r.channel_id, r.kind, JSON.stringify(r.payload)],
      );
    }
    await c.query(`UPDATE outbox SET published_at = now() WHERE id = ANY($1::bigint[])`, [ids]);
    await c.query('COMMIT');
    return ids.length;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    if (ids.length) {
      await pool.query(
        `UPDATE outbox SET attempts = attempts + 1, last_error = $2 WHERE id = ANY($1::bigint[])`,
        [ids, (e as Error).message.slice(0, 500)],
      ).catch(() => {});
    }
    throw e;
  } finally {
    c.release();
  }
}

export async function pendentes() {
  const { rows } = await pool.query<{ n: string; mortos: string }>(
    `SELECT count(*) FILTER (WHERE published_at IS NULL) AS n,
            count(*) FILTER (WHERE published_at IS NULL AND attempts >= $1) AS mortos
       FROM outbox`, [MAX_ATTEMPTS],
  );
  return { pendentes: Number(rows[0].n), mortos: Number(rows[0].mortos) };
}

/** Reabilita eventos mortos depois de corrigir a causa. */
export async function reabilitarMortos(): Promise<number> {
  const { rowCount } = await pool.query(
    `UPDATE outbox SET attempts = 0, last_error = NULL
      WHERE published_at IS NULL AND attempts >= $1`, [MAX_ATTEMPTS],
  );
  return rowCount ?? 0;
}