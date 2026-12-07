// Publicar sem arquivo local: o vídeo vem do storage, com retomada por Range.
// Precisa de Postgres (TEST_DATABASE_URL). YouTube e storage são falsos (fetch trocado).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL;

vi.mock('../server/factory/quota.ts', async (orig) => ({
  ...(await orig<typeof import('../server/factory/quota.ts')>()),
  withQuota: async (_c: string, _u: number, fn: (t: string) => Promise<unknown>) => fn('token-falso'),
}));

import { pool } from '../server/factory/db.ts';
import { prepararDoStorage, publicarDoStorage } from '../server/factory/publish-tx.ts';

const CONTEUDO = Buffer.from('0123456789abcdefghij'); // 20 bytes
let videoId: string, key: string, sha: string;

async function novoVideo(opts: { registrar?: boolean; comHash?: boolean } = {}) {
  const { registrar = true, comHash = true } = opts;
  const { rows: c } = await pool.query<{ id: string }>(`INSERT INTO channels (name, active) VALUES ('c',true) RETURNING id`);
  const { rows: v } = await pool.query<{ id: string }>(
    `INSERT INTO videos (channel_id, title, state, description, tags, language)
     VALUES ($1,'t','aprovado','d','{}','pt-BR') RETURNING id`, [c[0].id]);
  videoId = v[0].id;
  key = `render/${videoId}/j.mp4`;
  sha = `sha-${crypto.randomUUID()}`;
  await pool.query(`INSERT INTO compliance_runs (video_id, passed, checks) VALUES ($1,true,'[]')`, [videoId]);
  await pool.query(`UPDATE videos SET metadata_ok = true WHERE id = $1`, [videoId]);
  await pool.query(`INSERT INTO channel_projects (channel_id, project_id) SELECT $1, id FROM oauth_projects LIMIT 1`, [c[0].id]);
  if (registrar) {
    await pool.query(`INSERT INTO storage_objects (key, video_id, tier, bytes, sha256, delete_after)
      VALUES ($1,$2,'intermediate',$3,$4, now() + interval '7 days')`, [key, videoId, CONTEUDO.length, comHash ? sha : null]);
    await pool.query(`UPDATE videos SET rendered_key = $2 WHERE id = $1`, [videoId, key]);
  }
}

describe.skipIf(!DB)('publicar a partir do storage', () => {
  const original = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = original;
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    vi.stubEnv('R2_ENDPOINT', 'http://storage.falso');
    vi.stubEnv('R2_BUCKET', 'fabrica');
    vi.stubEnv('R2_ACCESS_KEY', 'AKIDEXAMPLE');
    vi.stubEnv('R2_SECRET_KEY', 'segredo');
  });

  it('prepararDoStorage usa chave, tamanho e hash registrados', async () => {
    await novoVideo();
    const p = await prepararDoStorage(videoId, null);
    expect(p).toMatchObject({ key, bytes: CONTEUDO.length, hash: sha });
    expect(p.filePath).toBeUndefined();
    const { rows } = await pool.query(`SELECT state FROM videos WHERE id = $1`, [videoId]);
    expect(rows[0].state).toBe('enviando');
  });

  it('sem render registrado ou sem hash: recusa e não muda o estado', async () => {
    await novoVideo({ registrar: false });
    await expect(prepararDoStorage(videoId, null)).rejects.toMatchObject({ code: 'CONFLICT', message: /sem render/ });
    await novoVideo({ comHash: false });
    await expect(prepararDoStorage(videoId, null)).rejects.toMatchObject({ code: 'CONFLICT', message: /sem hash/ });
    const { rows } = await pool.query(`SELECT state FROM videos WHERE id = $1`, [videoId]);
    expect(rows[0].state).toBe('aprovado');
  });

  it('envia só o que falta: retoma do byte 10 com Range no storage e Content-Range no YouTube', async () => {
    await novoVideo();
    const ytId = `yt-${crypto.randomUUID()}`; // único: o youtube_id tem índice único
    const vistos: { url: string; method: string; headers: Record<string, string>; corpo?: string }[] = [];
    globalThis.fetch = (async (url: URL | string, init: RequestInit = {}) => {
      const u = String(url);
      const headers = (init.headers ?? {}) as Record<string, string>;
      const reg = { url: u, method: init.method ?? 'GET', headers } as (typeof vistos)[number];
      if (init.body && typeof init.body === 'object') reg.corpo = Buffer.from(await new Response(init.body as ReadableStream).arrayBuffer()).toString();
      vistos.push(reg);

      if (u.startsWith('http://storage.falso')) {
        return new Response(CONTEUDO.subarray(10), { status: 206, headers: { 'content-length': '10' } });
      }
      if (u.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { location: 'https://upload.falso/sessao' } });
      if (headers['Content-Range'] === `bytes */${CONTEUDO.length}`) return new Response(null, { status: 308, headers: { range: 'bytes=0-9' } });
      return new Response(JSON.stringify({ id: ytId }), { status: 200 });
    }) as typeof fetch;

    const r = await publicarDoStorage(videoId, null);
    expect(r).toEqual({ youtubeId: ytId });

    const get = vistos.find((x) => x.url.startsWith('http://storage.falso'))!;
    expect(get.headers.Range).toBe('bytes=10-');
    const envio = vistos.find((x) => x.headers['Content-Range']?.startsWith('bytes 10-'))!;
    expect(envio.headers['Content-Range']).toBe('bytes 10-19/20');
    expect(envio.headers['Content-Length']).toBe('10');
    expect(envio.corpo).toBe('abcdefghij');

    const v = await pool.query(`SELECT state, youtube_id FROM videos WHERE id = $1`, [videoId]);
    expect(v.rows[0]).toEqual({ state: 'enviado', youtube_id: ytId });
    const o = await pool.query(`SELECT tier FROM storage_objects WHERE key = $1`, [key]);
    expect(o.rows[0].tier).toBe('final'); // o que foi publicado deixa de ser apagado
  });
});
