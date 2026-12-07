// ============================================================
// tests/dispatcher-smoke.test.ts
// ============================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pool } from '../server/factory/db.ts';
import { despachar } from '../server/factory/dispatch-v1.ts';
import { ok } from '../server/factory/http-kit.ts';
import { hashToken } from './helpers/tokens.ts';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL; // sem banco de teste, os testes ficam pulados

const ROTAS = [
  { metodo: 'GET',  padrao: '/api/v1/canais/:canal/videos', escopo: 'read' as const, classe: 'leitura',
    handler: async () => ok({ itens: [] }) },
  { metodo: 'POST', padrao: '/api/v1/canais/:canal/videos/:v/render', escopo: 'write' as const, classe: 'render',
    handler: async () => ok({ jobId: 'j' }, { status: 202 }) },
  { metodo: 'GET',  padrao: '/api/v1/canais/:canal/cota', escopo: 'read' as const, classe: 'leitura',
    handler: async () => ok({ uploadsLeft: 3 }) },
];

let canal: string;
let tokenLeitura: string;

beforeEach(async () => {
  const { rows: c } = await pool.query<{ id: string }>(
    `INSERT INTO channels (name, active) VALUES ($1,true) RETURNING id`, [`s-${Math.random()}`],
  );
  canal = c[0].id;

  // tokens novos a cada teste: o balde do limitador persiste no banco entre execuções
  tokenLeitura = `tok-leitura-${Math.random()}`;
  const { rows: t } = await pool.query<{ id: string }>(
    `INSERT INTO api_tokens (label, token_hash, scopes) VALUES ('leitura',$1,'{read}') ON CONFLICT (token_hash) DO NOTHING RETURNING id`,
    [hashToken(tokenLeitura)],
  );
  void t;
});

afterEach(() => { vi.unstubAllEnvs(); });

function req(metodo: string, caminho: string, opts: { token?: string; corpo?: unknown } = {}) {
  return new Request(`http://local${caminho}`, {
    method: metodo,
    headers: {
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.corpo ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.corpo ? JSON.stringify(opts.corpo) : undefined,
  });
}

describe.skipIf(!DB)('despachar', () => {
  it('401 sem token', async () => {
    const r = await despachar(req('GET', `/api/v1/canais/${canal}/videos`), ROTAS);
    expect(r.status).toBe(401);
    expect(((await r.json()) as { code: string }).code).toBe('UNAUTHORIZED');
  });

  it('401 com token inexistente', async () => {
    const r = await despachar(req('GET', `/api/v1/canais/${canal}/videos`, { token: 'nao-existe' }), ROTAS);
    expect(r.status).toBe(401);
  });

  it('403 com escopo insuficiente', async () => {
    const r = await despachar(
      req('POST', `/api/v1/canais/${canal}/videos/x/render`, { token: tokenLeitura, corpo: {} }), ROTAS,
    );
    expect(r.status).toBe(403);
    expect(((await r.json()) as { code: string }).code).toBe('FORBIDDEN');
  });

  it('403 com token de outro canal', async () => {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO api_tokens (label, token_hash, scopes, channel_id)
       VALUES ('outro',$1,'{read}','00000000-0000-0000-0000-000000000001') ON CONFLICT (token_hash) DO NOTHING RETURNING id`,
      [hashToken('tok-outro-' + canal)],
    );
    void rows;
    const r = await despachar(req('GET', `/api/v1/canais/${canal}/videos`, { token: 'tok-outro-' + canal }), ROTAS);
    expect(r.status).toBe(403);
  });

  it('429 com Retry-After na rajada', async () => {
    const respostas = await Promise.all(
      Array.from({ length: 130 }, () =>
        despachar(req('GET', `/api/v1/canais/${canal}/videos`, { token: tokenLeitura }), ROTAS)),
    );
    const bloqueadas = respostas.filter((r) => r.status === 429);
    expect(bloqueadas.length).toBeGreaterThan(0);
    expect(bloqueadas[0].headers.get('Retry-After')).toBeTruthy();
    expect(await bloqueadas[0].json()).toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('307 preserva query no legado GET', async () => {
    const r = await despachar(req('GET', `/api/fabrica/canais/${canal}/videos?limit=5`), ROTAS);
    expect(r.status).toBe(307);
    expect(r.headers.get('Location')).toBe(`/api/v1/canais/${canal}/videos?limit=5`);
    expect(r.headers.get('Deprecation')).toBe('true');
    expect(r.headers.get('Sunset')).toBeTruthy();
    expect(r.headers.get('Link')).toContain('rel="successor-version"');
  });

  it('308 para POST no legado', async () => {
    const r = await despachar(req('POST', `/api/fabrica/canais/${canal}/videos/x/render`), ROTAS);
    expect(r.status).toBe(308);
    expect(r.headers.get('Location')).toBe(`/api/v1/canais/${canal}/videos/x/render`);
  });

  it('legado não consome rate limit', async () => {
    const antes = (await pool.query(`SELECT 1 FROM rate_buckets`)).rowCount;
    for (let i = 0; i < 200; i++) await despachar(req('GET', `/api/fabrica/canais/${canal}/videos`), ROTAS);
    expect((await pool.query(`SELECT 1 FROM rate_buckets`)).rowCount).toBe(antes);
  });

  it('410 depois do sunset', async () => {
    vi.stubEnv('API_SUNSET_AT', '2020-01-01T00:00:00Z');
    const r = await despachar(req('GET', `/api/fabrica/canais/${canal}/videos`), ROTAS);
    expect(r.status).toBe(410);
    const corpo = (await r.json()) as { code: string; sucessora: string };
    expect(corpo.code).toBe('GONE');
    expect(corpo.sucessora).toContain('/api/v1/');
  });

  it('404 em rota legada sem sucessora', async () => {
    const r = await despachar(req('GET', '/api/fabrica/inexistente'), ROTAS);
    expect(r.status).toBe(404);
  });

  it('404 em rota v1 desconhecida', async () => {
    const r = await despachar(req('GET', `/api/v1/nada`, { token: tokenLeitura }), ROTAS);
    expect(r.status).toBe(404);
  });

  it('passa pelo handler e devolve 200', async () => {
    const r = await despachar(req('GET', `/api/v1/canais/${canal}/cota`, { token: tokenLeitura }), ROTAS);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ uploadsLeft: 3 });
  });

  it('ignora corpo não-JSON sem quebrar', async () => {
    const r = new Request(`http://local/api/v1/canais/${canal}/videos/x/render`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenLeitura}`, 'Content-Type': 'text/plain' },
      body: 'lixo',
    });
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO api_tokens (label, token_hash, scopes) VALUES ('w',$1,'{write}') ON CONFLICT (token_hash) DO NOTHING RETURNING id`,
      [hashToken('tok-w-' + canal)],
    );
    void rows;
    const r2 = new Request(r.url, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-w-' + canal, 'Content-Type': 'text/plain' },
      body: 'lixo',
    });
    expect((await despachar(r2, ROTAS)).status).toBe(202); // a rota de render responde 202
  });
});