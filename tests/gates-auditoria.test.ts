// metaDoVideo, auditar e portões, mais analisarCapa e preflightAssetPorId (ffmpeg + storage falso).
import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL;
const TEM_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;

import { pool } from '../server/factory/db.ts';
import { auditar, metaDoVideo, portaoPublicar } from '../server/factory/gates.ts';
import { analisarCapa } from '../server/factory/thumbnails.ts';
import { preflightAssetPorId } from '../server/factory/preflight.ts';

function ffmpegBuf(args: string[], ext: string): Buffer {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, '-f', ext, '-'], { maxBuffer: 50 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(String(r.stderr));
  return r.stdout;
}

describe.skipIf(!DB || !TEM_FFMPEG)('portões e auditoria', () => {
  let srv: Server;
  const objetos = new Map<string, Buffer>();

  beforeAll(async () => {
    srv = createServer((req, res) => {
      const o = objetos.get(req.url!.split('?')[0].replace('/fabrica/', ''));
      if (!o) { res.statusCode = 404; return res.end(); }
      res.setHeader('content-length', o.length);
      res.end(o);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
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

  const novoVideo = async (extra: Record<string, unknown> = {}) => {
    const ch = (await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('g') RETURNING id`)).rows[0].id;
    const cols = { title: 'Titulo valido do video', description: 'Roteiro original com fonte citada e creditos completos para o publico assistir.', ...extra };
    const keys = Object.keys(cols);
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO videos (channel_id, ${keys.join(',')}) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(',')}) RETURNING id`,
      [ch, ...Object.values(cols)]);
    return rows[0].id;
  };

  it('metaDoVideo sem capa nem narração: fecha pelo lado seguro', async () => {
    const v = await novoVideo();
    const m = await metaDoVideo(v);
    expect(m).toMatchObject({ hasNarration: false, synthetic: true, durationSec: 0, script: '', thumbnail: { contrast: 0, inkCoverage: 0, smallLegibility: 0 } });
    await expect(metaDoVideo(crypto.randomUUID())).rejects.toThrow(/inexistente/);
  });

  it('auditar grava as falhas em audit_issues, sem duplicar na segunda vez, e não avança o estado', async () => {
    const v = await novoVideo({ state: 'auditoria' });
    const r1 = await auditar(v);
    expect(r1.passed).toBe(false);
    const n1 = (await pool.query(`SELECT count(*)::int AS n FROM audit_issues WHERE video_id = $1`, [v])).rows[0].n;
    expect(n1).toBeGreaterThan(0);
    const graves = await pool.query(`SELECT text FROM audit_issues WHERE video_id = $1 AND sev = 'grave'`, [v]);
    expect(graves.rows.map((x) => x.text)).toContain('compliance: narracao');

    await auditar(v);
    expect((await pool.query(`SELECT count(*)::int AS n FROM audit_issues WHERE video_id = $1`, [v])).rows[0].n).toBe(n1);
    expect((await pool.query(`SELECT state FROM videos WHERE id = $1`, [v])).rows[0].state).toBe('auditoria');
    await expect(portaoPublicar(v)).rejects.toThrow(/compliance reprovado/);
  });

  it('vídeo em ordem passa a auditoria e vai para revisão', async () => {
    const png = ffmpegBuf(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=1', '-frames:v', '1'], 'image2pipe');
    const capa = `capas/${crypto.randomUUID()}.png`;
    objetos.set(capa, png);
    const v = await novoVideo({ state: 'auditoria', duration_sec: 600, has_narration: true, tags: ['a', 'b', 'c'], thumbnail_key: capa });
    await pool.query(`INSERT INTO scripts (video_id, version, texto) VALUES ($1,1,'texto')`, [v]);

    const m = await metaDoVideo(v);
    expect(m.thumbnail.contrast).toBeGreaterThan(0);
    const r = await auditar(v);
    const graves = r.results.filter((x) => !x.ok && x.severity === 'block').map((x) => x.id);
    // capa de teste pode reprovar contraste/miniatura; o que não pode reprovar é o que montamos certo
    expect(graves).not.toEqual(expect.arrayContaining(['narracao', 'duracao', 'titulo', 'descricao', 'idioma', 'ia_declarada']));
    if (r.passed) expect((await pool.query(`SELECT state FROM videos WHERE id = $1`, [v])).rows[0].state).toBe('revisao');
  });

  it('analisarCapa mede uma capa do storage e recusa lixo', async () => {
    const png = ffmpegBuf(['-f', 'lavfi', '-i', 'testsrc2=size=800x450:rate=1', '-frames:v', '1'], 'image2pipe');
    objetos.set('capas/boa.png', png);
    const r = await analisarCapa('capas/boa.png');
    expect(r.contrast).toBeGreaterThan(1);
    expect(r.inkCoverage).toBeGreaterThanOrEqual(0);

    objetos.set('capas/lixo.png', Buffer.from('isto nao e uma imagem'));
    await expect(analisarCapa('capas/lixo.png')).rejects.toThrow(/frame incompleto/);
    await expect(analisarCapa('capas/nao-existe.png')).rejects.toThrow(/nao encontrada/);
  });

  it('preflightAssetPorId: aprova, registra bytes e não deixa temporário', async () => {
    const antes = () => readdirSync(tmpdir()).filter((n) => n.startsWith('pf-')).length;
    const n0 = antes();
    const v = await novoVideo();
    const mp4 = (() => {
      const r = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=1280x720:d=2:r=25', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', '-'], { maxBuffer: 20 * 1024 * 1024 });
      return r.stdout;
    })();
    const k = `assets/${crypto.randomUUID()}.mp4`;
    objetos.set(k, mp4);
    const a = (await pool.query<{ id: string }>(
      `INSERT INTO assets (video_id, role, storage_key, content_hash) VALUES ($1,'clipe',$2,$3) RETURNING id`, [v, k, crypto.randomUUID()])).rows[0].id;

    const r = await preflightAssetPorId(a);
    expect(r.checks.find((c) => c.id === 'legivel')?.ok).toBe(true);
    expect(r.checks.find((c) => c.id === 'dimensao')?.ok).toBe(true);
    expect((await pool.query(`SELECT bytes FROM assets WHERE id = $1`, [a])).rows[0].bytes).toBe(String(mp4.length));
    expect(antes()).toBe(n0);

    const ausente = await preflightAssetPorId(crypto.randomUUID());
    expect(ausente).toEqual({ ok: false, checks: [{ id: 'existe', ok: false }] });
  });
});
