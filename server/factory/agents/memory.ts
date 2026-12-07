import { pool } from '../db.ts';

export async function regrasAtivas(canal: string, agente: string, limite = 12): Promise<string[]> {
  const { rows } = await pool.query<{ regra: string }>(
    `SELECT regra FROM regras_canal
      WHERE channel_id = $1 AND agente = $2 AND ativa AND peso >= 0.6
      ORDER BY peso DESC, acertos DESC LIMIT $3`, [canal, agente, limite]);
  return rows.map((r) => r.regra);
}

export async function aprender(canal: string, agente: string, regra: string, origem: string) {
  await pool.query(
    `INSERT INTO regras_canal (channel_id, agente, regra, origem) VALUES ($1,$2,$3,$4)
     ON CONFLICT (channel_id, agente, regra) DO UPDATE SET peso = LEAST(2.0, regras_canal.peso + 0.1)`,
    [canal, agente, regra.trim(), origem]);
}

export async function podar() {
  await pool.query(`UPDATE regras_canal SET ativa = false WHERE peso < 0.4 AND erros >= 5`);
}

export async function listar(canal: string, agente?: string) {
  const { rows } = await pool.query(
    `SELECT id, agente, regra, peso, acertos, erros, ativa FROM regras_canal
      WHERE channel_id = $1 AND ($2::text IS NULL OR agente = $2) ORDER BY peso DESC`,
    [canal, agente ?? null]);
  return rows;
}
