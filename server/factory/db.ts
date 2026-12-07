// ============================================================
// server/factory/db.ts
// Conexão com o Postgres. NÃO é importado pelo servidor principal:
// só entra no ar quando os módulos da fábrica forem ligados (precisa de DATABASE_URL).
// ============================================================
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL ausente');

export const pool = new pg.Pool({
  connectionString: url,
  max: 8,
  idleTimeoutMillis: 30_000,
  ssl: url.includes('sslmode=require') ? { rejectUnauthorized: true } : undefined,
});

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Roda fn com a invalidação de metadados suspensa.
 * Use em normalização em massa: UPDATE de título em 500 vídeos derrubaria todo metadata_ok sem necessidade.
 */
export async function semInvalidar<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  return tx(async (c) => {
    await c.query(`SELECT set_config('fabrica.sem_invalidar', '1', true)`);
    return fn(c);
  });
}
