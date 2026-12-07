// ============================================================
// server/factory/routes-agentes.ts — auditoria por IA, casos de ouro, avaliação, regras e metadados
// Registradas em server/v1-bridge.ts.
// ============================================================
import { pool } from './db.ts';
import { ok, problem, shape, shapePartial, f, channelScope, type Auth, type Reply } from './http-kit.ts';
import { guard, RuleError } from './asserts.ts';
import { ciclo } from './agents/auditoria.ts';
import { avaliar } from './agents/eval.ts';
import { aprender, listar as listarRegras } from './agents/memory.ts';
import { auditar as auditarCompliance } from './gates.ts';
import { runOriginality } from './originality.ts';
import { prepararMetadados } from './metadados.ts';
import { emitir } from './routes-events.ts';
import { LlmError, type Llm } from './llm.ts';

export interface Ctx { url: URL; body: Record<string, unknown>; headers: Headers }
export interface Deps { llm?: Llm }

const AGENTES = ['pauteiro', 'roteirista', 'auditor', 'juiz', 'publicador', 'mordomo'] as const;
const forbidden = () => problem('FORBIDDEN', 'token de outro canal');

/** Erro do modelo vira resposta clara (sem chave de IA = 503). */
function deLlm(e: unknown): Reply | null {
  if (e instanceof LlmError) return problem(e.code === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'INTERNAL', e.message);
  return null;
}

/** Trava por vídeo: só audita depois do render (e nunca no meio dele). */
async function travar(videoId: string, canal: string) {
  const { rowCount } = await pool.query(
    `UPDATE videos SET state = 'auditoria'
      WHERE id = $1 AND channel_id = $2 AND state IN ('auditoria','revisao','falhou')`, [videoId, canal]);
  if (!rowCount) throw new RuleError('CONFLICT', 'estado nao permite auditoria (o video precisa ter terminado o render)');
}

/** POST /api/v1/canais/:c/videos/:v/auditar — ciclo auditor + juiz + correção, depois originalidade e compliance. */
export async function auditarRota(canal: string, video: string, auth: Auth, deps: Deps = {}) {
  if (!channelScope(auth, canal)) return forbidden();
  try {
    return await guard(async () => {
      const { rows } = await pool.query<{ source_text: string | null }>(
        `SELECT source_text FROM videos WHERE id = $1 AND channel_id = $2`, [video, canal]);
      if (!rows[0]) throw new RuleError('NOT_FOUND', 'video inexistente');
      if (!rows[0].source_text) throw new RuleError('CONFLICT', 'video sem texto-fonte');
      const { rows: s } = await pool.query<{ texto: string }>(
        `SELECT texto FROM scripts WHERE video_id = $1 ORDER BY version DESC LIMIT 1`, [video]);
      if (!s[0]?.texto) throw new RuleError('CONFLICT', 'video sem roteiro');

      await travar(video, canal);
      const v = await ciclo(video, canal, rows[0].source_text, s[0].texto, deps.llm);
      await emitir(canal, 'video.auditado', { videoId: video, aprovado: v.aprovado, score: v.score });

      if (!v.aprovado) {
        await pool.query(`UPDATE videos SET state = 'revisao' WHERE id = $1`, [video]);
        return ok({
          aprovado: false, score: v.score, rodadas: v.rodadas, falsos: v.falsos, comentarios: v.comentarios,
          motivo: v.falsos / Math.max(1, v.comentarios.length) > 0.25
            ? 'auditoria instavel: muitos falsos positivos' : 'abaixo da nota ou com erro grave',
        });
      }

      // o ciclo pode ter reescrito o roteiro: remede a originalidade e rode o compliance com os dados atuais
      const orig = await runOriginality(video);
      const comp = await auditarCompliance(video);
      await emitir(canal, 'video.compliance', { videoId: video, passou: comp.passed });
      await pool.query(`UPDATE videos SET state = 'revisao' WHERE id = $1`, [video]);

      if (!comp.passed || !orig.passed) {
        return problem('CONFLICT', 'roteiro aprovado, mas originalidade ou compliance reprovou', {
          score: v.score, originalidade: orig.passed,
          falhas: comp.results.filter((x) => !x.ok).map((x) => ({ id: x.id, detalhe: x.detail ?? null })),
        });
      }
      return ok({ aprovado: true, score: v.score, rodadas: v.rodadas, comentarios: v.comentarios });
    });
  } catch (e) {
    const r = deLlm(e);
    if (r) return r;
    throw e;
  }
}

/** POST /api/v1/canais/:c/videos/:v/metadados */
export async function metadadosRota(canal: string, video: string, auth: Auth, deps: Deps = {}) {
  if (!channelScope(auth, canal)) return forbidden();
  try {
    return await guard(async () => {
      const { rows } = await pool.query<{ state: string }>(
        `SELECT state FROM videos WHERE id = $1 AND channel_id = $2`, [video, canal]);
      if (!rows[0]) throw new RuleError('NOT_FOUND', 'video inexistente');
      if (!['auditoria', 'revisao', 'aprovado'].includes(rows[0].state)) {
        throw new RuleError('CONFLICT', `estado ${rows[0].state} nao permite metadados`);
      }
      const r = await prepararMetadados(video, canal, deps.llm);
      await emitir(canal, 'video.metadados', { videoId: video, ok: r.ok });
      if (!r.ok) return problem('CONFLICT', 'metadados reprovados na validacao', { problemas: r.problemas });
      return ok(r.metadados);
    });
  } catch (e) {
    const r = deLlm(e);
    if (r) return r;
    throw e;
  }
}

/** GET /api/v1/canais/:c/videos/:v/metadados */
export async function verMetadados(canal: string, video: string, auth: Auth) {
  if (!channelScope(auth, canal)) return forbidden();
  const { rows } = await pool.query(
    `SELECT m.versao, m.titulo, m.descricao, m.tags, m.valido, m.problemas, m.criado_em
       FROM metadata_versions m JOIN videos v ON v.id = m.video_id
      WHERE m.video_id = $1 AND v.channel_id = $2 ORDER BY m.versao DESC LIMIT 5`, [video, canal]);
  return ok(rows);
}

// ── casos de ouro ───────────────────────────────────────────
export async function listarCasos(ctx: Ctx) {
  const { rows } = await pool.query(
    `SELECT id, agente, entrada, esperado, criterio, ativo, ultima_taxa, rodado_em
       FROM casos_ouro WHERE ($1::text IS NULL OR agente = $1) ORDER BY criado_em DESC`,
    [ctx.url.searchParams.get('agente')]);
  return ok(rows);
}

export async function criarCaso(ctx: Ctx) {
  const s = shape(ctx.body, {
    agente: f.oneOf(...AGENTES), campo: f.str(2, 40), valor: f.str(1, 500),
    criterio: f.oneOf('igual', 'contem', 'minimo', 'maximo'), entrada: f.str(2, 8000),
  });
  if ('error' in s) return s.error;
  let entrada: unknown;
  try { entrada = JSON.parse(s.data.entrada); } catch { return problem('INVALID', 'entrada nao e JSON valido'); }
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO casos_ouro (agente, entrada, esperado, criterio) VALUES ($1,$2,$3,$4) RETURNING id`,
    [s.data.agente, JSON.stringify(entrada), JSON.stringify({ campo: s.data.campo, valor: s.data.valor }), s.data.criterio]);
  return ok({ id: rows[0].id }, { status: 201 });
}

export async function removerCaso(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return problem('NOT_FOUND', 'caso inexistente');
  const { rowCount } = await pool.query(`DELETE FROM casos_ouro WHERE id = $1`, [id]);
  return rowCount ? ok(null, { status: 204 }) : problem('NOT_FOUND', 'caso inexistente');
}

// ── avaliação ───────────────────────────────────────────────
export async function rodarEval(agente: string) {
  if (!(AGENTES as readonly string[]).includes(agente)) return problem('NOT_FOUND', 'agente inexistente');
  try {
    const r = await avaliar(agente);
    await pool.query(`INSERT INTO evals (agente, casos, acertos, taxa, falhas) VALUES ($1,$2,$3,$4,$5)`,
      [agente, r.casos, r.acertos, r.taxa, JSON.stringify(r.falhas)]);
    return ok({ ...r, minimo: 0.8, aprovado: r.casos > 0 && r.taxa >= 0.8 });
  } catch (e) {
    const x = deLlm(e);
    if (x) return x;
    throw e;
  }
}

export async function historicoEval(agente: string) {
  const { rows } = await pool.query(
    `SELECT taxa, casos, criado_em FROM evals WHERE agente = $1 ORDER BY criado_em DESC LIMIT 20`, [agente]);
  return ok(rows);
}

export async function listarAgentes() {
  const { rows } = await pool.query(
    `SELECT a.chave, a.modelo, a.temperatura::float AS temperatura, a.ativo,
            (SELECT taxa FROM evals e WHERE e.agente = a.chave ORDER BY criado_em DESC LIMIT 1) AS ultima_taxa,
            (SELECT count(*)::int FROM regras_canal r WHERE r.agente = a.chave AND r.ativa) AS regras_ativas
       FROM agentes a ORDER BY a.chave`);
  return ok(rows);
}

// ── regras aprendidas ───────────────────────────────────────
export async function regrasDoCanal(canal: string, ctx: Ctx, auth: Auth) {
  if (!channelScope(auth, canal)) return forbidden();
  return ok(await listarRegras(canal, ctx.url.searchParams.get('agente') ?? undefined));
}

export async function criarRegra(canal: string, ctx: Ctx, auth: Auth) {
  if (!channelScope(auth, canal)) return forbidden();
  const s = shape(ctx.body, { agente: f.oneOf('pauteiro', 'roteirista', 'auditor', 'publicador'), regra: f.str(20, 200) });
  if ('error' in s) return s.error;
  await aprender(canal, s.data.agente, s.data.regra, 'manual');
  return ok(null, { status: 201 });
}

export async function alternarRegra(id: string, ctx: Ctx) {
  const s = shapePartial(ctx.body, { ativa: f.bool() }, { require: ['ativa'] });
  if ('error' in s) return s.error;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return problem('NOT_FOUND', 'regra inexistente');
  const { rows } = await pool.query(`UPDATE regras_canal SET ativa = $2 WHERE id = $1 RETURNING id, ativa`, [id, s.data.ativa]);
  return rows[0] ? ok(rows[0]) : problem('NOT_FOUND', 'regra inexistente');
}
