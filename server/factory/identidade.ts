// ============================================================
// server/factory/identidade.ts — o Designer cria a foto de perfil e o banner de um canal novo
//
// - perfil 1:1 (emblema simples, legível pequeno) e banner 16:9 com o miolo livre (o YouTube corta as laterais)
// - imagens guardadas no storage; a mais recente de cada tipo vale; refazer gera uma nova (a antiga fica no histórico)
// - roda em segundo plano: o estado (gerando / pronto / erro) fica na memória deste processo
// ============================================================
import { createHash, randomUUID } from 'node:crypto';
import { pool } from './db.ts';
import { put, presignGet } from './s3.ts';
import { trackObject } from './lifecycle.ts';
import { recordCost } from './cost.ts';
import { killSwitchOn } from './settings.ts';
import { gerarComGemini, type GeradorImagem } from './imagens.ts';
import { trabalhando } from '../presenca.ts';

export type Tipo = 'perfil' | 'banner';
export const TIPOS: Tipo[] = ['perfil', 'banner'];
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

export class IdentidadeError extends Error {
  constructor(public code: 'NOT_FOUND' | 'UNAVAILABLE', msg: string) { super(msg); }
}

export interface Estado { estado: 'gerando' | 'erro' | 'ok'; erro: string | null }
const estados = new Map<string, Estado>();

export const estadoDe = (canalId: string): Estado | null => estados.get(canalId) ?? null;

export function promptDe(tipo: Tipo, nome: string, nicho: string, estilo: string): string {
  const tema = nicho ? `tema do canal: ${nicho}` : 'canal de vídeos narrados';
  if (tipo === 'perfil') {
    return `Foto de perfil de canal do YouTube chamado "${nome}" (${tema}). Emblema ou mascote simples e marcante, centralizado, fundo de cor sólida, formato quadrado 1:1, legível em tamanho pequeno. ${estilo}. Sem texto, sem letras, sem marca d'água; sem rosto reconhecível de pessoa real.`;
  }
  return `Banner de canal do YouTube chamado "${nome}" (${tema}). Cenário panorâmico 16:9 com o centro mais limpo e os elementos importantes espalhados nas laterais. ${estilo}. Sem texto, sem letras, sem marca d'água; sem rosto reconhecível de pessoa real.`;
}

const ESTILO_PADRAO = 'ilustração cinematográfica escura, alto contraste, cores fortes';

async function estiloDoCanal(): Promise<string> {
  const { rows } = await pool.query<{ e: string | null }>(`SELECT value #>> '{}' AS e FROM settings WHERE key = 'image_style'`);
  return rows[0]?.e?.trim() || ESTILO_PADRAO;
}

/** Gera (e guarda) as imagens pedidas. Cada uma que falha derruba o conjunto com o motivo. */
export async function criarIdentidade(canalId: string, gerar: GeradorImagem = gerarComGemini, tipos: Tipo[] = TIPOS): Promise<Tipo[]> {
  if (await killSwitchOn()) throw new IdentidadeError('UNAVAILABLE', 'kill switch ligado');
  const { rows } = await pool.query<{ name: string; niche: string | null }>(`SELECT name, niche FROM channels WHERE id = $1 AND active`, [canalId]);
  if (!rows[0]) throw new IdentidadeError('NOT_FOUND', 'canal inexistente');
  const estilo = await estiloDoCanal();
  const feitos: Tipo[] = [];
  for (const tipo of tipos) {
    const prompt = promptDe(tipo, rows[0].name, rows[0].niche ?? '', estilo);
    const img = await trabalhando('designer', rows[0].name, tipo === 'perfil' ? 'Criando a foto de perfil' : 'Criando o banner', () => gerar(prompt, tipo === 'perfil' ? '1:1' : '16:9'));
    const key = `canais/${canalId}/${tipo}-${randomUUID().slice(0, 8)}.${EXT[img.mime] ?? 'png'}`;
    await put(key, img.bytes, img.mime);
    // 'manifest' é a retenção mais longa: a identidade do canal não deve sumir sozinha
    await trackObject(key, null, 'manifest', img.bytes.length, createHash('sha256').update(img.bytes).digest('hex'));
    await recordCost(null, canalId, 'imagem', 1);
    await pool.query(`INSERT INTO channel_branding (channel_id, kind, storage_key, mime, prompt) VALUES ($1,$2,$3,$4,$5)`, [canalId, tipo, key, img.mime, prompt]);
    feitos.push(tipo);
  }
  return feitos;
}

/** Começa em segundo plano e devolve na hora. Se já está gerando para este canal, não começa outra. */
export function iniciarIdentidade(canalId: string, gerar?: GeradorImagem, tipos?: Tipo[]): Promise<void> {
  if (estados.get(canalId)?.estado === 'gerando') return Promise.resolve();
  estados.set(canalId, { estado: 'gerando', erro: null });
  return criarIdentidade(canalId, gerar, tipos)
    .then(() => { estados.set(canalId, { estado: 'ok', erro: null }); })
    .catch((e) => {
      const msg = (e as Error).message.slice(0, 300);
      estados.set(canalId, { estado: 'erro', erro: msg });
      console.error(`[identidade] ${canalId}: ${msg}`);
    });
}

export interface Imagem { url: string; criadaEm: string }
export interface Identidade { perfil: Imagem | null; banner: Imagem | null; estado: Estado['estado'] | null; erro: string | null }

export async function verIdentidade(canalId: string): Promise<Identidade> {
  const { rows } = await pool.query<{ kind: Tipo; storage_key: string; created_at: Date }>(
    `SELECT DISTINCT ON (kind) kind, storage_key, created_at FROM channel_branding WHERE channel_id = $1 ORDER BY kind, created_at DESC`, [canalId]);
  const por = (k: Tipo): Imagem | null => {
    const r = rows.find((x) => x.kind === k);
    return r ? { url: presignGet(r.storage_key, 3600), criadaEm: r.created_at.toISOString() } : null;
  };
  const e = estados.get(canalId) ?? null;
  return { perfil: por('perfil'), banner: por('banner'), estado: e?.estado ?? null, erro: e?.erro ?? null };
}
