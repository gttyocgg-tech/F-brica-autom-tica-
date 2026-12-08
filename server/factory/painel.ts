// ============================================================
// server/factory/painel.ts — o que os botões do painel chamam (Postgres)
//
// Quem protege é o servidor do painel (senha de administrador, header x-agent-office-token).
// Aqui dentro as ações usam as mesmas regras da API v1 com um acesso de administrador sem canal.
// Toda resposta: { status, body }; erro = { erro: { code, detail } }.
// ============================================================
import { pool, tx } from './db.ts';
import { chegarEquipe } from '../presenca.ts';
import { setVoice } from './voices.ts';
import { activeTemplate, publishTemplate, type TemplateSpec } from './templates.ts';
import { produzir, aprovar, publicar } from './routes-rules.ts';
import { auditar } from './gates.ts';
import { runOriginality } from './originality.ts';
import { metadadosRota } from './routes-agentes.ts';
import { provedor } from './llm.ts';
import { temImagem } from './servicos.ts';
import type { Auth, Reply } from './http-kit.ts';

export interface Resp { status: number; body: unknown }
const erro = (status: number, code: string, detail: string): Resp => ({ status, body: { erro: { code, detail } } });
const ADMIN: Auth = { tokenId: 'painel', scopes: ['read', 'write', 'publish', 'admin'], channelId: null };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ESPEC_PADRAO: TemplateSpec = {
  font: { family: 'Inter', size: 64, y: 0.82, color: '#ffffff' },
  zoom: { from: 1, to: 1.1, ease: 'linear' },
  musicBed: null,
  loudnessLufs: -16,
};

export const templatePadrao = () => activeTemplate('padrao').catch(() => publishTemplate('padrao', ESPEC_PADRAO));

const dePrb = (r: Reply): Resp =>
  r.status >= 400
    ? erro(r.status, String((r.body as { code?: string })?.code ?? 'ERRO'), String((r.body as { detail?: string })?.detail ?? 'recusado'))
    : { status: r.status, body: r.body ?? {} };

export async function listar(): Promise<Resp> {
  const { rows: canais } = await pool.query(
    `SELECT c.id, c.name AS nome, (vp.id IS NOT NULL) AS voz_ok
       FROM channels c LEFT JOIN voice_profiles vp ON vp.channel_id = c.id
      WHERE c.active ORDER BY c.created_at`);
  const { rows: videos } = await pool.query(
    `SELECT v.id, v.channel_id AS "canalId", c.name AS canal, v.title AS titulo, v.state AS estado,
            (SELECT to_jsonb(p) FROM (SELECT status, step AS passo, error AS erro, job_id AS "jobId"
                FROM producoes WHERE video_id = v.id ORDER BY created_at DESC LIMIT 1) p) AS producao,
            (SELECT to_jsonb(j) FROM (SELECT status, progress::float AS progresso, last_error AS erro
                FROM render_jobs WHERE video_id = v.id ORDER BY created_at DESC LIMIT 1) j) AS render,
            (SELECT passed FROM compliance_runs WHERE video_id = v.id ORDER BY created_at DESC LIMIT 1) AS auditoria_ok,
            COALESCE((SELECT jsonb_agg(text) FROM audit_issues WHERE video_id = v.id AND resolved_at IS NULL), '[]') AS problemas
       FROM videos v JOIN channels c ON c.id = v.channel_id
      ORDER BY v.created_at DESC LIMIT 100`);
  return { status: 200, body: { canais, videos } };
}

/** Pedido que o canal novo manda ao Pauteiro (ele responde no chat do canal e aparece no escritório). */
export const pedidoInicial = (nicho: string): string =>
  `Este canal acabou de ser criado${nicho ? ` (nicho: ${nicho})` : ''}. Sugira as 10 primeiras ideias de vídeo.`;

/** O que começa sozinho num canal novo: a Modelagem (DNA do canal). Depois dela, o piloto chama Designer, Mordomo e Pauteiro. */
export interface Equipe { modelagem: (canalId: string) => void }

const equipePadrao: Equipe = {
  modelagem: (canalId) => { void import('./modelagem.ts').then((m) => m.iniciarModelagem(canalId)).catch((e) => console.error(`[painel] modelagem: ${(e as Error).message}`)); },
};

const texto = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export async function criarCanal(b: Record<string, unknown>, equipe: Equipe = equipePadrao): Promise<Resp> {
  const doZero = b.origem !== 'importado';
  const nicho = texto(b.nicho, 120);
  const nome = texto(b.nome, 80);
  const vozId = texto(b.vozId, 80);
  const minutos = b.segundos !== undefined && b.segundos !== '' ? Math.round((Number(b.segundos) / 60) * 1000) / 1000 : Number(b.minutos);
  const duracaoOk = b.minutos === undefined || b.minutos === '' ? (b.segundos === undefined || b.segundos === '' || (Number.isFinite(minutos) && minutos >= 0.08 && minutos <= 180)) : (Number.isFinite(minutos) && minutos >= 0.08 && minutos <= 180);
  if (nome.length < 2 || nome.length > 60) return erro(422, 'INVALID', 'o nome do canal precisa ter de 2 a 60 letras');
  if (vozId && !/^[A-Za-z0-9_-]{5,64}$/.test(vozId)) return erro(422, 'INVALID', 'o ID da voz (ElevenLabs) parece errado: só letras e números, de 5 a 64 caracteres');
  if (!duracaoOk) return erro(422, 'INVALID', 'a duração do vídeo vai de 5 segundos (0,08 min) a 180 minutos');
  const formato = b.formato === 'shorts' || b.formato === 'ambos' ? b.formato : 'longo';
  const conf = [nicho || null, Number.isFinite(minutos) && minutos > 0 ? minutos : null, texto(b.vozEstilo, 200) || null, texto(b.idioma, 30) || 'Português', formato,
    texto(b.refCanais, 2000) || null, texto(b.refThumbs, 4000) || null, texto(b.ideiaEdicao, 2000) || null];

  let nova = false;
  const id = await tx(async (c) => {
    const ja = await c.query<{ id: string }>(`SELECT id FROM channels WHERE lower(name) = lower($1) AND active LIMIT 1`, [nome]);
    if (ja.rows[0]) return ja.rows[0].id;
    nova = true;
    return (await c.query<{ id: string }>(
      `INSERT INTO channels (name, niche, do_zero, minutos, voz_estilo, idioma, formato, ref_canais, ref_thumbs, ideia_edicao)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [nome, conf[0], doZero, ...conf.slice(1)])).rows[0].id;
  });
  if (vozId) await setVoice(id, { provider: 'elevenlabs', voiceId: vozId, rate: 1, pitch: 0, breathMs: 220 });
  // a pasta fixa do canal nasce junto (modelagem, perfil, banner, titulos-e-capas, referencias, voz)
  await import('./pastas.ts').then((p) => p.pastaDoCanal(id)).catch(() => null);
  if (nova) chegarEquipe(nome); // a equipe entra no escritório
  const modelagem = !nova ? 'ja_existia' : (await provedor()) ? 'iniciada' : 'sem_ia';
  if (modelagem === 'iniciada') equipe.modelagem(id);
  return { status: 201, body: { id, nome, vozOk: Boolean(vozId), modelagem, temImagem: await temImagem() } };
}

export async function criarVideo(b: Record<string, unknown>): Promise<Resp> {
  const canalId = typeof b.canalId === 'string' ? b.canalId : '';
  const titulo = typeof b.titulo === 'string' ? b.titulo.trim() : '';
  const roteiro = typeof b.roteiro === 'string' ? b.roteiro.trim() : '';
  const fonte = typeof b.fonte === 'string' && b.fonte.trim() ? b.fonte.trim() : null;
  if (!UUID.test(canalId)) return erro(422, 'INVALID', 'escolha o canal');
  if (titulo.length < 3 || titulo.length > 100) return erro(422, 'INVALID', 'o título precisa ter de 3 a 100 letras');
  if (roteiro.length < 20 || roteiro.length > 60_000) return erro(422, 'INVALID', 'o roteiro precisa ter de 20 a 60.000 caracteres');
  if (fonte && fonte.length > 200_000) return erro(422, 'INVALID', 'o texto-fonte é grande demais');

  const { rows: vp } = await pool.query<{ id: string }>(`SELECT id FROM voice_profiles WHERE channel_id = $1`, [canalId]);
  if (!vp[0]) return erro(422, 'INVALID', 'esse canal ainda não tem voz configurada');
  const tpl = await templatePadrao();

  const id = await tx(async (c) => {
    const v = await c.query<{ id: string }>(
      `INSERT INTO videos (channel_id, title, state, template_id, voice_profile_id, source_text)
       VALUES ($1,$2,'roteiro',$3,$4,$5) RETURNING id`, [canalId, titulo, tpl.id, vp[0].id, fonte]);
    await c.query(`INSERT INTO scripts (video_id, version, texto) VALUES ($1,1,$2)`, [v.rows[0].id, roteiro]);
    return v.rows[0].id;
  });
  return { status: 201, body: { id } };
}

export type Acao = 'produzir' | 'auditar' | 'metadados' | 'aprovar' | 'publicar';
export const ACOES: Acao[] = ['produzir', 'auditar', 'metadados', 'aprovar', 'publicar'];

export async function agir(videoId: string, acao: Acao): Promise<Resp> {
  if (!UUID.test(videoId)) return erro(404, 'NOT_FOUND', 'video inexistente');
  const { rows } = await pool.query(`SELECT 1 FROM videos WHERE id = $1`, [videoId]);
  if (!rows[0]) return erro(404, 'NOT_FOUND', 'video inexistente');

  if (acao === 'produzir') return dePrb(await produzir(videoId, ADMIN));
  if (acao === 'metadados') {
    const { rows: c } = await pool.query<{ channel_id: string }>(`SELECT channel_id FROM videos WHERE id = $1`, [videoId]);
    return dePrb(await metadadosRota(c[0].channel_id, videoId, ADMIN));
  }
  if (acao === 'aprovar') return dePrb(await aprovar(videoId, ADMIN));
  if (acao === 'publicar') return dePrb(await publicar(videoId, { body: {} }, ADMIN));

  // auditar: originalidade (só se o vídeo tem texto-fonte) + compliance
  const { rows: st } = await pool.query<{ state: string; fonte: boolean }>(`SELECT state, source_text IS NOT NULL AS fonte FROM videos WHERE id = $1`, [videoId]);
  if (!['auditoria', 'revisao'].includes(st[0].state)) return erro(409, 'CONFLICT', `só dá para auditar depois do render (o vídeo está em "${st[0].state}")`);
  let originalidade: { passou: boolean } | { naoVerificada: string };
  if (st[0].fonte) originalidade = { passou: (await runOriginality(videoId)).passed };
  else originalidade = { naoVerificada: 'o vídeo não tem texto-fonte' };
  const r = await auditar(videoId);
  return { status: 200, body: { passou: r.passed, falhas: r.results.filter((x) => !x.ok).map((x) => ({ id: x.id, detalhe: x.detail ?? null })), originalidade } };
}

/** Estados em que o vídeo já foi (ou está indo) para o YouTube: aí não se apaga daqui. */
const NO_YOUTUBE = ['enviando', 'enviado', 'publicado'];

/**
 * Cancela e apaga um vídeo: para a produção (o que estava no meio é descartado), tira o render da fila,
 * devolve a ideia como "rejeitada" para o piloto não refazer, e apaga o vídeo e tudo dele no banco.
 */
export async function cancelarVideo(videoId: string): Promise<Resp> {
  if (!UUID.test(videoId)) return erro(404, 'NOT_FOUND', 'video inexistente');
  const { rows } = await pool.query<{ state: string; title: string }>(`SELECT state, title FROM videos WHERE id = $1`, [videoId]);
  if (!rows[0]) return erro(404, 'NOT_FOUND', 'video inexistente');
  if (NO_YOUTUBE.includes(rows[0].state)) return erro(409, 'CONFLICT', 'esse vídeo já foi enviado ao YouTube: apague por lá');
  await tx(async (c) => {
    await c.query(`UPDATE producoes SET status = 'failed', error = 'cancelado por você', updated_at = now() WHERE video_id = $1 AND status = 'running'`, [videoId]);
    await c.query(`UPDATE video_ideas SET status = 'rejeitada', video_id = NULL WHERE video_id = $1`, [videoId]);
    await c.query(`DELETE FROM videos WHERE id = $1`, [videoId]);
  });
  return { status: 200, body: { apagado: true, titulo: rows[0].title } };
}
