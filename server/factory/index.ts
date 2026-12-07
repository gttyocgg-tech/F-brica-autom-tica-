// ============================================================
// server/factory/index.ts — tarefas agendadas (crons)
// Nada roda ao importar: o servidor chama startCrons() quando o banco estiver ligado.
// ============================================================
import { pool } from './db.ts';
import { collectRetention, retireDeadSeries } from './retention.ts';
import { tokenFor } from './projects.ts';
import { sweep } from './lifecycle.ts';
import { backupNow, prune } from './backup.ts';
import { drenar } from './outbox.ts';
import { limparBaldes } from './rate-limit.ts';

const HOUR = 3600_000;

export async function retentionJob(): Promise<void> {
  const { rows } = await pool.query<{ id: string; youtube_id: string; channel_id: string; project_id: string }>(
    `SELECT v.id, v.youtube_id, v.channel_id,
            (SELECT project_id FROM channel_projects WHERE channel_id = v.channel_id ORDER BY priority LIMIT 1) AS project_id
       FROM videos v
      WHERE v.youtube_id IS NOT NULL
        AND v.published_at > now() - interval '21 days'`,
  );
  for (const r of rows) {
    if (!r.project_id) continue;
    try {
      const token = await tokenFor(r.project_id, r.channel_id);
      await collectRetention(token, r.id, r.youtube_id, r.channel_id);
    } catch (e) {
      console.error(`[retencao] ${r.id}: ${(e as Error).message}`);
    }
  }
}

export async function deadSeriesJob(): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM channels WHERE active`);
  for (const c of rows) await retireDeadSeries(c.id).catch((e: unknown) => console.error(`[series] ${c.id}: ${(e as Error).message}`));
}

/** Liga todas as tarefas. Devolve uma função que desliga. */
export function startCrons(): () => void {
  const timers = [
    setInterval(() => void drenar().catch((e: unknown) => console.error(`[outbox] ${(e as Error).message}`)), 3_000),
    setInterval(() => void limparBaldes().catch(console.error), 24 * HOUR),
    setInterval(() => void retentionJob().catch(console.error), 24 * HOUR),
    setInterval(() => void deadSeriesJob().catch(console.error), 7 * 24 * HOUR),
    setInterval(() => void sweep().then((r) => console.log(`[sweep] ${r.deleted} objetos, ${r.bytes} B`)).catch(console.error), 6 * HOUR),
    setInterval(() => void backupNow().then(prune).catch(console.error), 24 * HOUR),
  ];
  for (const t of timers) t.unref();
  return () => timers.forEach(clearInterval);
}
