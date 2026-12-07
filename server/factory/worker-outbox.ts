// ============================================================
// server/factory/worker-outbox.ts
// ============================================================
import { pool } from './db.ts';
import { drenar, pendentes } from './outbox.ts';
import { backupNow, prune } from './backup.ts';
import { limparBaldes } from './rate-limit.ts';
import { bater } from './heartbeat.ts';
import { killSwitchOn } from './settings.ts';

const ac = new AbortController();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let ultimoBackup = 0;

async function drenarLoop() {
  let vazios = 0;
  while (!ac.signal.aborted) {
    try {
      const { publicados, falhos } = await drenar();
      vazios = publicados === 0 && falhos === 0 ? vazios + 1 : 0;
      // backoff: fila vazia espera mais, fila travada espera menos
      await sleep(vazios > 5 ? 5000 : falhos > 0 ? 500 : 1000);
    } catch (e) {
      console.error(`[outbox] ${(e as Error).message}`);
      await sleep(5000);
    }
  }
}

async function manutencao() {
  while (!ac.signal.aborted) {
    try {
      if (Date.now() - ultimoBackup > 24 * 3600_000 && !(await killSwitchOn())) {
        ultimoBackup = Date.now();
        const b = await backupNow();
        prune();
        console.log(`[outbox:backup] ${b.file} enviado=${b.uploaded}`);
      }
      await limparBaldes(7);
      const p = await pendentes();
      if (p.mortos > 0) console.warn(`[outbox] ${p.mortos} evento(s) morto(s)`);
    } catch (e) {
      console.error(`[outbox:manutencao] ${(e as Error).message}`);
    }
    await sleep(6 * 3600_000);
  }
}

export async function iniciarOutbox() {
  bater('outbox');
  console.log('[outbox] iniciado');
  const tarefas = [drenarLoop(), manutencao()];

  const parar = async (sig: string) => {
    console.log(`[outbox] ${sig} — encerrando`);
    ac.abort();
    await Promise.allSettled(tarefas);
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void parar('SIGTERM'));
  process.on('SIGINT', () => void parar('SIGINT'));
}

void iniciarOutbox();