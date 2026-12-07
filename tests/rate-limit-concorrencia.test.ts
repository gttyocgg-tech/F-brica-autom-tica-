// ============================================================
// tests/rate-limit-concorrencia.test.ts
// ============================================================
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pool } from '../server/factory/db.ts';
import { consumir, LIMITES } from '../server/factory/rate-limit.ts';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL; // sem banco de teste, os testes ficam pulados

let tokenId: string;

async function novoToken(): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO api_tokens (label, token_hash, scopes) VALUES ('t',$1,'{read}') RETURNING id`,
    [`h-${Math.random()}-${Date.now()}`],
  );
  return rows[0].id;
}

beforeEach(async () => {
  tokenId = await novoToken();
});

describe.skipIf(!DB)('rate limit sob concorrência', () => {
  it('libera exatamente a capacidade com 3x de disputa', async () => {
    const cap = LIMITES.leitura.capacity;
    const total = cap * 3;

    const res = await Promise.all(
      Array.from({ length: total }, () => consumir(tokenId, 'leitura')),
    );

    const liberados = res.filter((r) => r.allowed).length;
    // a recarga (2/s) pode devolver no máximo 1 ficha durante a rajada
    expect(liberados).toBeGreaterThanOrEqual(cap);
    expect(liberados).toBeLessThanOrEqual(cap + 1);
  });

  it('nunca deixa o balde negativo', async () => {
    await Promise.all(Array.from({ length: 400 }, () => consumir(tokenId, 'leitura')));
    const { rows } = await pool.query<{ tokens: string }>(
      `SELECT tokens FROM rate_buckets WHERE token_id = $1 AND classe = 'leitura'`, [tokenId],
    );
    expect(Number(rows[0].tokens)).toBeGreaterThanOrEqual(0);
  });

  it('não trava com dois tokens disputando classes opostas', async () => {
    const outro = await novoToken();
    const [a, b] = await Promise.all([
      Promise.all(Array.from({ length: 15 }, () => consumir(tokenId, 'render'))),
      Promise.all(Array.from({ length: 200 }, () => consumir(outro, 'leitura'))),
    ]);
    expect(a.filter((r) => r.allowed).length).toBeGreaterThanOrEqual(LIMITES.render.capacity);
    expect(a.filter((r) => r.allowed).length).toBeLessThanOrEqual(LIMITES.render.capacity + 1);
    expect(b.filter((r) => r.allowed).length).toBeGreaterThanOrEqual(LIMITES.leitura.capacity);
    expect(b.filter((r) => r.allowed).length).toBeLessThanOrEqual(LIMITES.leitura.capacity + 1);
  });

  it('Retry-After é proporcional ao déficit', async () => {
    for (let i = 0; i < LIMITES.render.capacity; i++) await consumir(tokenId, 'render');
    const r = await consumir(tokenId, 'render');
    expect(r.allowed).toBe(false);
    // refill 0.2/s => ~5s por ficha
    expect(r.retryAfterSec).toBeGreaterThanOrEqual(4);
    expect(r.retryAfterSec).toBeLessThanOrEqual(6);
  });

  it('respeita o limite exato em rajada de 50 numa capacidade 10', async () => {
    const res = await Promise.all(Array.from({ length: 50 }, () => consumir(tokenId, 'render')));
    expect(res.filter((r) => r.allowed).length).toBeGreaterThanOrEqual(10);
    expect(res.filter((r) => r.allowed).length).toBeLessThanOrEqual(11);
  });
});