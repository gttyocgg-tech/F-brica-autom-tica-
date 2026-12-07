// ============================================================
// server/factory/http-kit.ts
// ============================================================
import { createHash, timingSafeEqual } from 'node:crypto';
import { pool } from './db.ts';

export type Scope = 'read' | 'write' | 'publish' | 'admin';

export interface Auth {
  tokenId: string;
  scopes: Scope[];
  channelId: string | null;
}

const CODES = {
  BAD_BODY: 400, INVALID: 422, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404,
  CONFLICT: 409, PRECONDITION: 412, RATE_LIMITED: 429, QUOTA: 429, UNAVAILABLE: 503, INTERNAL: 500,
} as const;

export type Code = keyof typeof CODES;

/** RFC 9457. O painel ramifica por `code`, nunca por `detail`. */
export interface Reply {
  status: number;
  contentType: string;
  body: unknown;
  headers?: Record<string, string>;
}

export function problem(code: Code, detail: string, extra?: Record<string, unknown>) {
  return {
    status: CODES[code],
    contentType: 'application/problem+json',
    body: { type: `https://fabrica.local/erros/${code.toLowerCase()}`, title: code, status: CODES[code], code, detail, ...extra },
  };
}

export function ok(data: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  return { status: init.status ?? 200, contentType: 'application/json', body: data, headers: init.headers };
}

export function accepted(location: string, retryAfterSec = 5) {
  return {
    status: 202,
    contentType: 'application/json',
    body: { status: 'aceito', acompanhe: location },
    headers: { Location: location, 'Retry-After': String(retryAfterSec) },
  };
}

// ---------- autenticação por escopo ----------
export async function authenticate(header: string | undefined, need: Scope[]): Promise<Auth | Reply> {
  if (!header?.startsWith('Bearer ')) return problem('UNAUTHORIZED', 'token ausente');
  const raw = header.slice(7);
  const hash = createHash('sha256').update(raw).digest('hex');

  const { rows } = await pool.query<{
    id: string; scopes: Scope[]; channel_id: string | null;
  }>(
    `UPDATE api_tokens SET last_used_at = now()
      WHERE token_hash = $1 AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > now())
      RETURNING id, scopes, channel_id`,
    [hash],
  );
  const t = rows[0];
  if (!t) return problem('UNAUTHORIZED', 'token invalido ou expirado');
  if (!need.every((s) => t.scopes.includes(s) || t.scopes.includes('admin'))) {
    return problem('FORBIDDEN', `precisa de escopo ${need.join(', ')}`);
  }
  return { tokenId: t.id, scopes: t.scopes, channelId: t.channel_id };
}

/** Canal do token, quando ele é restrito a um canal. */
export function channelScope(auth: Auth, pedido: string): boolean {
  return auth.channelId === null || auth.channelId === pedido;
}

// ---------- rate limit ----------
const buckets = new Map<string, { n: number; reset: number }>();

export function rateLimit(tokenId: string, max: number, windowMs = 60_000): boolean {
  const now = Date.now();
  const b = buckets.get(tokenId);
  if (!b || b.reset < now) {
    buckets.set(tokenId, { n: 1, reset: now + windowMs });
    return true;
  }
  b.n++;
  return b.n <= max;
}

// ---------- idempotência ----------
export interface IdemResult {
  replay?: { status: number; body: unknown; contentType: string };
  commit: (status: number, body: unknown) => Promise<void>;
  /** Libera a chave quando a operação falhou, para o cliente poder tentar de novo. */
  abort: () => Promise<void>;
}

export async function idempotency(
  auth: Auth, key: string | undefined, route: string, body: unknown,
): Promise<IdemResult | { error: ReturnType<typeof problem> }> {
  if (!key) return { commit: async () => {}, abort: async () => {} };
  if (key.length < 16 || key.length > 128) {
    return { error: problem('BAD_BODY', 'Idempotency-Key deve ter 16-128 chars') };
  }

  const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const { rows } = await pool.query<{
    request_hash: string; status: number | null; response: unknown;
  }>(
    `INSERT INTO idempotency_keys (key, token_id, route, request_hash)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (key, token_id) DO NOTHING
     RETURNING request_hash, status, response`,
    [key, auth.tokenId, route, hash],
  );

  if (!rows[0]) {
    const { rows: ex } = await pool.query<{ request_hash: string; status: number | null; response: unknown }>(
      `SELECT request_hash, status, response FROM idempotency_keys WHERE key = $1 AND token_id = $2`,
      [key, auth.tokenId],
    );
    const r = ex[0];
    if (r.request_hash !== hash) {
      return { error: problem('CONFLICT', 'mesma Idempotency-Key com corpo diferente') };
    }
    if (r.status === null) return { error: problem('CONFLICT', 'requisicao em andamento', { retry: true }) };
    return { replay: { status: r.status, body: r.response, contentType: 'application/json' }, commit: async () => {}, abort: async () => {} };
  }

  return {
    abort: async () => {
      await pool.query(`DELETE FROM idempotency_keys WHERE key = $1 AND token_id = $2 AND status IS NULL`, [key, auth.tokenId]);
    },
    commit: async (status, resp) => {
      await pool.query(
        `UPDATE idempotency_keys SET status = $3, response = $4 WHERE key = $1 AND token_id = $2`,
        [key, auth.tokenId, status, JSON.stringify(resp)],
      );
    },
  };
}

// ---------- paginação por cursor ----------
export interface Page { limit: number; cursor: { ts: string; id: string } | null }

export function parsePage(url: URL, max = 100): Page | { error: ReturnType<typeof problem> } {
  const limit = Math.min(max, Math.max(1, Number(url.searchParams.get('limit') ?? 30)));
  const raw = url.searchParams.get('cursor');
  if (!raw) return { limit, cursor: null };
  try {
    const [ts, id] = Buffer.from(raw, 'base64url').toString().split('|');
    if (!ts || !id) throw new Error();
    return { limit, cursor: { ts, id } };
  } catch {
    return { error: problem('INVALID', 'cursor malformado') };
  }
}

export function nextCursor(ts: string, id: string): string {
  return Buffer.from(`${ts}|${id}`).toString('base64url');
}

// ---------- ETag ----------
export function etagOf(data: unknown): string {
  return `"${createHash('sha256').update(JSON.stringify(data)).digest('base64url').slice(0, 27)}"`;
}

export function notModified(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const a = Buffer.from(ifNoneMatch.replace(/^W\//, ''));
  const b = Buffer.from(etag);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---------- validação ----------
// Cada campo devolve { v } (valor aceito) ou { err } (motivo). Não dá para usar "T | string":
// um texto válido seria confundido com mensagem de erro.
export type Field<T> = (v: unknown) => { v: T } | { err: string };

const good = <T>(v: T) => ({ v });
const fail = (err: string) => ({ err });

export const f = {
  str: (min = 1, max = 500): Field<string> => (v) =>
    typeof v === 'string' && v.length >= min && v.length <= max ? good(v) : fail(`string ${min}-${max}`),
  int: (min: number, max: number): Field<number> => (v) =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? good(v) : fail(`inteiro ${min}-${max}`),
  bool: (): Field<boolean> => (v) => (typeof v === 'boolean' ? good(v) : fail('boolean')),
  iso: (): Field<string> => (v) =>
    typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? good(new Date(v).toISOString()) : fail('data ISO 8601'),
  uuid: (): Field<string> => (v) =>
    typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? good(v) : fail('uuid'),
  /** Aceita "a, b, c" ou ["a","b","c"]. Normaliza para lista limpa. */
  tags: (max = 30, tam = 30): Field<string[]> => (v) => {
    let bruto: unknown[];
    if (typeof v === 'string') bruto = v.split(',');
    else if (Array.isArray(v)) bruto = v;
    else return fail('lista ou texto separado por virgula');
    const limpo = bruto.map((x) => (typeof x === 'string' ? x.trim().toLowerCase() : '')).filter(Boolean);
    if (limpo.length > max) return fail(`maximo ${max} tags`);
    if (limpo.some((t) => t.length > tam)) return fail(`tag acima de ${tam} chars`);
    if (new Set(limpo).size !== limpo.length) return fail('tag repetida');
    return good(limpo);
  },
  oneOf: <T extends string>(...opts: T[]): Field<T> => (v) =>
    typeof v === 'string' && (opts as string[]).includes(v) ? good(v as T) : fail(`um de ${opts.join(', ')}`),
};

export function shape<T extends Record<string, Field<unknown>>>(
  body: Record<string, unknown>, spec: T,
): { data: { [K in keyof T]: T[K] extends Field<infer U> ? U : never } } | { error: ReturnType<typeof problem> } {
  const out: Record<string, unknown> = {};
  const erros: Record<string, string> = {};
  for (const [k, fn] of Object.entries(spec)) {
    const r = fn(body[k]);
    if ('err' in r) erros[k] = r.err;
    else out[k] = r.v;
  }
  if (Object.keys(erros).length) return { error: problem('INVALID', 'campos invalidos', { campos: erros }) };
  return { data: out as never };
}

/**
 * Como shape(), mas só valida as chaves presentes. Exige ao menos uma.
 * `strict` recusa chave desconhecida; `require` lista chaves obrigatórias (e que não aceitam null).
 */
export function shapePartial<T extends Record<string, Field<unknown>>>(
  body: Record<string, unknown>,
  spec: T,
  opts: { strict?: boolean; require?: (keyof T)[] } = {},
): { data: Partial<{ [K in keyof T]: (T[K] extends Field<infer U> ? U : never) | null }> }
  | { error: ReturnType<typeof problem> } {
  const erros: Record<string, string> = {};
  const out: Record<string, unknown> = {};

  if (opts.strict) {
    for (const k of Object.keys(body)) {
      if (!(k in spec)) erros[k] = 'campo desconhecido';
    }
  }

  for (const [k, fn] of Object.entries(spec)) {
    if (!(k in body)) continue;
    if (body[k] === null) {
      if (opts.require?.includes(k as keyof T)) erros[k] = 'nao pode ser nulo';
      else out[k] = null;
      continue;
    }
    const r = fn(body[k]);
    if ('err' in r) erros[k] = r.err;
    else out[k] = r.v;
  }

  for (const k of opts.require ?? []) {
    if (!(k in out)) erros[k as string] ??= 'obrigatorio';
  }

  if (Object.keys(erros).length) return { error: problem('INVALID', 'campos invalidos', { campos: erros }) };
  if (Object.keys(out).length === 0) return { error: problem('BAD_BODY', 'envie ao menos um campo') };
  return { data: out as never };
}
