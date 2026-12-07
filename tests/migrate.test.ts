// Executor de migrações (db/migrate.mjs) contra um Postgres de verdade.
// Cada teste usa um banco novo e descartável: TEST_DATABASE_URL=... npx vitest run tests/migrate.test.ts
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const ADMIN = process.env.TEST_DATABASE_URL;
const RUNNER = resolve('db/migrate.mjs');
const REPO_MIG = resolve('db/migrations');

function urlDoBanco(nome: string): string {
  const u = new URL(ADMIN!);
  u.pathname = `/${nome}`;
  return u.toString();
}

describe.skipIf(!ADMIN)('db/migrate.mjs', () => {
  const criados: string[] = [];
  let banco: string;
  let dir: string;
  const tmps: string[] = [];

  async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
    const c = new pg.Client({ connectionString: ADMIN });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  }

  async function sql(texto: string, params: unknown[] = []) {
    const c = new pg.Client({ connectionString: urlDoBanco(banco) });
    await c.connect();
    try {
      return await c.query(texto, params);
    } finally {
      await c.end();
    }
  }

  const rodar = (pasta = dir) =>
    spawnSync('node', [RUNNER, pasta], { env: { ...process.env, DATABASE_URL: urlDoBanco(banco) }, encoding: 'utf8' });

  const mig = (nome: string, conteudo: string) => writeFileSync(join(dir, nome), conteudo);

  beforeEach(async () => {
    banco = `mig_${randomBytes(5).toString('hex')}`;
    criados.push(banco);
    await admin((c) => c.query(`CREATE DATABASE ${banco}`));
    dir = mkdtempSync(join(tmpdir(), 'migs-'));
    tmps.push(dir);
  });

  afterAll(async () => {
    for (const b of criados) await admin((c) => c.query(`DROP DATABASE IF EXISTS ${b} WITH (FORCE)`)).catch(() => {});
    for (const d of tmps) rmSync(d, { recursive: true, force: true });
  });

  it('aplica em ordem, registra o hash e na segunda vez não faz nada', async () => {
    mig('002_b.sql', 'CREATE TABLE b (id int);');
    mig('001_a.sql', 'CREATE TABLE a (id int);');

    const r1 = rodar();
    expect(r1.status).toBe(0);
    expect(r1.stdout).toContain('aplicados=2 pulados=0');
    expect(r1.stdout.indexOf('001_a.sql')).toBeLessThan(r1.stdout.indexOf('002_b.sql'));

    const { rows } = await sql(`SELECT arquivo, length(hash) AS h FROM schema_migrations ORDER BY arquivo`);
    expect(rows).toEqual([{ arquivo: '001_a.sql', h: 64 }, { arquivo: '002_b.sql', h: 64 }]);

    const r2 = rodar();
    expect(r2.status).toBe(0);
    expect(r2.stdout).toContain('aplicados=0 pulados=2');
  });

  it('só aplica o arquivo novo quando a pasta ganha uma migração', async () => {
    mig('001_a.sql', 'CREATE TABLE a (id int);');
    expect(rodar().status).toBe(0);
    mig('002_b.sql', 'CREATE TABLE b (id int);');
    const r = rodar();
    expect(r.stdout).toContain('aplicados=1 pulados=1');
  });

  it('arquivo aplicado e depois editado: sai com 2 e NÃO aplica nada novo', async () => {
    mig('001_a.sql', 'CREATE TABLE a (id int);');
    expect(rodar().status).toBe(0);

    mig('001_a.sql', 'CREATE TABLE a (id int, extra text);'); // edição proibida
    mig('002_nova.sql', 'CREATE TABLE nova (id int);');
    const r = rodar();
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('DIVERGENTE 001_a.sql');
    expect(r.stderr).toContain('nada foi aplicado');

    const { rows } = await sql(`SELECT to_regclass('nova') AS t`);
    expect(rows[0].t).toBeNull();
  });

  it('migração com erro: sai com 1, desfaz só ela e mantém as anteriores', async () => {
    mig('001_ok.sql', 'CREATE TABLE ok (id int);');
    mig('002_ruim.sql', 'CREATE TABLE parcial (id int); SELECT coluna_que_nao_existe FROM ok;');
    mig('003_depois.sql', 'CREATE TABLE depois (id int);');

    const r = rodar();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('falhou 002_ruim.sql');

    const { rows } = await sql(`SELECT to_regclass('ok') AS ok, to_regclass('parcial') AS parcial, to_regclass('depois') AS depois`);
    expect(rows[0]).toEqual({ ok: 'ok', parcial: null, depois: null });
    const reg = await sql(`SELECT arquivo FROM schema_migrations`);
    expect(reg.rows.map((x) => x.arquivo)).toEqual(['001_ok.sql']);

    // corrigida a migração, a próxima execução continua de onde parou
    mig('002_ruim.sql', 'CREATE TABLE parcial (id int);');
    expect(rodar().status).toBe(0);
  });

  it('duas execuções ao mesmo tempo não se atropelam', async () => {
    mig('001_a.sql', `CREATE TABLE contador (n int); INSERT INTO contador VALUES (1); SELECT pg_sleep(0.6);`);
    const roda = () =>
      new Promise<{ code: number | null; out: string }>((res) => {
        const p = spawn('node', [RUNNER, dir], { env: { ...process.env, DATABASE_URL: urlDoBanco(banco) } });
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (out += d));
        p.on('close', (code) => res({ code, out }));
      });
    const [a, b] = await Promise.all([roda(), roda()]);
    expect([a.code, b.code]).toEqual([0, 0]);
    expect((await sql(`SELECT count(*)::int AS n FROM contador`)).rows[0].n).toBe(1);
    expect(a.out + b.out).toContain('aplicados=1');
  });

  it('converte a tabela de controle do formato antigo sem reaplicar nada', async () => {
    mig('001_a.sql', 'CREATE TABLE a (id int);');
    await sql(`CREATE TABLE a (id int)`); // já existia, aplicada pelo executor antigo
    await sql(`CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    await sql(`INSERT INTO schema_migrations (name) VALUES ('001_a.sql')`);

    const r = rodar();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('aplicados=0 pulados=1');
    const { rows } = await sql(`SELECT arquivo, length(hash) AS h FROM schema_migrations`);
    expect(rows).toEqual([{ arquivo: '001_a.sql', h: 64 }]);
  });

  it('as migrações do projeto aplicam do zero e a segunda execução não muda nada', async () => {
    const total = readdirSync(REPO_MIG).filter((f) => f.endsWith('.sql')).length;
    const r1 = rodar(REPO_MIG);
    expect(r1.stderr).toBe('');
    expect(r1.status).toBe(0);
    expect(r1.stdout).toContain(`aplicados=${total} pulados=0`);

    const r2 = rodar(REPO_MIG);
    expect(r2.status).toBe(0);
    expect(r2.stdout).toContain(`aplicados=0 pulados=${total}`);
    expect((await sql(`SELECT count(*)::int AS n FROM schema_migrations`)).rows[0].n).toBe(total);
  });
});
