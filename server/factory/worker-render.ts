// ============================================================
// server/factory/worker-render.ts
// ============================================================
import { pool } from './db.ts';
import { loop, reapStale } from './render.ts';
import { killSwitchOn } from './settings.ts';
import { sweep } from './lifecycle.ts';
import { bater } from './heartbeat.ts';
import { freeBytes } from './disk.ts';

const ac = new AbortController();
const GB = 1024 ** 3;

async function manutencao() {
  while (!ac.signal.aborted) {
    try {
      await reapStale(20);
      if (!(await killSwitchOn()) && (await freeBytes()) > 25 * GB) await sweep(100);
    } catch (e) {
      console.error(`[render:manutencao] ${(e as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, 60_000));
  }
}

export async function iniciarRender() {
  bater('render');
  console.log('[render] iniciado');
  const tarefas = [loop(ac.signal), manutencao()];

  const parar = async (sig: string) => {
    console.log(`[render] ${sig} — encerrando`);
    ac.abort();
    await Promise.allSettled(tarefas);
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void parar('SIGTERM'));
  process.on('SIGINT', () => void parar('SIGINT'));
}

void iniciarRender();