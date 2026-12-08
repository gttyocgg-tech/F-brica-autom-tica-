/**
 * Agent Office 3D local service: node:http + ws, no framework.
 *
 *   GET  /api/health             liveness + metadata
 *   GET  /api/state              current OfficeSnapshot
 *   POST /api/events/:provider   ingest (token + JSON envelope -> adapter -> engine)
 *   WS   /ws                     hello snapshot, then live engine changes
 *   *                            static UI from staticDir with SPA fallback
 *
 * Local-first and hardened: loopback bind by default, Host/Origin checks,
 * constant-time token check, bounded bodies, rate limit, no CORS, strict
 * security headers. Request bodies are never logged or echoed.
 */
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ligar as ligarPresenca } from './presenca.ts';
import { OfficeEngine, type EngineOptions } from '../shared/engine.ts';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  PROTOCOL_VERSION,
  TOKEN_HEADER,
  type NormalizedEvent,
  type ProviderId,
} from '../shared/protocol.ts';
import { getAdapter, listProviders } from './adapters/index.ts';
import type { ProviderAdapter } from './adapters/types.ts';
import { readBody } from './core/body.ts';
import { createLogger, type Logger } from './core/log.ts';
import { FixedWindowLimiter } from './core/rate-limit.ts';
import {
  applySecurityHeaders,
  headerValue,
  isAllowedHost,
  isAllowedOrigin,
  isLoopbackBindHost,
  normalizeAllowedHost,
  tokensEqual,
  urlHost,
} from './core/security.ts';
import { createStaticHandler } from './core/static.ts';
import { handleFactory } from './factory/http.ts';
import { handleV1 } from './v1-bridge.ts';
import { handlePainel } from './painel-bridge.ts';
import { FactoryStore } from './factory/store.ts';
import { initSecrets } from './factory/secrets.ts';
import { KeyVault } from './factory/vault.ts';
import { YouTubeAccounts } from './factory/youtube.ts';
import { createWsHub, rejectUpgrade } from './core/ws-hub.ts';
import { SERVER_NAME, SERVER_VERSION } from './version.ts';

export const MAX_BODY_BYTES = 64 * 1024;
export const RATE_LIMIT = { limit: 1000, windowMs: 10_000 } as const;
/** Upper bound of events accepted from a single request (adapters normally emit 1). */
const MAX_EVENTS_PER_REQUEST = 100;
const PROVIDER_SEGMENT = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface StartServerOptions {
  port?: number;
  host?: string;
  token: string;
  /** Directory with the built UI. Default: <repo>/dist. `null` disables static serving (API only). */
  staticDir?: string | null;
  quiet?: boolean;
  verbose?: boolean;
  /**
   * Allow binding to non-loopback interfaces. The Host check stays on: loopback names,
   * IP literals and `allowedHosts` are accepted; other DNS names are rejected (DNS rebinding).
   */
  allowRemote?: boolean;
  /** Extra Host names accepted with allowRemote (--allowed-host). */
  allowedHosts?: string[];
  /** `npm run dev`: also trust the Vite dev server origin/host on port 5173. Off for `npm start`. */
  devMode?: boolean;
  /** Extra adapters (override/augment the built-in registry; used by tests and future plugins). */
  adapters?: ProviderAdapter[];
  /** Engine tuning (tests). */
  engineOptions?: Partial<EngineOptions>;
  /**
   * Viewer token. With allowRemote, `/api/state` and `/ws` require it (header `x-agent-office-token`
   * or `?token=`); the ingest token is also accepted. Ignored without allowRemote (loopback only).
   */
  viewToken?: string;
  /**
   * Pasta onde ficam os canais, vídeos e pastas dos agentes (um volume na Railway).
   * Sem isto, as rotas /api/fabrica ficam desligadas. Escrita exige o token principal.
   */
  factoryDir?: string | null;
  /** Ingest rate limit. Default 1000 requests / 10 s. */
  rateLimit?: { limit: number; windowMs: number };
  /** Engine tick interval in ms. Default 1000. */
  tickMs?: number;
  logger?: Logger;
}

export interface RunningServer {
  port: number;
  host: string;
  url: string;
  close(): Promise<void>;
  engine: OfficeEngine;
}

/** <repo>/dist relative to this module (works from server/app.ts and from dist-server/server.mjs). */
export function defaultStaticDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
}

type ErrorCode =
  | 'bad_request'
  | 'forbidden_host'
  | 'forbidden_origin'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'method_not_allowed'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'invalid_json'
  | 'invalid_payload'
  | 'rate_limited'
  | 'internal_error';

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const data = JSON.stringify(body);
  res.statusCode = status;
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(Buffer.byteLength(data)));
  res.end(data);
}

function sendError(res: ServerResponse, status: number, error: ErrorCode, headers: Record<string, string> = {}): void {
  sendJson(res, status, { error }, headers);
}

function isJsonContentType(value: string | undefined): boolean {
  if (!value) return false;
  return value.split(';')[0].trim().toLowerCase() === 'application/json';
}

export async function startServer(opts: StartServerOptions): Promise<RunningServer> {
  if (typeof opts.token !== 'string' || opts.token.length < 16) {
    throw new Error('startServer: a token of at least 16 characters is required.');
  }
  const host = (opts.host ?? DEFAULT_HOST).trim() || DEFAULT_HOST;
  const allowRemote = Boolean(opts.allowRemote);
  const devMode = Boolean(opts.devMode);
  const allowedHosts = (opts.allowedHosts ?? [])
    .map((h) => normalizeAllowedHost(h))
    .filter((h): h is string => h !== null);
  const hostCheck = { allowRemote, allowedHosts, devMode };
  if (!allowRemote && !isLoopbackBindHost(host)) {
    throw new Error(
      `Refusing to listen on "${host}": Agent Office 3D only binds to loopback (127.0.0.1) by default. ` +
        'Pass --allow-remote if you really want to expose it on your network.',
    );
  }
  const requestedPort = opts.port ?? DEFAULT_PORT;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new Error(`Invalid port: ${String(opts.port)}`);
  }

  const logger = opts.logger ?? createLogger({ quiet: opts.quiet, verbose: opts.verbose });
  const token = opts.token;
  const engine = new OfficeEngine(opts.engineOptions);
  ligarPresenca((e) => engine.ingest(e)); // agentes do servidor aparecem no escritório
  const staticHandler = createStaticHandler(opts.staticDir === undefined ? defaultStaticDir() : opts.staticDir);
  const rate = opts.rateLimit ?? RATE_LIMIT;
  const limiter = new FixedWindowLimiter(rate.limit, rate.windowMs);
  const startedAt = Date.now();

  const extraAdapters = new Map<string, ProviderAdapter>();
  for (const a of opts.adapters ?? []) extraAdapters.set(a.id, a);
  const resolveAdapter = (id: string): ProviderAdapter | undefined => {
    const extra = extraAdapters.get(id);
    if (extra) return extra.implemented ? extra : undefined;
    return getAdapter(id);
  };
  const providers = (): ProviderId[] => {
    const set = new Set<ProviderId>(listProviders());
    for (const a of extraAdapters.values()) if (a.implemented) set.add(a.id);
    return [...set];
  };

  const viewToken = allowRemote && typeof opts.viewToken === 'string' && opts.viewToken.length >= 16 ? opts.viewToken : null;
  /** Read access (state + WebSocket). Open on loopback; token-protected when exposed with a viewToken. */
  function viewAllowed(req: IncomingMessage, search: string): boolean {
    if (viewToken === null) return true;
    const provided = headerValue(req.headers[TOKEN_HEADER]) ?? new URLSearchParams(search).get('token') ?? undefined;
    return tokensEqual(provided, viewToken) || tokensEqual(provided, token);
  }

  let factory: FactoryStore | null = null;
  if (opts.factoryDir) {
    try {
      factory = new FactoryStore(opts.factoryDir);
    } catch {
      // Sem permissão de escrita: o painel continua no ar, só as pastas ficam desligadas.
      logger.error('não foi possível abrir a pasta da fábrica; rotas /api/fabrica desligadas');
    }
  }
  let vault: KeyVault | undefined;
  if (factory && token) {
    try {
      vault = new KeyVault(factory.root, process.env.FABRICA_VAULT_SECRET || token);
      initSecrets(vault);
    } catch {
      logger.error('não foi possível abrir o cofre de chaves');
    }
  }
  const youtubeAccounts = vault ? new YouTubeAccounts(vault) : undefined;
  const publicUrl = (req: IncomingMessage): string => {
    const env = process.env.FABRICA_PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '');
    if (env) return env.replace(/\/+$/, '');
    const proto = headerValue(req.headers['x-forwarded-proto']) === 'http' ? 'http' : 'https';
    return `${proto}://${headerValue(req.headers.host) ?? 'localhost'}`;
  };
  const isAdmin = (req: IncomingMessage): boolean => tokensEqual(headerValue(req.headers[TOKEN_HEADER]), token);

  let boundPort = requestedPort;

  /* ------------------------------- API routes ------------------------------ */

  async function handleIngest(req: IncomingMessage, res: ServerResponse, providerId: string): Promise<void> {
    if (req.method !== 'POST') {
      sendError(res, 405, 'method_not_allowed', { Allow: 'POST' });
      return;
    }
    if (!limiter.take()) {
      sendError(res, 429, 'rate_limited', { 'Retry-After': String(limiter.retryAfterSeconds()) });
      return;
    }
    const provided = headerValue(req.headers[TOKEN_HEADER]);
    if (provided === undefined || provided === '') {
      sendError(res, 401, 'unauthorized');
      return;
    }
    if (!tokensEqual(provided, token)) {
      sendError(res, 403, 'forbidden');
      return;
    }
    const adapter = PROVIDER_SEGMENT.test(providerId) ? resolveAdapter(providerId) : undefined;
    if (!adapter) {
      sendError(res, 404, 'not_found');
      return;
    }
    if (!isJsonContentType(headerValue(req.headers['content-type']))) {
      sendError(res, 415, 'unsupported_media_type');
      return;
    }
    const body = await readBody(req, MAX_BODY_BYTES);
    if (!body.ok) {
      if (body.reason === 'too_large') sendError(res, 413, 'payload_too_large', { Connection: 'close' });
      else res.destroy();
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.body.toString('utf8'));
    } catch {
      sendError(res, 400, 'invalid_json');
      return;
    }
    const receivedAt = Date.now();
    let events: NormalizedEvent[];
    try {
      events = adapter.normalize(parsed, receivedAt);
    } catch {
      logger.warn(`${adapter.id} adapter rejected a payload`);
      sendError(res, 400, 'invalid_payload');
      return;
    }
    if (!Array.isArray(events)) events = [];
    let accepted = 0;
    const kinds: string[] = [];
    for (const ev of events.slice(0, MAX_EVENTS_PER_REQUEST)) {
      try {
        engine.ingest(ev);
        accepted += 1;
        kinds.push(ev.kind);
      } catch {
        logger.warn('engine failed to ingest an event (ignored)');
      }
    }
    logger.debug(`ingest ${adapter.id}: ${accepted} event(s)${kinds.length ? ` [${kinds.join(', ')}]` : ''}`);
    sendJson(res, 202, { accepted });
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, pathname: string, search = ''): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    // API v1 (Postgres): autenticação própria por token e CORS próprio (CORS_ORIGIN), por isso vem antes da checagem de Origin do painel
    if (pathname === '/api/v1' || pathname.startsWith('/api/v1/')) {
      await handleV1(req, res, pathname, search);
      return;
    }
    const origin = headerValue(req.headers.origin);
    if (!isAllowedOrigin(origin, boundPort, { allowRemote, devMode, hostHeader: req.headers.host })) {
      sendError(res, 403, 'forbidden_origin');
      return;
    }
    // botões de produção do painel (Postgres): só com a senha de administrador
    if (pathname === '/api/painel' || pathname.startsWith('/api/painel/')) {
      if (!isAdmin(req)) return sendError(res, 401, 'unauthorized');
      if (!limiter.take()) return sendError(res, 429, 'rate_limited', { 'Retry-After': String(limiter.retryAfterSeconds()) });
      await handlePainel(req, res, pathname, search);
      return;
    }
    if (pathname === '/api/health') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
      sendJson(res, 200, {
        ok: true,
        name: SERVER_NAME,
        version: SERVER_VERSION,
        protocol: PROTOCOL_VERSION,
        uptimeMs: Date.now() - startedAt,
        agents: engine.size,
        providers: providers(),
      });
      return;
    }
    if (pathname === '/api/state') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
      if (!viewAllowed(req, search)) return sendError(res, 401, 'unauthorized');
      sendJson(res, 200, engine.snapshot());
      return;
    }
    if (factory && pathname.startsWith('/api/fabrica/')) {
      if (!limiter.take()) return sendError(res, 429, 'rate_limited', { 'Retry-After': String(limiter.retryAfterSeconds()) });
      await handleFactory({ store: factory, vault, youtube: youtubeAccounts, publicUrl, viewAllowed, isAdmin, sendJson }, req, res, pathname, search);
      return;
    }
    const m = /^\/api\/events\/([^/]+)$/.exec(pathname);
    if (m) {
      let providerId: string;
      try {
        providerId = decodeURIComponent(m[1]);
      } catch {
        return sendError(res, 404, 'not_found');
      }
      return handleIngest(req, res, providerId);
    }
    sendError(res, 404, 'not_found');
  }

  /* ----------------------------- request handler --------------------------- */

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    applySecurityHeaders(res);
    if (!isAllowedHost(req.headers.host, boundPort, hostCheck)) {
      res.setHeader('Connection', 'close');
      sendError(res, 403, 'forbidden_host');
      return;
    }
    let pathname: string;
    let search: string;
    try {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      pathname = u.pathname;
      search = u.search;
    } catch {
      sendError(res, 400, 'bad_request');
      return;
    }
    if (pathname === '/api' || pathname.startsWith('/api/')) return handleApi(req, res, pathname, search);
    if (pathname === '/ws') {
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, 426, { error: 'upgrade_required' }, { Upgrade: 'websocket' });
      return;
    }
    return staticHandler.serve(req, res, pathname);
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      logger.error('unexpected error while handling a request');
      if (!res.headersSent) sendError(res, 500, 'internal_error');
      else res.destroy();
    });
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.on('clientError', (_err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });

  const hub = createWsHub({ engine, serverVersion: SERVER_VERSION, providers, logger });

  server.on('upgrade', (req: IncomingMessage, socket, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    try {
      if (!isAllowedHost(req.headers.host, boundPort, hostCheck)) return rejectUpgrade(socket, 403, 'Forbidden');
      let pathname: string;
      let search: string;
      try {
        const u = new URL(req.url ?? '/', 'http://127.0.0.1');
        pathname = u.pathname;
        search = u.search;
      } catch {
        return rejectUpgrade(socket, 400, 'Bad Request');
      }
      if (pathname !== '/ws') return rejectUpgrade(socket, 404, 'Not Found');
      if (!viewAllowed(req, search)) return rejectUpgrade(socket, 401, 'Unauthorized');
      // Browsers always send Origin; a missing Origin means a local non-browser client.
      const origin = headerValue(req.headers.origin);
      if (!isAllowedOrigin(origin, boundPort, { allowRemote, devMode, hostHeader: req.headers.host })) {
        logger.debug('rejected a WebSocket connection from a foreign origin');
        return rejectUpgrade(socket, 403, 'Forbidden');
      }
      hub.handleUpgrade(req, socket, head);
    } catch {
      rejectUpgrade(socket, 500, 'Internal Server Error');
    }
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.removeListener('listening', onListening);
      hub.close();
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(requestedPort, host);
  });

  boundPort = (server.address() as AddressInfo).port;
  server.on('error', (err) => logger.error(`server error: ${err.message}`));

  const ticker = setInterval(() => {
    try {
      engine.tick();
    } catch {
      logger.warn('engine tick failed (ignored)');
    }
  }, opts.tickMs ?? 1000);
  ticker.unref();

  // piloto automático da fábrica: só com banco ligado; os canais andam sozinhos (ideia -> roteiro -> produção -> auditoria)
  let pararAutopiloto: (() => void) | null = null;
  if (process.env.DATABASE_URL && opts.allowRemote) {
    void import('./factory/autopiloto.ts')
      .then((m) => {
        if (!closing) pararAutopiloto = m.iniciarAutopiloto();
      })
      .catch((e: unknown) => logger.error(`piloto automático não ligou: ${(e as Error).message}`));
  }

  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = new Promise<void>((resolve) => {
      clearInterval(ticker);
      pararAutopiloto?.();
      hub.close();
      server.close(() => resolve());
      server.closeAllConnections();
    });
    return closing;
  };

  const url = `http://${urlHost(host)}:${boundPort}`;
  return { port: boundPort, host, url, close, engine };
}
