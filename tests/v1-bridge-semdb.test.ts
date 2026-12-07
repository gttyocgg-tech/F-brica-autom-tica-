// Sem DATABASE_URL o painel sobe normal e /api/v1 responde 503 (problem+json).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startServer } from '../server/app.ts';
import { rawRequest } from './helpers/http.ts';

describe('/api/v1 sem banco', () => {
  beforeEach(() => vi.stubEnv('DATABASE_URL', ''));
  afterEach(() => vi.unstubAllEnvs());

  it('503 e o painel continua de pé', async () => {
    const srv = await startServer({ port: 0, token: 'a'.repeat(48), staticDir: null, quiet: true });
    try {
      const r = await rawRequest(srv.port, { path: '/api/v1/saude' });
      expect(r.status).toBe(503);
      expect(r.headers['content-type']).toContain('application/problem+json');
      expect(r.json<{ code: string }>().code).toBe('UNAVAILABLE');
      expect((await rawRequest(srv.port, { path: '/api/health' })).status).toBe(200);
    } finally {
      await srv.close();
    }
  });
});
