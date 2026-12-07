// Worker de render de ponta a ponta: fila -> ffmpeg real -> storage falso -> estado do vídeo.
// Precisa de Postgres (TEST_DATABASE_URL) e de ffmpeg.
import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
  process.env.RENDER_MOUNT = process.env.TMPDIR ?? '/tmp'; // assertDisk olha este volume
});
const DB = process.env.TEST_DATABASE_URL;
const TEM_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;

import { pool } from '../server/factory/db.ts';
import { claimJob, enqueue, processOne } from '../server/factory/render.ts';
import { recordCost } from '../server/factory/cost.ts';
import { setCeiling } from '../server/factory/budget.ts';
import { setVoice } from '../server/factory/voices.ts';

const OK = ['-f', 'lavfi', '-i', 'testsrc=duration=3:size=640x360:rate=25', '-pix_fmt', 'yuv420p', '-c:v', 'libx264'];
const LENTO = ['-f', 'lavfi', '-i', 'testsrc=duration=600:size=1280x720:rate=30', '-c:v', 'libx264', '-preset', 'veryslow'];

describe.skipIf(!DB || !TEM_FFMPEG)('worker de render', () => {
  let srv: Server;
  let puts: string[] = [];

  beforeAll(async () => {
    srv = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        if (req.method === 'PUT') puts.push(req.url!.split('?')[0]);
        res.end();
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    vi.stubEnv('RENDER_MIN_SEC', '0');
    vi.stubEnv('R2_ENDPOINT', `http://127.0.0.1:${(srv.address() as { port: number }).port}`);
    vi.stubEnv('R2_BUCKET', 'fabrica');
    vi.stubEnv('R2_ACCESS_KEY', 'AKIDEXAMPLE');
    vi.stubEnv('R2_SECRET_KEY', 'segredo');
  });
  afterAll(async () => {
    srv?.close();
    vi.unstubAllEnvs();
    await pool.end();
  });
  beforeEach(async () => {
    puts = [];
    await pool.query(`UPDATE render_jobs SET status = 'done' WHERE status IN ('queued','running')`); // fila só com o job do teste
  });

  async function cenario(opts: { duracao?: number; args?: string[]; max?: number } = {}) {
    const ch = (await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('rw') RETURNING id`)).rows[0].id;
    const video = (await pool.query<{ id: string }>(
      `INSERT INTO videos (channel_id, title, state, duration_sec) VALUES ($1,'v','render',$2) RETURNING id`, [ch, opts.duracao ?? 3])).rows[0].id;
    const tpl = (await pool.query<{ id: string }>(
      `INSERT INTO templates (name, version, spec) VALUES ($1,1,'{}') RETURNING id`, [`t-${crypto.randomUUID()}`])).rows[0].id;
    const voz = await setVoice(ch, { provider: 'p', voiceId: 'v', rate: 1, pitch: 1, breathMs: 100 });
    const job = await enqueue({ videoId: video, templateId: tpl, voiceProfileId: voz.id, args: opts.args ?? OK, seed: 7 });
    if (opts.max) await pool.query(`UPDATE render_jobs SET max_attempts = $2 WHERE id = $1`, [job, opts.max]);
    return { ch, video, job };
  }
  const job = async (id: string) => (await pool.query(`SELECT status, progress, attempts, output_key, last_error, next_attempt_at, seed::text AS seed FROM render_jobs WHERE id = $1`, [id])).rows[0];
  const state = async (id: string) => (await pool.query(`SELECT state, rendered_key FROM videos WHERE id = $1`, [id])).rows[0];

  it('renderiza, sobe para o storage, grava manifest e leva o vídeo para a auditoria', async () => {
    const c = await cenario();
    expect(await processOne()).toBe(true);

    const j = await job(c.job);
    expect(j).toMatchObject({ status: 'done', attempts: 0, seed: '7' });
    expect(Number(j.progress)).toBe(100);
    expect(j.output_key).toBe(`render/${c.video}/${c.job}.mp4`);
    expect(puts).toEqual([`/fabrica/${j.output_key}`]);

    expect(await state(c.video)).toEqual({ state: 'auditoria', rendered_key: j.output_key });
    expect((await pool.query(`SELECT 1 FROM render_manifests WHERE job_id = $1`, [c.job])).rowCount).toBe(1);
    expect((await pool.query(`SELECT 1 FROM cost_entries WHERE video_id = $1 AND kind = 'storage_gb_day'`, [c.video])).rowCount).toBe(1);
  });

  it('ffmpeg falha: volta para a fila com espera, sem enviar nada e sem mudar o vídeo', async () => {
    const c = await cenario({ args: ['-i', '/nao/existe.mp4'] });
    expect(await processOne()).toBe(true);

    const j = await job(c.job);
    expect(j.status).toBe('queued');
    expect(j.attempts).toBe(1);
    expect(j.last_error).toMatch(/ffmpeg/);
    expect(new Date(j.next_attempt_at).getTime()).toBeGreaterThan(Date.now()); // backoff
    expect(await claimJob()).toBeNull(); // ainda não é hora de tentar de novo
    expect(puts).toEqual([]);
    expect((await state(c.video)).state).toBe('render');
  });

  it('job sem comando: tenta montar a partir dos assets; sem áudio, falha com mensagem clara', async () => {
    const c = await cenario({ args: [], max: 1 });
    await processOne();
    const j = await job(c.job);
    expect(j.status).toBe('failed');
    expect(j.last_error).toMatch(/audio de narracao/);
  });

  it('esgotou as tentativas: job falha de vez e o vídeo vira falhou', async () => {
    const c = await cenario({ args: ['-i', '/nao/existe.mp4'], max: 1 });
    await processOne();
    expect((await job(c.job)).status).toBe('failed');
    expect((await state(c.video)).state).toBe('falhou');
  });

  it('teto de custo estourado no meio do render cancela o ffmpeg e nada é enviado', async () => {
    // duration_sec curto faz o progresso passar de 10% logo; o vídeo real é longo e lento
    const c = await cenario({ duracao: 2, args: LENTO });
    await setCeiling(c.video, 5);
    setTimeout(() => void recordCost(c.video, c.ch, 'cpu_min', 1000), 700); // 60c, bem acima do teto

    expect(await processOne()).toBe(true);
    const j = await job(c.job);
    expect(j.status).toBe('canceled');
    expect(j.last_error).toMatch(/passou do teto/);
    expect(puts).toEqual([]);
    expect((await state(c.video)).state).toBe('falhou');
  }, 60_000);
});
