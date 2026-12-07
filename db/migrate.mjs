// ============================================================
// db/migrate.mjs — só aplica o que ainda não foi aplicado
// Uso: DATABASE_URL=... node db/migrate.mjs [pasta]      (padrão: ./db/migrations)
//
// - Cada arquivo roda uma vez, numa transação, e fica registrado com o hash do conteúdo.
// - Arquivo já aplicado e depois editado = DIVERGENTE: nada novo é aplicado e a saída é 2.
//   (corrija criando uma migração nova, nunca editando uma que já rodou)
// - Duas execuções ao mesmo tempo não se atropelam (trava consultiva do Postgres).
// - Códigos de saída: 0 ok, 1 erro, 2 divergência.
// ============================================================
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import pg from 'pg';

const DIR = process.argv[2] ?? './db/migrations';
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL ausente');
  process.exit(1);
}

const LOCK = 727_274; // número arbitrário, só para esta ferramenta

const c = new pg.Client({ connectionString: url });
await c.connect();

async function sair(codigo) {
  await c.end().catch(() => {});
  process.exit(codigo);
}

try {
  await c.query('SELECT pg_advisory_lock($1)', [LOCK]);

  await c.query('BEGIN');
  await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    arquivo     text PRIMARY KEY,
    hash        text NOT NULL,
    aplicado_at timestamptz NOT NULL DEFAULT now()
  )`);
  // tabela do formato antigo (name, applied_at, sem hash): converte, sem perder o histórico
  const { rows: antiga } = await c.query(
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'schema_migrations' AND column_name = 'name'`,
  );
  if (antiga.length) {
    await c.query('ALTER TABLE schema_migrations RENAME COLUMN name TO arquivo');
    await c.query('ALTER TABLE schema_migrations RENAME COLUMN applied_at TO aplicado_at');
    await c.query('ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS hash text');
  }
  await c.query('COMMIT');
} catch (e) {
  await c.query('ROLLBACK').catch(() => {});
  console.error(`controle: ${e.message}`);
  await sair(1);
}

const arquivos = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const { rows: feitos } = await c.query('SELECT arquivo, hash FROM schema_migrations');
const mapa = new Map(feitos.map((r) => [r.arquivo, r.hash]));

const lidos = arquivos.map((f) => {
  const sql = readFileSync(join(DIR, f), 'utf8');
  return { f, sql, hash: createHash('sha256').update(sql).digest('hex') };
});

// 1) divergência: confere tudo ANTES de aplicar qualquer coisa
const divergentes = lidos.filter((m) => mapa.get(m.f) && mapa.get(m.f) !== m.hash);
for (const m of divergentes) console.error(`DIVERGENTE ${m.f} — ja aplicado com outro conteudo`);
if (divergentes.length) {
  console.error('\nnada foi aplicado. Reverta a edição e crie uma migração nova com a mudança.');
  await sair(2);
}

// 2) aplica o que falta
let aplicados = 0;
let pulados = 0;

for (const { f, sql, hash } of lidos) {
  if (mapa.has(f)) {
    // formato antigo: já aplicado, mas sem hash — passa a registrar
    if (mapa.get(f) === null) {
      await c.query('UPDATE schema_migrations SET hash = $2 WHERE arquivo = $1', [f, hash]);
    }
    pulados++;
    continue;
  }

  process.stdout.write(`aplicando ${f} ... `);
  try {
    await c.query('BEGIN');
    await c.query(sql);
    await c.query('INSERT INTO schema_migrations (arquivo, hash) VALUES ($1,$2)', [f, hash]);
    await c.query('COMMIT');
    console.log('ok');
    aplicados++;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    console.log('');
    console.error(`falhou ${f}: ${e.message}`);
    await sair(1);
  }
}

console.log(`\naplicados=${aplicados} pulados=${pulados} divergentes=0`);
await sair(0);
