// ============================================================
// server/factory/gates.ts — portões do pipeline, lendo tudo do banco
// ============================================================
import { pool } from './db.ts';
import { assertOriginality } from './originality.ts';
import { assertBudget } from './budget.ts';
import { assertAssetsApproved } from './preflight.ts';
import { assertCompliance, runCompliance, type Meta } from './compliance.ts';
import { assertCta, ctaSpec } from './cta.ts';
import { analisarCapa } from './thumbnails.ts';

export async function preRenderGate(videoId: string, meta: Meta, durationSec: number) {
  await assertOriginality(videoId);
  await assertAssetsApproved(videoId);
  await assertCta(ctaSpec({ fontFamily: 'Inter', fontSize: 64 }), durationSec);
  await assertBudget(videoId);
  await assertCompliance(videoId, meta);
}

/** Monta a Meta do compliance a partir do banco. Sem capa medida, os números ficam zerados e a checagem de capa reprova. */
export async function metaDoVideo(videoId: string): Promise<Meta> {
  const { rows } = await pool.query<{
    title: string; description: string | null; tags: string[] | null; duration_sec: number | null;
    has_narration: boolean; synthetic: boolean; language: string; thumbnail_key: string | null;
  }>(
    `SELECT title, description, tags, duration_sec, has_narration, synthetic, language, thumbnail_key
       FROM videos WHERE id = $1`, [videoId]);
  const v = rows[0];
  if (!v) throw new Error('video inexistente');

  let thumbnail = { contrast: 0, inkCoverage: 0, smallLegibility: 0 };
  if (v.thumbnail_key) {
    try { thumbnail = await analisarCapa(v.thumbnail_key); } catch { /* capa ilegível: fica zerada e reprova */ }
  }
  const { rows: s } = await pool.query<{ texto: string }>(
    `SELECT texto FROM scripts WHERE video_id = $1 ORDER BY version DESC LIMIT 1`, [videoId]);

  return {
    title: v.title, description: v.description ?? '', tags: v.tags ?? [], durationSec: v.duration_sec ?? 0,
    hasNarration: v.has_narration, thumbnail, synthetic: v.synthetic, language: v.language, script: s[0]?.texto ?? '',
  };
}

/** Portão do render: tudo que precisa estar certo antes de gastar CPU. */
export async function portaoRender(videoId: string) {
  const meta = await metaDoVideo(videoId);
  await preRenderGate(videoId, meta, meta.durationSec);
  return meta;
}

/** Portão da publicação: compliance recalculado agora, com os dados atuais. Respeita `compliance_block`. */
export async function portaoPublicar(videoId: string) {
  const { rows } = await pool.query<{ value: unknown }>(`SELECT value FROM settings WHERE key = 'compliance_block'`);
  if (rows[0]?.value === false) return;
  await assertCompliance(videoId, await metaDoVideo(videoId));
}

/**
 * Auditoria: roda o compliance, grava cada falha em audit_issues (substituindo as de compliance anteriores)
 * e, se passou, leva o vídeo de 'auditoria' para 'revisao'.
 */
export async function auditar(videoId: string) {
  const r = await runCompliance(videoId, await metaDoVideo(videoId));
  await pool.query(`DELETE FROM audit_issues WHERE video_id = $1 AND text LIKE 'compliance:%'`, [videoId]);
  for (const c of r.results.filter((x) => !x.ok)) {
    await pool.query(`INSERT INTO audit_issues (video_id, sev, text) VALUES ($1,$2,$3)`, [
      videoId, c.severity === 'block' ? 'grave' : 'media', `compliance: ${c.id}${c.detail ? ` (${c.detail})` : ''}`,
    ]);
  }
  if (r.passed) await pool.query(`UPDATE videos SET state = 'revisao' WHERE id = $1 AND state = 'auditoria'`, [videoId]);
  return r;
}
