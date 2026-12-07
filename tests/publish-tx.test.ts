// ============================================================
// tests/publish-tx.test.ts
// ============================================================
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pool } from '../server/factory/db.ts';
import { preparar, confirmar, falhar } from '../server/factory/publish-tx.ts';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL; // sem banco de teste, os testes ficam pulados

vi.mock('../server/factory/uploadBase.ts', async (orig) => ({
  ...(await orig<typeof import('../server/factory/uploadBase.ts')>()),
  fileHash: () => 'hash-fixo',
}));

let videoId: string;

beforeEach(async () => {
  const { rows: c } = await pool.query<{ id: string }>(
    `INSERT INTO channels (name, active) VALUES ('c',true) RETURNING id`,
  );
  const { rows: v } = await pool.query<{ id: string }>(
    `INSERT INTO videos (channel_id, title, state, description, tags, language)
     VALUES ($1,'t','aprovado','d','{}','pt-BR') RETURNING id`, [c[0].id],
  );
  videoId = v[0].id;
  await pool.query(
    `INSERT INTO compliance_runs (video_id, passed, checks) VALUES ($1,true,'[]')`, [videoId],
  );
  await pool.query(`UPDATE videos SET metadata_ok = true WHERE id = $1`, [videoId]);
  await pool.query(
    `INSERT INTO channel_projects (channel_id, project_id)
     SELECT $1, id FROM oauth_projects LIMIT 1`, [c[0].id],
  );
});

describe.skipIf(!DB)('publicação transacional', () => {
  it('preparar deixa o vídeo em enviando e enfileira evento', async () => {
    await preparar(videoId, '/tmp/x.mp4', null);
    const { rows } = await pool.query<{ state: string }>(`SELECT state FROM videos WHERE id = $1`, [videoId]);
    expect(rows[0].state).toBe('enviando');
    const { rows: ev } = await pool.query(`SELECT kind FROM outbox WHERE payload->>'videoId' = $1`, [videoId]);
    expect(ev[0].kind).toBe('video.enviando');
  });

  it('dois preparos simultâneos: um vence', async () => {
    const r = await Promise.allSettled([
      preparar(videoId, '/tmp/x.mp4', null),
      preparar(videoId, '/tmp/x.mp4', null),
    ]);
    const ok = r.filter((x) => x.status === 'fulfilled');
    const falhou = r.filter((x) => x.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(falhou).toHaveLength(1);
  });

  it('confirmar grava estado e evento no mesmo commit', async () => {
    const p = await preparar(videoId, '/tmp/x.mp4', null);
    const yt = `yt-${Math.random()}`;
    await confirmar(p, yt);
    const { rows } = await pool.query<{ state: string; youtube_id: string }>(
      `SELECT state, youtube_id FROM videos WHERE id = $1`, [videoId],
    );
    expect(rows[0]).toMatchObject({ state: 'enviado', youtube_id: yt });
    const { rows: ev } = await pool.query(`SELECT kind FROM outbox WHERE kind = 'video.enviado' AND payload->>'videoId' = $1`, [videoId]);
    expect(ev).toHaveLength(1);
  });

  it('falhar reverte e registra motivo', async () => {
    const p = await preparar(videoId, '/tmp/x.mp4', null);
    await falhar(p, 'rede caiu');
    const { rows } = await pool.query<{ state: string }>(`SELECT state FROM videos WHERE id = $1`, [videoId]);
    expect(rows[0].state).toBe('falhou');
    const { rows: up } = await pool.query<{ last_error: string }>(
      `SELECT last_error FROM uploads WHERE content_hash = 'hash-fixo'`,
    );
    expect(up[0].last_error).toBe('rede caiu');
  });

  it('confirmar em vídeo que saiu de enviando falha', async () => {
    const p = await preparar(videoId, '/tmp/x.mp4', null);
    await pool.query(`UPDATE videos SET state = 'publicado' WHERE id = $1`, [videoId]);
    await expect(confirmar(p, 'yt-2')).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
describe.skipIf(!DB)('outbox', () => {
  it('drenar leva o evento para api_events uma única vez', async () => {
    const { drenar } = await import('../server/factory/outbox.ts');
    const { rows: c } = await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('ob') RETURNING id`);
    await pool.query(`INSERT INTO outbox (channel_id, kind, payload) VALUES ($1,'teste.drenar','{"a":1}')`, [c[0].id]);
    await drenar(1000);
    await drenar(1000);
    const { rows } = await pool.query(`SELECT payload FROM api_events WHERE channel_id = $1 AND kind = 'teste.drenar'`, [c[0].id]);
    expect(rows).toEqual([{ payload: { a: 1 } }]);
  });
});
