// ============================================================
// server/factory/imagens.ts — roteiro -> cenas -> imagens geradas (qualquer API de imagem) -> assets do vídeo
//
// - uma cena por trecho do roteiro (no máximo MAX_CENAS), na ordem do vídeo
// - imagem guardada pelo hash do pedido (modelo + prompt): repetir não gasta de novo
// - cada imagem vira asset 'imagem' com licença own (origem ai:gemini); o vídeo é marcado como sintético
// - a ordem dos assets (fetched_at) é a ordem das cenas, que é a ordem do vídeo
// ============================================================
import { createHash } from 'node:crypto';
import { pool } from './db.ts';
import { put } from './s3.ts';
import { trackObject } from './lifecycle.ts';
import { recordCost } from './cost.ts';
import { assertBudget } from './budget.ts';
import { killSwitchOn } from './settings.ts';
import { addAsset, attachLicense } from './assets.ts';
import { preflightAssetPorId } from './preflight.ts';
import { dividirTexto } from './narracao.ts';

export const MAX_CENAS = 40;
const CHARS_POR_CENA = 600; // ~40 s de narração
const ESTILO_PADRAO = 'ilustração cinematográfica escura, estilo documentário, alto contraste, sem texto';

import { gerarImagemCom, gerarImagemComTroca, lerRespostaGemini, type Aspecto, type ImagemGerada } from './servicos.ts';
export { lerRespostaGemini, type Aspecto, type ImagemGerada };
export type GeradorImagem = (prompt: string, aspecto?: Aspecto) => Promise<ImagemGerada>;

export class ImagensError extends Error {
  constructor(public code: 'NOT_FOUND' | 'INVALID' | 'UNAVAILABLE', msg: string) { super(msg); }
}

export const modelo = () => process.env.IMAGE_MODEL || 'gemini-2.5-flash-image';

/** Só a GEMINI_API_KEY da Railway (sem troca). */
export const gerarComGemini: GeradorImagem = async (prompt, aspecto = '16:9') => {
  const chave = process.env.GEMINI_API_KEY;
  if (!chave) throw new ImagensError('UNAVAILABLE', 'GEMINI_API_KEY ausente');
  return gerarImagemCom({ id: 'gemini', nome: 'Gemini', formato: 'gemini', url: '', chave, modelos: [modelo()] }, modelo(), prompt, aspecto);
};

/** Gerador padrão: todas as APIs de imagem, de cima para baixo (painel, depois GEMINI_API_KEY). */
export const gerarComTroca: GeradorImagem = async (prompt, aspecto = '16:9') => {
  try {
    return await gerarImagemComTroca(prompt, aspecto);
  } catch (e) {
    if ((e as { semFonte?: boolean }).semFonte) throw new ImagensError('UNAVAILABLE', (e as Error).message);
    throw e;
  }
};

export function cenasDoRoteiro(texto: string): string[] {
  const max = Math.max(CHARS_POR_CENA, Math.ceil(texto.length / MAX_CENAS));
  return dividirTexto(texto, max).slice(0, MAX_CENAS);
}

export const promptDaCena = (estilo: string, cena: string) =>
  `${estilo}. Cena: ${cena.replace(/\s+/g, ' ').slice(0, 400)}. Formato 16:9. Sem texto, sem letras, sem marca d'água; sem rosto reconhecível de pessoa real.`;

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

export interface Ilustrado { cenas: number; geradas: number; reaproveitadas: number; assetIds: string[]; preflightOk: number }

export async function ilustrarVideo(videoId: string, gerar: GeradorImagem = gerarComTroca): Promise<Ilustrado> {
  if (await killSwitchOn()) throw new ImagensError('UNAVAILABLE', 'kill switch ligado');
  const { rows: v } = await pool.query<{ channel_id: string }>(`SELECT channel_id FROM videos WHERE id = $1`, [videoId]);
  if (!v[0]) throw new ImagensError('NOT_FOUND', 'video inexistente');
  const { rows: s } = await pool.query<{ texto: string }>(`SELECT texto FROM scripts WHERE video_id = $1 ORDER BY version DESC LIMIT 1`, [videoId]);
  if (!s[0] || s[0].texto.trim().length < 20) throw new ImagensError('INVALID', 'video sem roteiro');
  const { rows: st } = await pool.query<{ e: string | null }>(`SELECT value #>> '{}' AS e FROM settings WHERE key = 'image_style'`);
  const estilo = st[0]?.e?.trim() || ESTILO_PADRAO;

  // com storyboard do Designer (DNA), cada cena já tem o prompt pronto; sem ele, o trecho do roteiro vira a cena
  const { rows: sb } = await pool.query<{ storyboard: { cenas?: { texto: string; prompt: string }[] } | null }>(`SELECT storyboard FROM videos WHERE id = $1`, [videoId]);
  const doStoryboard = sb[0]?.storyboard?.cenas?.filter((c) => c.prompt) ?? [];
  const cenas = doStoryboard.length ? doStoryboard.map((c) => c.texto) : cenasDoRoteiro(s[0].texto.trim());
  const m = modelo();
  const assetIds: string[] = [];
  let geradas = 0, reaproveitadas = 0, preflightOk = 0;

  for (const [n, cena] of cenas.entries()) {
    const prompt = doStoryboard[n]?.prompt ?? promptDaCena(estilo, cena);
    const hash = createHash('sha256').update(`${m}\n${prompt}`).digest('hex');
    const { rows: ja } = await pool.query<{ id: string }>(
      `SELECT id FROM assets WHERE video_id = $1 AND role = 'imagem' AND storage_key LIKE $2`, [videoId, `imagens/${videoId}/${hash.slice(0, 32)}.%`]);
    if (ja[0]) {
      reaproveitadas++;
      assetIds.push(ja[0].id);
      continue;
    }
    await assertBudget(videoId);
    const img = await gerar(prompt);
    const key = `imagens/${videoId}/${hash.slice(0, 32)}.${EXT[img.mime] ?? 'png'}`;
    await put(key, img.bytes, img.mime);
    await trackObject(key, videoId, 'intermediate', img.bytes.length, createHash('sha256').update(img.bytes).digest('hex'));
    await recordCost(videoId, v[0].channel_id, 'imagem', 1);
    const a = await addAsset({ videoId, role: 'imagem', storageKey: key, bytes: img.bytes });
    await attachLicense(a.id, { license: 'own', sourceUrl: `ai:${m}`, verifiedBy: 'imagens' });
    const pf = await preflightAssetPorId(a.id).catch(() => ({ ok: false }));
    if (pf.ok) preflightOk++;
    geradas++;
    assetIds.push(a.id);
    void import('./pastas.ts').then((p) => p.salvarNoVideo(videoId, 'designer', `cena-${String(n + 1).padStart(3, '0')}.${EXT[img.mime] ?? 'png'}`, img.bytes)).catch(() => {});
  }

  // sai o que não pertence mais ao roteiro atual; o que ficou segue a ordem das cenas
  await pool.query(`DELETE FROM assets WHERE video_id = $1 AND role = 'imagem' AND storage_key LIKE 'imagens/%' AND id <> ALL($2::uuid[])`, [videoId, assetIds]);
  const base = new Date();
  for (const [i, id] of assetIds.entries()) {
    await pool.query(`UPDATE assets SET fetched_at = $2 WHERE id = $1`, [id, new Date(base.getTime() + i)]);
  }
  await pool.query(`UPDATE videos SET synthetic = true WHERE id = $1`, [videoId]);
  return { cenas: cenas.length, geradas, reaproveitadas, assetIds, preflightOk };
}
