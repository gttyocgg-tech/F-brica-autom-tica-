// ============================================================
// server/factory/routes-pauta.ts — pauta pelo Pauteiro e edição de título/descrição/tags
// ============================================================
import { pool } from './db.ts';
import { ok, problem, shape, shapePartial, f, channelScope, type Auth } from './http-kit.ts';
import { guard, RuleError } from './asserts.ts';
import { executar } from './agents/base.ts';
import { CONTRATO_PAUTA } from './agents/contratos.ts';
import { emitir } from './routes-events.ts';
import { LlmError, type Llm } from './llm.ts';

interface Ctx { url: URL; body: Record<string, unknown>; headers: Headers }

/** POST /api/v1/canais/:c/pauta — o Pauteiro propõe o tema; cria o vídeo em "pauta". */
export async function criarPauta(canal: string, ctx: Ctx, auth: Auth, llm?: Llm) {
  if (!channelScope(auth, canal)) return problem('FORBIDDEN', 'token de outro canal');
  const s = shape(ctx.body, { pedido: f.str(5, 300) });
  if ('error' in s) return s.error;

  try {
    return await guard(async () => {
      const { rows: c } = await pool.query<{ niche: string | null }>(`SELECT niche FROM channels WHERE id = $1`, [canal]);
      if (!c[0]) throw new RuleError('NOT_FOUND', 'canal inexistente');

      const r = await executar<{
        tema: string; nicho: string; palavra_chave: string;
        angulos: string[]; escolhido: number; justificativa: string; risco: string;
      }>('pauteiro', { pedido: s.data.pedido, nicho_atual: c[0].niche }, CONTRATO_PAUTA, { canal, llm });

      const p = r.saida!;
      if (p.risco === 'alto') {
        return problem('CONFLICT', 'tema de risco alto', { justificativa: p.justificativa, angulos: p.angulos });
      }

      const { rows: v } = await pool.query<{ id: string }>(
        `INSERT INTO videos (channel_id, title, niche, state, angulos) VALUES ($1,$2,$3,'pauta',$4) RETURNING id`,
        [canal, p.tema.slice(0, 100), p.nicho.toLowerCase().slice(0, 40),
         JSON.stringify({ angulos: p.angulos, escolhido: p.escolhido, palavra_chave: p.palavra_chave })]);

      if (!c[0].niche) await pool.query(`UPDATE channels SET niche = $2 WHERE id = $1`, [canal, p.nicho.toLowerCase()]);

      await emitir(canal, 'video.pautado', { videoId: v[0].id, tema: p.tema, nicho: p.nicho });
      return ok({
        videoId: v[0].id, tema: p.tema, nicho: p.nicho, angulos: p.angulos,
        escolhido: p.escolhido, palavra_chave: p.palavra_chave,
      }, { status: 201 });
    });
  } catch (e) {
    if (e instanceof LlmError) return problem(e.code === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'INTERNAL', e.message);
    throw e;
  }
}

/** PATCH /api/v1/canais/:c/videos/:v/editar — só muda o que veio; mexer em título/descrição/tags invalida os metadados. */
export async function editarVideo(canal: string, video: string, ctx: Ctx, auth: Auth) {
  if (!channelScope(auth, canal)) return problem('FORBIDDEN', 'token de outro canal');

  const s = shapePartial(ctx.body, {
    titulo: f.str(8, 100), descricao: f.str(60, 4800), tags: f.tags(30, 30), nicho: f.str(3, 40),
  }, { strict: true });
  if ('error' in s) return s.error;

  const sets: string[] = [];
  const vals: unknown[] = [video, canal];
  const push = (col: string, val: unknown) => { vals.push(val); sets.push(`${col} = $${vals.length}`); };
  if (s.data.titulo != null) push('title', s.data.titulo);
  if (s.data.descricao != null) push('description', s.data.descricao);
  if (s.data.tags != null) push('tags', s.data.tags);
  if (s.data.nicho != null) push('niche', s.data.nicho);
  if (!sets.length) return problem('BAD_BODY', 'nada para editar');

  if (!/^[0-9a-f-]{36}$/i.test(video)) return problem('NOT_FOUND', 'video inexistente');
  const { rows } = await pool.query<{ metadata_ok: boolean }>(
    `UPDATE videos SET ${sets.join(', ')} WHERE id = $1 AND channel_id = $2 RETURNING metadata_ok`, vals);
  if (!rows[0]) return problem('NOT_FOUND', 'video inexistente');
  return ok({
    metadata_ok: rows[0].metadata_ok,
    aviso: rows[0].metadata_ok ? null : 'metadados invalidados; rode /metadados de novo',
  });
}
