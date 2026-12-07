// ============================================================
// server/factory/capitulos.ts — capítulos do YouTube a partir do roteiro e da duração real
// ============================================================
import { pool } from './db.ts';

const MIN_DURACAO = 180;
const MIN_CAPITULOS = 3;
const MAX_CAPITULOS = 12;

const fmt = (s: number) =>
  `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * Só roda depois do render, com duração real medida.
 * Usa marcadores [CENA:] e, se faltarem, divide por parágrafos.
 */
export function montar(roteiro: string, duracao: number): string[] {
  if (duracao < MIN_DURACAO) return [];

  const marcas = [...roteiro.matchAll(/\[CENA:\s*([^\]]{3,60})\]/g)]
    .map((m) => m[1].trim()).filter(Boolean)
    .slice(0, MAX_CAPITULOS);

  let titulos = marcas;
  if (titulos.length < MIN_CAPITULOS) {
    titulos = roteiro.split(/\n{2,}/)
      .map((p) => p.replace(/\[[^\]]*\]/g, '').trim())
      .filter((p) => p.length > 15)
      .map((p) => p.split(/(?<=[.!?])\s/)[0].slice(0, 55))
      .slice(0, MAX_CAPITULOS);
  }
  if (titulos.length < MIN_CAPITULOS) return [];

  const passo = duracao / (titulos.length + 1);
  return ['00:00 Introducao', ...titulos.map((t, i) => `${fmt(Math.round(passo * (i + 1)))} ${t}`)];
}

export async function gerarParaVideo(videoId: string): Promise<string[]> {
  const { rows } = await pool.query<{ duration_sec: number | null; texto: string | null }>(
    `SELECT v.duration_sec,
            (SELECT texto FROM scripts WHERE video_id = v.id ORDER BY version DESC LIMIT 1) AS texto
       FROM videos v WHERE v.id = $1`, [videoId]);
  const r = rows[0];
  if (!r?.texto || !r.duration_sec) return [];

  const caps = montar(r.texto, r.duration_sec);
  await pool.query(`UPDATE videos SET chapters = $2 WHERE id = $1`, [videoId, caps]);
  return caps;
}
