// ============================================================
// server/factory/routes-tokens.ts — emissão e revogação
// ============================================================
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { pool, tx } from './db.ts';
import { shape, f, ok, problem } from './http-kit.ts';

export async function criarToken(ctx: { body: Record<string, unknown> }) {
  const s = shape(ctx.body, {
    label: f.str(3, 60),
    scopes: f.oneOf('read', 'write', 'publish', 'admin'),
    canal: f.uuid(),
  });
  if ('error' in s) return s.error;

  const raw = `fab_${randomBytes(24).toString('base64url')}`;
  const { rows } = await pool.query(
    `INSERT INTO api_tokens (label, token_hash, scopes, channel_id)
     VALUES ($1,$2,$3,$4) RETURNING id, created_at`,
    [s.data.label, createHash('sha256').update(raw).digest('hex'), [s.data.scopes], s.data.canal],
  );
  // o token cru aparece uma vez só
  return ok({ id: rows[0].id, token: raw, criadoEm: rows[0].created_at }, { status: 201 });
}

export async function revogarToken(id: string) {
  const { rowCount } = await pool.query(`UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [id]);
  if (!rowCount) return problem('NOT_FOUND', 'token inexistente ou ja revogado');
  return ok(null, { status: 204 });
}

/**
 * Cria o primeiro token admin. Só funciona enquanto não existir nenhum e exige o segredo de instalação
 * (FABRICA_BOOTSTRAP_SECRET, no header x-bootstrap-secret): sem ele, quem achasse a URL primeiro viraria admin.
 */
export async function bootstrap(ctx: { body: Record<string, unknown>; headers: Headers }) {
  const esperado = process.env.FABRICA_BOOTSTRAP_SECRET ?? '';
  if (esperado.length < 16) return problem('UNAVAILABLE', 'bootstrap desativado: defina FABRICA_BOOTSTRAP_SECRET (16+ caracteres)');
  const a = Buffer.from(ctx.headers.get('x-bootstrap-secret') ?? '');
  const b = Buffer.from(esperado);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return problem('UNAUTHORIZED', 'segredo de instalacao invalido');

  const s2 = shape(ctx.body, { label: f.str(3, 60) });
  if ('error' in s2) return s2.error;

  const raw = `fab_${randomBytes(24).toString('base64url')}`;
  const criou = await tx(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(727275)`); // duas chamadas ao mesmo tempo: só uma cria
    const { rows } = await c.query<{ n: string }>(`SELECT count(*) AS n FROM api_tokens WHERE 'admin' = ANY(scopes) AND revoked_at IS NULL`);
    if (Number(rows[0].n) > 0) return false;
    await c.query(`INSERT INTO api_tokens (label, token_hash, scopes) VALUES ($1,$2,'{admin}')`, [
      s2.data.label, createHash('sha256').update(raw).digest('hex'),
    ]);
    return true;
  });
  if (!criou) return problem('CONFLICT', 'ja existe token admin');
  return ok({ token: raw, guarde: 'aparece uma unica vez' }, { status: 201 });
}
