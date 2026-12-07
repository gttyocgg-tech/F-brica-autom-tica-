import { pool } from '../db.ts';
import { executar } from './base.ts';
import { aprender, podar } from './memory.ts';
import { numero } from '../settings.ts';
import type { Llm } from '../llm.ts';
import { CONTRATO_AUDITORIA, CONTRATO_JUIZ, CONTRATO_ROTEIRO } from './contratos.ts';

export interface Comentario {
  at_sec: number; gravidade: 'grave' | 'medio' | 'leve';
  categoria: string; problema: string; correcao: string; evidencia: string;
}

export interface Veredicto {
  aprovado: boolean; score: number; comentarios: Comentario[];
  rodadas: number; falsos: number;
}

export async function auditarComJuiz(videoId: string, canal: string, fonte: string, roteiro: string, llm?: Llm) {
  const bruto = await executar<{ score: number; aprovado: boolean; comentarios: Comentario[]; regra_nova: string }>(
    'auditor', { fonte, roteiro }, CONTRATO_AUDITORIA, { videoId, canal, llm });
  const a = bruto.saida!;

  if (!a.comentarios.length) return { ...a, falsos: 0 };

  const j = await executar<{ veredictos: { indice: number; veredicto: string; motivo: string }[]; falsos_positivos: number }>(
    'juiz', { fonte, comentarios: a.comentarios.map((c, i) => ({ indice: i, ...c })) },
    CONTRATO_JUIZ, { videoId, canal, llm });

  const mapa = new Map(j.saida!.veredictos.map((v) => [v.indice, v.veredicto]));
  const mantidos = a.comentarios.filter((_, i) => mapa.get(i) !== 'falso');

  return { ...a, comentarios: mantidos, falsos: j.saida!.falsos_positivos };
}

export async function ciclo(videoId: string, canal: string, fonte: string, roteiroInicial: string, llm?: Llm): Promise<Veredicto> {
  let roteiro = roteiroInicial;
  const limite = await numero('agente_rodadas', 3);
  const notaMin = await numero('agente_nota_minima', 8.5);
  const tolFalso = await numero('agente_tolerancia_falso', 0.25);

  for (let rodada = 1; rodada <= limite; rodada++) {
    const r = await auditarComJuiz(videoId, canal, fonte, roteiro, llm);
    const graves = r.comentarios.filter((c) => c.gravidade === 'grave');
    const taxaFalso = r.comentarios.length ? r.falsos / r.comentarios.length : 0;
    const confiavel = taxaFalso <= tolFalso;
    const aprovado = confiavel && graves.length === 0 && r.score >= notaMin;

    if (aprovado || rodada === limite) {
      await pool.query(`DELETE FROM audit_issues WHERE video_id = $1 AND text LIKE 'auditor:%'`, [videoId]);
      await pool.query(
        `INSERT INTO audit_issues (video_id, sev, at_sec, text)
         SELECT $1, CASE c->>'gravidade' WHEN 'medio' THEN 'media' ELSE c->>'gravidade' END, (c->>'at_sec')::int,
                'auditor: ' || (c->>'categoria') || ' - ' || (c->>'problema') || ' -> ' || (c->>'correcao')
           FROM jsonb_array_elements($2::jsonb) c`,
        [videoId, JSON.stringify(r.comentarios)]);

      if (r.regra_nova && r.regra_nova.length > 20) {
        await aprender(canal, 'roteirista', r.regra_nova, `auditoria:${videoId}`);
      }
      await podar();

      return { aprovado, score: r.score, comentarios: r.comentarios, rodadas: rodada, falsos: r.falsos };
    }

    const pedido = [
      'Corrija os pontos abaixo sem reescrever o que ja esta bom.',
      ...r.comentarios.map((c) => `- [${c.gravidade}] ${c.categoria} @${c.at_sec}s: ${c.problema} -> ${c.correcao}`),
      'Devolva o roteiro inteiro corrigido.',
    ].join('\n');

    const novo = await executar<{ texto: string; score: number }>(
      'roteirista', { fonte, roteiro, correcoes: pedido }, CONTRATO_ROTEIRO, { videoId, canal, llm });
    roteiro = novo.saida!.texto;

    await pool.query(
      `INSERT INTO scripts (video_id, version, texto)
       VALUES ($1, COALESCE((SELECT max(version) FROM scripts WHERE video_id = $1), 0) + 1, $2)`,
      [videoId, roteiro]);
  }

  return { aprovado: false, score: 0, comentarios: [], rodadas: limite, falsos: 0 };
}
