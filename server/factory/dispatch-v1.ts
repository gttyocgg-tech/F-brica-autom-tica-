// ============================================================
// server/factory/dispatch-v1.ts — dispatcher com as três camadas
// ============================================================
import { compat } from './compat.ts';
import { authenticate, channelScope, problem, type Auth, type Reply, type Scope } from './http-kit.ts';
import { comLimite } from './rate-limit.ts';

type Handler = (params: Record<string, string>, ctx: { url: URL; body: Record<string, unknown>; headers: Headers }, auth: Auth) => Promise<Reply>;
export interface Rota { metodo: string; padrao: string; escopo: Scope; classe: string; handler: Handler }

export async function despachar(req: Request, rotas: Rota[]): Promise<Response> {
  const url = new URL(req.url);

  // 1. legado sai antes de tudo, para não gastar auth nem rate limit
  const legado = await compat(req.method, url);
  if (legado) return new Response(legado.body ? JSON.stringify(legado.body) : null, {
    status: legado.status, headers: legado.headers,
  });

  const caminho = url.pathname;
  for (const r of rotas) {
    if (r.metodo !== req.method) continue;
    const params = casar(r.padrao, caminho);
    if (!params) continue;

    // 2. autenticação por escopo
    const auth = await authenticate(req.headers.get('authorization') ?? undefined, [r.escopo]);
    if (!('tokenId' in auth)) return json(auth);

    // 2b. token restrito a um canal só passa nas rotas desse canal
    if (params.canal && !channelScope(auth, params.canal)) return json(problem('FORBIDDEN', 'token de outro canal'));

    // 3. rate limit pela classe da rota
    const res = await comLimite(auth.tokenId, r.classe, async () => {
      const body = req.method === 'GET' ? {} : await lerJson(req);
      return json(await r.handler({ ...params }, { url, body, headers: req.headers }, auth));
    });
    return res instanceof Response ? res : json(res);
  }
  return new Response(null, { status: 404 });
}

function json(o: Reply) {
  return new Response(o.body === null ? null : JSON.stringify(o.body), {
    status: o.status,
    headers: { 'Content-Type': o.contentType ?? 'application/json', ...o.headers },
  });
}

async function lerJson(req: Request): Promise<Record<string, unknown>> {
  const tipo = req.headers.get('content-type') ?? '';
  if (!tipo.includes('application/json')) return {};
  const txt = await req.text();
  if (txt.length > 1_000_000) return {};
  try {
    const v = JSON.parse(txt);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function casar(padrao: string, caminho: string): Record<string, string> | null {
  const a = padrao.split('/').filter(Boolean);
  const b = caminho.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) out[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return out;
}