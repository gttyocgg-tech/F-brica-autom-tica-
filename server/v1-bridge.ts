// ============================================================
// server/v1-bridge.ts — liga a API v1 (Postgres) ao servidor do painel
//
// - só ativa com DATABASE_URL; sem ela, /api/v1/* responde 503 e o painel segue normal
// - os módulos da fábrica são importados na primeira chamada (db.ts lança sem DATABASE_URL)
// - converte IncomingMessage/ServerResponse <-> Request/Response (inclui SSE)
// - NÃO usa compat.ts: o painel ainda fala /api/fabrica
// ============================================================
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

const MAX_BODY = 1_000_000;

export const v1Disponivel = (): boolean => Boolean(process.env.DATABASE_URL);

type Rotas = import('./factory/dispatch-v1.ts').Rota[];
let carregado: Promise<{ rotas: Rotas; despachar: typeof import('./factory/dispatch-v1.ts').despachar; eventos: typeof import('./factory/routes-events.ts').eventos; cors: typeof import('./factory/cors.ts') }> | null = null;

function carregar() {
  carregado ??= (async () => {
    const [d, v1, rr, tk, ev, cors, health, ag, pa] = await Promise.all([
      import('./factory/dispatch-v1.ts'),
      import('./factory/routes-v1.ts'),
      import('./factory/routes-rules.ts'),
      import('./factory/routes-tokens.ts'),
      import('./factory/routes-events.ts'),
      import('./factory/cors.ts'),
      import('./factory/health.ts'),
      import('./factory/routes-agentes.ts'),
      import('./factory/routes-pauta.ts'),
    ]);
    const C = '/api/v1/canais/:canal/videos';
    const rotas: Rotas = [
      { metodo: 'GET', padrao: C, escopo: 'read', classe: 'leitura', handler: (p, c, a) => v1.listarVideos(p.canal, c, a) },
      { metodo: 'POST', padrao: `${C}/:video/render`, escopo: 'write', classe: 'render', handler: (p, c, a) => v1.iniciarRender(p.canal, p.video, c, a) },
      { metodo: 'POST', padrao: `${C}/:video/publicar`, escopo: 'publish', classe: 'publicacao', handler: (p, c, a) => v1.publicar(p.canal, p.video, c, a) },
      { metodo: 'PATCH', padrao: `${C}/:video/programacao`, escopo: 'publish', classe: 'publicacao', handler: (p, c, a) => v1.reprogramar(p.canal, p.video, c, a) },
      // regras de negócio (guard) sem o canal na URL: o canal do token é conferido dentro do handler
      { metodo: 'POST', padrao: '/api/v1/videos/:video/render', escopo: 'write', classe: 'render', handler: (p, c, a) => rr.render(p.video, c, a) },
      { metodo: 'POST', padrao: '/api/v1/videos/:video/narrar', escopo: 'write', classe: 'render', handler: (p, _c, a) => rr.narrar(p.video, a) },
      { metodo: 'POST', padrao: '/api/v1/videos/:video/imagens', escopo: 'write', classe: 'render', handler: (p, _c, a) => rr.ilustrar(p.video, a) },
      { metodo: 'POST', padrao: '/api/v1/videos/:video/produzir', escopo: 'write', classe: 'render', handler: (p, _c, a) => rr.produzir(p.video, a) },
      { metodo: 'GET', padrao: '/api/v1/producoes/:id', escopo: 'read', classe: 'leitura', handler: (p, _c, a) => rr.verProducao(p.id, a) },
      { metodo: 'GET', padrao: '/api/v1/jobs/:id', escopo: 'read', classe: 'leitura', handler: (p, _c, a) => rr.verJob(p.id, a) },
      { metodo: 'POST', padrao: '/api/v1/videos/:video/aprovar', escopo: 'write', classe: 'render', handler: (p, _c, a) => rr.aprovar(p.video, a) },
      { metodo: 'POST', padrao: '/api/v1/videos/:video/publicar', escopo: 'publish', classe: 'publicacao', handler: (p, c, a) => rr.publicar(p.video, c, a) },
      // agentes de IA: auditoria, metadados, casos de ouro, avaliação e regras aprendidas
      { metodo: 'POST', padrao: `${C}/:video/auditar`, escopo: 'write', classe: 'render', handler: (p, _c, a) => ag.auditarRota(p.canal, p.video, a) },
      { metodo: 'POST', padrao: `${C}/:video/metadados`, escopo: 'write', classe: 'render', handler: (p, _c, a) => ag.metadadosRota(p.canal, p.video, a) },
      { metodo: 'GET', padrao: `${C}/:video/metadados`, escopo: 'read', classe: 'leitura', handler: (p, _c, a) => ag.verMetadados(p.canal, p.video, a) },
      { metodo: 'GET', padrao: '/api/v1/canais/:canal/regras', escopo: 'read', classe: 'leitura', handler: (p, c, a) => ag.regrasDoCanal(p.canal, c, a) },
      { metodo: 'POST', padrao: '/api/v1/canais/:canal/regras', escopo: 'write', classe: 'leitura', handler: (p, c, a) => ag.criarRegra(p.canal, c, a) },
      { metodo: 'PATCH', padrao: '/api/v1/regras/:id', escopo: 'admin', classe: 'admin', handler: (p, c) => ag.alternarRegra(p.id, c) },
      { metodo: 'GET', padrao: '/api/v1/casos', escopo: 'admin', classe: 'admin', handler: (_p, c) => ag.listarCasos(c) },
      { metodo: 'POST', padrao: '/api/v1/casos', escopo: 'admin', classe: 'admin', handler: (_p, c) => ag.criarCaso(c) },
      { metodo: 'DELETE', padrao: '/api/v1/casos/:id', escopo: 'admin', classe: 'admin', handler: (p) => ag.removerCaso(p.id) },
      { metodo: 'GET', padrao: '/api/v1/agentes', escopo: 'admin', classe: 'leitura', handler: () => ag.listarAgentes() },
      { metodo: 'POST', padrao: '/api/v1/agentes/:agente/avaliar', escopo: 'admin', classe: 'admin', handler: (p) => ag.rodarEval(p.agente) },
      { metodo: 'GET', padrao: '/api/v1/agentes/:agente/evals', escopo: 'admin', classe: 'leitura', handler: (p) => ag.historicoEval(p.agente) },
      { metodo: 'POST', padrao: '/api/v1/canais/:canal/pauta', escopo: 'write', classe: 'render', handler: (p, c, a) => pa.criarPauta(p.canal, c, a) },
      { metodo: 'PATCH', padrao: `${C}/:video/editar`, escopo: 'write', classe: 'leitura', handler: (p, c, a) => pa.editarVideo(p.canal, p.video, c, a) },
      { metodo: 'GET', padrao: '/api/v1/saude', escopo: 'read', classe: 'leitura', handler: async () => {
        const h = await health.health();
        return { status: h.status, contentType: 'application/json', body: h.corpo };
      } },
      { metodo: 'POST', padrao: '/api/v1/tokens', escopo: 'admin', classe: 'admin', handler: (_p, c) => tk.criarToken(c) },
      { metodo: 'DELETE', padrao: '/api/v1/tokens/:id', escopo: 'admin', classe: 'admin', handler: (p) => tk.revogarToken(p.id) },
      { metodo: 'POST', padrao: '/api/v1/bootstrap', escopo: 'admin', classe: 'admin', publica: true, handler: (_p, c) => tk.bootstrap(c) },
    ];
    return { rotas, despachar: d.despachar, eventos: ev.eventos, cors };
  })();
  carregado.catch(() => { carregado = null; }); // tenta de novo na próxima chamada
  return carregado;
}

async function lerCorpo(req: IncomingMessage): Promise<Buffer | null> {
  const partes: Buffer[] = [];
  let total = 0;
  for await (const p of req) {
    const b = p as Buffer;
    total += b.length;
    if (total > MAX_BODY) return null;
    partes.push(b);
  }
  return Buffer.concat(partes);
}

function semBanco(res: ServerResponse): void {
  const corpo = JSON.stringify({ type: 'https://fabrica.local/erros/unavailable', title: 'UNAVAILABLE', status: 503, code: 'UNAVAILABLE', detail: 'API v1 desligada: o servidor não tem DATABASE_URL' });
  res.writeHead(503, { 'Content-Type': 'application/problem+json' });
  res.end(corpo);
}

async function enviar(res: ServerResponse, r: Response, onClose: () => void): Promise<void> {
  const headers: Record<string, string> = {};
  r.headers.forEach((v, k) => { headers[k] = v; });
  res.writeHead(r.status, headers);
  if (!r.body) { res.end(); return; }
  const stream = Readable.fromWeb(r.body as never);
  res.on('close', () => { onClose(); stream.destroy(); });
  stream.on('error', () => res.end());
  stream.pipe(res);
}

/** Atende /api/v1/*. Chamar antes da checagem de Origin do painel (a política aqui é o CORS_ORIGIN). */
export async function handleV1(req: IncomingMessage, res: ServerResponse, pathname: string, search: string): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (!v1Disponivel()) return semBanco(res);

  let mod: Awaited<ReturnType<typeof carregar>>;
  try {
    mod = await carregar();
  } catch (e) {
    console.error(`[v1] falha ao carregar: ${(e as Error).message}`);
    return semBanco(res);
  }

  const ctrl = new AbortController();
  const host = req.headers.host ?? '127.0.0.1';
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else if (v !== undefined) headers.set(k, v);
  }
  const metodo = (req.method ?? 'GET').toUpperCase();
  let body: Buffer | undefined;
  if (metodo !== 'GET' && metodo !== 'HEAD' && metodo !== 'OPTIONS') {
    const b = await lerCorpo(req);
    if (b === null) {
      res.writeHead(413, { 'Content-Type': 'application/problem+json' });
      res.end(JSON.stringify({ title: 'BAD_BODY', status: 413, code: 'BAD_BODY', detail: 'corpo maior que 1 MB' }));
      return;
    }
    body = b;
  }
  const request = new Request(`http://${host}${pathname}${search}`, { method: metodo, headers, body: body && body.length ? new Uint8Array(body) : undefined, signal: ctrl.signal });
  const origem = request.headers.get('origin');

  // SSE: precisa de token e devolve um stream
  if (metodo === 'GET' && pathname === '/api/v1/eventos') {
    const canal = new URL(request.url).searchParams.get('canal');
    const r = await mod.eventos(request, canal);
    const resp = r instanceof Response ? r : new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': r.contentType, ...(r.headers ?? {}) } });
    const comCors = new Headers(resp.headers);
    for (const [k, v] of Object.entries(mod.cors.cabecalhosCors(origem))) comCors.set(k, v);
    await enviar(res, new Response(resp.body, { status: resp.status, headers: comCors }), () => ctrl.abort());
    return;
  }

  const resp = await mod.despachar(request, mod.rotas);
  await enviar(res, resp, () => ctrl.abort());
}
