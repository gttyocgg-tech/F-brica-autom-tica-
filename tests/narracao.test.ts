// Narração: roteiro -> TTS (falso) -> storage (falso) -> asset de áudio.
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL;

import { pool } from '../server/factory/db.ts';
import { dividirTexto, narrarVideo, NarracaoError, MAX_TRECHO } from '../server/factory/narracao.ts';
import { narrar } from '../server/factory/routes-rules.ts';
import { setVoice } from '../server/factory/voices.ts';

describe('dividirTexto', () => {
  it('respeita o limite e não perde texto', () => {
    const frase = 'Esta é uma frase de teste com tamanho razoável. ';
    const texto = frase.repeat(200);
    const partes = dividirTexto(texto, 500);
    expect(partes.length).toBeGreaterThan(5);
    expect(partes.every((p) => p.length <= 500)).toBe(true);
    expect(partes.join(' ').replace(/\s+/g, ' ')).toBe(texto.trim().replace(/\s+/g, ' '));
  });
  it('prefere cortar no fim de frase', () => {
    const p = dividirTexto('Primeira frase aqui. Segunda frase aqui. Terceira frase aqui.', 30);
    expect(p[0]).toBe('Primeira frase aqui.');
  });
  it('texto sem espaços ainda é cortado', () => {
    expect(dividirTexto('a'.repeat(1000), 400).map((p) => p.length)).toEqual([400, 400, 200]);
  });
  it('texto curto vira um trecho só', () => {
    expect(dividirTexto('oi', MAX_TRECHO)).toEqual(['oi']);
  });
});

describe.skipIf(!DB)('narrarVideo', () => {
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

  async function cenario(opts: { roteiro?: string | null; voz?: boolean; provider?: string } = {}) {
    const ch = (await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('nar') RETURNING id`)).rows[0].id;
    const video = (await pool.query<{ id: string }>(`INSERT INTO videos (channel_id, title, state) VALUES ($1,'v','assets') RETURNING id`, [ch])).rows[0].id;
    if (opts.roteiro !== null) await pool.query(`INSERT INTO scripts (video_id, version, texto) VALUES ($1,1,$2)`, [video, opts.roteiro ?? 'Era uma vez um canal escuro. '.repeat(10)]);
    if (opts.voz !== false) await setVoice(ch, { provider: opts.provider ?? 'elevenlabs', voiceId: 'voz1', rate: 1, pitch: 0, breathMs: 100 });
    return { ch, video };
  }
  const falso = () => {
    const chamadas: string[] = [];
    const fn = async (_v: string, t: string) => { chamadas.push(t); return Buffer.from(`mp3:${t.length}`); };
    return { fn, chamadas };
  };

  it('sintetiza, guarda no storage, cria asset de áudio com licença própria e custo', async () => {
    const c = await cenario();
    const s = falso();
    puts = [];
    const r = await narrarVideo(c.video, s.fn);
    expect(r).toMatchObject({ reaproveitada: false, trechos: 1 });
    expect(puts).toEqual([`/fabrica/${r.key}`]);
    expect(s.chamadas).toHaveLength(1);
    const a = (await pool.query(`SELECT role, storage_key FROM assets WHERE id = $1`, [r.assetId])).rows[0];
    expect(a).toEqual({ role: 'audio', storage_key: r.key });
    expect((await pool.query(`SELECT license FROM asset_licenses WHERE asset_id = $1`, [r.assetId])).rows[0].license).toBe('own');
    expect((await pool.query(`SELECT qty FROM cost_entries WHERE video_id = $1 AND kind = 'tts_char'`, [c.video])).rows[0].qty).toBeTruthy();
  });

  it('repetir com o mesmo texto e voz não gasta de novo', async () => {
    const c = await cenario();
    const s = falso();
    await narrarVideo(c.video, s.fn);
    const r2 = await narrarVideo(c.video, s.fn);
    expect(r2.reaproveitada).toBe(true);
    expect(s.chamadas).toHaveLength(1);
  });

  it('roteiro novo troca a narração (um só áudio por vídeo)', async () => {
    const c = await cenario();
    const s = falso();
    await narrarVideo(c.video, s.fn);
    await pool.query(`INSERT INTO scripts (video_id, version, texto) VALUES ($1,2,$2)`, [c.video, 'Outro roteiro completamente diferente do primeiro. '.repeat(5)]);
    await narrarVideo(c.video, s.fn);
    expect((await pool.query(`SELECT count(*)::int AS n FROM assets WHERE video_id = $1 AND role = 'audio'`, [c.video])).rows[0].n).toBe(1);
  });

  it('roteiro longo vira vários trechos', async () => {
    const c = await cenario({ roteiro: 'Frase de teste do roteiro. '.repeat(400) });
    const r = await narrarVideo(c.video, falso().fn);
    expect(r.trechos).toBeGreaterThan(3);
  });

  it('recusa sem roteiro, sem voz, sem nenhuma API de narração e roteiro curto', async () => {
    const msg = async (p: Promise<unknown>) => (await p.catch((e: Error) => e)) as NarracaoError;
    expect((await msg(narrarVideo((await cenario({ roteiro: null })).video, falso().fn))).message).toMatch(/sem roteiro/);
    expect((await msg(narrarVideo((await cenario({ voz: false })).video, falso().fn))).message).toMatch(/perfil de voz/);
    expect((await msg(narrarVideo((await cenario({ provider: 'outro' })).video))).message).toMatch(/nenhuma API de narração/);
    expect((await msg(narrarVideo((await cenario({ roteiro: 'curto' })).video, falso().fn))).code).toBe('INVALID');
  });

  it('falha do provedor não deixa asset pela metade', async () => {
    const c = await cenario();
    await expect(narrarVideo(c.video, async () => { throw new Error('tts 500: x'); })).rejects.toThrow(/tts 500/);
    expect((await pool.query(`SELECT 1 FROM assets WHERE video_id = $1`, [c.video])).rowCount).toBe(0);
  });

  it('rota: vídeo inexistente 404; token de outro canal 403', async () => {
    expect((await narrar('00000000-0000-4000-8000-000000000000')).status).toBe(404);
    const c = await cenario();
    const r = await narrar(c.video, { tokenId: 't', scopes: ['write'], channelId: '00000000-0000-4000-8000-000000000001' });
    expect(r.status).toBe(403);
  });
});
