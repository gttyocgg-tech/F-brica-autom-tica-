import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';
});
import { compat } from '../server/factory/compat.ts';

const ID = '3f2b8c1e-0000-4000-8000-000000000001';
const u = (p: string) => new URL(`http://x${p}`);

describe('compat /api/fabrica → /api/v1', () => {
  it('ignora o que não é legado', async () => {
    expect(await compat('GET', u('/api/v1/canais'))).toBeNull();
    expect(await compat('GET', u('/outra'))).toBeNull();
  });

  it('GET vira 307 com Location, Deprecation e Sunset, preservando a query', async () => {
    const r = await compat('GET', u(`/api/fabrica/canais/${ID}/videos?limit=5`));
    expect(r?.status).toBe(307);
    expect(r?.headers.Location).toBe(`/api/v1/canais/${ID}/videos?limit=5`);
    expect(r?.headers.Deprecation).toBe('true');
    expect(r?.headers.Sunset).toContain('2027');
  });

  it('POST vira 308 (não rebaixa para GET)', async () => {
    const r = await compat('POST', u(`/api/fabrica/canais/${ID}/videos/${ID}/publicar`));
    expect(r?.status).toBe(308);
    expect(r?.headers.Location).toBe(`/api/v1/canais/${ID}/videos/${ID}/publicar`);
  });

  it('retorno-oauth tem nome novo', async () => {
    expect((await compat('GET', u('/api/fabrica/retorno-oauth?code=a')))?.headers.Location).toBe('/api/v1/oauth/retorno?code=a');
  });

  it('rota legada sem sucessora dá 404 problem+json', async () => {
    const r = await compat('GET', u('/api/fabrica/pastas/x'));
    expect(r?.status).toBe(404);
    expect(r?.headers['Content-Type']).toBe('application/problem+json');
  });

  it('depois do Sunset responde 410 com a sucessora', async () => {
    vi.stubEnv('API_SUNSET_AT', '2020-01-01T00:00:00Z');
    const r = await compat('GET', u('/api/fabrica/projetos'));
    vi.unstubAllEnvs();
    expect(r?.status).toBe(410);
    expect((r?.body as { sucessora: string }).sucessora).toBe('/api/v1/projetos');
  });
});
