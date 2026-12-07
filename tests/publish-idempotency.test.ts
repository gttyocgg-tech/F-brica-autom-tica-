// ============================================================
// tests/publish-idempotency.test.ts
// ============================================================
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pool } from '../server/factory/db.ts';
import { preparar } from '../server/factory/publish-tx.ts';
import { fileHash } from '../server/factory/upload.ts';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
});
const DB = process.env.TEST_DATABASE_URL; // sem banco de teste, os testes ficam pulados

let videoId: string;
let arquivo: string;

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fab-'));
  arquivo = join(dir, 'v.mp4');
  writeFileSync(arquivo, Buffer.from(`conteudo-${Math.random()}`)); // único: o hash fica gravado no banco

  const { rows: c } = await pool.query<{ id: string }>(
    `INSERT INTO channels (name, active) VALUES ('c',true) RETURNING id`,
  );
  const { rows: v } = await pool.query<{ id: string }>(
    `INSERT INTO videos (channel_id, title, state, description, tags, language)
     VALUES ($1,'t','aprovado','d','{}','pt-BR') RETURNING id`, [c[0].id],
  );
  videoId = v[0].id;
  await pool.query(`INSERT INTO compliance_runs (video_id, passed, checks) VALUES ($1,true,'[]')`, [videoId]);
  await pool.query(`UPDATE videos SET metadata_ok = true WHERE id = $1`, [videoId]);
});

describe.skipIf(!DB)('idempotência por hash', () => {
  it('hash muda com o conteúdo e é estável no mesmo arquivo', () => {
    const a = fileHash(arquivo);
    expect(fileHash(arquivo)).toBe(a);

    writeFileSync(arquivo, Buffer.from('outro conteudo'));
    expect(fileHash(arquivo)).not.toBe(a);
  });

  it('arquivo já enviado recusa o segundo preparo', async () => {
    const hash = fileHash(arquivo);
    await pool.query(
      `INSERT INTO uploads (content_hash, video_id, channel_id, state, youtube_id)
       VALUES ($1,$2,(SELECT channel_id FROM videos WHERE id = $2),'done',$3)`,
      [hash, videoId, `yt-antigo-${hash}`],
    );

    await expect(preparar(videoId, arquivo, null)).rejects.toMatchObject({ youtubeId: `yt-antigo-${hash}` });
  });

  it('recusa não cria reserva duplicada nem mexe no estado', async () => {
    const hash = fileHash(arquivo);
    await pool.query(
      `INSERT INTO uploads (content_hash, video_id, channel_id, state, youtube_id)
       VALUES ($1,$2,(SELECT channel_id FROM videos WHERE id = $2),'done',$3)`,
      [hash, videoId, `yt-1-${hash}`],
    );

    await preparar(videoId, arquivo, null).catch(() => {});
    const { rows } = await pool.query(`SELECT 1 FROM uploads WHERE content_hash = $1`, [hash]);
    expect(rows).toHaveLength(1);

    const { rows: v } = await pool.query<{ state: string }>(`SELECT state FROM videos WHERE id = $1`, [videoId]);
    expect(v[0].state).toBe('aprovado');
  });

  it('conteúdo diferente no mesmo vídeo cria reserva nova', async () => {
    const h1 = fileHash(arquivo);
    await preparar(videoId, arquivo, null);
    await pool.query(`UPDATE videos SET state = 'aprovado' WHERE id = $1`, [videoId]);

    writeFileSync(arquivo, Buffer.from(`corrigido-${Math.random()}`));
    const h2 = fileHash(arquivo);
    expect(h2).not.toBe(h1);

    await preparar(videoId, arquivo, null);
    const { rows } = await pool.query(`SELECT content_hash FROM uploads WHERE video_id = $1`, [videoId]);
    expect(rows).toHaveLength(2);
  });
});