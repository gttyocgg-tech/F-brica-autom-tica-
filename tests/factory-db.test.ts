// Testes contra um Postgres de verdade. Só rodam quando TEST_DATABASE_URL existe
// (banco já migrado: DATABASE_URL=... node scripts/migrate.mjs).
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!URL)('fábrica com Postgres', () => {
  let pool: typeof import('../server/factory/db.ts').pool;

  beforeAll(async () => {
    process.env.DATABASE_URL = URL!;
    ({ pool } = await import('../server/factory/db.ts'));
  });
  afterAll(async () => {
    await pool?.end();
  });

  const newChannel = async () => (await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('t') RETURNING id`)).rows[0].id;
  const newVideo = async (channelId: string) => (await pool.query<{ id: string }>(`INSERT INTO videos (channel_id, title) VALUES ($1,'v') RETURNING id`, [channelId])).rows[0].id;
  const day = (n: number, h = 12) => {
    const d = new Date(Date.now() + n * 86_400_000);
    d.setUTCHours(h, 0, 0, 0);
    return d;
  };

  it('slots: recusa vídeo colado, aceita outro dia, respeita o limite diário', async () => {
    const { scheduleVideo, SlotTaken, SlotInvalid } = await import('../server/factory/slots.ts');
    const ch = await newChannel();
    const [a, b, c, d] = [await newVideo(ch), await newVideo(ch), await newVideo(ch), await newVideo(ch)];
    await scheduleVideo(a, ch, day(10, 11), 'publico');
    await expect(scheduleVideo(b, ch, day(10, 12), 'publico')).rejects.toBeInstanceOf(SlotTaken); // 1h < 3h
    await scheduleVideo(b, ch, day(10, 15), 'publico');
    await expect(scheduleVideo(c, ch, day(10, 19), 'publico')).rejects.toThrow(/limite diário/);
    await scheduleVideo(c, ch, day(11, 11), 'privado');
    await expect(scheduleVideo(d, ch, new Date(Date.now() + 10 * 60_000), 'publico')).rejects.toBeInstanceOf(SlotInvalid);
    const { rows } = await pool.query(`SELECT visibility, publish_at, upload_at FROM video_schedule WHERE video_id = ANY($1)`, [[a, c]]);
    const pub = rows.find((r) => r.visibility === 'publico');
    expect(pub.publish_at.getTime() - pub.upload_at.getTime()).toBe(3_600_000);
  });

  it('quota: reserva por projeto, esgota e devolve', async () => {
    const { reserveForChannel, refund, channelQuota, QuotaExhausted } = await import('../server/factory/quota.ts');
    const ch = await newChannel();
    const proj = (await pool.query<{ id: string }>(`INSERT INTO oauth_projects (label, client_id, units_budget) VALUES ($1,'x',3200) RETURNING id`, [`p-${randomUUID()}`])).rows[0].id;
    await pool.query(`INSERT INTO channel_projects (channel_id, project_id) VALUES ($1,$2)`, [ch, proj]);
    const r1 = await reserveForChannel(ch, 1600);
    await reserveForChannel(ch, 1600);
    await expect(reserveForChannel(ch, 1600)).rejects.toBeInstanceOf(QuotaExhausted);
    expect((await channelQuota(ch)).uploadsLeft).toBe(0);
    await refund(r1);
    expect((await channelQuota(ch)).uploadsLeft).toBe(1);
  });

  it('quota: dois uploads ao mesmo tempo não furam o teto', async () => {
    const { reserveForChannel } = await import('../server/factory/quota.ts');
    const ch = await newChannel();
    const proj = (await pool.query<{ id: string }>(`INSERT INTO oauth_projects (label, client_id, units_budget) VALUES ($1,'x',1600) RETURNING id`, [`p-${randomUUID()}`])).rows[0].id;
    await pool.query(`INSERT INTO channel_projects (channel_id, project_id) VALUES ($1,$2)`, [ch, proj]);
    const res = await Promise.allSettled([reserveForChannel(ch, 1600), reserveForChannel(ch, 1600), reserveForChannel(ch, 1600)]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('render: args vão como jsonb e voltam como lista', async () => {
    const { enqueue, claimJob } = await import('../server/factory/render.ts');
    const ch = await newChannel();
    const v = await newVideo(ch);
    const tpl = (await pool.query<{ id: string }>(`INSERT INTO templates (name, version, spec) VALUES ($1,1,'{}') RETURNING id`, [`t-${randomUUID()}`])).rows[0].id;
    const voice = (await pool.query<{ id: string }>(`INSERT INTO voice_profiles (channel_id, provider, voice_id, profile_hash) VALUES ($1,'p','v','h') RETURNING id`, [ch])).rows[0].id;
    await pool.query(`UPDATE render_jobs SET status = 'done' WHERE status = 'queued'`);
    const id = await enqueue({ videoId: v, templateId: tpl, voiceProfileId: voice, args: ['-i', 'a.mp4', 'b.mp4'] });
    const job = await claimJob();
    expect(job?.id).toBe(id);
    expect(job?.args).toEqual(['-i', 'a.mp4', 'b.mp4']);
    expect(await claimJob()).toBeNull();
  });

  it('manifest: grava, confere, detecta mudança de asset e re-renderiza com o mesmo seed', async () => {
    const { writeManifest, verifyManifest, rerender } = await import('../server/factory/manifest.ts');
    const { enqueue } = await import('../server/factory/render.ts');
    const ch = await newChannel();
    const v = await newVideo(ch);
    const tpl = (await pool.query<{ id: string }>(`INSERT INTO templates (name, version, spec) VALUES ($1,1,'{}') RETURNING id`, [`t-${randomUUID()}`])).rows[0].id;
    const voice = (await pool.query<{ id: string }>(`INSERT INTO voice_profiles (channel_id, provider, voice_id, profile_hash) VALUES ($1,'p','v','h') RETURNING id`, [ch])).rows[0].id;
    const job = await enqueue({ videoId: v, templateId: tpl, voiceProfileId: voice, args: ['-i', 'x'] });
    await writeManifest(job, { videoId: v, templateId: tpl, templateSpec: { a: 1 }, voiceProfileId: voice, voiceHash: 'h', assets: [{ role: 'imagem', contentHash: 'aaa' }], args: ['-i', 'x'], seed: 42, cta: null });
    await verifyManifest(job); // íntegro
    await pool.query(`UPDATE render_manifests SET manifest = jsonb_set(manifest, '{assets,0,contentHash}', '"bbb"') WHERE job_id = $1`, [job]);
    await expect(verifyManifest(job)).rejects.toThrow(/divergente/);
    await verifyManifest(job, true);
    const novo = await rerender(job);
    const { rows } = await pool.query(`SELECT args FROM render_jobs WHERE id = $1`, [novo]);
    expect(rows[0].args).toEqual(['-i', 'x']);
  });

  it('budget: estourar o teto cancela', async () => {
    const { setCeiling, assertBudget, BudgetExceeded } = await import('../server/factory/budget.ts');
    const { recordCost } = await import('../server/factory/cost.ts');
    const ch = await newChannel();
    const v = await newVideo(ch);
    await setCeiling(v, 5);
    await assertBudget(v);
    await recordCost(v, ch, 'cpu_min', 100); // 100 min * 0,06c = 6c
    await expect(assertBudget(v)).rejects.toBeInstanceOf(BudgetExceeded);
    const { rows } = await pool.query(`SELECT canceled_at FROM video_budgets WHERE video_id = $1`, [v]);
    expect(rows[0].canceled_at).not.toBeNull();
  });

  it('originalidade: mede, bloqueia e devolve o brief', async () => {
    const { runOriginality, assertOriginality, rewriteBrief } = await import('../server/factory/originality.ts');
    const ch = await newChannel();
    const v = await newVideo(ch);
    const fonte = 'O motor V8 foi criado nos anos 1900 e equipou milhões de carros pelo mundo inteiro.';
    await pool.query(`UPDATE videos SET source_text = $2 WHERE id = $1`, [v, fonte]);
    await pool.query(`INSERT INTO scripts (video_id, version, texto) VALUES ($1,1,$2)`, [v, fonte]);
    const rep = await runOriginality(v);
    expect(rep.passed).toBe(false);
    await expect(assertOriginality(v)).rejects.toThrow(/originalidade/);
    expect(await rewriteBrief(v)).toContain('Reescreva');
  });

  it('upload: reserva é idempotente e recusa o que já foi enviado', async () => {
    const { reserveUpload, AlreadyUploaded } = await import('../server/factory/uploadBase.ts');
    const ch = await newChannel();
    const v = await newVideo(ch);
    const hash = randomUUID();
    expect((await reserveUpload(hash, v, ch)).state).toBe('reserved');
    expect((await reserveUpload(hash, v, ch)).state).toBe('reserved');
    await pool.query(`UPDATE uploads SET state = 'done', youtube_id = $2 WHERE content_hash = $1`, [hash, `yt-${hash}`]);
    await expect(reserveUpload(hash, v, ch)).rejects.toBeInstanceOf(AlreadyUploaded);
  });

  it('trava por canal: serializa e libera', async () => {
    const { withChannelLock, locksHeld } = await import('../server/factory/locks.ts');
    const ch = await newChannel();
    const order: number[] = [];
    await Promise.all([
      withChannelLock(ch, async () => {
        order.push(1);
        await new Promise((r) => setTimeout(r, 300));
        order.push(2);
      }),
      withChannelLock(ch, async () => {
        order.push(3);
      }),
    ]);
    expect(order.indexOf(2)).toBeLessThan(order.indexOf(3) === -1 ? 99 : Math.max(order.indexOf(3), order.indexOf(1) + 1));
    expect((await locksHeld()).some((l) => l.channel_id === ch)).toBe(false);
  });

  it('cofre interno: guarda segredo com validade', async () => {
    const { KeyVault } = await import('../server/factory/vault.ts');
    const { initSecrets, vault } = await import('../server/factory/secrets.ts');
    let t = 1_000_000;
    initSecrets(new KeyVault(fs.mkdtempSync(path.join(os.tmpdir(), 'sec-')), 'segredo', () => t));
    await vault.set('pkce:a:b', 'verificador-123', 600);
    expect(await vault.get('pkce:a:b')).toBe('verificador-123');
    t += 601_000;
    await expect(vault.get('pkce:a:b')).rejects.toThrow(/ausente ou vencido/);
    await vault.set('oauth_refresh:a:b', 'refresh-abc-123');
    t += 10 * 86_400_000;
    expect(await vault.get('oauth_refresh:a:b')).toBe('refresh-abc-123');
  });

  it('armazenamento e disco: registra, varre vencidos e mede o espaço', async () => {
    const { trackObject, storageReport } = await import('../server/factory/lifecycle.ts');
    const { diskReport } = await import('../server/factory/disk.ts');
    await trackObject(`k-${randomUUID()}`, null, 'thumb', 2 * 1024 ** 3);
    expect((await storageReport()).find((r) => r.tier === 'thumb')?.gb).toBeGreaterThanOrEqual(2);
    expect((await diskReport(os.tmpdir())).freeGb).toBeGreaterThan(0);
  });

  it('token: emite, autentica por escopo e canal, revoga', async () => {
    const { criarToken, revogarToken } = await import('../server/factory/routes-tokens.ts');
    const { authenticate, channelScope } = await import('../server/factory/http-kit.ts');
    const ch = (await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('api') RETURNING id`)).rows[0].id;

    const r = await criarToken({ body: { label: 'painel', scopes: 'read', canal: ch } });
    const { id, token } = r.body as { id: string; token: string };
    expect(token).toMatch(/^fab_/);

    const a = await authenticate(`Bearer ${token}`, ['read']);
    expect('tokenId' in a && channelScope(a, ch)).toBe(true);
    expect('tokenId' in a && channelScope(a, '00000000-0000-0000-0000-000000000000')).toBe(false);
    expect('status' in (await authenticate(`Bearer ${token}`, ['publish']))).toBe(true); // 403
    expect('status' in (await authenticate('Bearer errado', ['read']))).toBe(true); // 401
    expect('status' in (await authenticate(undefined, ['read']))).toBe(true);

    expect((await revogarToken(id)).status).toBe(204);
    expect('status' in (await authenticate(`Bearer ${token}`, ['read']))).toBe(true);
    expect((await revogarToken(id)).status).toBe(404);
  });

  it('idempotência: repete resposta, recusa corpo diferente, libera após falha', async () => {
    const { idempotency } = await import('../server/factory/http-kit.ts');
    const tok = (await pool.query<{ id: string }>(`INSERT INTO api_tokens (label, token_hash) VALUES ('i',$1) RETURNING id`, [randomUUID()])).rows[0].id;
    const auth = { tokenId: tok, scopes: ['write' as const], channelId: null };
    const key = 'chave-idempotente-0001';

    const a = await idempotency(auth, key, 'R', { x: 1 });
    expect('commit' in a && !('replay' in a && a.replay)).toBe(true);
    const concorrente = await idempotency(auth, key, 'R', { x: 1 });
    expect('error' in concorrente && concorrente.error.status).toBe(409); // em andamento
    if ('commit' in a) await a.commit(201, { ok: 1 });

    const b = await idempotency(auth, key, 'R', { x: 1 });
    expect('replay' in b && b.replay?.status).toBe(201);
    const c = await idempotency(auth, key, 'R', { x: 2 });
    expect('error' in c && c.error.status).toBe(409);

    const k2 = 'chave-idempotente-0002';
    const d = await idempotency(auth, k2, 'R', { y: 1 });
    if ('abort' in d) await d.abort();
    const e = await idempotency(auth, k2, 'R', { y: 1 });
    expect('commit' in e && !('error' in e)).toBe(true);
  });

  it('eventos: emitir grava e a leitura respeita o canal', async () => {
    const { emitir } = await import('../server/factory/routes-events.ts');
    const ch = (await pool.query<{ id: string }>(`INSERT INTO channels (name) VALUES ('ev') RETURNING id`)).rows[0].id;
    await emitir(ch, 'video.pronto', { v: 1 });
    const { rows } = await pool.query(`SELECT kind, payload FROM api_events WHERE channel_id = $1`, [ch]);
    expect(rows[0]).toEqual({ kind: 'video.pronto', payload: { v: 1 } });
  });
});
