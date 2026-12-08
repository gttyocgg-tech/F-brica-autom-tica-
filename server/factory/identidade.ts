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
import { gerarComTroca, type GeradorImagem } from './imagens.ts';
import { trabalhando } from '../presenca.ts';
import { dnaAtual, fichaPersonagem, type Dna } from './dna.ts';
import { salvarNoCanal } from './pastas.ts';
import { falar, recado } from './conversas.ts';

export type Tipo = 'perfil' | 'banner';
export const TIPOS: Tipo[] = ['perfil', 'banner'];
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

export class IdentidadeError extends Error {
  constructor(public code: 'NOT_FOUND' | 'UNAVAILABLE', msg: string) { super(msg); }
}

export interface Estado { estado: 'gerando' | 'erro' | 'ok'; erro: string | null }
const estados = new Map<string, Estado>();

export const estadoDe = (canalId: string): Estado | null => estados.get(canalId) ?? null;

/** Prompt pelo DNA do canal (estilo, personagem e identidade que a Modelagem definiu). */
export function promptDoDna(tipo: Tipo, nome: string, d: Dna, nota = ''): string {
  const p = d.personagens[0];
  const estilo = [d.cenas.tipo, d.cenas.estilo, `textura: ${d.cenas.textura}`, `luz: ${d.cenas.iluminacao}`, `paleta: ${d.cenas.paleta}`].filter((x) => x && !x.endsWith(': ')).join('; ');
  const quem = p ? ` Personagem (manter exatamente assim): ${fichaPersonagem(p)}` : '';
  const evitar = d.originalidade.naoCopiar.length ? ` Não copiar: ${d.originalidade.naoCopiar.slice(0, 4).join('; ')}.` : '';
  if (tipo === 'perfil') {
    return `Foto de perfil do canal do YouTube "${nome}". ${d.identidade.perfil}. Estilo: ${estilo}.${quem} Formato quadrado 1:1, centralizado, legível em tamanho pequeno (círculo de 98 px), fundo limpo. Sem texto e sem marca d'água.${evitar}${nota ? ` Ajuste pedido: ${nota}` : ''}`;
  }
  return `Banner do canal do YouTube "${nome}" (2560x1440, 16:9). ${d.identidade.banner}. Estilo: ${estilo}.${quem} Os elementos importantes ficam na faixa central (área segura 1546x423); laterais podem ser cortadas. Sem marca d'água.${evitar}${nota ? ` Ajuste pedido: ${nota}` : ''}`;
}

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
export async function criarIdentidade(canalId: string, gerar: GeradorImagem = gerarComTroca, tipos: Tipo[] = TIPOS, nota = ''): Promise<Tipo[]> {
  if (await killSwitchOn()) throw new IdentidadeError('UNAVAILABLE', 'kill switch ligado');
  const { rows } = await pool.query<{ name: string; niche: string | null }>(`SELECT name, niche FROM channels WHERE id = $1 AND active`, [canalId]);
  if (!rows[0]) throw new IdentidadeError('NOT_FOUND', 'canal inexistente');
  const estilo = await estiloDoCanal();
  const dna = (await dnaAtual(canalId))?.dna ?? null;
  const feitos: Tipo[] = [];
  for (const tipo of tipos) {
    const prompt = dna ? promptDoDna(tipo, rows[0].name, dna, nota) : promptDe(tipo, rows[0].name, rows[0].niche ?? '', estilo);
    const img = await trabalhando('designer', rows[0].name, tipo === 'perfil' ? 'Criando a foto de perfil' : 'Criando o banner', () => gerar(prompt, tipo === 'perfil' ? '1:1' : '16:9'));
    const key = `canais/${canalId}/${tipo}-${randomUUID().slice(0, 8)}.${EXT[img.mime] ?? 'png'}`;
    await put(key, img.bytes, img.mime);
    // 'manifest' é a retenção mais longa: a identidade do canal não deve sumir sozinha
    await trackObject(key, null, 'manifest', img.bytes.length, createHash('sha256').update(img.bytes).digest('hex'));
    await recordCost(null, canalId, 'imagem', 1);
    await pool.query(`INSERT INTO channel_branding (channel_id, kind, storage_key, mime, prompt) VALUES ($1,$2,$3,$4,$5)`, [canalId, tipo, key, img.mime, prompt]);
    // o Mordomo guarda na pasta fixa do canal e espera a sua aprovação
    const quando = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    await salvarNoCanal(canalId, tipo, `${tipo}-${quando}.${EXT[img.mime] ?? 'png'}`, img.bytes);
    await pool.query(`UPDATE channels SET aprovacoes = aprovacoes || jsonb_build_object($2::text, 'pendente') WHERE id = $1`, [canalId, tipo]);
    feitos.push(tipo);
  }
  if (feitos.length) {
    const nomes = feitos.map((t) => (t === 'perfil' ? 'a foto de perfil' : 'o banner')).join(' e ');
    await recado(canalId, 'designer', 'mordomo', `Fiz ${nomes}${dna ? ' seguindo o DNA do canal' : ''}. Guarda na pasta do canal e pede a aprovação do dono.`).catch(() => {});
    await falar(canalId, 'mordomo', `Guardei ${nomes} em Pastas → ${rows[0].name} → ${feitos.join(' e ')}. Abra e toque em "Aprovar" ou "Refazer" (pode escrever o que mudar).`).catch(() => {});
  }
  return feitos;
}

/** Começa em segundo plano e devolve na hora. Se já está gerando para este canal, não começa outra. */
export function iniciarIdentidade(canalId: string, gerar?: GeradorImagem, tipos?: Tipo[], nota?: string): Promise<void> {
  if (estados.get(canalId)?.estado === 'gerando') return Promise.resolve();
  estados.set(canalId, { estado: 'gerando', erro: null });
  return criarIdentidade(canalId, gerar, tipos, nota)
    .then(() => { estados.set(canalId, { estado: 'ok', erro: null }); })
    .catch((e) => {
      const msg = (e as Error).message.slice(0, 300);
      estados.set(canalId, { estado: 'erro', erro: msg });
      console.error(`[identidade] ${canalId}: ${msg}`);
    });
}

export interface Imagem { url: string; criadaEm: string }
export type Aprovacao = 'pendente' | 'aprovado' | 'recusado';
export interface Identidade { perfil: Imagem | null; banner: Imagem | null; estado: Estado['estado'] | null; erro: string | null; aprovacoes: Partial<Record<Tipo, Aprovacao>> }

export async function verIdentidade(canalId: string): Promise<Identidade> {
  const { rows } = await pool.query<{ kind: Tipo; storage_key: string; created_at: Date }>(
    `SELECT DISTINCT ON (kind) kind, storage_key, created_at FROM channel_branding WHERE channel_id = $1 ORDER BY kind, created_at DESC`, [canalId]);
  const por = (k: Tipo): Imagem | null => {
    const r = rows.find((x) => x.kind === k);
    return r ? { url: presignGet(r.storage_key, 3600), criadaEm: r.created_at.toISOString() } : null;
  };
  const e = estados.get(canalId) ?? null;
  const { rows: ap } = await pool.query<{ aprovacoes: Partial<Record<Tipo, Aprovacao>> }>(`SELECT aprovacoes FROM channels WHERE id = $1`, [canalId]);
  return { perfil: por('perfil'), banner: por('banner'), estado: e?.estado ?? null, erro: e?.erro ?? null, aprovacoes: ap[0]?.aprovacoes ?? {} };
}

/** Você aprova ou recusa (recusar com nota faz o Designer refazer só aquela imagem). */
export async function decidirIdentidade(canalId: string, tipo: Tipo, decisao: 'aprovado' | 'recusado', nota = ''): Promise<void> {
  const { rowCount } = await pool.query(`UPDATE channels SET aprovacoes = aprovacoes || jsonb_build_object($2::text, $3::text) WHERE id = $1`, [canalId, tipo, decisao]);
  if (!rowCount) throw new IdentidadeError('NOT_FOUND', 'canal inexistente');
  const nome = tipo === 'perfil' ? 'a foto de perfil' : 'o banner';
  if (decisao === 'aprovado') {
    await recado(canalId, 'mordomo', 'designer', `O dono aprovou ${nome}. Ficou fixa na pasta do canal.`).catch(() => {});
    return;
  }
  await recado(canalId, 'mordomo', 'designer', `O dono pediu para refazer ${nome}${nota ? `: "${nota.slice(0, 300)}"` : ''}.`).catch(() => {});
  void iniciarIdentidade(canalId, undefined, [tipo], nota.slice(0, 400));
}
