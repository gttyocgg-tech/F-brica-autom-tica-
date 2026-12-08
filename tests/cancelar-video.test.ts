// Cancelar e apagar um vídeo pelo painel (banco de verdade; pula sem TEST_DATABASE_URL).
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL;

import { pool } from '../server/factory/db.ts';
import { cancelarVideo } from '../server/factory/painel.ts';

describe.skipIf(!DB)('cancelar e apagar vídeo', () => {
  afterAll(async () => { await pool.end(); });

  async function video(state: string) {
    const ch = (await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('cancelar') RETURNING id`)).rows[0].id;
    const v = (await pool.query<{ id: string }>(`INSERT INTO videos (channel_id, title, state) VALUES ($1,'v',$2) RETURNING id`, [ch, state])).rows[0].id;
    return { ch, v };
  }

  it('apaga o vídeo, para a produção e devolve a ideia como rejeitada', async () => {
    const { ch, v } = await video('roteiro');
    await pool.query(`INSERT INTO producoes (video_id) VALUES ($1)`, [v]);
    const ideia = (await pool.query<{ id: string }>(`INSERT INTO video_ideas (channel_id, title, status, video_id) VALUES ($1,'i','criada',$2) RETURNING id`, [ch, v])).rows[0].id;
    const r = await cancelarVideo(v);
    expect(r.status).toBe(200);
    expect((await pool.query(`SELECT 1 FROM videos WHERE id = $1`, [v])).rowCount).toBe(0);
    expect((await pool.query<{ status: string }>(`SELECT status FROM video_ideas WHERE id = $1`, [ideia])).rows[0].status).toBe('rejeitada');
  });

  it('não apaga vídeo que já foi para o YouTube', async () => {
    const { v } = await video('publicado');
    expect((await cancelarVideo(v)).status).toBe(409);
  });

  it('vídeo inexistente: 404', async () => {
    expect((await cancelarVideo(crypto.randomUUID())).status).toBe(404);
  });
});
