// Botões do painel: rotas /api/painel/* (senha de administrador) e as ações por trás.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL;

import { startServer, type RunningServer } from '../server/app.ts';
import { pool } from '../server/factory/db.ts';
import { TOKEN_HEADER } from '../shared/protocol.ts';
import { rawRequest } from './helpers/http.ts';

const ADMIN = 'a'.repeat(48);

describe.skipIf(!DB)('/api/painel', () => {
  let srv: RunningServer;
  beforeAll(async () => { srv = await startServer({ port: 0, token: ADMIN, staticDir: null, quiet: true }); });
  afterAll(async () => { await srv.close(); await pool.end(); });

  const call = (method: string, path: string, body?: unknown, senha: string | null = ADMIN) =>
    rawRequest(srv.port, {
      method, path,
      headers: { 'content-type': 'application/json', ...(senha ? { [TOKEN_HEADER]: senha } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const json = (r: { json: <X>() => X }) => r.json<Record<string, any>>(); // eslint-disable-line @typescript-eslint/no-explicit-any

  it('sem senha ou com senha errada: 401', async () => {
    expect((await call('GET', '/api/painel/producao', undefined, null)).status).toBe(401);
    expect((await call('GET', '/api/painel/producao', undefined, 'b'.repeat(48))).status).toBe(401);
  });

  it('cria canal (idempotente pelo nome) e valida o ID da voz', async () => {
    const nome = `Canal ${crypto.randomUUID().slice(0, 8)}`;
    expect((await call('POST', '/api/painel/canais', { nome, vozId: 'abc' })).status).toBe(422);
    expect(json((await call('POST', '/api/painel/canais', { nome: 'x', vozId: 'abcdefghij' }))).erro.code).toBe('INVALID');
    const a = await call('POST', '/api/painel/canais', { nome, vozId: 'abcdefghij' });
    expect(a.status).toBe(201);
    const b = await call('POST', '/api/painel/canais', { nome: nome.toUpperCase(), vozId: 'trocadavoz1' });
    expect(json(b).id).toBe(json(a).id);
    expect((await pool.query(`SELECT voice_id FROM voice_profiles WHERE channel_id = $1`, [json(a).id])).rows[0].voice_id).toBe('trocadavoz1');
  });

  it('canal novo chama a Modelagem (uma vez, do zero ou importado); sem IA, ninguém começa', async () => {
    const { criarCanal } = await import('../server/factory/painel.ts');
    const corpo = (r: { body: unknown }) => r.body as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const chamadas: string[] = [];
    const equipe = { modelagem: (id: string) => { chamadas.push(`modelagem:${id}`); } };
    const sufixo = crypto.randomUUID().slice(0, 8);
    vi.stubEnv('ANTHROPIC_API_KEY', 'x');
    vi.stubEnv('GEMINI_API_KEY', 'y');
    const a = await criarCanal({ nome: `Zumbi ${sufixo}`, vozId: 'abcdefghij', nicho: 'apocalipse', minutos: 20, vozEstilo: 'homem calmo' }, equipe);
    expect(corpo(a)).toMatchObject({ modelagem: 'iniciada', vozOk: true });
    expect(chamadas).toEqual([`modelagem:${corpo(a).id}`]);
    const linha = (await pool.query(`SELECT niche, minutos::float8 AS minutos, voz_estilo FROM channels WHERE id = $1`, [corpo(a).id])).rows[0];
    expect(linha).toMatchObject({ niche: 'apocalipse', minutos: 20, voz_estilo: 'homem calmo' });

    // teste curto: 20 segundos vira 0,333 minuto; abaixo de 5 s é recusado
    const curto = await criarCanal({ nome: `Curto ${sufixo}`, segundos: 20 }, equipe);
    expect((await pool.query(`SELECT minutos::float8 AS m FROM channels WHERE id = $1`, [corpo(curto).id])).rows[0].m).toBeCloseTo(0.333, 3);
    expect((await criarCanal({ nome: `Curtissimo ${sufixo}`, segundos: 2 }, equipe)).status).toBe(422);

    // mesmo nome de novo: já existia, ninguém recomeça
    const b = await criarCanal({ nome: `Zumbi ${sufixo}`, vozId: 'abcdefghij' }, equipe);
    expect(corpo(b)).toMatchObject({ modelagem: 'ja_existia' });
    expect(chamadas).toHaveLength(2);

    const c = await criarCanal({ nome: `Importado ${sufixo}`, origem: 'importado' }, equipe);
    expect(corpo(c)).toMatchObject({ modelagem: 'iniciada' });
    expect(chamadas).toHaveLength(3);

    vi.stubEnv('ANTHROPIC_API_KEY', '');
    vi.stubEnv('GEMINI_API_KEY', '');
    const d = await criarCanal({ nome: `Sem chave ${sufixo}` }, equipe);
    expect(corpo(d)).toMatchObject({ modelagem: 'sem_ia' });
    expect(chamadas).toHaveLength(3);
    vi.unstubAllEnvs();
  });

  it('canal sem voz: cria no servidor e a voz vem depois pelo mesmo nome', async () => {
    const nome = `Sem voz ${crypto.randomUUID().slice(0, 8)}`;
    const a = await call('POST', '/api/painel/canais', { nome });
    expect(a.status).toBe(201);
    expect(json(a).vozOk).toBe(false);
    expect((await pool.query(`SELECT 1 FROM voice_profiles WHERE channel_id = $1`, [json(a).id])).rowCount).toBe(0);
    const b = await call('POST', '/api/painel/canais', { nome, vozId: 'vozdepois1' });
    expect(json(b)).toMatchObject({ id: json(a).id, vozOk: true });
  });

  it('cria vídeo com roteiro, template padrão e voz; lista; ações com regra de estado', async () => {
    const canal = json(await call('POST', '/api/painel/canais', { nome: `Canal ${crypto.randomUUID().slice(0, 8)}`, vozId: 'abcdefghij' })).id;
    expect((await call('POST', '/api/painel/videos', { canalId: canal, titulo: 'ab', roteiro: 'x' })).status).toBe(422);
    expect((await call('POST', '/api/painel/videos', { canalId: crypto.randomUUID(), titulo: 'Título ok', roteiro: 'r'.repeat(40) })).status).toBe(422);

    const v = await call('POST', '/api/painel/videos', { canalId: canal, titulo: 'Meu vídeo', roteiro: 'Roteiro de teste com bastante texto. '.repeat(3) });
    expect(v.status).toBe(201);
    const id = json(v).id;
    const row = (await pool.query(`SELECT state, template_id, voice_profile_id FROM videos WHERE id = $1`, [id])).rows[0];
    expect(row.state).toBe('roteiro');
    expect(row.template_id && row.voice_profile_id).toBeTruthy();

    const l = json(await call('GET', '/api/painel/producao'));
    expect(l.canais.some((c: { id: string; voz_ok: boolean }) => c.id === canal && c.voz_ok)).toBe(true);
    expect(l.videos.find((x: { id: string }) => x.id === id)).toMatchObject({ titulo: 'Meu vídeo', estado: 'roteiro', producao: null });

    // fora do estado certo: recusa com motivo, sem estourar
    const ap = await call('POST', `/api/painel/videos/${id}/aprovar`);
    expect(ap.status).toBe(409);
    expect(json(ap).erro.detail).toMatch(/aprovar/);
    const au = await call('POST', `/api/painel/videos/${id}/auditar`);
    expect(au.status).toBe(409);
    expect((await call('POST', `/api/painel/videos/${crypto.randomUUID()}/produzir`)).status).toBe(404);
    expect((await call('POST', '/api/painel/videos/nao-e-id/produzir')).status).toBe(404);
    expect((await call('POST', `/api/painel/videos/${id}/apagar`)).status).toBe(404);
  });

  it('produzir devolve 202; sem as chaves a produção falha com o motivo e aparece na lista', async () => {
    const canal = json(await call('POST', '/api/painel/canais', { nome: `Canal ${crypto.randomUUID().slice(0, 8)}`, vozId: 'abcdefghij' })).id;
    const id = json(await call('POST', '/api/painel/videos', { canalId: canal, titulo: 'Produzir', roteiro: 'Roteiro de teste com bastante texto. '.repeat(3) })).id;
    const p = await call('POST', `/api/painel/videos/${id}/produzir`);
    expect(p.status).toBe(202);
    let prod: { status: string; erro: string | null } | null = null;
    for (let n = 0; n < 50; n++) {
      prod = json(await call('GET', '/api/painel/producao')).videos.find((x: { id: string }) => x.id === id).producao;
      if (prod && prod.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(prod?.status).toBe('failed');
    expect(prod?.erro).toMatch(/^narracao:/);
  });
});

describe('/api/painel sem banco', () => {
  it('503 com a senha certa', async () => {
    vi.stubEnv('DATABASE_URL', '');
    const srv = await startServer({ port: 0, token: ADMIN, staticDir: null, quiet: true });
    try {
      const r = await rawRequest(srv.port, { path: '/api/painel/producao', headers: { [TOKEN_HEADER]: ADMIN } });
      expect(r.status).toBe(503);
    } finally {
      await srv.close();
      vi.unstubAllEnvs();
    }
  });
});
