// ============================================================
// server/factory/render.ts — fila de render: ffmpeg -> disco efêmero -> storage
// `args` do job NÃO inclui o arquivo de saída (renderParaStorage acrescenta).
// ============================================================
import { gerarParaVideo } from './capitulos.ts';
import { hostname } from 'node:os';
import { pool } from './db.ts';
import { killSwitchOn } from './settings.ts';
import { recordCost } from './cost.ts';
import { assertVoiceMatches } from './voices.ts';
import { assertDisk } from './disk.ts';
import { assertBudget, BudgetExceeded } from './budget.ts';
import { verifyManifest, writeManifest } from './manifest.ts';
import { assertAssetsApproved } from './preflight.ts';
import { renderParaStorage } from './render-r2.ts';
import { montarArgs } from './ffmpeg-args.ts';

const ESTIMATED_OUTPUT = 120 * 1024 * 1024; // ~2 Mbps * 8 min

export interface Job {
  id: string;
  video_id: string;
  template_id: string;
  voice_profile_id: string;
  args: string[];
  attempts: number;
  max_attempts: number;
  seed: string;
}

export async function enqueue(job: { videoId: string; templateId: string; voiceProfileId: string; args: string[]; seed?: number }) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO render_jobs (video_id, template_id, voice_profile_id, args, seed)
     VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING id`,
    // a coluna é jsonb: o driver converteria um array JS em array do Postgres, então vai como JSON
    [job.videoId, job.templateId, job.voiceProfileId, JSON.stringify(job.args), String(job.seed ?? 0)],
  );
  return rows[0].id;
}

/** O `-t` final dos args é a duração do vídeo (em ms), usada para o progresso. */
function duracaoDosArgs(args: string[]): number | undefined {
  const i = args.lastIndexOf('-t');
  const n = i >= 0 ? Number(args[i + 1]) : NaN;
  return Number.isFinite(n) && n > 0 ? n * 1000 : undefined;
}

const WORKER = `${hostname()}:${process.pid}`;

export async function claimJob(): Promise<Job | null> {
  const { rows } = await pool.query<Job>(
    `UPDATE render_jobs SET status = 'running', locked_at = now(), locked_by = $1, updated_at = now()
      WHERE id = (
        SELECT id FROM render_jobs
         WHERE status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= now())
         ORDER BY created_at
         FOR UPDATE SKIP LOCKED
         LIMIT 1)
      RETURNING id, video_id, template_id, voice_profile_id, args, attempts, max_attempts, seed::text AS seed`,
    [WORKER],
  );
  return rows[0] ?? null;
}

/** Devolve jobs órfãos (worker morto) para a fila. */
export async function reapStale(minutes = 20) {
  await pool.query(
    `UPDATE render_jobs SET status = 'queued', locked_at = NULL, locked_by = NULL
      WHERE status = 'running' AND locked_at < now() - ($1 || ' min')::interval`,
    [minutes],
  );
}

async function contexto(job: Job) {
  const { rows } = await pool.query<{ channel_id: string; duration_sec: number | null; template_spec: unknown; voice_hash: string }>(
    `SELECT v.channel_id, v.duration_sec, t.spec AS template_spec, vp.profile_hash AS voice_hash
       FROM videos v JOIN templates t ON t.id = $2 JOIN voice_profiles vp ON vp.id = $3
      WHERE v.id = $1`,
    [job.video_id, job.template_id, job.voice_profile_id],
  );
  if (!rows[0]) throw new Error('job sem video, template ou voz');
  return rows[0];
}

export async function processOne(): Promise<boolean> {
  if (await killSwitchOn()) return false;
  const job = await claimJob();
  if (!job) return false;

  const ac = new AbortController();
  try {
    const ctx = await contexto(job);
    await assertVoiceMatches(ctx.channel_id, job.voice_profile_id);
    await assertBudget(job.video_id);
    await assertAssetsApproved(job.video_id);
    await assertDisk(ESTIMATED_OUTPUT);

    // job sem comando (enfileirado pela API): monta a partir do template e dos assets e grava, para as tentativas seguintes usarem o mesmo
    if (!job.args.length) {
      job.args = await montarArgs(job.video_id, job.template_id, ctx.duration_sec);
      await pool.query(`UPDATE render_jobs SET args = $2::jsonb WHERE id = $1`, [job.id, JSON.stringify(job.args)]);
    }

    // o manifest nasce na primeira tentativa; nas seguintes confere que nada mudou
    if (job.attempts > 0) await verifyManifest(job.id, true);
    const { rows: assets } = await pool.query<{ role: string; content_hash: string }>(
      `SELECT role, content_hash FROM assets WHERE video_id = $1 ORDER BY fetched_at`, [job.video_id]);
    await writeManifest(job.id, {
      videoId: job.video_id, templateId: job.template_id, templateSpec: ctx.template_spec,
      voiceProfileId: job.voice_profile_id, voiceHash: ctx.voice_hash,
      assets: assets.map((a) => ({ role: a.role, contentHash: a.content_hash })),
      args: job.args, seed: Number(job.seed), cta: null,
    });

    let ultimo = 0;
    let ultimoCusto = 0;
    const saida = await renderParaStorage(job.id, job.video_id, job.args, {
      totalMs: duracaoDosArgs(job.args) ?? (ctx.duration_sec ? ctx.duration_sec * 1000 : undefined),
      signal: ac.signal,
      onProgress: (p) => {
        if (p - ultimo >= 5) {
          ultimo = p;
          void pool.query(`UPDATE render_jobs SET progress = $2, updated_at = now() WHERE id = $1`, [job.id, p]).catch(() => {});
        }
        // a cada 10%: se o custo passou do teto, cancela o render (o motivo vira o erro do job)
        if (p - ultimoCusto >= 10) {
          ultimoCusto = p;
          void assertBudget(job.video_id).catch((e: unknown) => {
            if (e instanceof BudgetExceeded) ac.abort(e);
          });
        }
      },
    });

    await pool.query(
      `UPDATE render_jobs SET status = 'done', progress = 100, output_key = $2, updated_at = now(),
              locked_at = NULL, locked_by = NULL WHERE id = $1`,
      [job.id, saida.key],
    );
    // renderParaStorage já gravou videos.rendered_key; aqui o vídeo segue para a auditoria
    // a duração medida entra junto com a mudança de estado: nunca há vídeo em 'auditoria' sem duration_sec
    await pool.query(
      `UPDATE videos SET duration_sec = $2, metadata_ok = false,
              state = CASE WHEN state IN ('render','assets','roteiro','falhou') THEN 'auditoria' ELSE state END
        WHERE id = $1`, [job.video_id, saida.duracao]);
    await gerarParaVideo(job.video_id).catch((e) => console.error(`[render] capitulos: ${(e as Error).message}`));
    await recordCost(job.video_id, ctx.channel_id, 'storage_gb_day', saida.bytes / 1024 ** 3);
    return true;
  } catch (e) {
    const erro = e as Error;
    const attempts = job.attempts + 1;
    // estourou o teto de custo: cancela de vez, não volta para a fila
    const cancelado = erro instanceof BudgetExceeded;
    const definitivo = cancelado || attempts >= job.max_attempts;
    const status = cancelado ? 'canceled' : definitivo ? 'failed' : 'queued';

    await pool.query(
      `UPDATE render_jobs SET status = $2::text, attempts = $3::int, last_error = $4, updated_at = now(),
              locked_at = NULL, locked_by = NULL,
              next_attempt_at = CASE WHEN $2::text = 'queued' THEN now() + (power(2, $3::int) || ' min')::interval ELSE NULL END
        WHERE id = $1`,
      [job.id, status, attempts, String(erro?.message ?? erro).slice(0, 1000)],
    );
    if (definitivo) await pool.query(`UPDATE videos SET state = 'falhou' WHERE id = $1 AND state = 'render'`, [job.video_id]);
    console.error(`[render] job ${job.id} ${definitivo ? status : 'reagendado'}: ${erro?.message ?? erro}`);
    return true;
  }
}

export async function loop(signal: AbortSignal) {
  await reapStale();
  while (!signal.aborted) {
    const did = await processOne();
    if (!did) await new Promise((r) => setTimeout(r, 3000));
  }
}
