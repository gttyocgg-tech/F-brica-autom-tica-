import { pool } from '../db.ts';
import { executar } from './base.ts';

export interface ResultadoEval { agente: string; casos: number; acertos: number; taxa: number; falhas: string[] }

export async function avaliar(agente: string): Promise<ResultadoEval> {
  const { rows } = await pool.query<{ id: string; entrada: unknown; esperado: { campo: string; valor: unknown }; criterio: string }>(
    `SELECT id, entrada, esperado, criterio FROM casos_ouro WHERE agente = $1 AND ativo`, [agente]);

  let acertos = 0;
  const falhas: string[] = [];

  for (const c of rows) {
    try {
      const r = await executar<Record<string, unknown>>(agente, c.entrada as Record<string, unknown>, { t: 'obj', campos: {} });
      const obtido = (r.saida ?? {})[c.esperado.campo];
      const ok =
        c.criterio === 'igual' ? JSON.stringify(obtido) === JSON.stringify(c.esperado.valor) :
        c.criterio === 'contem' ? String(obtido ?? '').includes(String(c.esperado.valor)) :
        c.criterio === 'minimo' ? Number(obtido) >= Number(c.esperado.valor) :
        Number(obtido) <= Number(c.esperado.valor);
      if (ok) acertos++; else falhas.push(`${c.id}: esperado ${JSON.stringify(c.esperado.valor)}`);
    } catch (e) { falhas.push(`${c.id}: ${(e as Error).message}`); }
  }

  await pool.query(`UPDATE casos_ouro SET rodado_em = now() WHERE agente = $1 AND ativo`, [agente]);
  return { agente, casos: rows.length, acertos, taxa: rows.length ? acertos / rows.length : 0, falhas };
}
