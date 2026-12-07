// ============================================================
// server/factory/health.ts — diagnóstico para o painel
// ============================================================
import { diskReport } from './disk.ts';
import { locksHeld } from './locks.ts';
import { storageReport } from './lifecycle.ts';

export const healthExtra = async () => ({
  disco: await diskReport(),
  travas: await locksHeld(),
  storage: await storageReport(),
});
