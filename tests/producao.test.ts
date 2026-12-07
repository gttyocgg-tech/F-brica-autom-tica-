// "Produzir vídeo": narração -> imagens -> render em segundo plano (passos falsos, banco de verdade).
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL;

import { pool } from '../server/factory/db.ts';
import { iniciarProducao, producaoAtiva, statusProducao, type Passos } from '../server/factory/producao.ts';
import { produzir, verProducao, verJob } from '../server/factory/routes-rules.ts';
import { setVoice } from '../server/factory/voices.ts';

describe.skipIf(!DB)('produzir vídeo', () => {
  afterAll(async () => { await pool.end(); });

  async function cenario(o: { state?: string; roteiro?: boolean; template?: boolean } = {}) {
    const ch = (await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('prod') RETURNING id`)).rows[0].id;
    const voz = await setVoice(ch, { provider: 'elevenlabs', voiceId: 'v', rate: 1, pitch: 0, breathMs: 100 });
    const tpl = (await pool.query<{ id: string }>(`INSERT INTO templates (name, version, spec) VALUES ($1,1,'{}') RETURNING id`, [`t-${crypto.randomUUID()}`])).rows[0].id;
    const video = (await pool.query<{ id: string }>(
      `INSERT INTO videos (channel_id, title, state, template_id, voice_profile_id) VALUES ($1,'v',$2,$3,$4) RETURNING id`,
      [ch, o.state ?? 'roteiro', o.template === false ? null : tpl, o.template === false ? null : voz.id])).rows[0].id;
    if (o.roteiro !== false) await pool.query(`INSERT INTO scripts (video_id, version, texto) VALUES ($1,1,'roteiro de teste com mais de vinte caracteres')`, [video]);
    return { ch, video };
  }
  const ok = (video: string): Passos => ({
    narrar: async () => ({ chars: 10 }),
    ilustrar: async () => {
      await pool.query(`INSERT INTO assets (video_id, role, storage_key, content_hash) VALUES ($1,'imagem','k/x.png','h')`, [video]);
      return { cenas: 1 };
    },
  });

  it('percorre os passos, enfileira o render e leva o vídeo para "render"', async () => {
    const c = await cenario();
    const i = await iniciarProducao(c.video, ok(c.video));
    expect(i.nova).toBe(true);
    await i.pronta;
    const p = (await statusProducao(i.producao.id))!;
    expect(p).toMatchObject({ status: 'done', step: 'fim', error: null });
    expect(p.detail).toMatchObject({ narracao: { chars: 10 }, imagens: { cenas: 1 } });
    const job = (await pool.query(`SELECT status, video_id FROM render_jobs WHERE id = $1`, [p.job_id]));
    expect(job.rows[0]).toMatchObject({ status: 'queued', video_id: c.video });
    expect((await pool.query(`SELECT state FROM videos WHERE id = $1`, [c.video])).rows[0].state).toBe('render');
    expect(await producaoAtiva(c.video)).toBeNull();
    expect((await pool.query(`SELECT kind FROM api_events WHERE payload->>'videoId' = $1 ORDER BY id`, [c.video])).rows.map((r) => r.kind)).toEqual(['producao.iniciada', 'producao.concluida']);
  });

  it('falha em um passo: status failed com o passo e a mensagem; nada de render', async () => {
    const c = await cenario();
    const i = await iniciarProducao(c.video, { narrar: async () => 1, ilustrar: async () => { throw new Error('img 500: x'); } });
    await i.pronta;
    const p = (await statusProducao(i.producao.id))!;
    expect(p.status).toBe('failed');
    expect(p.error).toBe('imagens: img 500: x');
    expect((await pool.query(`SELECT 1 FROM render_jobs WHERE video_id = $1`, [c.video])).rowCount).toBe(0);
    // depois da falha dá para tentar de novo
    const again = await iniciarProducao(c.video, ok(c.video));
    expect(again.nova).toBe(true);
    await again.pronta;
    expect((await statusProducao(again.producao.id))!.status).toBe('done');
  });

  it('clicar duas vezes: a segunda devolve a produção que já está rodando', async () => {
    const c = await cenario();
    let soltar!: () => void;
    const trava = new Promise<void>((r) => { soltar = r; });
    const i1 = await iniciarProducao(c.video, { narrar: async () => { await trava; return 1; }, ilustrar: ok(c.video).ilustrar });
    const i2 = await iniciarProducao(c.video, ok(c.video));
    expect(i2.nova).toBe(false);
    expect(i2.producao.id).toBe(i1.producao.id);
    soltar();
    await i1.pronta;
    expect((await statusProducao(i1.producao.id))!.status).toBe('done');
  });

  it('produção parada há mais de 30 min é dada como interrompida e recomeça', async () => {
    const c = await cenario();
    const velha = (await pool.query<{ id: string }>(`INSERT INTO producoes (video_id, updated_at) VALUES ($1, now() - interval '31 minutes') RETURNING id`, [c.video])).rows[0].id;
    const i = await iniciarProducao(c.video, ok(c.video));
    expect(i.nova).toBe(true);
    await i.pronta;
    expect((await statusProducao(velha))).toMatchObject({ status: 'failed' });
  });

  it('já existe um job de render na fila: reaproveita em vez de duplicar', async () => {
    const c = await cenario();
    const i1 = await iniciarProducao(c.video, ok(c.video));
    await i1.pronta;
    const i2 = await iniciarProducao(c.video, { narrar: async () => 1, ilustrar: async () => 1 });
    await i2.pronta;
    expect((await pool.query(`SELECT count(*)::int AS n FROM render_jobs WHERE video_id = $1`, [c.video])).rows[0].n).toBe(1);
    expect((await statusProducao(i2.producao.id))!.job_id).toBe((await statusProducao(i1.producao.id))!.job_id);
  });

  it('recusa antes de gastar: sem roteiro, sem template/voz, estado errado, vídeo inexistente', async () => {
    const f = (video: string) => iniciarProducao(video, ok(video));
    await expect(f((await cenario({ roteiro: false })).video)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(f((await cenario({ template: false })).video)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(f((await cenario({ state: 'publicado' })).video)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(f('00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('rotas: 202 com Location, consulta da produção e do job, canal errado 403', async () => {
    const c = await cenario();
    const r = await produzir(c.video);
    expect(r.status).toBe(202);
    const id = r.headers!.Location.split('/').pop()!;
    // os passos reais falham sem storage/chaves: só queremos a consulta; espera terminar para não fechar o banco no meio
    for (let n = 0; n < 50 && (await statusProducao(id))!.status === 'running'; n++) await new Promise((res) => setTimeout(res, 100));
    const v = await verProducao(id);
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ id, videoId: c.video });
    expect((await verProducao('x')).status).toBe(404);
    expect((await produzir(c.video, { tokenId: 't', scopes: ['write'], channelId: '00000000-0000-4000-8000-000000000001' })).status).toBe(403);

    const job = (await pool.query<{ id: string }>(`INSERT INTO render_jobs (video_id, template_id, voice_profile_id, args)
      SELECT id, template_id, voice_profile_id, '[]' FROM videos WHERE id = $1 RETURNING id`, [c.video])).rows[0].id;
    const j = await verJob(job);
    expect(j.body).toMatchObject({ status: 'queued', pronto: false, progresso: 0 });
    expect((await verJob('00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });
});
