// ============================================================
// server/factory/rate-limit.ts — janela por token bucket no Postgres
// ============================================================
import { pool } from './db.ts';

export interface Limiter { capacity: number; refillPerSec: number }

export const LIMITES: Record<string, Limiter> = {
  leitura:      { capacity: 120, refillPerSec: 2 },
  render:       { capacity: 10,  refillPerSec: 0.2 },
  publicacao:   { capacity: 20,  refillPerSec: 0.3 },
  oauth:        { capacity: 5,   refillPerSec: 0.05 },
  admin:        { capacity: 60,  refillPerSec: 1 },
};

export interface RateResult {
  allowed: boolean;
  restante: number;
  retryAfterSec: number;
}

/**
 * Consome 1 do balde. Serializa por linha com FOR UPDATE, então
 * duas réplicas não furam o limite.
 */
export async function consumir(tokenId: string, classe: string): Promise<RateResult> {
  const lim = LIMITES[classe] ?? LIMITES.leitura;
  const c = await pool.connect();

  try {
    await c.query('BEGIN');

    // garante a linha antes de travar: sem isso, as primeiras requisições simultâneas
    // não têm o que travar, colidem na chave e passam sem limite
    await c.query(
      `INSERT INTO rate_buckets (token_id, classe, tokens) VALUES ($1,$2,$3)
       ON CONFLICT (token_id, classe) DO NOTHING`,
      [tokenId, classe, lim.capacity],
    );
    const { rows } = await c.query<{ tokens: string; elapsed: string }>(
      `SELECT tokens, EXTRACT(EPOCH FROM (now() - updated_at))::text AS elapsed
         FROM rate_buckets WHERE token_id = $1 AND classe = $2 FOR UPDATE`,
      [tokenId, classe],
    );
    const decorrido = Math.max(0, Number(rows[0].elapsed));
    const tokens = Math.min(lim.capacity, Number(rows[0].tokens) + decorrido * lim.refillPerSec);

    const depois = tokens - 1;
    const allowed = depois >= 0;

    await c.query(
      `UPDATE rate_buckets SET tokens = $3, updated_at = now()
        WHERE token_id = $1 AND classe = $2`,
      [tokenId, classe, Math.max(0, depois)],
    );
    await c.query('COMMIT');

    return {
      allowed,
      restante: Math.floor(Math.max(0, depois)),
      retryAfterSec: allowed ? 0 : Math.ceil(-depois / lim.refillPerSec),
    };
  } catch {
    await c.query('ROLLBACK').catch(() => {});
    // falha aberta: melhor passar do que derrubar tudo por causa do limitador
    return { allowed: true, restante: 0, retryAfterSec: 0 };
  } finally {
    c.release();
  }
}

/** Envolve um handler: 429 com Retry-After quando estourar. */
export async function comLimite<T>(
  tokenId: string, classe: string, run: (r: RateResult) => Promise<T>,
): Promise<T | { status: 429; contentType: string; body: unknown; headers: Record<string, string> }> {
  const r = await consumir(tokenId, classe);
  if (!r.allowed) {
    return {
      status: 429,
      contentType: 'application/problem+json',
      body: {
        type: 'https://fabrica.local/erros/rate_limited',
        title: 'RATE_LIMITED',
        status: 429,
        code: 'RATE_LIMITED',
        detail: `limite de ${(LIMITES[classe] ?? LIMITES.leitura).capacity} em rajada`,
      },
      headers: { 'Retry-After': String(r.retryAfterSec), 'X-RateLimit-Remaining': '0' },
    };
  }
  return run(r);
}

export async function limparBaldes(dias = 7) {
  await pool.query(
    `DELETE FROM rate_buckets WHERE updated_at < now() - ($1 || ' days')::interval`, [dias],
  );
}