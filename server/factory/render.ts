// ============================================================
// server/factory/render.ts  (1)
// ============================================================
import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import { pool } from './db.ts';
import { killSwitchOn } from './settings.ts';
import { recordCost } from './cost.ts';
import { assertVoiceMatches } from './voices.ts';
import { assertDisk } from './disk.ts';
import { assertBudget, BudgetExceeded } from './budget.ts';
import { verifyManifest } from './manifest.ts';
import { assertAssetsApproved } from './preflight.ts';

const ESTIMATED_OUTPUT = 120 * 1024 * 1024; // ~2 Mbps * 8 min

export interface Job {
  id: string;
  video_id: string;
  template_id: string;
  voice_profile_id: string;
  args: string[];
  attempts: number;
  max_attempts: number;
}

export async function enqueue(job: { videoId: string; templateId: string; voiceProfileId: string; args: string[] }) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO render_jobs (video_id, template_id, voice_profile_id, args)
     VALUES ($1,$2,$3,$4::jsonb) RETURNING id`,
    // a coluna é jsonb: o driver converteria um array JS em array do Postgres, então vai como JSON
    [job.videoId, job.templateId, job.voiceProfileId, JSON.stringify(job.args)],
  );
  return rows[0].id;
}

const WORKER = `${hostname()}:${process.pid}`;

export async function claimJob(): Promise<Job | null> {
  const { rows } = await pool.query<Job>(
    `UPDATE render_jobs SET status = 'running', locked_at = now(), locked_by = $1, updated_at = now()
      WHERE id = (
        SELECT id FROM render_jobs
         WHERE status = 'queued'
         ORDER BY created_at
         FOR UPDATE SKIP LOCKED
         LIMIT 1)
      RETURNING id, video_id, template_id, voice_profile_id, args, attempts, max_attempts`,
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

export function runFfmpeg(job: Job, onProgress: (p: number) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-progress', 'pipe:1', ...job.args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // cancelamento (ex.: teto de custo): mata o ffmpeg e falha com o motivo
    const onAbort = () => {
      proc.kill('SIGTERM');
      reject(signal?.reason);
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    let stderr = '';
    proc.stderr.on('data', (b) => {
      stderr = (stderr + b).slice(-4000);
    });
    proc.stdout.on('data', (b) => {
      const m = /out_time_ms=(\d+)/.exec(b.toString());
      const total = /DURATION_MS=(\d+)/.exec(stderr);
      if (m && total) onProgress(Math.min(100, (Number(m[1]) / Number(total[1])) * 100));
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg ${code}: ${stderr.slice(-600)}`));
    });
  });
}

export async function processOne(): Promise<boolean> {
  if (await killSwitchOn()) return false;
  const job = await claimJob();
  if (!job) return false;

  const started = Date.now();
  try {
    await assertBudget(job.video_id);
    await assertAssetsApproved(job.video_id);
    await assertDisk(ESTIMATED_OUTPUT);
    if (job.attempts > 0) await verifyManifest(job.id, true);
    await assertVoiceMatches((await pool.query<{ channel_id: string }>(`SELECT channel_id FROM videos WHERE id = $1`, [job.video_id])).rows[0].channel_id, job.voice_profile_id);

    let last = 0;
    let lastBudget = 0;
    const abort = new AbortController();
    await runFfmpeg(
      job,
      (p) => {
        if (p - last >= 5) {
          last = p;
          void pool.query(`UPDATE render_jobs SET progress = $2, updated_at = now() WHERE id = $1`, [job.id, p]);
        }
        // a cada 10%: se o custo passou do teto, cancela o render
        if (p - lastBudget >= 10) {
          lastBudget = p;
          void assertBudget(job.video_id).catch((e: unknown) => {
            if (e instanceof BudgetExceeded) abort.abort(e);
          });
        }
      },
      abort.signal,
    );

    await pool.query(`UPDATE render_jobs SET status = 'done', progress = 100, updated_at = now() WHERE id = $1`, [job.id]);
    await recordCost(job.video_id, null, 'cpu_min', (Date.now() - started) / 60_000);
    return true;
  } catch (e) {
    const attempts = job.attempts + 1;
    // estourou o teto de custo: cancela de vez, não volta para a fila
    const canceled = e instanceof BudgetExceeded;
    const final = canceled || attempts >= job.max_attempts;
    await pool.query(
      `UPDATE render_jobs SET status = $2, attempts = $3, last_error = $4, updated_at = now(),
              locked_at = NULL, locked_by = NULL WHERE id = $1`,
      [job.id, canceled ? 'canceled' : final ? 'failed' : 'queued', attempts, (e as Error).message.slice(0, 1000)],
    );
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
