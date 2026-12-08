// ============================================================
// server/factory/imagens.ts — roteiro -> cenas -> imagens geradas (Gemini) -> assets do vídeo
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

export interface ImagemGerada { bytes: Buffer; mime: string }
export type Aspecto = '16:9' | '1:1';
export type GeradorImagem = (prompt: string, aspecto?: Aspecto) => Promise<ImagemGerada>;

export class ImagensError extends Error {
  constructor(public code: 'NOT_FOUND' | 'INVALID' | 'UNAVAILABLE', msg: string) { super(msg); }
}

export const modelo = () => process.env.IMAGE_MODEL || 'gemini-2.5-flash-image';

/** Gerador padrão: API do Gemini (chave em GEMINI_API_KEY). */
export const gerarComGemini: GeradorImagem = async (prompt, aspecto = '16:9') => {
  const chave = process.env.GEMINI_API_KEY;
  if (!chave) throw new ImagensError('UNAVAILABLE', 'GEMINI_API_KEY ausente');
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo()}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': chave, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: aspecto } },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!r.ok) throw new Error(`img ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return lerRespostaGemini((await r.json()) as RespostaGemini);
};

interface RespostaGemini {
  candidates?: { finishReason?: string; content?: { parts?: { inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } }[] } }[];
  promptFeedback?: { blockReason?: string };
}

export function lerRespostaGemini(j: RespostaGemini): ImagemGerada {
  for (const p of j.candidates?.[0]?.content?.parts ?? []) {
    const d = p.inlineData ?? (p.inline_data ? { mimeType: p.inline_data.mime_type, data: p.inline_data.data } : undefined);
    if (d?.data) return { bytes: Buffer.from(d.data, 'base64'), mime: d.mimeType || 'image/png' };
  }
  const motivo = j.promptFeedback?.blockReason ?? j.candidates?.[0]?.finishReason ?? 'sem imagem na resposta';
  throw new Error(`img bloqueada: ${motivo}`);
}

export function cenasDoRoteiro(texto: string): string[] {
  const max = Math.max(CHARS_POR_CENA, Math.ceil(texto.length / MAX_CENAS));
  return dividirTexto(texto, max).slice(0, MAX_CENAS);
}

export const promptDaCena = (estilo: string, cena: string) =>
  `${estilo}. Cena: ${cena.replace(/\s+/g, ' ').slice(0, 400)}. Formato 16:9. Sem texto, sem letras, sem marca d'água; sem rosto reconhecível de pessoa real.`;

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

export interface Ilustrado { cenas: number; geradas: number; reaproveitadas: number; assetIds: string[]; preflightOk: number }

export async function ilustrarVideo(videoId: string, gerar: GeradorImagem = gerarComGemini): Promise<Ilustrado> {
  if (await killSwitchOn()) throw new ImagensError('UNAVAILABLE', 'kill switch ligado');
  const { rows: v } = await pool.query<{ channel_id: string }>(`SELECT channel_id FROM videos WHERE id = $1`, [videoId]);
  if (!v[0]) throw new ImagensError('NOT_FOUND', 'video inexistente');
  const { rows: s } = await pool.query<{ texto: string }>(`SELECT texto FROM scripts WHERE video_id = $1 ORDER BY version DESC LIMIT 1`, [videoId]);
  if (!s[0] || s[0].texto.trim().length < 20) throw new ImagensError('INVALID', 'video sem roteiro');
  const { rows: st } = await pool.query<{ e: string | null }>(`SELECT value #>> '{}' AS e FROM settings WHERE key = 'image_style'`);
  const estilo = st[0]?.e?.trim() || ESTILO_PADRAO;

  const cenas = cenasDoRoteiro(s[0].texto.trim());
  const m = modelo();
  const assetIds: string[] = [];
  let geradas = 0, reaproveitadas = 0, preflightOk = 0;

  for (const cena of cenas) {
    const prompt = promptDaCena(estilo, cena);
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
