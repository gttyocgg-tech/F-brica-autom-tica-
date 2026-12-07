// Render direto para o storage. Precisa de Postgres (TEST_DATABASE_URL) e de ffmpeg no PATH.
// O storage é um servidor HTTP falso que registra o que recebe.
import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL;
const TEM_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;

import { pool } from '../server/factory/db.ts';
import { abrirDoStorage, renderParaStorage } from '../server/factory/render-r2.ts';

const ARGS_OK = ['-f', 'lavfi', '-i', 'testsrc=duration=3:size=640x360:rate=25', '-pix_fmt', 'yuv420p', '-c:v', 'libx264'];

interface Visto { m: string; p: string; bytes: number; sha: string; shaCorpo: string; ct: string; len: string }

describe.skipIf(!DB || !TEM_FFMPEG)('renderParaStorage', () => {
  let srv: Server;
  let vistos: Visto[] = [];
  let respostaGet: Buffer | null = null;
  let ignorarRange = false;

  const novoVideo = async () => {
    const ch = (await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('r2') RETURNING id`)).rows[0].id;
    return (await pool.query<{ id: string }>(`INSERT INTO videos (channel_id, title) VALUES ($1,'v') RETURNING id`, [ch])).rows[0].id;
  };
  const pastasTemp = (job: string) => readdirSync(tmpdir()).filter((n) => n.startsWith(`r-${job.slice(0, 8)}-`));

  beforeAll(async () => {
    srv = createServer((req, res) => {
      const partes: Buffer[] = [];
      req.on('data', (c: Buffer) => partes.push(c));
      req.on('end', () => {
        const corpo = Buffer.concat(partes);
        vistos.push({
          m: req.method!, p: req.url!.split('?')[0], bytes: corpo.length,
          sha: String(req.headers['x-amz-content-sha256']),
          shaCorpo: createHash('sha256').update(corpo).digest('hex'),
          ct: String(req.headers['content-type']), len: String(req.headers['content-length']),
        });
        if (req.method === 'GET' && respostaGet) {
          const m = /^bytes=(\d+)-$/.exec(String(req.headers.range ?? ''));
          if (m && !ignorarRange) {
            const resto = respostaGet.subarray(Number(m[1]));
            res.statusCode = 206;
            res.setHeader('content-length', resto.length);
            res.end(resto);
          } else {
            res.setHeader('content-length', respostaGet.length);
            res.end(respostaGet);
          }
        } else res.end();
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const porta = (srv.address() as { port: number }).port;
    vi.stubEnv('R2_ENDPOINT', `http://127.0.0.1:${porta}`);
    vi.stubEnv('R2_BUCKET', 'fabrica');
    vi.stubEnv('RENDER_MIN_SEC', '0'); // os vídeos de teste têm 3 s
    vi.stubEnv('R2_ACCESS_KEY', 'AKIDEXAMPLE');
    vi.stubEnv('R2_SECRET_KEY', 'segredo-de-teste');
  });
  afterEach(() => {
    vistos = [];
    respostaGet = null;
    ignorarRange = false;
  });
  afterAll(async () => {
    srv?.close();
    vi.unstubAllEnvs();
    await pool.end();
  });

  it('recusa vídeo mais curto que o mínimo (30 s por padrão)', async () => {
    vi.stubEnv('RENDER_MIN_SEC', '30');
    try {
      await expect(renderParaStorage(crypto.randomUUID(), await novoVideo(), ARGS_OK)).rejects.toThrow(/curto demais/);
    } finally {
      vi.stubEnv('RENDER_MIN_SEC', '0');
    }
  });

  it('renderiza, sobe, registra e apaga o temporário', async () => {
    const video = await novoVideo();
    const job = crypto.randomUUID();
    const out = await renderParaStorage(job, video, ARGS_OK);

    expect(out.key).toBe(`render/${video}/${job}.mp4`);
    expect(out.bytes).toBeGreaterThan(10_000);
    expect(out.url).toContain('X-Amz-Signature=');
    expect(out.duracao).toBe(3); // medida com ffprobe

    expect(vistos).toHaveLength(1);
    expect(vistos[0]).toMatchObject({ m: 'PUT', p: `/fabrica/${out.key}`, bytes: out.bytes, ct: 'video/mp4', len: String(out.bytes) });
    expect(vistos[0].sha).toBe(vistos[0].shaCorpo); // o hash assinado é o do que realmente chegou

    expect(out.sha256).toBe(vistos[0].shaCorpo); // o hash devolvido é o do que chegou ao storage
    const { rows } = await pool.query(`SELECT tier, bytes, sha256 FROM storage_objects WHERE key = $1`, [out.key]);
    expect(rows[0]).toMatchObject({ tier: 'intermediate', bytes: String(out.bytes), sha256: out.sha256 });
    const v = await pool.query(`SELECT rendered_key FROM videos WHERE id = $1`, [video]);
    expect(v.rows[0].rendered_key).toBe(out.key);
    const custo = await pool.query(`SELECT 1 FROM cost_entries WHERE video_id = $1 AND kind = 'cpu_min'`, [video]);
    expect(custo.rowCount).toBe(1);
    expect(pastasTemp(job)).toEqual([]);
  });

  it('ffmpeg falha: nada é enviado e o temporário some', async () => {
    const video = await novoVideo();
    const job = crypto.randomUUID();
    await expect(renderParaStorage(job, video, ['-i', '/nao/existe.mp4'])).rejects.toThrow(/ffmpeg/);
    expect(vistos).toHaveLength(0);
    expect(pastasTemp(job)).toEqual([]);
  });

  it('saída pequena demais é recusada sem enviar', async () => {
    const video = await novoVideo();
    const job = crypto.randomUUID();
    await expect(
      renderParaStorage(job, video, ['-f', 'lavfi', '-i', 'testsrc=duration=0.1:size=16x16:rate=10', '-c:v', 'mpeg4']),
    ).rejects.toThrow(/saida suspeita/);
    expect(vistos).toHaveLength(0);
    expect(pastasTemp(job)).toEqual([]);
  });

  it('cancelamento (teto de custo) mata o render com o motivo', async () => {
    const video = await novoVideo();
    const job = crypto.randomUUID();
    const ac = new AbortController();
    const p = renderParaStorage(job, video, ['-f', 'lavfi', '-i', 'testsrc=duration=600:size=1280x720:rate=30', '-c:v', 'libx264', '-preset', 'veryslow'], { signal: ac.signal });
    setTimeout(() => ac.abort(new Error('teto de custo')), 300);
    await expect(p).rejects.toThrow('teto de custo');
    await new Promise((r) => setTimeout(r, 200));
    expect(vistos).toHaveLength(0);
    expect(pastasTemp(job)).toEqual([]);
  });

  it('falha no storage: o erro sobe e o temporário some', async () => {
    const video = await novoVideo();
    const job = crypto.randomUUID();
    vi.stubEnv('R2_ENDPOINT', 'http://127.0.0.1:1'); // ninguém escutando
    try {
      await expect(renderParaStorage(job, video, ARGS_OK)).rejects.toThrow();
    } finally {
      vi.stubEnv('R2_ENDPOINT', `http://127.0.0.1:${(srv.address() as { port: number }).port}`);
    }
    expect(pastasTemp(job)).toEqual([]);
  });

  it('abrirDoStorage devolve o stream e promove o objeto para final', async () => {
    const video = await novoVideo();
    const key = `render/${video}/x.mp4`;
    await pool.query(`INSERT INTO storage_objects (key, video_id, tier, bytes, delete_after) VALUES ($1,$2,'intermediate',5, now() + interval '7 days')`, [key, video]);
    respostaGet = Buffer.from('12345');

    const { stream, bytes } = await abrirDoStorage(key);
    expect(bytes).toBe(5);
    expect(Buffer.from(await new Response(stream).arrayBuffer()).toString()).toBe('12345');

    const { rows } = await pool.query<{ tier: string; ate: number }>(
      `SELECT tier, extract(day FROM delete_after - now())::int AS ate FROM storage_objects WHERE key = $1`, [key],
    );
    expect(rows[0].tier).toBe('final');
    expect(rows[0].ate).toBeGreaterThan(300);
  });

  it('abrirDoStorage com offset pede Range e devolve só o resto', async () => {
    const video = await novoVideo();
    const key = `render/${video}/y.mp4`;
    await pool.query(`INSERT INTO storage_objects (key, video_id, tier, bytes, delete_after) VALUES ($1,$2,'intermediate',10, now() + interval '7 days')`, [key, video]);
    respostaGet = Buffer.from('0123456789');

    const { stream, bytes } = await abrirDoStorage(key, 6);
    expect(bytes).toBe(4);
    expect(Buffer.from(await new Response(stream).arrayBuffer()).toString()).toBe('6789');
  });

  it('abrirDoStorage recusa quando o storage ignora o Range', async () => {
    const video = await novoVideo();
    const key = `render/${video}/z.mp4`;
    respostaGet = Buffer.from('0123456789');
    ignorarRange = true;
    await expect(abrirDoStorage(key, 6)).rejects.toThrow(/ignorou o Range/);
  });
});
