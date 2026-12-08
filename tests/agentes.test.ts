// Conversa com os agentes: ideias do Pauteiro, links do YouTube, criar vídeos, roteiro. LLM e oEmbed falsos.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
  delete process.env.GEMINI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
});
const DB = process.env.TEST_DATABASE_URL;

import { startServer, type RunningServer } from '../server/app.ts';
import { pool } from '../server/factory/db.ts';
import { setVoice } from '../server/factory/voices.ts';
import { LlmError, lerJson, normalizar, provedor, type Llm } from '../server/factory/llm.ts';
import { conversa, criarVideosDeIdeias, enviar, escreverRoteiro, linksDoTexto, marcarIdeia } from '../server/factory/agentes.ts';
import { TOKEN_HEADER } from '../shared/protocol.ts';
import { rawRequest } from './helpers/http.ts';

describe('llm: utilidades', () => {
  it('lerJson tira cerca e texto em volta', () => {
    expect(lerJson('claro:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(() => lerJson('sem json')).toThrow(LlmError);
    expect(() => lerJson('{quebrado')).toThrow(LlmError);
  });
  it('normalizar junta falas seguidas e começa pelo usuário', () => {
    expect(normalizar([{ role: 'model', text: 'oi' }, { role: 'user', text: 'a' }, { role: 'user', text: 'b' }, { role: 'model', text: ' ' }])).toEqual([{ role: 'user', text: 'a\n\nb' }]);
  });
  it('sem chave nenhuma: provedor nulo', async () => expect(await provedor()).toBeNull());
  it('acha links do YouTube', () => {
    expect(linksDoTexto('olha https://www.youtube.com/watch?v=abcdefghijk&t=3 e https://youtu.be/abcdefghijk e https://exemplo.com/x')).toEqual([
      'https://www.youtube.com/watch?v=abcdefghijk&t=3', 'https://youtu.be/abcdefghijk']);
  });
});

describe.skipIf(!DB)('agentes', () => {
  const ADMIN = 'a'.repeat(48);
  let srv: RunningServer;
  beforeAll(async () => { srv = await startServer({ port: 0, token: ADMIN, staticDir: null, quiet: true }); });
  afterAll(async () => { await srv.close(); await pool.end(); });

  const canal = async (voz = true) => {
    const id = (await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('Canal Ag') RETURNING id`)).rows[0].id;
    if (voz) await setVoice(id, { provider: 'elevenlabs', voiceId: 'abcdefghij', rate: 1, pitch: 0, breathMs: 100 });
    return id;
  };
  const dezIdeias = (prefixo = 'Ideia'): Llm => async () =>
    JSON.stringify({ comentario: 'Seguem as ideias.', ideias: Array.from({ length: 12 }, (_, i) => ({ titulo: `${prefixo} ${i + 1}`, gancho: `gancho ${i + 1}` })) });
  const titular = async () => 'Título do oEmbed';

  it('Pauteiro: toda mensagem devolve 10 ideias novas; as já propostas e as descartadas entram na lista do que evitar', async () => {
    const c = await canal();
    const r1 = await enviar(c, 'pauteiro', 'quero ideias de guerras', { llm: dezIdeias('A') });
    expect(r1.resposta.meta.ideaIds).toHaveLength(10);
    const { ideias } = await conversa(c, 'pauteiro');
    expect(ideias).toHaveLength(10);
    expect(ideias.every((i: { status: string }) => i.status === 'proposta')).toBe(true);

    await marcarIdeia(ideias[0].id, 'rejeitada');
    let visto = '';
    const espia: Llm = async (system, msgs, o) => { visto = system; return dezIdeias('B')(system, msgs, o); };
    const r2 = await enviar(c, 'pauteiro', 'mais', { llm: espia });
    expect(r2.resposta.meta.ideaIds).toHaveLength(10);
    expect(visto).toContain('- A 1 (o usuário não gostou)');
    expect(visto).toContain('- A 2');
    expect((await conversa(c, 'pauteiro')).ideias).toHaveLength(19); // a descartada some da lista
  });

  it('ideia repetida pelo modelo é ignorada; menos de 3 válidas vira aviso (e a fala do usuário fica guardada)', async () => {
    const c = await canal();
    await enviar(c, 'pauteiro', 'oi', { llm: dezIdeias('Z') });
    const r = await enviar(c, 'pauteiro', 'mais', { llm: dezIdeias('Z') }); // tudo repetido
    expect(r.resposta.text).toMatch(/Não consegui responder/);
    const { mensagens } = await conversa(c, 'pauteiro');
    expect(mensagens.at(-2).text).toBe('mais');
  });

  it('sem chave de IA: aviso claro, sem erro', async () => {
    const c = await canal();
    const r = await enviar(c, 'roteirista', 'oi');
    expect(r.resposta.text).toMatch(/GEMINI_API_KEY/);
    expect(r.resposta.meta.aviso).toBe(true);
  });

  it('link do YouTube vira ideia aprovada; com título digitado, usa o título', async () => {
    const c = await canal();
    const sem = await enviar(c, 'pauteiro', 'achei https://youtu.be/abcdefghijk', { titular, llm: async () => { throw new Error('não deveria chamar'); } });
    expect(sem.resposta.text).toContain('Título do oEmbed');
    const com = await enviar(c, 'pauteiro', 'https://youtu.be/zyxwvutsrqp A queda de Roma', { titular });
    expect(com.resposta.text).toContain('A queda de Roma');
    const exp = await enviar(c, 'pauteiro', 'título: Roma https://youtu.be/qwertyuiopa', { titular });
    expect(exp.resposta.text).toContain('"Roma"');
    const { ideias } = await conversa(c, 'pauteiro');
    expect(ideias.map((i: { titulo: string; status: string; fonte: string }) => [i.titulo, i.status, i.fonte])).toEqual([
      ['Título do oEmbed', 'aprovada', 'https://youtu.be/abcdefghijk'],
      ['A queda de Roma', 'aprovada', 'https://youtu.be/zyxwvutsrqp'],
      ['Roma', 'aprovada', 'https://youtu.be/qwertyuiopa']]);
  });

  it('conversas separadas por agente e por canal', async () => {
    const c1 = await canal(), c2 = await canal();
    const eco: Llm = async (_s, msgs) => `eco: ${msgs.at(-1)!.text}`;
    await enviar(c1, 'editor', 'oi editor', { llm: eco });
    await enviar(c1, 'auditor', 'oi auditor', { llm: eco });
    expect((await conversa(c1, 'editor')).mensagens.map((m: { text: string }) => m.text)).toEqual(['oi editor', 'eco: oi editor']);
    expect((await conversa(c1, 'auditor')).mensagens).toHaveLength(2);
    expect((await conversa(c2, 'editor')).mensagens).toHaveLength(0);
  });

  it('criar vídeos das ideias: pauta, com fonte e voz; uma vez só; sem voz avisa', async () => {
    const c = await canal();
    await enviar(c, 'pauteiro', 'https://youtu.be/abcdefghijk', { titular });
    await enviar(c, 'pauteiro', 'ideias', { llm: dezIdeias('C') });
    const { ideias } = await conversa(c, 'pauteiro');
    const link = ideias.find((i: { fonte: string | null }) => i.fonte);
    const normal = ideias.find((i: { fonte: string | null }) => !i.fonte);
    const r = await criarVideosDeIdeias(c, [link.id, normal.id]);
    expect(r.criados).toHaveLength(2);
    expect(r.semVoz).toBe(false);
    const v = (await pool.query(`SELECT state, source_url, template_id, voice_profile_id FROM videos WHERE id = $1`, [r.criados.find((x) => x.ideiaId === link.id)!.videoId])).rows[0];
    expect(v.state).toBe('pauta');
    expect(v.source_url).toBe('https://youtu.be/abcdefghijk');
    expect(v.template_id && v.voice_profile_id).toBeTruthy();
    await expect(criarVideosDeIdeias(c, [link.id])).rejects.toMatchObject({ status: 409 });
    await expect(criarVideosDeIdeias(c, [])).rejects.toMatchObject({ status: 422 });

    const semVoz = await canal(false);
    await enviar(semVoz, 'pauteiro', 'ideias', { llm: dezIdeias('D') });
    const id = (await conversa(semVoz, 'pauteiro')).ideias[0].id;
    expect((await criarVideosDeIdeias(semVoz, [id])).semVoz).toBe(true);
  });

  it('Roteirista escreve o roteiro: pauta -> roteiro, nova versão a cada vez, e recusa estado errado', async () => {
    const c = await canal();
    await enviar(c, 'pauteiro', 'ideias', { llm: dezIdeias('E') });
    const ideia = (await conversa(c, 'pauteiro')).ideias[0];
    const { criados } = await criarVideosDeIdeias(c, [ideia.id]);
    const vid = criados[0].videoId;
    const longo = 'Era uma vez um roteiro longo o bastante para valer. '.repeat(10);
    let pedido = '';
    await escreverRoteiro(vid, { llm: async (_s, m) => { pedido = m[0].text; return longo; } });
    expect(pedido).toContain(ideia.titulo);
    expect((await pool.query(`SELECT state FROM videos WHERE id = $1`, [vid])).rows[0].state).toBe('roteiro');
    await escreverRoteiro(vid, { llm: async () => longo });
    expect((await pool.query(`SELECT version FROM scripts WHERE video_id = $1 ORDER BY version`, [vid])).rows.map((r) => r.version)).toEqual([1, 2]);

    await expect(escreverRoteiro(vid, { llm: async () => 'curto' })).rejects.toMatchObject({ status: 502 });
    await expect(escreverRoteiro(vid, { llm: async () => { throw new LlmError('UNAVAILABLE', 'sem chave'); } })).rejects.toMatchObject({ status: 503 });
    await pool.query(`UPDATE videos SET state = 'render' WHERE id = $1`, [vid]);
    await expect(escreverRoteiro(vid, { llm: async () => longo })).rejects.toMatchObject({ status: 409 });
    await expect(escreverRoteiro('00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ status: 404 });
  });

  it('rotas: senha, validação, conversa e ideias', async () => {
    const c = await canal();
    const call = (method: string, path: string, body?: unknown, senha: string | null = ADMIN) =>
      rawRequest(srv.port, { method, path, headers: { 'content-type': 'application/json', ...(senha ? { [TOKEN_HEADER]: senha } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    expect((await call('GET', `/api/painel/chat?canalId=${c}&agente=pauteiro`, undefined, null)).status).toBe(401);
    expect((await call('GET', `/api/painel/chat?canalId=${c}&agente=chefe`)).status).toBe(422);
    expect((await call('GET', '/api/painel/chat?canalId=nao-e-uuid&agente=pauteiro')).status).toBe(404);
    expect((await call('POST', '/api/painel/chat', { canalId: c, agente: 'pauteiro', texto: '' })).status).toBe(422);

    const r = await call('POST', '/api/painel/chat', { canalId: c, agente: 'pauteiro', texto: 'https://youtu.be/abcdefghijk Meu título aqui' });
    expect(r.status).toBe(200);
    const g = (await call('GET', `/api/painel/chat?canalId=${c}&agente=pauteiro`)).json<{ mensagens: unknown[]; ideias: { id: string; status: string }[]; ia: string | null }>();
    expect(g.mensagens).toHaveLength(2);
    expect(g.ia).toBeNull();
    const id = g.ideias[0].id;
    expect((await call('POST', `/api/painel/ideias/${id}/rejeitar`)).status).toBe(200);
    expect((await call('POST', `/api/painel/ideias/${id}/aprovar`)).status).toBe(200);
    const cr = await call('POST', '/api/painel/ideias/criar', { canalId: c, ids: [id] });
    expect(cr.status).toBe(201);
    expect((await call('POST', '/api/painel/ideias/criar', { canalId: c, ids: [id] })).status).toBe(409);
    expect((await call('POST', '/api/painel/ideias/nao-e-id/aprovar')).status).toBe(404);
    const vid = cr.json<{ criados: { videoId: string }[] }>().criados[0].videoId;
    expect((await call('POST', `/api/painel/videos/${vid}/roteiro`)).status).toBe(503); // sem chave de IA
  });
});
