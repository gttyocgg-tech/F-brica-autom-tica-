// Precisa de Postgres migrado: TEST_DATABASE_URL=... npx vitest run tests/rate-limit.test.ts
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!URL)('rate limit', () => {
  let pool: typeof import('../server/factory/db.ts').pool;
  let rl: typeof import('../server/factory/rate-limit.ts');
  let tokenId: string;

  const novoToken = async () =>
    (await pool.query<{ id: string }>(`INSERT INTO api_tokens (label, token_hash, scopes) VALUES ('t',$1,'{read}') RETURNING id`, [`h-${Math.random()}`])).rows[0].id;

  beforeAll(async () => {
    process.env.DATABASE_URL = URL!;
    ({ pool } = await import('../server/factory/db.ts'));
    rl = await import('../server/factory/rate-limit.ts');
  });
  afterAll(async () => {
    await pool?.end();
  });
  beforeEach(async () => {
    tokenId = await novoToken();
  });

  it('permite até a capacidade e nega em seguida', async () => {
    for (let i = 0; i < rl.LIMITES.leitura.capacity; i++) {
      expect((await rl.consumir(tokenId, 'leitura')).allowed).toBe(true);
    }
    const negado = await rl.consumir(tokenId, 'leitura');
    expect(negado.allowed).toBe(false);
    expect(negado.retryAfterSec).toBeGreaterThan(0);
  });

  it('recarrega com o tempo', async () => {
    await rl.consumir(tokenId, 'render');
    await pool.query(`UPDATE rate_buckets SET tokens = 0, updated_at = now() - interval '60 seconds' WHERE token_id = $1`, [tokenId]);
    const r = await rl.consumir(tokenId, 'render'); // 60 s * 0,2/s = 12 → enche até 10
    expect(r.allowed).toBe(true);
    expect(r.restante).toBe(9);
  });

  it('separa classes do mesmo token', async () => {
    for (let i = 0; i < 10; i++) await rl.consumir(tokenId, 'render');
    expect((await rl.consumir(tokenId, 'render')).allowed).toBe(false);
    expect((await rl.consumir(tokenId, 'leitura')).allowed).toBe(true);
  });

  it('não vaza o balde para outro token', async () => {
    for (let i = 0; i < 10; i++) await rl.consumir(tokenId, 'render');
    expect((await rl.consumir(await novoToken(), 'render')).allowed).toBe(true);
  });

  it('rajada simultânea não fura o limite', async () => {
    const res = await Promise.all(Array.from({ length: 30 }, () => rl.consumir(tokenId, 'render')));
    expect(res.filter((r) => r.allowed).length).toBeGreaterThanOrEqual(10);
    expect(res.filter((r) => r.allowed).length).toBeLessThanOrEqual(11);
  });

  it('comLimite devolve 429 com Retry-After', async () => {
    for (let i = 0; i < 10; i++) await rl.consumir(tokenId, 'render');
    const r = await rl.comLimite(tokenId, 'render', async () => 'ok');
    expect(r).toMatchObject({ status: 429, headers: { 'X-RateLimit-Remaining': '0' } });
    expect(Number((r as { headers: Record<string, string> }).headers['Retry-After'])).toBeGreaterThan(0);
  });

  it('limparBaldes remove os antigos', async () => {
    await rl.consumir(tokenId, 'leitura');
    await pool.query(`UPDATE rate_buckets SET updated_at = now() - interval '10 days' WHERE token_id = $1`, [tokenId]);
    await rl.limparBaldes(7);
    expect((await pool.query(`SELECT 1 FROM rate_buckets WHERE token_id = $1`, [tokenId])).rowCount).toBe(0);
  });

  it('migração 007: estados válidos e padrão', async () => {
    const ch = (await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('s') RETURNING id`)).rows[0].id;
    const v = (await pool.query<{ state: string }>(`INSERT INTO videos (channel_id, title) VALUES ($1,'x') RETURNING state`, [ch])).rows[0];
    expect(v.state).toBe('pauta');
    await expect(pool.query(`UPDATE videos SET state = 'qualquer' WHERE channel_id = $1`, [ch])).rejects.toThrow(/videos_state_check/);
  });
});
