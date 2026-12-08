/**
 * Rotas /api/fabrica/* (pastas da fábrica).
 *
 *   GET  /api/fabrica/canais                                       (ver)
 *   POST /api/fabrica/canais                                       (admin)  JSON do canal
 *   GET  /api/fabrica/canais/:c/videos                             (ver)
 *   POST /api/fabrica/canais/:c/videos                             (admin)  {"titulo": "..."}
 *   GET  /api/fabrica/canais/:c/videos/:v                          (ver)
 *   GET  /api/fabrica/canais/:c/videos/:v/arquivo?caminho=...      (ver)    baixa um arquivo
 *   PUT  /api/fabrica/canais/:c/videos/:v/arquivo?agente=..&caminho=..  (admin)  corpo = bytes do arquivo
 *   POST /api/fabrica/canais/:c/videos/:v/etapa                    (admin)  {"agente","status","nota"}
 *   POST /api/fabrica/canais/:c/mordomo/organizar                  (admin)  "ajeitar"
 *   GET    /api/fabrica/chaves                                      (admin)  só status (nunca o valor)
 *   PUT    /api/fabrica/chaves/:servico                            (admin)  {"valor","nome"}  cadastra ou troca
 *   DELETE /api/fabrica/chaves/:servico                            (admin)  remove
 *   GET    /api/fabrica/youtube/contas                              (admin)  canais com conta conectada
 *   POST   /api/fabrica/youtube/conectar                           (admin)  {"canal"} -> {"url"} para entrar com o Google
 *   GET    /api/fabrica/youtube/retorno?code&state                 (Google) termina o login e volta ao painel
 *   DELETE /api/fabrica/youtube/contas/:canal                      (admin)  desconecta
 *
 * "ver" = token de visualização; "admin" = o token principal (o mesmo do ingest).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readBody } from '../core/body.ts';
import { FactoryError, MAX_FILE_BYTES, type FactoryStore, type StageStatus } from './store.ts';
import type { KeyVault } from './vault.ts';
import type { YouTubeAccounts } from './youtube.ts';

export interface FactoryHttpContext {
  store: FactoryStore;
  vault?: KeyVault;
  youtube?: YouTubeAccounts;
  /** Endereço público do painel (https://...), para o retorno do login do Google. */
  publicUrl: (req: IncomingMessage) => string;
  viewAllowed: (req: IncomingMessage, search: string) => boolean;
  isAdmin: (req: IncomingMessage) => boolean;
  sendJson: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
}

const STATUSES: StageStatus[] = ['pendente', 'trabalhando', 'revisao', 'aprovado', 'devolvido'];
const JSON_LIMIT = 64 * 1024;

function status(e: FactoryError): number {
  return { bad_request: 400, forbidden: 403, not_found: 404, conflict: 409, too_large: 413 }[e.code];
}

function seg(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, JSON_LIMIT);
  if (!body.ok) throw new FactoryError(body.reason === 'too_large' ? 'too_large' : 'bad_request', 'corpo inválido');
  try {
    const v: unknown = JSON.parse(body.body.toString('utf8'));
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* cai no erro abaixo */
  }
  throw new FactoryError('bad_request', 'JSON inválido');
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Retorna true quando a rota era /api/fabrica/* (tratada, com sucesso ou erro). */
export async function handleFactory(
  ctx: FactoryHttpContext,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  search: string,
): Promise<boolean> {
  if (!pathname.startsWith('/api/fabrica/')) return false;
  const { store, sendJson } = ctx;
  const method = req.method ?? 'GET';
  const params = new URLSearchParams(search);
  const parts = pathname.split('/').slice(3).map(seg); // depois de /api/fabrica
  if (parts.some((p) => p === null)) {
    sendJson(res, 404, { error: 'not_found' });
    return true;
  }
  const p = parts as string[];
  const reading = method === 'GET' || method === 'HEAD';
  if (p[0] === 'youtube') {
    const yt = ctx.youtube;
    const back = (ok: boolean) => {
      res.statusCode = 302;
      res.setHeader('Location', `/#/office?yt=${ok ? 'ok' : 'erro'}`);
      res.setHeader('Cache-Control', 'no-store');
      res.end();
    };
    if (p[1] === 'retorno' && method === 'GET') {
      // Vem do navegador, voltando do Google: a proteção é o "state" de uso único.
      if (!yt) return back(false), true;
      try {
        await yt.finish(params.get('code') ?? '', params.get('state') ?? '');
        return back(true), true;
      } catch {
        return back(false), true;
      }
    }
    if (!ctx.isAdmin(req)) return sendJson(res, 403, { error: 'forbidden' }), true;
    if (!yt) return sendJson(res, 503, { error: 'cofre_indisponivel' }), true;
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (p[1] === 'contas' && p.length === 2 && reading) return sendJson(res, 200, { contas: yt.list() }), true;
      if (p[1] === 'contas' && p.length === 3 && method === 'DELETE') return yt.disconnect(p[2]), sendJson(res, 200, { ok: true }), true;
      if (p[1] === 'conectar' && p.length === 2 && method === 'POST') {
        const b = await readJson(req);
        return sendJson(res, 200, { url: yt.connectUrl(str(b.canal), `${ctx.publicUrl(req)}/api/fabrica/youtube/retorno`) }), true;
      }
    } catch (e) {
      if (e instanceof FactoryError) return sendJson(res, status(e), { error: e.code, message: e.message }), true;
      throw e;
    }
    return sendJson(res, 405, { error: 'method_not_allowed' }), true;
  }
  if (p[0] === 'chaves') {
    // Chaves: tudo exige o token de administrador, até a leitura do status.
    if (!ctx.isAdmin(req)) return sendJson(res, 403, { error: 'forbidden' }), true;
    if (!ctx.vault) return sendJson(res, 503, { error: 'cofre_indisponivel' }), true;
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (p.length === 1 && reading) return sendJson(res, 200, { chaves: ctx.vault.list() }), true;
      if (p.length === 2 && method === 'PUT') {
        const b = await readJson(req);
        return sendJson(res, 200, { chave: ctx.vault.set(p[1], str(b.valor), str(b.nome)) }), true;
      }
      if (p.length === 2 && method === 'DELETE') return ctx.vault.remove(p[1]), sendJson(res, 200, { ok: true }), true;
    } catch (e) {
      if (e instanceof FactoryError) return sendJson(res, status(e), { error: e.code, message: e.message }), true;
      throw e;
    }
    return sendJson(res, 405, { error: 'method_not_allowed' }), true;
  }
  if (reading ? !ctx.viewAllowed(req, search) : !ctx.isAdmin(req)) {
    sendJson(res, reading ? 401 : 403, { error: reading ? 'unauthorized' : 'forbidden' });
    return true;
  }
  try {
    // /canais
    if (p[0] === 'canais' && p.length === 1) {
      if (reading) return sendJson(res, 200, { canais: store.listChannels() }), true;
      if (method === 'POST') {
        const b = await readJson(req);
        const canal = store.createChannel({
          name: str(b.nome),
          origin: b.origem === 'importado' ? 'importado' : 'novo',
          niche: str(b.nicho),
          language: str(b.idioma),
          format: b.formato === 'shorts' || b.formato === 'ambos' ? b.formato : 'longo',
          referenceChannels: str(b.canaisReferencia),
          referenceThumbs: str(b.thumbsReferencia),
          editingIdea: str(b.ideiaEdicao),
        });
        return sendJson(res, 201, { canal }), true;
      }
    }
    // /canais/:c/area (pasta fixa do canal) e /canais/:c/area/arquivo?pasta=..&nome=..
    if (p[0] === 'canais' && p[2] === 'area' && p.length === 3 && reading) {
      return sendJson(res, 200, { arquivos: store.listArea(p[1]) }), true;
    }
    if (p[0] === 'canais' && p[2] === 'area' && p[3] === 'arquivo' && p.length === 4 && reading) {
      const nome = params.get('nome') ?? '';
      const data = store.readAreaFile(p[1], params.get('pasta') ?? '', nome);
      const ext = nome.split('.').pop()?.toLowerCase() ?? '';
      const tipos: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp3: 'audio/mpeg', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', md: 'text/markdown; charset=utf-8', txt: 'text/plain; charset=utf-8', json: 'application/json; charset=utf-8' };
      res.statusCode = 200;
      res.setHeader('Content-Type', tipos[ext] ?? 'application/octet-stream');
      res.setHeader('Content-Disposition', `${params.get('inline') === '1' ? 'inline' : 'attachment'}; filename="${nome.replace(/[^\w.-]/g, '_')}"`);
      res.setHeader('Content-Length', String(data.length));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(method === 'HEAD' ? undefined : data);
      return true;
    }
    // /canais/:c/videos
    if (p[0] === 'canais' && p[2] === 'videos' && p.length === 3) {
      if (reading) return sendJson(res, 200, { videos: store.listVideos(p[1]) }), true;
      if (method === 'POST') {
        const b = await readJson(req);
        return sendJson(res, 201, { video: store.createVideo(p[1], str(b.titulo)) }), true;
      }
    }
    // /canais/:c/videos/:v
    if (p[0] === 'canais' && p[2] === 'videos' && p.length === 4 && reading) {
      return sendJson(res, 200, { video: store.getVideo(p[1], p[3]) }), true;
    }
    // /canais/:c/videos/:v/arquivo
    if (p[0] === 'canais' && p[2] === 'videos' && p[4] === 'arquivo' && p.length === 5) {
      const rel = params.get('caminho') ?? '';
      if (reading) {
        const data = store.readFileForPanel(p[1], p[3], rel);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${rel.split('/').pop()?.replace(/[^\w.-]/g, '_') ?? 'arquivo'}"`);
        res.setHeader('Content-Length', String(data.length));
        res.end(method === 'HEAD' ? undefined : data);
        return true;
      }
      if (method === 'PUT') {
        const body = await readBody(req, MAX_FILE_BYTES);
        if (!body.ok) throw new FactoryError(body.reason === 'too_large' ? 'too_large' : 'bad_request', 'corpo inválido');
        const video = store.writeFile(params.get('agente') ?? '', p[1], p[3], rel, body.body);
        return sendJson(res, 200, { video }), true;
      }
    }
    // /canais/:c/videos/:v/etapa
    if (p[0] === 'canais' && p[2] === 'videos' && p[4] === 'etapa' && p.length === 5 && method === 'POST') {
      const b = await readJson(req);
      const st = STATUSES.find((s) => s === b.status);
      if (!st) throw new FactoryError('bad_request', 'status inválido');
      return sendJson(res, 200, { video: store.setStage(str(b.agente), p[1], p[3], st, str(b.nota) || undefined) }), true;
    }
    // /canais/:c/mordomo/organizar
    if (p[0] === 'canais' && p[2] === 'mordomo' && p[3] === 'organizar' && p.length === 4 && method === 'POST') {
      return sendJson(res, 200, store.tidy(p[1])), true;
    }
    sendJson(res, 404, { error: 'not_found' });
    return true;
  } catch (e) {
    if (e instanceof FactoryError) {
      sendJson(res, status(e), { error: e.code, mensagem: e.message });
      return true;
    }
    throw e;
  }
}
