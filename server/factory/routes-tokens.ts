// ============================================================
// server/factory/routes-tokens.ts — emissão e revogação
// ============================================================
import { randomBytes, createHash } from 'node:crypto';
import { pool } from './db.ts';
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