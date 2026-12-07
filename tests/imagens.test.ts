// Imagens: roteiro -> cenas -> gerador (falso) -> storage (falso) -> assets em ordem.
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL;

import { pool } from '../server/factory/db.ts';
import { cenasDoRoteiro, ilustrarVideo, lerRespostaGemini, promptDaCena, MAX_CENAS } from '../server/factory/imagens.ts';
import { ilustrar } from '../server/factory/routes-rules.ts';

describe('cenas e resposta do Gemini', () => {
  it('roteiro curto = 1 cena; roteiro enorme é limitado', () => {
    expect(cenasDoRoteiro('Uma frase curta mas com mais de vinte caracteres.')).toHaveLength(1);
    expect(cenasDoRoteiro('Frase do roteiro de teste. '.repeat(3000)).length).toBeLessThanOrEqual(MAX_CENAS);
  });
  it('prompt traz estilo, cena e as proibições', () => {
    const p = promptDaCena('estilo X', 'a  cena\ncom   espaços');
    expect(p).toContain('estilo X');
    expect(p).toContain('a cena com espaços');
    expect(p).toMatch(/Sem texto/);
  });
  it('lê inlineData (camelCase e snake_case) e explica o bloqueio', () => {
    const b64 = Buffer.from('PNGDATA').toString('base64');
    expect(lerRespostaGemini({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/jpeg', data: b64 } }] } }] })).toMatchObject({ mime: 'image/jpeg' });
    expect(lerRespostaGemini({ candidates: [{ content: { parts: [{ inline_data: { mime_type: 'image/png', data: b64 } }] } }] }).bytes.toString()).toBe('PNGDATA');
    expect(() => lerRespostaGemini({ promptFeedback: { blockReason: 'SAFETY' } })).toThrow(/SAFETY/);
    expect(() => lerRespostaGemini({})).toThrow(/sem imagem/);
  });
});

describe.skipIf(!DB)('ilustrarVideo', () => {
  let srv: Server;
  beforeAll(async () => {
    srv = createServer((req, res) => { req.resume(); req.on('end', () => res.end()); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    vi.stubEnv('R2_ENDPOINT', `http://127.0.0.1:${(srv.address() as { port: number }).port}`);
    vi.stubEnv('R2_BUCKET', 'fabrica');
    vi.stubEnv('R2_ACCESS_KEY', 'AKIDEXAMPLE');
    vi.stubEnv('R2_SECRET_KEY', 'segredo');
  });
  afterAll(async () => { srv?.close(); vi.unstubAllEnvs(); await pool.end(); });

  const roteiro = (n: number, t = 'Frase') => Array.from({ length: n }, (_, i) => `${t} número ${i} do roteiro de teste, com algum conteúdo. `.repeat(10)).join('\n\n');
  async function cenario(texto: string | null) {
    const ch = (await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('img') RETURNING id`)).rows[0].id;
    const video = (await pool.query<{ id: string }>(`INSERT INTO videos (channel_id, title, state, synthetic) VALUES ($1,'v','assets',false) RETURNING id`, [ch])).rows[0].id;
    if (texto !== null) await pool.query(`INSERT INTO scripts (video_id, version, texto) VALUES ($1,1,$2)`, [video, texto]);
    return video;
  }
  const falso = () => {
    const prompts: string[] = [];
    return { prompts, fn: async (p: string) => { prompts.push(p); return { bytes: Buffer.from(`img${prompts.length}`), mime: 'image/png' }; } };
  };
  const ordem = async (video: string) =>
    (await pool.query<{ storage_key: string }>(`SELECT storage_key FROM assets WHERE video_id = $1 AND role = 'imagem' ORDER BY fetched_at, id`, [video])).rows.map((r) => r.storage_key);

  it('gera uma imagem por cena, com licença, custo, em ordem, e marca como sintético', async () => {
    const v = await cenario(roteiro(4));
    const g = falso();
    const r = await ilustrarVideo(v, g.fn);
    expect(r.cenas).toBeGreaterThanOrEqual(3);
    expect(r).toMatchObject({ geradas: r.cenas, reaproveitadas: 0 });
    expect(g.prompts).toHaveLength(r.cenas);
    expect((await ordem(v))).toHaveLength(r.cenas);
    expect((await pool.query(`SELECT count(*)::int AS n FROM asset_licenses WHERE asset_id = ANY($1::uuid[])`, [r.assetIds])).rows[0].n).toBe(r.cenas);
    expect((await pool.query(`SELECT sum(qty)::int AS n FROM cost_entries WHERE video_id = $1 AND kind = 'imagem'`, [v])).rows[0].n).toBe(r.cenas);
    expect((await pool.query(`SELECT synthetic FROM videos WHERE id = $1`, [v])).rows[0].synthetic).toBe(true);
  });

  it('repetir não gera de novo', async () => {
    const v = await cenario(roteiro(3));
    const g = falso();
    const a = await ilustrarVideo(v, g.fn);
    const b = await ilustrarVideo(v, g.fn);
    expect(b).toMatchObject({ geradas: 0, reaproveitadas: a.cenas });
    expect(g.prompts).toHaveLength(a.cenas);
  });

  it('roteiro alterado: só a cena nova é gerada, a que saiu some e a ordem acompanha o roteiro', async () => {
    const v = await cenario(roteiro(3));
    const g = falso();
    const a = await ilustrarVideo(v, g.fn);
    const antes = await ordem(v);
    const txt = roteiro(3).replace('Frase número 1 ', 'Mudou número 1 ');
    await pool.query(`INSERT INTO scripts (video_id, version, texto) VALUES ($1,2,$2)`, [v, txt]);
    const b = await ilustrarVideo(v, g.fn);
    expect(b.geradas).toBeGreaterThanOrEqual(1);
    expect(b.geradas).toBeLessThan(a.cenas);
    const depois = await ordem(v);
    expect(depois).toHaveLength(b.cenas);
    expect(depois[0]).toBe(antes[0]); // primeira cena igual: mesmo arquivo, mesma posição
    expect(depois.length === new Set(depois).size).toBe(true);
  });

  it('falha no meio: o que já saiu fica guardado e a próxima tentativa continua dali', async () => {
    const v = await cenario(roteiro(4));
    let n = 0;
    const ruim = async (p: string) => { if (++n === 3) throw new Error('img 500: x'); return { bytes: Buffer.from(p.slice(0, 10) + n), mime: 'image/png' }; };
    await expect(ilustrarVideo(v, ruim)).rejects.toThrow(/img 500/);
    expect(await ordem(v)).toHaveLength(2);
    const g = falso();
    const r = await ilustrarVideo(v, g.fn);
    expect(r.reaproveitadas).toBe(2);
    expect(r.geradas).toBe(r.cenas - 2);
  });

  it('sem roteiro: INVALID; vídeo inexistente 404; outro canal 403', async () => {
    await expect(ilustrarVideo(await cenario(null), falso().fn)).rejects.toMatchObject({ code: 'INVALID' });
    expect((await ilustrar('00000000-0000-4000-8000-000000000000')).status).toBe(404);
    const v = await cenario(roteiro(1));
    expect((await ilustrar(v, { tokenId: 't', scopes: ['write'], channelId: '00000000-0000-4000-8000-000000000001' })).status).toBe(403);
  });

  it('a migração 013 aceita o custo "imagem"', async () => {
    await expect(pool.query(`INSERT INTO cost_entries (kind, qty, unit_cents) VALUES ('imagem', 1, 4)`)).resolves.toBeTruthy();
    await expect(pool.query(`INSERT INTO cost_entries (kind, qty, unit_cents) VALUES ('invalido', 1, 4)`)).rejects.toThrow();
  });
});
