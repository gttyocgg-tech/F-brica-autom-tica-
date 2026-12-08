// ============================================================
// server/painel-bridge.ts — rotas /api/painel/* (botões de produção), só com a senha de administrador
//   GET  /api/painel/producao                 lista canais e vídeos com o andamento
//   GET  /api/painel/diagnostico              o que falta para os agentes trabalharem (chaves, banco, workers)
//   POST /api/painel/canais                   { nome, vozId }
//   POST /api/painel/videos                   { canalId, titulo, roteiro, fonte? }
//   POST /api/painel/videos/:id/(produzir|auditar|metadados|aprovar|publicar)
//   POST /api/painel/videos/:id/cancelar      para a produção e apaga o vídeo (menos os já enviados ao YouTube)
//   GET  /api/painel/ias                      APIs de IA cadastradas (sem a chave) + as das variáveis
//   POST /api/painel/ias                      { id?, nome, descricao, formato, url, chave, modelos, ativa }
//   POST /api/painel/ias/:id/(apagar|subir|testar)
// Sem DATABASE_URL: 503. Os módulos da fábrica só carregam na primeira chamada.
// ============================================================
import type { IncomingMessage, ServerResponse } from 'node:http';

const MAX_BODY = 300_000;
let mod: Promise<typeof import('./factory/painel.ts')> | null = null;
const carregar = () => (mod ??= import('./factory/painel.ts'));
let ag: Promise<typeof import('./factory/agentes.ts')> | null = null;
const carregarAgentes = () => (ag ??= import('./factory/agentes.ts'));
let idt: Promise<typeof import('./factory/identidade.ts')> | null = null;
const carregarIdentidade = () => (idt ??= import('./factory/identidade.ts'));
let ia: Promise<typeof import('./factory/llm.ts')> | null = null;
const carregarLlm = () => (ia ??= import('./factory/llm.ts'));

function enviar(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
const erro = (res: ServerResponse, status: number, code: string, detail: string) => enviar(res, status, { erro: { code, detail } });

async function corpo(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const partes: Buffer[] = [];
  let total = 0;
  for await (const p of req) {
    total += (p as Buffer).length;
    if (total > MAX_BODY) return null;
    partes.push(p as Buffer);
  }
  if (!total) return {};
  try {
    const v = JSON.parse(Buffer.concat(partes).toString('utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function handlePainel(req: IncomingMessage, res: ServerResponse, pathname: string, search = ''): Promise<void> {
  if (!process.env.DATABASE_URL) return erro(res, 503, 'UNAVAILABLE', 'o banco de dados não está ligado neste servidor');
  const metodo = req.method ?? 'GET';
  try {
    const p = await carregar();
    if (pathname === '/api/painel/diagnostico' && metodo === 'GET') {
      const { diagnostico } = await import('./factory/diagnostico.ts');
      return enviar(res, 200, await diagnostico());
    }
    if (pathname === '/api/painel/producao' && metodo === 'GET') {
      const r = await p.listar();
      return enviar(res, r.status, r.body);
    }
    const mid = /^\/api\/painel\/canais\/([^/]+)\/identidade$/.exec(pathname);
    if (mid && metodo === 'GET') {
      const id = decodeURIComponent(mid[1]);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return erro(res, 404, 'NOT_FOUND', 'canal inexistente');
      return enviar(res, 200, await (await carregarIdentidade()).verIdentidade(id));
    }
    if (pathname === '/api/painel/ias' && metodo === 'GET') {
      const { listarApis } = await import('./factory/ia-apis.ts');
      const doAmbiente = (await carregarLlm()).iasDoAmbiente().map((x) => ({ id: x.id, nome: x.nome, formato: x.formato, modelos: x.modelos }));
      return enviar(res, 200, { apis: await listarApis(), doAmbiente });
    }
    if (pathname === '/api/painel/chat' && metodo === 'GET') {
      const a = await carregarAgentes();
      const q = new URLSearchParams(search);
      const agente = q.get('agente');
      if (!a.ehAgente(agente)) return erro(res, 422, 'INVALID', 'agente desconhecido');
      const provedor = await (await carregarLlm()).provedor();
      return enviar(res, 200, { ...(await a.conversa(q.get('canalId') ?? '', agente)), ia: provedor });
    }
    if (metodo !== 'POST') return erro(res, 404, 'NOT_FOUND', 'rota inexistente');

    const b = await corpo(req);
    if (b === null) return erro(res, 413, 'BAD_BODY', 'corpo grande demais');
    if (mid) {
      // refazer a foto de perfil e o banner
      const id = decodeURIComponent(mid[1]);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return erro(res, 404, 'NOT_FOUND', 'canal inexistente');
      if (!process.env.GEMINI_API_KEY) return erro(res, 503, 'UNAVAILABLE', 'falta a chave de imagens (GEMINI_API_KEY) no servidor');
      const ident = await carregarIdentidade();
      const tipo: ('perfil' | 'banner')[] | undefined = b.tipo === 'perfil' ? ['perfil'] : b.tipo === 'banner' ? ['banner'] : undefined;
      void ident.iniciarIdentidade(id, undefined, tipo);
      return enviar(res, 202, { ok: true });
    }
    if (pathname === '/api/painel/ias') {
      const { salvarApi } = await import('./factory/ia-apis.ts');
      return enviar(res, 200, await salvarApi(b));
    }
    const mia = /^\/api\/painel\/ias\/([0-9a-f-]{36})\/(apagar|subir|testar)$/i.exec(pathname);
    if (mia) {
      const x = await import('./factory/ia-apis.ts');
      if (mia[2] === 'apagar') { await x.apagarApi(mia[1]); return enviar(res, 200, { ok: true }); }
      if (mia[2] === 'subir') { await x.subirApi(mia[1]); return enviar(res, 200, { ok: true }); }
      const api = await x.apiPorId(mia[1]);
      if (!api) return erro(res, 404, 'NOT_FOUND', 'API não encontrada (ou a chave precisa ser cadastrada de novo)');
      const { perguntar } = await carregarLlm();
      const resultados: { modelo: string; ok: boolean; detalhe: string }[] = [];
      for (const modelo of (api.modelos.length ? api.modelos : ['']).slice(0, 10)) {
        try {
          const t = await perguntar(api, modelo, 'Responda em uma frase curta.', [{ role: 'user', text: 'Diga "funcionando".' }]);
          resultados.push({ modelo, ok: Boolean(t), detalhe: t ? t.slice(0, 120) : 'resposta vazia' });
        } catch (e) {
          resultados.push({ modelo, ok: false, detalhe: (e as Error).message.slice(0, 300) });
        }
      }
      return enviar(res, 200, { resultados });
    }
    if (pathname === '/api/painel/canais') {
      const r = await p.criarCanal(b);
      return enviar(res, r.status, r.body);
    }
    if (pathname === '/api/painel/videos') {
      const r = await p.criarVideo(b);
      return enviar(res, r.status, r.body);
    }
    if (pathname === '/api/painel/chat') {
      const a = await carregarAgentes();
      if (!a.ehAgente(b.agente)) return erro(res, 422, 'INVALID', 'agente desconhecido');
      return enviar(res, 200, await a.enviar(String(b.canalId ?? ''), b.agente, typeof b.texto === 'string' ? b.texto : ''));
    }
    if (pathname === '/api/painel/ideias/criar') {
      const a = await carregarAgentes();
      const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string') : [];
      return enviar(res, 201, await a.criarVideosDeIdeias(String(b.canalId ?? ''), ids));
    }
    const mi = /^\/api\/painel\/ideias\/([^/]+)\/(aprovar|rejeitar)$/.exec(pathname);
    if (mi) {
      const a = await carregarAgentes();
      await a.marcarIdeia(decodeURIComponent(mi[1]), mi[2] === 'aprovar' ? 'aprovada' : 'rejeitada');
      return enviar(res, 200, { ok: true });
    }
    const mr = /^\/api\/painel\/videos\/([^/]+)\/roteiro$/.exec(pathname);
    if (mr) {
      const a = await carregarAgentes();
      return enviar(res, 200, await a.escreverRoteiro(decodeURIComponent(mr[1])));
    }
    const mc = /^\/api\/painel\/videos\/([^/]+)\/cancelar$/.exec(pathname);
    if (mc) {
      const r = await p.cancelarVideo(decodeURIComponent(mc[1]));
      return enviar(res, r.status, r.body);
    }
    const m = /^\/api\/painel\/videos\/([^/]+)\/(produzir|auditar|metadados|aprovar|publicar)$/.exec(pathname);
    if (m) {
      const r = await p.agir(decodeURIComponent(m[1]), m[2] as (typeof p.ACOES)[number]);
      return enviar(res, r.status, r.body);
    }
    return erro(res, 404, 'NOT_FOUND', 'rota inexistente');
  } catch (e) {
    const x = e as { status?: unknown; code?: unknown; name?: string };
    if (e instanceof Error && e.name === 'Error' && typeof x.status === 'number' && typeof x.code === 'string') return erro(res, x.status, x.code, e.message);
    if (e instanceof Error && /invalid input syntax for type uuid/.test(e.message)) return erro(res, 404, 'NOT_FOUND', 'não encontrado');
    console.error(`[painel] ${metodo} ${pathname}: ${(e as Error).message}`);
    return erro(res, 500, 'INTERNAL', 'erro interno');
  }
}
