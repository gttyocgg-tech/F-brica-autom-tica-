// ============================================================
// server/factory/ia-apis.ts — APIs de IA cadastradas pelo painel
//
// Qualquer site que venda API (revendas com vários modelos, Claude, GPT, Gemini, Llama…). Você
// dá um nome, uma descrição (o que é e quais modelos tem), o formato, o endereço, a chave e os
// modelos. A chave é guardada cifrada (AES-256-GCM) com IA_SEGREDO ou, se não houver, com a senha
// de administrador (AGENT_OFFICE_TOKEN). Nunca volta inteira para a tela: só os 4 últimos dígitos.
// ============================================================
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { pool } from './db.ts';

export type Formato = 'openai' | 'anthropic' | 'gemini';
export const FORMATOS: Formato[] = ['openai', 'anthropic', 'gemini'];

export interface ApiPublica {
  id: string; nome: string; descricao: string; formato: Formato; url: string;
  chaveFim: string; modelos: string[]; ativa: boolean; chaveOk: boolean;
}
export interface ApiComChave { id: string; nome: string; formato: Formato; url: string; chave: string; modelos: string[] }

export class IaApiError extends Error {
  readonly status = 422;
  readonly code = 'INVALID';
}

function segredo(): Buffer {
  const base = process.env.IA_SEGREDO || process.env.AGENT_OFFICE_TOKEN;
  if (!base) throw new IaApiError('o servidor não tem senha de administrador (AGENT_OFFICE_TOKEN) para guardar a chave com segurança');
  return createHash('sha256').update(`ia-apis:${base}`).digest();
}

export function cifrar(texto: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', segredo(), iv);
  const dados = Buffer.concat([c.update(texto, 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${dados.toString('base64')}`;
}

export function decifrar(guardado: string): string | null {
  try {
    const [v, iv, tag, dados] = guardado.split(':');
    if (v !== 'v1') return null;
    const d = createDecipheriv('aes-256-gcm', segredo(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(dados, 'base64')), d.final()]).toString('utf8');
  } catch {
    return null; // a senha do servidor mudou: a chave precisa ser cadastrada de novo
  }
}

const lerModelos = (v: unknown): string[] => {
  const lista = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\n,;]+/) : [];
  return [...new Set(lista.map((x) => String(x).trim()).filter(Boolean))].slice(0, 30);
};
const texto = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

interface Linha { id: string; nome: string; descricao: string; formato: Formato; url: string; chave_cifrada: string; chave_fim: string; modelos: string[]; ativa: boolean }

let cache: { quando: number; apis: ApiComChave[] } | null = null;
const limparCache = () => { cache = null; };

export async function listarApis(): Promise<ApiPublica[]> {
  const { rows } = await pool.query<Linha>(`SELECT * FROM ia_apis ORDER BY ordem, created_at`);
  return rows.map((r) => ({ id: r.id, nome: r.nome, descricao: r.descricao, formato: r.formato, url: r.url,
    chaveFim: r.chave_fim, modelos: r.modelos, ativa: r.ativa, chaveOk: decifrar(r.chave_cifrada) !== null }));
}

/** As APIs ligadas, com a chave aberta, para o llm.ts usar. Guarda por 30 s. */
export async function apisAtivas(): Promise<ApiComChave[]> {
  if (cache && Date.now() - cache.quando < 30_000) return cache.apis;
  const { rows } = await pool.query<Linha>(`SELECT * FROM ia_apis WHERE ativa ORDER BY ordem, created_at`);
  const apis = rows.flatMap((r) => {
    const chave = decifrar(r.chave_cifrada);
    return chave ? [{ id: `api:${r.id}`, nome: r.nome, formato: r.formato, url: r.url, chave, modelos: r.modelos }] : [];
  });
  cache = { quando: Date.now(), apis };
  return apis;
}

/** Cria (sem id) ou edita (com id). Na edição, chave vazia mantém a que já estava. */
export async function salvarApi(b: Record<string, unknown>): Promise<ApiPublica> {
  const nome = texto(b.nome, 80);
  const descricao = texto(b.descricao, 2000);
  const formato = (FORMATOS as string[]).includes(String(b.formato)) ? (b.formato as Formato) : 'openai';
  const url = texto(b.url, 500).replace(/\/+$/, '');
  const chave = texto(b.chave, 4000);
  const modelos = lerModelos(b.modelos);
  const ativa = b.ativa !== false;
  const id = typeof b.id === 'string' && /^[0-9a-f-]{36}$/i.test(b.id) ? b.id : null;
  if (!nome) throw new IaApiError('dê um nome para a API');
  if (!/^https?:\/\/[^\s/]+/i.test(url)) throw new IaApiError('o endereço da API precisa começar com https://');
  if (!id && !chave) throw new IaApiError('falta a chave da API');
  if (formato !== 'openai' && !modelos.length) throw new IaApiError('nesse formato é preciso dizer pelo menos um modelo');

  let linha: Linha | undefined;
  if (id) {
    const { rows } = await pool.query<Linha>(
      `UPDATE ia_apis SET nome=$2, descricao=$3, formato=$4, url=$5, modelos=$6, ativa=$7,
              chave_cifrada = COALESCE($8, chave_cifrada), chave_fim = COALESCE($9, chave_fim)
        WHERE id=$1 RETURNING *`,
      [id, nome, descricao, formato, url, modelos, ativa, chave ? cifrar(chave) : null, chave ? chave.slice(-4) : null]);
    linha = rows[0];
    if (!linha) throw Object.assign(new Error('API não encontrada'), { status: 404, code: 'NOT_FOUND' });
  } else {
    const { rows } = await pool.query<Linha>(
      `INSERT INTO ia_apis (nome, descricao, formato, url, chave_cifrada, chave_fim, modelos, ativa, ordem)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, COALESCE((SELECT max(ordem)+1 FROM ia_apis), 0)) RETURNING *`,
      [nome, descricao, formato, url, cifrar(chave), chave.slice(-4), modelos, ativa]);
    linha = rows[0];
  }
  limparCache();
  return { id: linha.id, nome: linha.nome, descricao: linha.descricao, formato: linha.formato, url: linha.url,
    chaveFim: linha.chave_fim, modelos: linha.modelos, ativa: linha.ativa, chaveOk: true };
}

export async function apagarApi(id: string): Promise<void> {
  await pool.query(`DELETE FROM ia_apis WHERE id = $1`, [id]);
  limparCache();
}

/** Sobe a API uma posição na fila (ela passa a ser tentada antes). */
export async function subirApi(id: string): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM ia_apis ORDER BY ordem, created_at`);
  const ids = rows.map((r) => r.id);
  const i = ids.indexOf(id);
  if (i > 0) [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
  for (const [n, x] of ids.entries()) await pool.query(`UPDATE ia_apis SET ordem = $2 WHERE id = $1`, [x, n]);
  limparCache();
}

export async function apiPorId(id: string): Promise<ApiComChave | null> {
  const { rows } = await pool.query<Linha>(`SELECT * FROM ia_apis WHERE id = $1`, [id]);
  const r = rows[0];
  const chave = r ? decifrar(r.chave_cifrada) : null;
  return r && chave ? { id: `api:${r.id}`, nome: r.nome, formato: r.formato, url: r.url, chave, modelos: r.modelos } : null;
}
