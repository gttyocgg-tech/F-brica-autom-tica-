import { pool } from '../db.ts';
import { numero } from '../settings.ts';
import { analyze } from '../originality.ts';

/** Cada ferramenta devolve texto curto. O modelo nunca ve JSON cru de tabela. */
export const FERRAMENTAS: Record<string, (a: Record<string, unknown>, canal?: string) => Promise<string>> = {
  async ler_fonte(a) {
    const id = String(a.videoId ?? '');
    const { rows } = await pool.query<{ source_text: string | null; source_url: string | null }>(
      `SELECT source_text, source_url FROM videos WHERE id = $1`, [id]);
    if (!rows[0]?.source_text) return 'SEM FONTE REGISTRADA';
    return `URL: ${rows[0].source_url ?? 'n/d'}\n---\n${rows[0].source_text.slice(0, 6000)}`;
  },

  async medir_originalidade(a) {
    const id = String(a.videoId ?? '');
    const { rows } = await pool.query<{ source_text: string | null; texto: string | null }>(
      `SELECT v.source_text, (SELECT texto FROM scripts WHERE video_id = v.id ORDER BY version DESC LIMIT 1) AS texto
         FROM videos v WHERE v.id = $1`, [id]);
    if (!rows[0]?.source_text || !rows[0]?.texto) return 'SEM DADOS PARA MEDIR';
    const r = analyze(rows[0].source_text, rows[0].texto);
    return `proprio=${(r.ownRatio * 100).toFixed(0)}% literal=${(r.literalRatio * 100).toFixed(0)}% dados_novos=${r.factsAdded} passou=${r.passed}`;
  },

  async checar_licenca(a) {
    const id = String(a.videoId ?? '');
    const { rows } = await pool.query<{ role: string; license: string | null; source_url: string | null }>(
      `SELECT a.role, l.license, l.source_url FROM assets a
         LEFT JOIN asset_licenses l ON l.asset_id = a.id WHERE a.video_id = $1`, [id]);
    if (!rows.length) return 'NENHUM ASSET';
    return rows.map((r) => `${r.role}: ${r.license ?? 'SEM LICENCA'} ${r.source_url ?? ''}`).join('\n');
  },

  async buscar_concorrentes(_a, canal) {
    if (!canal) return 'SEM CANAL';
    const { rows } = await pool.query<{ title: string; published_at: Date }>(
      `SELECT cv.title, cv.published_at FROM competitor_videos cv
         JOIN competitors c ON c.id = cv.competitor_id
        WHERE c.channel_id = $1 AND cv.published_at > now() - interval '30 days'
        ORDER BY cv.published_at DESC LIMIT 15`, [canal]);
    return rows.length ? rows.map((r) => `${r.published_at.toISOString().slice(0, 10)} ${r.title}`).join('\n') : 'SEM DADOS';
  },

  async listar_nichos(_a, canal) {
    if (!canal) return 'SEM CANAL';
    const { rows } = await pool.query<{ niche: string }>(
      `SELECT DISTINCT niche FROM competitors WHERE channel_id = $1 AND niche IS NOT NULL`, [canal]);
    return rows.map((r) => r.niche).join(', ') || 'SEM NICHO';
  },

  async listar_series(_a, canal) {
    if (!canal) return 'SEM CANAL';
    const { rows } = await pool.query<{ name: string; episode_seq: number }>(
      `SELECT name, episode_seq FROM series WHERE channel_id = $1`, [canal]);
    return rows.map((r) => `${r.name} (ep ${r.episode_seq})`).join(', ') || 'SEM SERIE';
  },

  async listar_pastas(a) {
    const id = String(a.videoId ?? '');
    const { rows } = await pool.query<{ storage_key: string }>(
      `SELECT storage_key FROM assets WHERE video_id = $1`, [id]);
    return rows.map((r) => r.storage_key).join('\n') || 'SEM ASSET';
  },

  async listar_jobs(a) {
    const id = String(a.videoId ?? '');
    const { rows } = await pool.query<{ status: string; attempts: number }>(
      `SELECT status, attempts FROM render_jobs WHERE video_id = $1`, [id]);
    return rows.map((r) => `${r.status} tentativas=${r.attempts}`).join('\n') || 'SEM JOB';
  },
};

/** Executa as ferramentas declaradas pelo agente e devolve um bloco de contexto. */
export async function prepararContexto(
  ferramentas: string[], entrada: Record<string, unknown>, canal?: string,
): Promise<string> {
  const max = await numero('agente_max_ferramentas', 6);
  const usar = ferramentas.slice(0, max).filter((f) => f in FERRAMENTAS);
  if (!usar.length) return '';

  const blocos: string[] = [];
  for (const f of usar) {
    try {
      const r = await FERRAMENTAS[f](entrada, canal);
      blocos.push(`## ${f}\n${r.slice(0, 4000)}`);
    } catch (e) {
      blocos.push(`## ${f}\nERRO: ${(e as Error).message}`);
    }
  }
  return blocos.join('\n\n');
}
