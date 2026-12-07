// Pauta, capítulos, metadados do Publicador e invalidação ao editar (modelo falso).
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL;

import { montar, gerarParaVideo } from '../server/factory/capitulos.ts';
import { f } from '../server/factory/http-kit.ts';
import { validarMetadados, prepararMetadados } from '../server/factory/metadados.ts';
import { pool, semInvalidar } from '../server/factory/db.ts';
import { criarPauta, editarVideo } from '../server/factory/routes-pauta.ts';
import type { Auth } from '../server/factory/http-kit.ts';

const ROTEIRO = [
  'Constantinopla resistiu mil anos atras de muralhas que ninguem vencia. [CENA: muralhas de Teodosio]',
  'O sultao tinha um plano diferente e uma arma nova. [CENA: o canhao de Urbano]',
  'A cidade caiu em 1453 depois de 53 dias de cerco. [CENA: a queda]',
].join('\n\n');

describe('capítulos', () => {
  it('vídeo curto não ganha capítulos; marcadores viram capítulos com tempo', () => {
    expect(montar(ROTEIRO, 120)).toEqual([]);
    const c = montar(ROTEIRO, 400);
    expect(c[0]).toBe('00:00 Introducao');
    expect(c).toHaveLength(4);
    expect(c[1]).toMatch(/^01:40 muralhas/);
  });
  it('sem marcadores, divide por parágrafos', () => {
    const r = 'Primeiro paragrafo bem longo para virar capitulo. Segunda frase.\n\nSegundo paragrafo tambem comprido o bastante.\n\nTerceiro paragrafo igualmente comprido aqui.';
    expect(montar(r, 300)).toHaveLength(4);
  });
});

describe('f.tags', () => {
  it('aceita texto ou lista, normaliza e valida', () => {
    expect(f.tags()('A, b ,C')).toEqual({ v: ['a', 'b', 'c'] });
    expect(f.tags()(['X', 'y'])).toEqual({ v: ['x', 'y'] });
    expect(f.tags()('a, A')).toHaveProperty('err');
    expect(f.tags(2)('a,b,c')).toHaveProperty('err');
    expect(f.tags()(5)).toHaveProperty('err');
  });
});

describe('validarMetadados', () => {
  const ok = {
    titulo: 'Constantinopla: o cerco que mudou a guerra',
    descricao: 'Primeiro paragrafo com a promessa do video aqui.\n\nSegundo paragrafo com o contexto da historia.\n\nTerceiro paragrafo com fontes e creditos.',
    tags: ['historia', 'bizancio', 'cerco', 'otomanos', 'idade media', 'guerra', 'canhao', 'imperio'],
  };
  it('passa o caso bom e pega título/tags/descrição ruins', () => {
    expect(validarMetadados(ok, 'Constantinopla')).toEqual([]);
    const p = validarMetadados({ ...ok, titulo: 'O CERCO QUE MUDOU TUDO', tags: ['a', 'a'], descricao: 'curta' }, 'Constantinopla').map((x) => x.motivo);
    expect(p).toEqual(expect.arrayContaining(['caixa alta', 'palavra-chave fora das 5 primeiras', 'menos de 3 paragrafos', 'sem bloco de fontes', 'menos de 8', 'tag repetida']));
  });
});

describe.skipIf(!DB)('banco', () => {
  const canais: string[] = [];
  async function novoCanal() {
    const { rows } = await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('t-pauta') RETURNING id`);
    canais.push(rows[0].id);
    return rows[0].id;
  }
  const auth = (canal: string): Auth => ({ tokenId: 't', scopes: ['read', 'write', 'publish', 'admin'], channelId: canal });
  afterAll(async () => {
    if (!canais.length) return;
    await pool.query(`DELETE FROM videos WHERE channel_id = ANY($1)`, [canais]);
    await pool.query(`DELETE FROM api_events WHERE channel_id = ANY($1)`, [canais]);
    await pool.query(`DELETE FROM channels WHERE id = ANY($1)`, [canais]);
  });

  const pautaOk = { tema: 'A queda de Constantinopla', nicho: 'Historia', palavra_chave: 'Constantinopla', angulos: ['canhao de Urbano e a nova guerra', 'rota do comercio e o cerco', 'a ultima muralha de Teodosio'], escolhido: 1, justificativa: 'Demanda alta de busca e poucos concorrentes recentes no tema.', risco: 'baixo', pendencias: [] };

  it('criarPauta cria vídeo em pauta, guarda ângulos e define o nicho do canal', async () => {
    const canal = await novoCanal();
    const r = await criarPauta(canal, { url: new URL('http://x/'), body: { pedido: 'um tema de historia' }, headers: new Headers() }, auth(canal), async () => JSON.stringify(pautaOk));
    expect(r.status).toBe(201);
    const id = (r.body as { videoId: string }).videoId;
    const { rows } = await pool.query(`SELECT state, niche, angulos FROM videos WHERE id = $1`, [id]);
    expect(rows[0]).toMatchObject({ state: 'pauta', niche: 'historia' });
    expect(rows[0].angulos.palavra_chave).toBe('Constantinopla');
    expect((await pool.query(`SELECT niche FROM channels WHERE id = $1`, [canal])).rows[0].niche).toBe('historia');
  });

  it('tema de risco alto não cria vídeo; token de outro canal é recusado', async () => {
    const canal = await novoCanal();
    const ctx = { url: new URL('http://x/'), body: { pedido: 'tema polemico' }, headers: new Headers() };
    const r = await criarPauta(canal, ctx, auth(canal), async () => JSON.stringify({ ...pautaOk, risco: 'alto' }));
    expect(r.status).toBe(409);
    expect((await pool.query(`SELECT 1 FROM videos WHERE channel_id = $1`, [canal])).rowCount).toBe(0);
    expect((await criarPauta(canal, ctx, auth(await novoCanal()))).status).toBe(403);
  });

  async function videoAprovado(canal: string) {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO videos (channel_id, title, niche, state, description, tags, language, source_url, duration_sec)
       VALUES ($1,'titulo provisorio','constantinopla','revisao','d','{}','pt-BR','https://fonte.example/x', 400) RETURNING id`, [canal]);
    await pool.query(`INSERT INTO scripts (video_id, version, texto) VALUES ($1,1,$2)`, [rows[0].id, ROTEIRO]);
    return rows[0].id;
  }

  it('prepararMetadados grava versão, marca ok, usa capítulos; editar invalida; semInvalidar preserva', async () => {
    const canal = await novoCanal();
    const v = await videoAprovado(canal);
    expect(await gerarParaVideo(v)).toHaveLength(4);

    const saida = {
      titulo: 'Constantinopla: o cerco que mudou a guerra',
      descricao: 'Em 1453 uma cidade de mil anos caiu em 53 dias, e a razao esta num canhao.\n\nO contexto e a rota do comercio, as muralhas de Teodosio e o plano do sultao.\n\nFontes e creditos no final da descricao deste video.',
      tags: ['historia', 'bizancio', 'cerco', 'otomanos', 'idade media', 'guerra', 'canhao', 'imperio'],
      capitulos: [], score: 9, pendencias: [],
    };
    const r = await prepararMetadados(v, canal, async () => JSON.stringify(saida));
    expect(r.ok).toBe(true);
    const row = (await pool.query(`SELECT metadata_ok, metadata_hash, description FROM videos WHERE id = $1`, [v])).rows[0];
    expect(row.metadata_ok).toBe(true);
    expect(row.metadata_hash).toHaveLength(64);
    expect(row.description).toContain('Capitulos:\n00:00 Introducao');
    expect((await pool.query(`SELECT valido FROM metadata_versions WHERE video_id = $1`, [v])).rows[0].valido).toBe(true);

    // editar título invalida (gatilho)
    const e = await editarVideo(canal, v, { url: new URL('http://x/'), body: { titulo: 'Constantinopla caiu de verdade' }, headers: new Headers() }, auth(canal));
    expect(e.status).toBe(200);
    expect((e.body as { metadata_ok: boolean }).metadata_ok).toBe(false);

    // normalização em massa com a guarda: não invalida
    await pool.query(`UPDATE videos SET metadata_ok = true WHERE id = $1`, [v]);
    await semInvalidar((c) => c.query(`UPDATE videos SET title = 'Constantinopla caiu mesmo' WHERE id = $1`, [v]));
    expect((await pool.query(`SELECT metadata_ok FROM videos WHERE id = $1`, [v])).rows[0].metadata_ok).toBe(true);
    // e depois da guarda o gatilho volta a valer
    await pool.query(`UPDATE videos SET title = 'Constantinopla caiu outra vez' WHERE id = $1`, [v]);
    expect((await pool.query(`SELECT metadata_ok FROM videos WHERE id = $1`, [v])).rows[0].metadata_ok).toBe(false);
  });

  it('editar: corpo vazio, campo desconhecido e vídeo de outro canal', async () => {
    const canal = await novoCanal();
    const v = await videoAprovado(canal);
    const ctx = (body: Record<string, unknown>) => ({ url: new URL('http://x/'), body, headers: new Headers() });
    expect((await editarVideo(canal, v, ctx({}), auth(canal))).status).toBeGreaterThanOrEqual(400);
    expect((await editarVideo(canal, v, ctx({ foo: 1 }), auth(canal))).status).toBe(422);
    expect((await editarVideo(await novoCanal(), v, ctx({ tags: 'a,b' }), auth(canal))).status).toBe(403);
    const outro = await novoCanal();
    expect((await editarVideo(outro, v, ctx({ nicho: 'novo nicho' }), auth(outro))).status).toBe(404);
  });
});
