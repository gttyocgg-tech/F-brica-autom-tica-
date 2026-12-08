// ============================================================
// server/factory/narracao.ts — roteiro -> narração (TTS) -> asset de áudio do vídeo
//
// - usa o roteiro mais recente (scripts) e a voz vigente do canal (voice_profiles)
// - divide o texto em trechos (o provedor limita o tamanho), sintetiza e junta
// - o arquivo vai para o storage com nome pelo hash (texto + voz): repetir não gasta de novo
// - registra custo por caractere, licença "own" e roda o pré-voo do asset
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
import { narrarComTroca } from './servicos.ts';

export const MAX_TRECHO = 2500;
export const MAX_CHARS_VIDEO = 60_000;

export type Sintetizador = (voiceId: string, texto: string) => Promise<Buffer>;

/** Quebra em trechos de até `max` caracteres, preferindo fim de parágrafo, depois de frase, depois de espaço. */
export function dividirTexto(texto: string, max = MAX_TRECHO): string[] {
  const limpo = texto.replace(/\r/g, '').trim();
  const partes: string[] = [];
  let resto = limpo;
  while (resto.length > max) {
    const janela = resto.slice(0, max);
    let corte = Math.max(janela.lastIndexOf('\n\n'), -1);
    if (corte < max * 0.5) corte = Math.max(...['. ', '! ', '? ', '.\n'].map((s) => janela.lastIndexOf(s) + 1), -1);
    if (corte < max * 0.5) corte = janela.lastIndexOf(' ');
    if (corte < max * 0.3) corte = max;
    partes.push(resto.slice(0, corte).trim());
    resto = resto.slice(corte).trim();
  }
  if (resto) partes.push(resto);
  return partes.filter(Boolean);
}

export class NarracaoError extends Error {
  constructor(public code: 'NOT_FOUND' | 'INVALID' | 'CONFLICT' | 'UNAVAILABLE', msg: string) { super(msg); }
}

export interface Narrada { assetId: string; key: string; chars: number; trechos: number; reaproveitada: boolean; preflight: boolean; via?: string }

/** Sem `sintetizar`: usa todas as APIs de narração, trocando sozinho quando uma falha (servicos.ts). */
export async function narrarVideo(videoId: string, sintetizar?: Sintetizador): Promise<Narrada> {
  if (await killSwitchOn()) throw new NarracaoError('UNAVAILABLE', 'kill switch ligado');

  const { rows: v } = await pool.query<{ channel_id: string }>(`SELECT channel_id FROM videos WHERE id = $1`, [videoId]);
  if (!v[0]) throw new NarracaoError('NOT_FOUND', 'video inexistente');
  const { rows: s } = await pool.query<{ texto: string }>(`SELECT texto FROM scripts WHERE video_id = $1 ORDER BY version DESC LIMIT 1`, [videoId]);
  if (!s[0]) throw new NarracaoError('INVALID', 'video sem roteiro');
  const { rows: vp } = await pool.query<{ provider: string; voice_id: string; profile_hash: string }>(
    `SELECT provider, voice_id, profile_hash FROM voice_profiles WHERE channel_id = $1`, [v[0].channel_id]);
  if (!vp[0]) throw new NarracaoError('INVALID', 'canal sem perfil de voz');

  const texto = s[0].texto.trim();
  if (texto.length < 20) throw new NarracaoError('INVALID', 'roteiro curto demais');
  if (texto.length > MAX_CHARS_VIDEO) throw new NarracaoError('INVALID', `roteiro passa de ${MAX_CHARS_VIDEO} caracteres`);

  // mesma voz + mesmo texto = mesmo arquivo
  const hash = createHash('sha256').update(`${vp[0].profile_hash}\n${texto}`).digest('hex');
  const key = `narracao/${videoId}/${hash.slice(0, 32)}.mp3`;
  const { rows: ja } = await pool.query<{ id: string }>(`SELECT id FROM assets WHERE video_id = $1 AND storage_key = $2`, [videoId, key]);
  if (ja[0]) return { assetId: ja[0].id, key, chars: texto.length, trechos: 0, reaproveitada: true, preflight: true };

  await assertBudget(videoId);
  const trechos = dividirTexto(texto);
  const gastar = (chars: number) => recordCost(videoId, v[0].channel_id, 'tts_char', chars);
  let mp3: Buffer;
  let via = vp[0].provider;
  if (sintetizar) {
    const audios: Buffer[] = [];
    for (const t of trechos) {
      audios.push(await sintetizar(vp[0].voice_id, t));
      await gastar(t.length);
    }
    mp3 = Buffer.concat(audios);
  } else {
    const r = await narrarComTroca(trechos, vp[0].voice_id, vp[0].provider, gastar);
    mp3 = r.audio;
    via = r.via;
  }

  await put(key, mp3, 'audio/mpeg');
  await trackObject(key, videoId, 'intermediate', mp3.length, createHash('sha256').update(mp3).digest('hex'));
  // o mesmo roteiro com voz nova gera outro arquivo; a narração antiga deixa de valer para o render
  await pool.query(`DELETE FROM assets WHERE video_id = $1 AND role = 'audio' AND storage_key LIKE 'narracao/%'`, [videoId]);
  const asset = await addAsset({ videoId, role: 'audio', storageKey: key, bytes: mp3 });
  await attachLicense(asset.id, { license: 'own', sourceUrl: `tts:${via}`.slice(0, 200), verifiedBy: 'narracao' });
  const pf = await preflightAssetPorId(asset.id).catch(() => ({ ok: false }));
  await (await import('./pastas.ts')).salvarNoVideo(videoId, 'narrador', 'narracao.mp3', mp3, 'aprovado', `voz via ${via}`);
  return { assetId: asset.id, key, chars: texto.length, trechos: trechos.length, reaproveitada: false, preflight: pf.ok, via };
}
