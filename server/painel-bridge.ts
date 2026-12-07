// ============================================================
// server/painel-bridge.ts — rotas /api/painel/* (botões de produção), só com a senha de administrador
//   GET  /api/painel/producao                 lista canais e vídeos com o andamento
//   POST /api/painel/canais                   { nome, vozId }
//   POST /api/painel/videos                   { canalId, titulo, roteiro, fonte? }
//   POST /api/painel/videos/:id/(produzir|auditar|aprovar|publicar)
// Sem DATABASE_URL: 503. Os módulos da fábrica só carregam na primeira chamada.
// ============================================================
import type { IncomingMessage, ServerResponse } from 'node:http';

const MAX_BODY = 300_000;
let mod: Promise<typeof import('./factory/painel.ts')> | null = null;
const carregar = () => (mod ??= import('./factory/painel.ts'));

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

export async function handlePainel(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
  if (!process.env.DATABASE_URL) return erro(res, 503, 'UNAVAILABLE', 'o banco de dados não está ligado neste servidor');
  const metodo = req.method ?? 'GET';
  try {
    const p = await carregar();
    if (pathname === '/api/painel/producao' && metodo === 'GET') {
      const r = await p.listar();
      return enviar(res, r.status, r.body);
    }
    if (metodo !== 'POST') return erro(res, 404, 'NOT_FOUND', 'rota inexistente');

    const b = await corpo(req);
    if (b === null) return erro(res, 413, 'BAD_BODY', 'corpo grande demais');
    if (pathname === '/api/painel/canais') {
      const r = await p.criarCanal(b);
      return enviar(res, r.status, r.body);
    }
    if (pathname === '/api/painel/videos') {
      const r = await p.criarVideo(b);
      return enviar(res, r.status, r.body);
    }
    const m = /^\/api\/painel\/videos\/([^/]+)\/(produzir|auditar|aprovar|publicar)$/.exec(pathname);
    if (m) {
      const r = await p.agir(decodeURIComponent(m[1]), m[2] as (typeof p.ACOES)[number]);
      return enviar(res, r.status, r.body);
    }
    return erro(res, 404, 'NOT_FOUND', 'rota inexistente');
  } catch (e) {
    console.error(`[painel] ${metodo} ${pathname}: ${(e as Error).message}`);
    return erro(res, 500, 'INTERNAL', 'erro interno');
  }
}
