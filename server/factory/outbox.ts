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

const MAX_ATTEMPTS = 8;
const LOTE = 100;

/**
 * Cada evento tem seu próprio savepoint. Um payload podre não trava a fila:
 * ele volta com attempts+1 enquanto os vizinhos seguem e são publicados.
 */
export async function drenar(lote = LOTE): Promise<{ publicados: number; falhos: number }> {
  const c = await pool.connect();
  let publicados = 0, falhos = 0;

  try {
    await c.query('BEGIN');
    const { rows } = await c.query<{ id: string; channel_id: string | null; kind: string; payload: unknown }>(
      `SELECT id, channel_id, kind, payload FROM outbox
        WHERE published_at IS NULL AND attempts < $2
        ORDER BY id LIMIT $1
        FOR UPDATE SKIP LOCKED`,
      [lote, MAX_ATTEMPTS],
    );

    for (const r of rows) {
      await c.query('SAVEPOINT evento');
      try {
        await c.query(
          `INSERT INTO api_events (channel_id, kind, payload) VALUES ($1,$2,$3)`,
          [r.channel_id, r.kind, JSON.stringify(r.payload)],
        );
        await c.query(`UPDATE outbox SET published_at = now() WHERE id = $1`, [r.id]);
        await c.query('RELEASE SAVEPOINT evento');
        publicados++;
      } catch (e) {
        await c.query('ROLLBACK TO SAVEPOINT evento');
        await c.query('RELEASE SAVEPOINT evento');
        await c.query(
          `UPDATE outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1`,
          [r.id, (e as Error).message.slice(0, 500)],
        );
        falhos++;
      }
    }

    await c.query('COMMIT');
    return { publicados, falhos };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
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