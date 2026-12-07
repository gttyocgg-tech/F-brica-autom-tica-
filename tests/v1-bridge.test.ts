// API v1 ligada no servidor do painel (precisa de TEST_DATABASE_URL).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
  process.env.FABRICA_BOOTSTRAP_SECRET = 'segredo-de-teste-123456';
  process.env.CORS_ORIGIN = 'https://painel.exemplo';
});
const DB = process.env.TEST_DATABASE_URL;

import { startServer, type RunningServer } from '../server/app.ts';
import { pool } from '../server/factory/db.ts';
import { rawRequest } from './helpers/http.ts';

describe.skipIf(!DB)('/api/v1 no servidor', () => {
  let srv: RunningServer;
  let trava: import('pg').PoolClient;
  beforeAll(async () => {
    trava = await pool.connect(); // ajustes-012.test.ts também mexe nos tokens admin: serializa pelo banco
    await trava.query('SELECT pg_advisory_lock(990011)');
    await pool.query(`DELETE FROM api_tokens WHERE 'admin' = ANY(scopes)`);
    srv = await startServer({ port: 0, token: 'a'.repeat(48), staticDir: null, quiet: true });
  });
  afterAll(async () => {
    await srv.close();
    await trava.query('SELECT pg_advisory_unlock(990011)');
    trava.release();
    await pool.query(`DELETE FROM api_tokens WHERE label LIKE 'bridge-%'`);
    await pool.end();
  });
  const req = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
    rawRequest(srv.port, { method, path, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

  it('sem token: 401 problem+json; rota desconhecida: 404', async () => {
    const r = await req('GET', '/api/v1/saude');
    expect(r.status).toBe(401);
    expect(r.json<{ code: string }>().code).toBe('UNAUTHORIZED');
    expect((await req('GET', '/api/v1/nada', { authorization: 'Bearer x' })).status).toBe(404);
  });

  it('bootstrap: segredo errado 401, certo 201, segundo 409; o token novo funciona', async () => {
    expect((await req('POST', '/api/v1/bootstrap', { 'x-bootstrap-secret': 'errado-errado-errado' }, { label: 'bridge-admin' })).status).toBe(401);
    const ok = await req('POST', '/api/v1/bootstrap', { 'x-bootstrap-secret': 'segredo-de-teste-123456' }, { label: 'bridge-admin' });
    expect(ok.status).toBe(201);
    const token = ok.json<{ token: string }>().token;
    expect(token).toMatch(/^fab_/);
    expect((await req('POST', '/api/v1/bootstrap', { 'x-bootstrap-secret': 'segredo-de-teste-123456' }, { label: 'bridge-outro' })).status).toBe(409);

    const saude = await req('GET', '/api/v1/saude', { authorization: `Bearer ${token}` });
    expect([200, 503]).toContain(saude.status); // 503 se não há worker vivo
    expect(saude.json<{ db: boolean }>().db).toBe(true);
  });

  it('CORS: só a origem listada; preflight 204; /api/v1 ignora a checagem de Origin do painel', async () => {
    const pre = await req('OPTIONS', '/api/v1/saude', { origin: 'https://painel.exemplo' });
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe('https://painel.exemplo');
    const r = await req('GET', '/api/v1/saude', { origin: 'https://estranho.com' });
    expect(r.status).toBe(401);
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('SSE exige token', async () => {
    expect((await req('GET', '/api/v1/eventos')).status).toBe(401);
  });

  it('/api/health do painel segue igual', async () => {
    expect((await rawRequest(srv.port, { path: '/api/health' })).status).toBe(200);
  });
});
