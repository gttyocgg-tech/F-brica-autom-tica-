// ============================================================
// server/factory/quota.ts  — substitui a versão anterior (cota por projeto Google)
// ============================================================
import { pool, tx } from './db.ts';

export const UNITS = {
  videos_insert: 1600,
  thumbnails_set: 50,
  captions_insert: 400,
  videos_update: 50,
  search_list: 100,
  analytics_query: 1,
} as const;

export class QuotaExhausted extends Error {
  constructor(readonly units: number) {
    super(`nenhum projeto com ${units} unidades livres hoje`);
  }
}

export interface Reservation {
  projectId: string;
  day: string;
  units: number;
}

/**
 * Escolhe o projeto menos consumido entre os ligados ao canal e reserva.
 * Serializa por projeto com FOR UPDATE, então dois uploads não furam o teto.
 */
export async function reserveForChannel(channelId: string, units: number): Promise<Reservation> {
  const day = new Date().toISOString().slice(0, 10);

  return tx(async (c) => {
    const { rows } = await c.query<{ id: string; units_budget: number }>(
      `SELECT p.id, p.units_budget
         FROM channel_projects cp
         JOIN oauth_projects p ON p.id = cp.project_id
         LEFT JOIN quota_usage q ON q.project_id = p.id AND q.day = $2
        WHERE cp.channel_id = $1
          AND p.active
          AND COALESCE(q.units, 0) + $3 <= p.units_budget
        ORDER BY COALESCE(q.units, 0)::numeric / p.units_budget, cp.priority
        LIMIT 1
        FOR UPDATE OF p`,
      [channelId, day, units],
    );
    const p = rows[0];
    if (!p) throw new QuotaExhausted(units);

    const up = await c.query(
      `INSERT INTO quota_usage (project_id, day, units) VALUES ($1,$2,$3)
       ON CONFLICT (project_id, day) DO UPDATE SET units = quota_usage.units + EXCLUDED.units
       RETURNING units`,
      [p.id, day, units],
    );
    if (up.rows[0].units > p.units_budget) throw new QuotaExhausted(units);

    return { projectId: p.id, day, units };
  });
}

export async function refund(r: Reservation) {
  await pool.query(
    `UPDATE quota_usage SET units = GREATEST(units - $3, 0)
      WHERE project_id = $1 AND day = $2`,
    [r.projectId, r.day, r.units],
  );
}

export interface ProjectStatus {
  projectId: string;
  label: string;
  used: number;
  budget: number;
  left: number;
  uploadsLeft: number;
  pct: number;
}

export async function channelQuota(channelId: string): Promise<{
  projects: ProjectStatus[];
  uploadsLeft: number;
  canUpload: boolean;
}> {
  const day = new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query<{ id: string; label: string; units_budget: number; used: string }>(
    `SELECT p.id, p.label, p.units_budget, COALESCE(q.units, 0) AS used
       FROM channel_projects cp
       JOIN oauth_projects p ON p.id = cp.project_id
       LEFT JOIN quota_usage q ON q.project_id = p.id AND q.day = $2
      WHERE cp.channel_id = $1
      ORDER BY cp.priority`,
    [channelId, day],
  );

  const projects = rows.map((r) => {
    const used = Number(r.used);
    return {
      projectId: r.id,
      label: r.label,
      used,
      budget: r.units_budget,
      left: Math.max(0, r.units_budget - used),
      uploadsLeft: Math.floor(Math.max(0, r.units_budget - used) / UNITS.videos_insert),
      pct: (used / r.units_budget) * 100,
    };
  });

  const uploadsLeft = projects.reduce((s, p) => s + p.uploadsLeft, 0);
  return { projects, uploadsLeft, canUpload: uploadsLeft > 0 };
}

/** Upload com reserva, token do projeto escolhido e devolução em falha. */
export async function withQuota<T>(channelId: string, units: number, run: (accessToken: string) => Promise<T>): Promise<T> {
  const { tokenFor } = await import('./projects.ts');
  const r = await reserveForChannel(channelId, units);
  try {
    const token = await tokenFor(r.projectId, channelId);
    return await run(token);
  } catch (e) {
    await refund(r);
    throw e;
  }
}
