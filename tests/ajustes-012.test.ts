// Migração 012 e o que veio junto: cascatas, flags booleanas, CORS, bootstrap do primeiro admin, aprovar.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL;

import { pool } from '../server/factory/db.ts';
import { booleano, numero } from '../server/factory/settings.ts';
import { cabecalhosCors, preflight } from '../server/factory/cors.ts';
import { bootstrap } from '../server/factory/routes-tokens.ts';
import { assertPodeAprovar } from '../server/factory/asserts.ts';

describe('CORS', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('sem CORS_ORIGIN nada é liberado', () => {
    vi.stubEnv('CORS_ORIGIN', '');
    expect(cabecalhosCors('https://a.com')).toEqual({});
    expect(preflight('https://a.com')).toBeNull();
  });
  it('só as origens listadas; sem Origin não há cabeçalho', () => {
    vi.stubEnv('CORS_ORIGIN', 'https://a.com, https://b.com');
    expect(cabecalhosCors('https://b.com')['Access-Control-Allow-Origin']).toBe('https://b.com');
    expect(cabecalhosCors('https://c.com')).toEqual({});
    expect(cabecalhosCors(null)).toEqual({});
    expect(preflight('https://a.com')?.status).toBe(204);
  });
  it('* libera todas', () => {
    vi.stubEnv('CORS_ORIGIN', '*');
    expect(cabecalhosCors('https://z.com')['Access-Control-Allow-Origin']).toBe('*');
  });
});

describe.skipIf(!DB)('banco', () => {
  const novoVideo = async (state = 'revisao') => {
    const ch = (await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('aj') RETURNING id`)).rows[0].id;
    return (await pool.query<{ id: string }>(`INSERT INTO videos (channel_id, title, state) VALUES ($1,'v',$2) RETURNING id`, [ch, state])).rows[0].id;
  };

  it('apagar o vídeo apaga o que depende dele', async () => {
    const v = await novoVideo();
    const ch = (await pool.query<{ channel_id: string }>(`SELECT channel_id FROM videos WHERE id = $1`, [v])).rows[0].channel_id;
    await pool.query(`INSERT INTO compliance_runs (video_id, passed, checks) VALUES ($1,true,'[]')`, [v]);
    await pool.query(`INSERT INTO originality_runs (video_id, own_ratio, literal_ratio, score, passed, sentences) VALUES ($1,1,0,10,true,'[]')`, [v]);
    await pool.query(`INSERT INTO audit_issues (video_id, sev, text) VALUES ($1,'leve','x')`, [v]);
    await pool.query(`INSERT INTO uploads (content_hash, video_id, channel_id) VALUES ($1,$2,$3)`, [`h-${crypto.randomUUID()}`, v, ch]);
    await pool.query(`INSERT INTO assets (video_id, role, storage_key, content_hash) VALUES ($1,'clipe','k',$2)`, [v, crypto.randomUUID()]);

    await pool.query(`DELETE FROM videos WHERE id = $1`, [v]);
    for (const t of ['compliance_runs', 'originality_runs', 'audit_issues', 'uploads', 'assets']) {
      expect((await pool.query(`SELECT 1 FROM ${t} WHERE video_id = $1`, [v])).rowCount, t).toBe(0);
    }
  });

  it('video_id inexistente agora é recusado', async () => {
    await expect(pool.query(`INSERT INTO compliance_runs (video_id, passed, checks) VALUES ($1,true,'[]')`, [crypto.randomUUID()])).rejects.toThrow(/foreign key/);
  });

  it('booleano e numero leem o que o banco tem, inclusive texto', async () => {
    const k = `t_${crypto.randomUUID()}`;
    const set = (v: unknown) => pool.query(`INSERT INTO settings (key, value) VALUES ($1,$2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [k, JSON.stringify(v)]);
    expect(await booleano(k, true)).toBe(true); // ausente: padrão
    await set(false); expect(await booleano(k, true)).toBe(false);
    await set('false'); expect(await booleano(k, true)).toBe(false);
    await set('true'); expect(await booleano(k, false)).toBe(true);
    await set(0.3); expect(await numero(k, 9)).toBe(0.3);
    await set('lixo'); expect(await numero(k, 9)).toBe(9);
  });

  it('aprovar exige auditoria feita e aprovada', async () => {
    const v = await novoVideo();
    await pool.query(`INSERT INTO originality_runs (video_id, own_ratio, literal_ratio, score, passed, sentences) VALUES ($1,1,0,10,true,'[]')`, [v]);
    await expect(assertPodeAprovar(v)).rejects.toMatchObject({ message: /nunca auditado/ });
    await pool.query(`INSERT INTO compliance_runs (video_id, passed, checks) VALUES ($1,false,'[]')`, [v]);
    await expect(assertPodeAprovar(v)).rejects.toMatchObject({ message: /compliance reprovado/ });
    await pool.query(`INSERT INTO compliance_runs (video_id, passed, checks) VALUES ($1,true,'[]')`, [v]);
    await expect(assertPodeAprovar(v)).rejects.toMatchObject({ message: /metadados/ });
    await pool.query(`UPDATE videos SET metadata_ok = true WHERE id = $1`, [v]);
    await expect(assertPodeAprovar(v)).resolves.toMatchObject({ id: v });
  });

  describe('bootstrap do primeiro admin', () => {
    // v1-bridge.test.ts também mexe nos tokens admin: serializa pelo banco (travas por sessão)
    let trava: import('pg').PoolClient | undefined;
    beforeAll(async () => { trava = await pool.connect(); await trava.query('SELECT pg_advisory_lock(990011)'); });
    afterAll(async () => { await trava?.query('SELECT pg_advisory_unlock(990011)'); trava?.release(); });
    beforeEach(async () => {
      await pool.query(`UPDATE api_tokens SET revoked_at = now() WHERE 'admin' = ANY(scopes) AND revoked_at IS NULL`);
      vi.stubEnv('FABRICA_BOOTSTRAP_SECRET', 'segredo-de-instalacao-123');
    });
    afterEach(() => vi.unstubAllEnvs());
    const chamar = (segredo: string | null) =>
      bootstrap({ body: { label: 'primeiro admin' }, headers: new Headers(segredo ? { 'x-bootstrap-secret': segredo } : {}) });

    it('sem segredo configurado, desativado', async () => {
      vi.stubEnv('FABRICA_BOOTSTRAP_SECRET', '');
      expect(await chamar('qualquer')).toMatchObject({ status: 503 });
    });
    it('segredo errado ou ausente: 401 e nada é criado', async () => {
      expect(await chamar(null)).toMatchObject({ status: 401 });
      expect(await chamar('errado-errado-errado')).toMatchObject({ status: 401 });
    });
    it('cria um admin; a segunda chamada (mesmo ao mesmo tempo) recusa', async () => {
      const r = await Promise.all([chamar('segredo-de-instalacao-123'), chamar('segredo-de-instalacao-123'), chamar('segredo-de-instalacao-123')]);
      expect(r.filter((x) => x.status === 201)).toHaveLength(1);
      expect(r.filter((x) => x.status === 409)).toHaveLength(2);
      const ok = r.find((x) => x.status === 201)!;
      expect((ok.body as { token: string }).token).toMatch(/^fab_/);
    });
  });
});
