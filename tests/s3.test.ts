// Confere o assinador SigV4 contra valores gerados pela biblioteca oficial da AWS (botocore).
// Os valores estão em tests/fixtures/s3-vetores.json (data fixa 2024-01-15T12:00:00Z, região "auto").
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import vetores from './fixtures/s3-vetores.json' with { type: 'json' };
import { del, existe, get, presignGet, put, putFile } from '../server/factory/s3.ts';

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

describe('putFile (streaming)', () => {
  it('envia 3 MB com hash e tamanho corretos e devolve erro do servidor', async () => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    const dir = mkdtempSync(join(tmpdir(), 's3f-'));
    const arq = join(dir, 'grande.bin');
    const conteudo = randomBytes(3 * 1024 * 1024);
    writeFileSync(arq, conteudo);

    let status = 200;
    const vistos: { m: string; p: string; len: string; sha: string; shaCorpo: string; ct: string; auth: string; bytes: number }[] = [];
    const srv = createServer((req, res) => {
      const partes: Buffer[] = [];
      req.on('data', (c: Buffer) => partes.push(c));
      req.on('end', () => {
        const corpo = Buffer.concat(partes);
        vistos.push({
          m: req.method!, p: req.url!, len: String(req.headers['content-length']),
          sha: String(req.headers['x-amz-content-sha256']), shaCorpo: createHash('sha256').update(corpo).digest('hex'),
          ct: String(req.headers['content-type']), auth: String(req.headers.authorization), bytes: corpo.length,
        });
        res.statusCode = status;
        res.end(status === 200 ? '' : 'negado');
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    vi.stubEnv('R2_ENDPOINT', `http://127.0.0.1:${(srv.address() as { port: number }).port}`);
    try {
      const feito = await putFile('videos/a b.mp4', arq, 'video/mp4');
      expect(feito).toEqual({ sha256: createHash('sha256').update(conteudo).digest('hex'), bytes: conteudo.length });
      expect(vistos[0]).toMatchObject({ m: 'PUT', p: '/fabrica/videos/a%20b.mp4', len: String(conteudo.length), bytes: conteudo.length, ct: 'video/mp4' });
      expect(vistos[0].sha).toBe(createHash('sha256').update(conteudo).digest('hex'));
      expect(vistos[0].sha).toBe(vistos[0].shaCorpo);
      expect(vistos[0].auth).toContain('SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date');

      status = 403;
      await expect(putFile('x', arq)).rejects.toThrow(/s3 put 403: negado/);
    } finally {
      srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recusa arquivo acima de 5 GiB sem tentar enviar (arquivo esparso)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 's3f-'));
    const arq = join(dir, 'enorme.bin');
    writeFileSync(arq, '');
    truncateSync(arq, 6 * 1024 ** 3);
    try {
      await expect(putFile('x', arq)).rejects.toThrow(/passa do limite de 5 GiB/);
      expect(chamadas).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('estilo de endereço virtual-host (Railway Buckets)', () => {
  beforeEach(() => {
    vi.stubEnv('R2_ENDPOINT', 'https://t3.storageapi.dev');
    vi.stubEnv('R2_BUCKET', 'meu-bucket-abc');
    vi.stubEnv('R2_ACCESS_KEY', 'AKIDEXAMPLE');
    vi.stubEnv('R2_SECRET_KEY', 'segredo');
  });

  it('padrão continua sendo path-style', () => {
    const u = new URL(presignGet('a/b c.mp4', 60));
    expect(u.host).toBe('t3.storageapi.dev');
    expect(u.pathname).toBe('/meu-bucket-abc/a/b%20c.mp4');
  });

  it('R2_URL_STYLE=virtual põe o bucket no host e a chave no caminho', () => {
    vi.stubEnv('R2_URL_STYLE', 'virtual');
    const u = new URL(presignGet('a/b c.mp4', 60));
    expect(u.protocol).toBe('https:');
    expect(u.host).toBe('meu-bucket-abc.t3.storageapi.dev');
    expect(u.pathname).toBe('/a/b%20c.mp4');
    expect(u.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('put no estilo virtual usa o host do bucket', async () => {
    vi.stubEnv('R2_URL_STYLE', 'virtual');
    await put('videos/x.mp4', Buffer.from('oi'), 'video/mp4');
    expect(chamadas[0].url).toBe('https://meu-bucket-abc.t3.storageapi.dev/videos/x.mp4');
    expect(chamadas[0].headers.authorization ?? chamadas[0].headers.Authorization).toContain('SignedHeaders=');
  });
});
