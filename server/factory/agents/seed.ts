import { pool } from '../db.ts';
import { RUBRICAS } from './rubricas.ts';

const CFG: Record<string, { modelo: string; temp: number; ferr: string[] }> = {
  pauteiro:   { modelo: 'padrao',      temp: 0.55, ferr: ['buscar_concorrentes', 'listar_nichos'] },
  roteirista: { modelo: 'padrao',      temp: 0.45, ferr: ['ler_fonte', 'medir_originalidade'] },
  auditor:    { modelo: 'padrao',      temp: 0.10, ferr: ['ler_fonte', 'medir_originalidade', 'checar_licenca'] },
  juiz:       { modelo: 'padrao', temp: 0.05, ferr: ['ler_fonte'] },
  publicador: { modelo: 'padrao', temp: 0.40, ferr: ['listar_series'] },
  mordomo:    { modelo: 'padrao', temp: 0.20, ferr: ['listar_pastas', 'listar_jobs'] },
};

export async function semearAgentes() {
  for (const [chave, c] of Object.entries(CFG)) {
    const rubrica = RUBRICAS[chave as keyof typeof RUBRICAS];
    await pool.query(
      `INSERT INTO agentes (chave, papel, modelo, temperatura, rubrica, ferramentas)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (chave) DO UPDATE SET papel = EXCLUDED.papel, modelo = EXCLUDED.modelo,
         temperatura = EXCLUDED.temperatura, rubrica = EXCLUDED.rubrica, ferramentas = EXCLUDED.ferramentas`,
      [chave, rubrica, c.modelo, c.temp, rubrica, c.ferr]);
  }
}
