import { pool } from './db.ts';

/** Bloco de créditos montado do ledger. Obrigatório na descrição. */
export async function blocoCreditos(videoId: string): Promise<string> {
  const { rows } = await pool.query<{
    license: string; source_url: string; attribution: string | null;
  }>(`SELECT l.license, l.source_url, l.attribution
        FROM asset_licenses l JOIN assets a ON a.id = l.asset_id
       WHERE a.video_id = $1 AND l.license IN ('cc_by','cc_by_sa')
       ORDER BY a.fetched_at`, [videoId]);
  if (!rows.length) return '';

  const linhas = rows.map((r) =>
    `- ${r.attribution ?? 'Autor nao informado'} (${r.license.toUpperCase()}) — ${r.source_url}`);
  return `Creditos e licencas:\n${linhas.join('\n')}`;
}
