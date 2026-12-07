// Confere o assinador SigV4 contra valores gerados pela biblioteca oficial da AWS (botocore).
// Os valores estão em tests/fixtures/s3-vetores.json (data fixa 2024-01-15T12:00:00Z, região "auto").
import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import vetores from './fixtures/s3-vetores.json' with { type: 'json' };
import { del, existe, get, presignGet, put } from '../server/factory/s3.ts';

const ENV = {
  R2_ENDPOINT: 'http://minio.local:9000',
  R2_BUCKET: 'fabrica',
  R2_ACCESS_KEY: 'AKIDEXAMPLE',
  R2_SECRET_KEY: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  R2_REGION: 'auto',
};

interface Chamada { url: string; method: string; headers: Record<string, string>; body: unknown }
let chamadas: Chamada[] = [];

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2024-01-15T12:00:00Z'));
  chamadas = [];
  vi.stubGlobal('fetch', async (url: URL, init: { method: string; headers: Record<string, string>; body?: unknown }) => {
    chamadas.push({ url: String(url), method: init.method, headers: init.headers, body: init.body });
    return new Response(init.method === 'GET' ? 'conteudo' : null, { status: 200 });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const ref = (method: string, key: string) => vetores.headers.find((h) => h.method === method && h.key === key)!;

describe('assinatura por cabeçalho', () => {
  it('GET igual ao botocore', async () => {
    await get('capas/a.png');
    const r = ref('GET', 'capas/a.png');
    expect(chamadas[0].headers.Authorization).toBe(r.authorization);
    expect(chamadas[0].headers['x-amz-content-sha256']).toBe(r.sha);
    expect(chamadas[0].headers['x-amz-date']).toBe(r.date);
  });

  it('HEAD igual ao botocore', async () => {
    await existe('capas/a.png');
    expect(chamadas[0].headers.Authorization).toBe(ref('HEAD', 'capas/a.png').authorization);
  });

  it('DELETE com espaço, parênteses e ! na chave igual ao botocore', async () => {
    await del('videos/2024/v 1 (final)!.mp4');
    const r = ref('DELETE', 'videos/2024/v 1 (final)!.mp4');
    expect(chamadas[0].url).toContain('/videos/2024/v%201%20%28final%29%21.mp4');
    expect(chamadas[0].headers.Authorization).toBe(r.authorization);
  });

  it('PUT com corpo e content-type igual ao botocore', async () => {
    await put('backups/dump-2024.sql.gz.enc', Buffer.from('conteudo do backup'), 'application/octet-stream');
    const r = ref('PUT', 'backups/dump-2024.sql.gz.enc');
    expect(chamadas[0].headers.Authorization).toBe(r.authorization);
    expect(chamadas[0].headers['x-amz-content-sha256']).toBe(r.sha);
  });
});

describe('URL pré-assinada', () => {
  it.each(vetores.presign)('igual ao botocore: $key', ({ key, ttl, url }) => {
    // a ordem dos parâmetros na URL não importa (a assinatura é feita sobre a versão ordenada); o conteúdo sim
    const a = new URL(presignGet(key, ttl));
    const b = new URL(url);
    expect(a.origin + a.pathname).toBe(b.origin + b.pathname);
    expect(Object.fromEntries(a.searchParams)).toEqual(Object.fromEntries(b.searchParams));
  });

  it('limita a validade a 7 dias', () => {
    expect(presignGet('a', 10_000_000)).toContain('X-Amz-Expires=604800');
  });
});

describe('respostas', () => {
  it('del devolve false quando já não existia, e erro nas outras falhas', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
    expect(await del('x')).toBe(false);
    vi.stubGlobal('fetch', async () => new Response('negado', { status: 403 }));
    await expect(del('x')).rejects.toThrow(/s3 delete 403/);
  });

  it('get devolve null no 404 e existe() reflete o status', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
    expect(await get('x')).toBeNull();
    expect(await existe('x')).toBe(false);
  });

  it('sem configuração, avisa', async () => {
    vi.stubEnv('R2_ENDPOINT', '');
    await expect(put('x', Buffer.from('a'))).rejects.toThrow(/storage nao configurado/);
  });
});

describe('contra um servidor HTTP de verdade', () => {
  it('PUT, GET, HEAD e DELETE chegam com método, caminho e hash do corpo corretos', async () => {
    vi.unstubAllGlobals(); // volta ao fetch real
    vi.useRealTimers();
    const vistos: { m: string; p: string; sha: string; auth: string; len: number }[] = [];
    const srv = createServer((req, res) => {
      const partes: Buffer[] = [];
      req.on('data', (c: Buffer) => partes.push(c));
      req.on('end', () => {
        vistos.push({
          m: req.method!, p: req.url!,
          sha: String(req.headers['x-amz-content-sha256']),
          auth: String(req.headers.authorization),
          len: Buffer.concat(partes).length,
        });
        res.statusCode = req.method === 'DELETE' ? 204 : 200;
        res.end(req.method === 'GET' ? 'ok' : undefined);
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const porta = (srv.address() as { port: number }).port;
    vi.stubEnv('R2_ENDPOINT', `http://127.0.0.1:${porta}`);
    try {
      await put('a/b c.txt', Buffer.from('12345'));
      expect((await get('a/b c.txt'))?.toString()).toBe('ok');
      expect(await existe('a/b c.txt')).toBe(true);
      expect(await del('a/b c.txt')).toBe(true);
    } finally {
      srv.close();
    }
    expect(vistos.map((v) => `${v.m} ${v.p}`)).toEqual([
      'PUT /fabrica/a/b%20c.txt', 'GET /fabrica/a/b%20c.txt', 'HEAD /fabrica/a/b%20c.txt', 'DELETE /fabrica/a/b%20c.txt',
    ]);
    expect(vistos[0].len).toBe(5);
    expect(vistos[0].sha).toBe('5994471abb01112afcc18159f6cc74b4f511b99806da59b3caf5a9c173cacfc5');
    expect(vistos.every((v) => v.auth.startsWith('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/'))).toBe(true);
  });
});
