// ============================================================
// server/factory/worker.ts
// ============================================================
import { hostname } from 'node:os';
import { pool } from './db.ts';
import { loop } from './render.ts';
import { drenar, pendentes } from './outbox.ts';
import { sweep } from './lifecycle.ts';
import { backupNow, prune } from './backup.ts';
import { killSwitchOn } from './settings.ts';
import { collectRetention, retireDeadSeries } from './retention.ts';
import { tokenFor } from './projects.ts';
import { limparBaldes } from './rate-limit.ts';
import { reapStale } from './render.ts';

const ID = `${hostname()}:${process.pid}`;
const ac = new AbortController();
let ultimoDrain = 0, ultimoSweep = 0, ultimoBackup = 0, ultimoReap = 0;

async function drenarLoop() {
  while (!ac.signal.aborted) {
    const inicio = Date.now();
    try {
      const n = await drenar();
      if (n === 0) await sleep(2000);
    } catch (e) {
      console.error(`[outbox] ${(e as Error).message}`);
      await sleep(5000);
    }
    ultimoDrain = Date.now() - inicio;
  }
}

async function manutencao() {
  while (!ac.signal.aborted) {
    const agora = Date.now();
    try {
      if (agora - ultimoReap > 60_000) {
        ultimoReap = agora;
        await reapStale(20);
      }
      if (agora - ultimoSweep > 6 * 3600_000) {
        ultimoSweep = agora;
        if (!(await killSwitchOn())) {
          const r = await sweep();
          console.log(`[sweep] ${r.deleted} objetos, ${r.bytes} B, ${r.failed.length} falhas`);
          await limparBaldes(7);
        }
      }
      if (agora - ultimoBackup > 24 * 3600_000) {
        ultimoBackup = agora;
        const b = await backupNow();
        prune();
        console.log(`[backup] ${b.file} enviado=${b.uploaded}`);
      }
    } catch (e) {
      console.error(`[manutencao] ${(e as Error).message}`);
    }
    await sleep(30_000);
  }
}

async function retencao() {
  while (!ac.signal.aborted) {
    await sleep(24 * 3600_000);
    if (await killSwitchOn()) continue;
    const { rows } = await pool.query<{ id: string; youtube_id: string; channel_id: string; project_id: string | null }>(
      `SELECT v.id, v.youtube_id, v.channel_id,
              (SELECT project_id FROM channel_projects WHERE channel_id = v.channel_id ORDER BY priority LIMIT 1) AS project_id
         FROM videos v
        WHERE v.youtube_id IS NOT NULL AND v.state = 'publicado'
          AND v.published_at > now() - interval '21 days'`,
    );
    for (const r of rows) {
      if (!r.project_id) continue;
      try {
        await collectRetention(await tokenFor(r.project_id, r.channel_id), r.id, r.youtube_id, r.channel_id);
      } catch (e) {
        console.error(`[retencao] ${r.id}: ${(e as Error).message}`);
      }
    }
    const { rows: canais } = await pool.query<{ id: string }>(`SELECT id FROM channels WHERE active`);
    for (const c of canais) await retireDeadSeries(c.id).catch(() => {});
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function iniciar() {
  console.log(`[worker] ${ID} iniciado`);
  const tarefas = [loop(ac.signal), drenarLoop(), manutencao(), retencao()];

  const parar = async (sig: string) => {
    console.log(`[worker] ${sig} — encerrando`);
    ac.abort();
    await Promise.allSettled(tarefas);
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void parar('SIGTERM'));
  process.on('SIGINT', () => void parar('SIGINT'));

  setInterval(async () => {
    const { pendentes: n, mortos } = await pendentes().catch(() => ({ pendentes: -1, mortos: -1 }));
    console.log(JSON.stringify({ id: ID, outboxPendentes: n, outboxMortos: mortos, drainMs: ultimoDrain }));
  }, 60_000).unref();
}

void iniciar();