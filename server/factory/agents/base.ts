import { trabalhando, PAPEL_DO_AGENTE } from '../../presenca.ts';
import { pool } from '../db.ts';
import { validar, type Campo, type Problema } from './schema.ts';
import { comporPrompt } from './prompt.ts';
import { regrasAtivas } from './memory.ts';
import { prepararContexto } from './ferramentas.ts';

export interface Agente {
  chave: string; papel: string; modelo: string; temperatura: number;
  rubrica: string; ferramentas: string[]; ativo: boolean;
}

export interface Execucao<T> { saida: T | null; problemas: Problema[]; bruto: string }

import { llm as llmPadrao, lerJson, type Llm } from '../llm.ts';
import { semearAgentes } from './seed.ts';

export async function carregar(chave: string): Promise<Agente> {
  const ler = () => pool.query<Agente>(
    `SELECT chave, papel, modelo, temperatura::float AS temperatura, rubrica, ferramentas, ativo
       FROM agentes WHERE chave = $1`, [chave]);
  let { rows } = await ler();
  if (!rows[0]) { await semearAgentes(); ({ rows } = await ler()); }
  if (!rows[0]) throw new Error(`agente ${chave} nao registrado`);
  if (!rows[0].ativo) throw new Error(`agente ${chave} desativado`);
  return rows[0];
}

// Usa o mesmo modelo do chat (Claude ou Gemini, o que estiver configurado em llm.ts).
// A coluna "modelo" fica como rotulo; trocar de modelo e feito por CHAT_MODEL.

export async function executar<T>(
  chave: string, entrada: Record<string, unknown>, contrato: Campo,
  ctx: { videoId?: string; canal?: string; llm?: Llm } = {},
): Promise<Execucao<T>> {
  const ag = await carregar(chave);
  const regras = ctx.canal ? await regrasAtivas(ctx.canal, chave) : [];

  const contexto = ag.ferramentas.length
    ? await prepararContexto(ag.ferramentas, { ...entrada, videoId: ctx.videoId }, ctx.canal)
    : '';

  const nomeDoCanal = ctx.canal ? ((await pool.query<{ name: string }>(`SELECT name FROM channels WHERE id = $1`, [ctx.canal])).rows[0]?.name ?? 'canal') : 'fábrica';
  let problemas: Problema[] = [];
  let bruto = '';
  let saida: T | null = null;

  for (let rodada = 1; rodada <= 2; rodada++) {
    const sistema = comporPrompt(ag, regras, contrato);
    const base: Record<string, unknown> = { ...entrada };
    if (contexto) base._contexto = contexto;
    if (rodada > 1) base._reparo = { problemas, resposta_anterior: bruto };

    const t0 = Date.now();
    const chamar = () => (ctx.llm ?? llmPadrao)(sistema, [{ role: 'user', text: JSON.stringify(base) }], { json: true });
    bruto = await trabalhando(PAPEL_DO_AGENTE[chave] ?? 'mordomo', nomeDoCanal, `Rodada ${rodada}`, chamar);

    let obj: unknown;
    try { obj = lerJson(bruto); }
    catch { problemas = [{ caminho: '$', motivo: 'JSON invalido' }]; continue; }

    problemas = validar(obj, contrato);
    if (!problemas.length) { saida = obj as T; break; }

    await pool.query(
      `INSERT INTO execucoes (agente, video_id, rodada, entrada, saida, valido, ms, erro)
       VALUES ($1,$2,$3,$4,$5,false,$6,$7)`,
      [chave, ctx.videoId ?? null, rodada, JSON.stringify(base), bruto, Date.now() - t0,
       problemas.map((p) => `${p.caminho}: ${p.motivo}`).join('; ')]);
  }

  await pool.query(
    `INSERT INTO execucoes (agente, video_id, entrada, saida, valido, score)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [chave, ctx.videoId ?? null, JSON.stringify(entrada), JSON.stringify(saida),
     !!saida, (saida as { score?: number })?.score ?? null]);

  if (!saida) throw new Error(`agente ${chave} nao devolveu contrato valido: ${problemas.map((p) => p.caminho).join(', ')}`);
  return { saida, problemas, bruto };
}

export async function avaliarRegras(ids: string[], util: boolean) {
  for (const id of ids) {
    await pool.query(
      `UPDATE regras_canal SET acertos = acertos + $2, erros = erros + $3,
         peso = GREATEST(0.1, LEAST(2.0, peso + $4)) WHERE id = $1`,
      [id, util ? 1 : 0, util ? 0 : 1, util ? 0.1 : -0.15]);
  }
}
