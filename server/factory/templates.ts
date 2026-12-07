// ============================================================
// server/factory/templates.ts  (16)
// ============================================================
import { pool } from './db.ts';

export interface TemplateSpec {
  font: { family: string; size: number; y: number; color: string };
  zoom: { from: number; to: number; ease: string };
  musicBed: string | null;
  loudnessLufs: number;
}

export async function publishTemplate(name: string, spec: TemplateSpec) {
  const { rows } = await pool.query<{ version: number }>(`SELECT COALESCE(MAX(version), 0) + 1 AS version FROM templates WHERE name = $1`, [name]);
  const v = rows[0].version;
  const ins = await pool.query(`INSERT INTO templates (name, version, spec) VALUES ($1,$2,$3) RETURNING *`, [name, v, spec]);
  return ins.rows[0];
}

export async function activeTemplate(name: string) {
  const { rows } = await pool.query(
    `SELECT * FROM templates WHERE name = $1 AND retired_at IS NULL
      ORDER BY version DESC LIMIT 1`,
    [name],
  );
  if (!rows[0]) throw new Error(`template ${name} sem versão ativa`);
  return rows[0];
}

/** Aposenta uma versão e devolve os vídeos afetados, para re-render seletivo. */
export async function retireTemplate(templateId: string): Promise<string[]> {
  await pool.query(`UPDATE templates SET retired_at = now() WHERE id = $1`, [templateId]);
  const { rows } = await pool.query<{ video_id: string }>(`SELECT DISTINCT video_id FROM render_jobs WHERE template_id = $1`, [templateId]);
  return rows.map((r) => r.video_id);
}
