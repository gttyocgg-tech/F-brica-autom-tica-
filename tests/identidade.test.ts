// Identidade do canal: o Designer gera perfil (1:1) e banner (16:9), guarda no storage e o painel lê.
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL;

import { pool } from '../server/factory/db.ts';
import { criarIdentidade, estadoDe, iniciarIdentidade, promptDe, verIdentidade, IdentidadeError } from '../server/factory/identidade.ts';

describe('prompts', () => {
  it('perfil é quadrado e banner é panorâmico, sempre sem texto', () => {
    const p = promptDe('perfil', 'Canal X', 'zumbis', 'estilo Y');
    const b = promptDe('banner', 'Canal X', '', 'estilo Y');
    expect(p).toMatch(/1:1/);
    expect(b).toMatch(/16:9/);
    expect(p).toContain('zumbis');
    for (const t of [p, b]) expect(t).toMatch(/Sem texto/);
  });
});

describe.skipIf(!DB)('criarIdentidade', () => {
  let srv: Server;
  const canais: string[] = [];
  beforeAll(async () => {
    srv = createServer((req, res) => { req.resume(); req.on('end', () => res.end()); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    vi.stubEnv('R2_ENDPOINT', `http://127.0.0.1:${(srv.address() as { port: number }).port}`);
    vi.stubEnv('R2_BUCKET', 'fabrica');
    vi.stubEnv('R2_ACCESS_KEY', 'AKIDEXAMPLE');
    vi.stubEnv('R2_SECRET_KEY', 'segredo');
  });
  afterAll(async () => {
    srv?.close();
    vi.unstubAllEnvs();
    if (canais.length) await pool.query(`DELETE FROM channels WHERE id = ANY($1)`, [canais]); // branding cai junto (cascade)
  });

  async function canal(nicho: string | null = 'apocalipse zumbi') {
    const { rows } = await pool.query<{ id: string }>(`INSERT INTO channels (name, niche) VALUES ('Zumbi id', $1) RETURNING id`, [nicho]);
    canais.push(rows[0].id);
    return rows[0].id;
  }
  const gerador = () => {
    const chamadas: { prompt: string; aspecto?: string }[] = [];
    return { chamadas, fn: async (prompt: string, aspecto?: string) => { chamadas.push({ prompt, aspecto }); return { bytes: Buffer.from(`img${chamadas.length}`), mime: 'image/png' }; } };
  };

  it('gera perfil 1:1 e banner 16:9, guarda e o painel recebe as duas URLs', async () => {
    const id = await canal();
    const g = gerador();
    expect(await criarIdentidade(id, g.fn as never)).toEqual(['perfil', 'banner']);
    expect(g.chamadas.map((c) => c.aspecto)).toEqual(['1:1', '16:9']);
    expect(g.chamadas[0].prompt).toContain('apocalipse zumbi');
    const { rows } = await pool.query(`SELECT kind, storage_key FROM channel_branding WHERE channel_id = $1 ORDER BY kind`, [id]);
    expect(rows.map((r) => r.kind)).toEqual(['banner', 'perfil']);
    expect((await pool.query(`SELECT tier FROM storage_objects WHERE key = $1`, [rows[0].storage_key])).rows[0].tier).toBe('manifest');
    expect((await pool.query(`SELECT sum(qty)::int AS n FROM cost_entries WHERE channel_id = $1 AND kind = 'imagem'`, [id])).rows[0].n).toBe(2);
    const v = await verIdentidade(id);
    expect(v.perfil?.url).toContain('X-Amz-Signature=');
    expect(v.banner?.url).toContain('X-Amz-Signature=');
  });

  it('refazer só o banner: a mais nova vale e a antiga fica no histórico', async () => {
    const id = await canal();
    await criarIdentidade(id, gerador().fn as never);
    await new Promise((r) => setTimeout(r, 15));
    await criarIdentidade(id, gerador().fn as never, ['banner']);
    expect((await pool.query(`SELECT count(*)::int AS n FROM channel_branding WHERE channel_id = $1 AND kind = 'banner'`, [id])).rows[0].n).toBe(2);
    expect((await pool.query(`SELECT count(*)::int AS n FROM channel_branding WHERE channel_id = $1 AND kind = 'perfil'`, [id])).rows[0].n).toBe(1);
  });

  it('canal inexistente e kill switch dão erro claro', async () => {
    await expect(criarIdentidade('00000000-0000-0000-0000-000000000000', gerador().fn as never)).rejects.toBeInstanceOf(IdentidadeError);
    await pool.query(`UPDATE settings SET value = 'true'::jsonb WHERE key = 'kill_switch'`);
    try {
      await expect(criarIdentidade(await canal(), gerador().fn as never)).rejects.toThrow(/kill switch/);
    } finally {
      await pool.query(`UPDATE settings SET value = 'false'::jsonb WHERE key = 'kill_switch'`);
    }
  });

  it('em segundo plano: estado vai de gerando para ok; falha vira "erro" com o motivo e não duplica', async () => {
    const id = await canal();
    let solta!: () => void;
    const espera = new Promise<void>((r) => { solta = r; });
    const lento = async () => { await espera; return { bytes: Buffer.from('x'), mime: 'image/png' }; };
    const p = iniciarIdentidade(id, lento as never);
    expect(estadoDe(id)?.estado).toBe('gerando');
    void iniciarIdentidade(id, lento as never); // segunda chamada enquanto gera: ignorada
    solta();
    await p;
    expect(estadoDe(id)?.estado).toBe('ok');
    expect((await pool.query(`SELECT count(*)::int AS n FROM channel_branding WHERE channel_id = $1`, [id])).rows[0].n).toBe(2);

    const id2 = await canal();
    await iniciarIdentidade(id2, (async () => { throw new Error('img 403: chave bloqueada'); }) as never);
    expect(estadoDe(id2)).toMatchObject({ estado: 'erro', erro: expect.stringContaining('chave bloqueada') });
    expect((await verIdentidade(id2)).erro).toContain('chave bloqueada');
  });
});
