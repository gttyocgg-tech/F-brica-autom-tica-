import { describe, expect, it } from 'vitest';
import { startServer } from '../server/app.ts';
import { isAllowedOrigin } from '../server/core/security.ts';
import { TOKEN_HEADER } from '../shared/protocol.ts';
import { rawRequest } from './helpers/http.ts';
import { connectWs } from './helpers/ws.ts';

const TOKEN = 'a'.repeat(48);
const VIEW = 'v'.repeat(32);

async function remote(extra: { viewToken?: string; allowRemote?: boolean } = {}) {
  return startServer({
    port: 0,
    host: '0.0.0.0',
    token: TOKEN,
    staticDir: null,
    quiet: true,
    allowRemote: true,
    allowedHosts: ['office.example'],
    ...extra,
  });
}

describe('viewer token (remote mode)', () => {
  it('requires the token on /api/state and /ws when exposed with a viewToken', async () => {
    const s = await remote({ viewToken: VIEW });
    try {
      const host = { host: `office.example:${s.port}` };
      expect((await rawRequest(s.port, { path: '/api/state', headers: host })).status).toBe(401);
      expect((await rawRequest(s.port, { path: '/api/state', headers: { ...host, [TOKEN_HEADER]: 'wrong'.repeat(5) } })).status).toBe(401);
      expect((await rawRequest(s.port, { path: '/api/state', headers: { ...host, [TOKEN_HEADER]: VIEW } })).status).toBe(200);
      expect((await rawRequest(s.port, { path: `/api/state?token=${VIEW}`, headers: host })).status).toBe(200);
      // the ingest token also grants read access
      expect((await rawRequest(s.port, { path: '/api/state', headers: { ...host, [TOKEN_HEADER]: TOKEN } })).status).toBe(200);
      // health stays open for platform health checks
      expect((await rawRequest(s.port, { path: '/api/health', headers: host })).status).toBe(200);

      await expect(connectWs(`ws://127.0.0.1:${s.port}/ws`, { headers: host })).rejects.toThrow(/401/);
      const ok = await connectWs(`ws://127.0.0.1:${s.port}/ws?token=${VIEW}`, { headers: host });
      await ok.waitFor((m) => m.type === 'hello');
      ok.close();
    } finally {
      await s.close();
    }
  });

  it('does not change anything without a viewToken, or without allowRemote', async () => {
    const open = await remote();
    const loop = await startServer({ port: 0, token: TOKEN, viewToken: VIEW, staticDir: null, quiet: true });
    try {
      expect((await rawRequest(open.port, { path: '/api/state', headers: { host: `office.example:${open.port}` } })).status).toBe(200);
      expect((await rawRequest(loop.port, { path: '/api/state' })).status).toBe(200);
    } finally {
      await open.close();
      await loop.close();
    }
  });

  it('accepts https origins that match the Host header only with allowRemote', () => {
    const o = { allowRemote: true, hostHeader: 'office.example' };
    expect(isAllowedOrigin('https://office.example', 8080, o)).toBe(true);
    expect(isAllowedOrigin('https://evil.example', 8080, o)).toBe(false);
    expect(isAllowedOrigin('https://office.example', 8080, { hostHeader: 'office.example' })).toBe(false);
  });
});
