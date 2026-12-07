// Exemplo de normalização em massa sem derrubar metadata_ok (guarda "fabrica.sem_invalidar").
// Uso: DATABASE_URL=... node scripts/normalizar-titulos.mjs
import pg from 'pg';

const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
await c.connect();

try {
  await c.query('BEGIN');
  await c.query(`SELECT set_config('fabrica.sem_invalidar', '1', true)`);
  const { rowCount } = await c.query(`
    UPDATE videos SET title = trim(regexp_replace(title, '\\s+', ' ', 'g'))
     WHERE title <> trim(regexp_replace(title, '\\s+', ' ', 'g'))`);
  await c.query('COMMIT');
  console.log(`normalizados: ${rowCount}`);
} catch (e) {
  await c.query('ROLLBACK');
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await c.end();
}
