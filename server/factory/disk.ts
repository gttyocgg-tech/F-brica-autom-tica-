// ============================================================
// server/factory/disk.ts  (18)
// ============================================================
import { statfs } from 'node:fs/promises';
import { pool } from './db.ts';

const GB = 1024 ** 3;

async function reserveBytes(): Promise<number> {
  const { rows } = await pool.query<{ value: number }>(`SELECT value FROM settings WHERE key = 'disk_reserve_gb'`);
  return Number(rows[0]?.value ?? 20) * GB;
}

export async function freeBytes(mount = process.env.RENDER_MOUNT ?? '/data'): Promise<number> {
  const s = await statfs(mount);
  return Number(s.bavail) * Number(s.bsize);
}

/** estimatedBytes: tamanho previsto do output (bitrate * duração). */
export async function assertDisk(estimatedBytes: number, mount?: string): Promise<void> {
  const free = await freeBytes(mount);
  const reserve = await reserveBytes();
  const need = estimatedBytes * 2 + reserve;
  if (free < need) {
    const gb = (n: number) => (n / GB).toFixed(1);
    throw new Error(`disco: livre ${gb(free)} GB, precisa ${gb(need)} GB (reserva ${gb(reserve)} GB)`);
  }
}

export async function diskReport(mount?: string) {
  const free = await freeBytes(mount);
  const reserve = await reserveBytes();
  return { freeGb: +(free / GB).toFixed(1), reserveGb: reserve / GB, ok: free > reserve };
}
