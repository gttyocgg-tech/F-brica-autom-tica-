import { createHash } from 'node:crypto';
import type { Llm } from './llm.ts';
import { pool } from './db.ts';
import { executar } from './agents/base.ts';
import { CONTRATO_PUBLICACAO } from './agents/contratos.ts';
import { blocoCreditos } from './creditos.ts';

const EMOJI = /\p{Extended_Pictographic}/u;
const PALAVRAS_VAZIAS = new Set(['nesse', 'neste', 'video', 'voce', 'sabia', 'incrivel', 'chocante']);

export interface Metadados {
  titulo: string; descricao: string; tags: string[];
}

export interface Problema { campo: string; motivo: string }

const normalizar = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Regras determinísticas. O modelo escreve; isto julga. */
export function validarMetadados(m: Metadados, palavraChave: string | null): Problema[] {
  const p: Problema[] = [];
  const t = m.titulo.trim();

  if (t.length < 8) p.push({ campo: 'titulo', motivo: 'curto demais' });
  if (t.length > 62) p.push({ campo: 'titulo', motivo: 'acima de 62 chars' });
  if (EMOJI.test(t)) p.push({ campo: 'titulo', motivo: 'contem emoji' });
  if (t !== t.toLowerCase() && t === t.toUpperCase()) p.push({ campo: 'titulo', motivo: 'caixa alta' });
  if ((t.match(/:/g) ?? []).length > 1) p.push({ campo: 'titulo', motivo: 'dois-pontos duplo' });

  if (palavraChave) {
    const inicio = normalizar(t).split(/\s+/).slice(0, 5).join(' ');
    if (!inicio.includes(normalizar(palavraChave))) {
      p.push({ campo: 'titulo', motivo: 'palavra-chave fora das 5 primeiras' });
    }
  }

  const paragrafos = m.descricao.split(/\n{2,}/).filter((x) => x.trim().length > 20);
  if (paragrafos.length < 3) p.push({ campo: 'descricao', motivo: 'menos de 3 paragrafos' });
  if (!/fonte|cr[eé]dito|licen/i.test(m.descricao)) p.push({ campo: 'descricao', motivo: 'sem bloco de fontes' });
  if (m.descricao.length > 4800) p.push({ campo: 'descricao', motivo: 'acima de 4800 chars' });

  if (m.tags.length < 8) p.push({ campo: 'tags', motivo: 'menos de 8' });
  if (m.tags.length > 15) p.push({ campo: 'tags', motivo: 'mais de 15' });
  if (m.tags.some((x) => x.length > 30)) p.push({ campo: 'tags', motivo: 'tag acima de 30 chars' });
  if (new Set(m.tags.map(normalizar)).size !== m.tags.length) p.push({ campo: 'tags', motivo: 'tag repetida' });
  if (m.tags.some((x) => PALAVRAS_VAZIAS.has(normalizar(x)))) p.push({ campo: 'tags', motivo: 'tag vazia' });

  return p;
}

async function palavraChave(videoId: string): Promise<string | null> {
  const { rows } = await pool.query<{ niche: string | null }>(
    `SELECT niche FROM videos WHERE id = $1`, [videoId]);
  return rows[0]?.niche ?? null;
}

export async function gerar(videoId: string, canal: string, llm?: Llm): Promise<{ m: Metadados; problemas: Problema[] }> {
  const { rows } = await pool.query<{
    title: string; source_text: string | null; source_url: string | null; duration_sec: number | null;
  }>(`SELECT title, source_text, source_url, duration_sec FROM videos WHERE id = $1`, [videoId]);
  if (!rows[0]) throw new Error('video inexistente');

  const { rows: s } = await pool.query<{ texto: string }>(
    `SELECT texto FROM scripts WHERE video_id = $1 ORDER BY version DESC LIMIT 1`, [videoId]);
  const roteiro = s[0]?.texto ?? '';

  const chave = await palavraChave(videoId);
  const creditos = await blocoCreditos(videoId);
  const { rows: cap } = await pool.query<{ chapters: string[] }>(`SELECT chapters FROM videos WHERE id = $1`, [videoId]);
  const caps = cap[0]?.chapters ?? [];

  const r = await executar<Metadados & { score: number; capitulos: string[] }>(
    'publicador',
    {
      titulo_provisorio: rows[0].title,
      palavra_chave: chave,
      fonte_url: rows[0].source_url,
      resumo: roteiro.slice(0, 2500),
      creditos,
      capitulos_sugeridos: caps,
    },
    CONTRATO_PUBLICACAO,
    { videoId, canal, llm });

  const saida = r.saida!;
  const descricao = [
    saida.descricao.trim(),
    caps.length ? `Capitulos:\n${caps.join('\n')}` : '',
    creditos,
    rows[0].source_url ? `Fonte: ${rows[0].source_url}` : '',
  ].filter(Boolean).join('\n\n');

  const m: Metadados = { titulo: saida.titulo.trim(), descricao, tags: saida.tags.map((x) => x.trim().toLowerCase()) };
  return { m, problemas: validarMetadados(m, chave) };
}

/** Gera, valida e persiste. Reprova se continuar inválido. */
export async function prepararMetadados(videoId: string, canal: string, llm?: Llm) {
  let { m, problemas } = await gerar(videoId, canal, llm);

  if (problemas.length) {
    const { rows } = await pool.query<{ title: string; source_text: string | null }>(
      `SELECT title, source_text FROM videos WHERE id = $1`, [videoId]);
    const reparo = await executar<Metadados>(
      'publicador',
      {
        titulo_provisorio: rows[0]?.title, fonte_url: null,
        resumo: (rows[0]?.source_text ?? '').slice(0, 2000),
        correcoes: problemas.map((p) => `${p.campo}: ${p.motivo}`).join('\n'),
        titulo_anterior: m.titulo, descricao_anterior: m.descricao, tags_anteriores: m.tags,
      },
      CONTRATO_PUBLICACAO,
      { videoId, canal, llm });

    const creditos = await blocoCreditos(videoId);
    const descricao = [reparo.saida!.descricao.trim(), creditos].filter(Boolean).join('\n\n');
    m = { titulo: reparo.saida!.titulo.trim(), descricao, tags: reparo.saida!.tags.map((x) => x.trim().toLowerCase()) };
    problemas = validarMetadados(m, await palavraChave(videoId));
  }

  const { rows: v } = await pool.query<{ n: string }>(
    `SELECT COALESCE(MAX(versao), 0) + 1 AS n FROM metadata_versions WHERE video_id = $1`, [videoId]);
  const hash = createHash('sha256').update(`${m.titulo}|${m.descricao}|${m.tags.join(',')}`).digest('hex');

  await pool.query(
    `INSERT INTO metadata_versions (video_id, versao, titulo, descricao, tags, valido, problemas)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [videoId, Number(v[0].n), m.titulo, m.descricao, m.tags, problemas.length === 0, JSON.stringify(problemas)]);

  if (problemas.length) return { ok: false as const, problemas, m };

  // a ordem importa: o gatilho invalida metadata_ok no primeiro UPDATE
  await pool.query(`UPDATE videos SET title = $2, description = $3, tags = $4 WHERE id = $1`,
    [videoId, m.titulo, m.descricao, m.tags]);
  await pool.query(`UPDATE videos SET metadata_ok = true, metadata_hash = $2 WHERE id = $1`, [videoId, hash]);

  return { ok: true as const, metadados: m };
}

