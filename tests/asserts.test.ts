// ============================================================
// tests/asserts.test.ts
// ============================================================
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pool } from '../server/factory/db.ts';
import { RuleError, assertPodeAprovar, assertPodePublicar, assertPodeRender, guard } from '../server/factory/asserts.ts';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL; // sem banco de teste, os testes ficam pulados

let videoId: string;
let canalId: string;

async function semear(state: string, extra: Partial<{ youtube_id: string; template_id: string }> = {}) {
  const { rows: c } = await pool.query<{ id: string }>(
    `INSERT INTO channels (name, active) VALUES ($1, true) RETURNING id`, [`c-${Math.random()}`],
  );
  canalId = c[0].id;
  const { rows: v } = await pool.query<{ id: string }>(
    `INSERT INTO videos (channel_id, title, state, template_id, voice_profile_id, youtube_id)
     VALUES ($1,'t',$2,$3,$3,$4) RETURNING id`,
    [canalId, state, extra.template_id ?? null, extra.youtube_id ?? null],
  );
  videoId = v[0].id;
  await pool.query(`INSERT INTO assets (video_id, role, storage_key, content_hash) VALUES ($1,'imagem','k','h')`, [videoId]);
  return videoId;
}

beforeEach(async () => {
  await pool.query(`UPDATE settings SET value = 'false'::jsonb WHERE key = 'kill_switch'`);
});

describe.skipIf(!DB)('regras de estado', () => {
  it('recusa render fora de estado valido', async () => {
    await semear('publicado');
    await expect(assertPodeRender(videoId)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('recusa render sem template', async () => {
    await semear('roteiro');
    await expect(assertPodeRender(videoId)).rejects.toBeInstanceOf(RuleError);
  });

  it('recusa aprovar com erro grave em aberto', async () => {
    await semear('auditoria');
    await pool.query(
      `INSERT INTO audit_issues (video_id, sev, at_sec, text) VALUES ($1,'grave',10,'x')`, [videoId],
    );
    await pool.query(
      `INSERT INTO originality_runs (video_id, own_ratio, literal_ratio, score, passed, sentences)
       VALUES ($1, 0.5, 0.3, 7, true, '[]')`, [videoId],
    );
    await expect(assertPodeAprovar(videoId)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('recusa publicar com kill switch ligado', async () => {
    await semear('aprovado');
    await pool.query(`UPDATE settings SET value = 'true'::jsonb WHERE key = 'kill_switch'`);
    await expect(assertPodePublicar(videoId)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });

  it('recusa publicar video ja enviado', async () => {
    await semear('aprovado', { youtube_id: `yt-${Math.random()}` });
    await expect(assertPodePublicar(videoId)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('bloqueia canal com strike no limite', async () => {
    await semear('aprovado');
    for (let i = 0; i < 2; i++) {
      await pool.query(`INSERT INTO strikes (channel_id, kind) VALUES ($1,'copyright')`, [canalId]);
    }
    await expect(assertPodePublicar(videoId)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
});

describe.skipIf(!DB)('guard', () => {
  it('converte RuleError em problem+json', async () => {
    const r = await guard(async () => { throw new RuleError('CONFLICT', 'x'); });
    expect('status' in r && r.status).toBe(409);
    expect('body' in r && (r.body as { code: string }).code).toBe('CONFLICT');
  });

  it('acrescenta Retry-After em QUOTA', async () => {
    const r = await guard(async () => { throw new RuleError('QUOTA', 'x'); });
    expect('headers' in r && r.headers?.['Retry-After']).toBe('3600');
  });

  it('deixa erro inesperado subir', async () => {
    await expect(guard(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
  });
});