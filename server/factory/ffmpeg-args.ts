// ============================================================
// server/factory/ffmpeg-args.ts — monta o comando do ffmpeg a partir do template e dos assets
//
// Vídeo = imagens em sequência com zoom lento (curva do template) + narração + trilha opcional.
// As entradas vão como `storage:<chave>`; renderParaStorage troca por URL assinada na hora de rodar,
// assim o manifest (e o hash dele) não depende de URL que expira.
// `args` NÃO inclui o arquivo de saída.
// ============================================================
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pool } from './db.ts';
import { presignGet } from './s3.ts';
import type { TemplateSpec } from './templates.ts';

const run = promisify(execFile);

export const PREFIXO_STORAGE = 'storage:';
const W = 1920, H = 1080, FPS = 30;
const MAX_SEC = 4 * 3600;

export interface EntradaArgs {
  imagens: string[];          // chaves no storage, na ordem do vídeo
  narracao: string;           // chave do áudio da narração
  musica: string | null;      // chave da trilha (opcional)
  duracaoSec: number;         // duração da narração
  spec: Pick<TemplateSpec, 'zoom' | 'loudnessLufs'>;
}

const num = (v: unknown, pad: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : pad;
const r3 = (n: number) => String(Math.round(n * 1000) / 1000);

export function construirArgs(e: EntradaArgs): string[] {
  if (!e.imagens.length) throw new Error('sem imagens para montar o video');
  if (!e.narracao) throw new Error('sem narracao');
  if (!(e.duracaoSec > 0) || e.duracaoSec > MAX_SEC) throw new Error(`duracao invalida: ${e.duracaoSec}`);

  const z0 = num(e.spec.zoom?.from, 1, 1, 2);
  const z1 = num(e.spec.zoom?.to, 1.12, 1, 2);
  const lufs = num(e.spec.loudnessLufs, -16, -30, -10);
  const k = e.imagens.length;
  const por = e.duracaoSec / k;

  const args: string[] = [];
  const filtros: string[] = [];
  e.imagens.forEach((chave, i) => {
    // a última imagem leva a sobra do arredondamento, para fechar a duração exata
    const dur = i === k - 1 ? e.duracaoSec - por * (k - 1) : por;
    const quadros = Math.max(2, Math.round(dur * FPS));
    // zoom alterna entre aproximar e afastar, para não ficar repetitivo
    const [a, b] = i % 2 === 0 ? [z0, z1] : [z1, z0];
    args.push('-loop', '1', '-framerate', String(FPS), '-t', r3(dur), '-i', PREFIXO_STORAGE + chave);
    filtros.push(
      `[${i}:v]scale=${W * 1.5}:${H * 1.5}:force_original_aspect_ratio=increase,crop=${W * 1.5}:${H * 1.5},` +
      `zoompan=z='${r3(a)}+(${r3(b)}-${r3(a)})*on/${quadros - 1}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${FPS},` +
      `setsar=1,format=yuv420p[v${i}]`,
    );
  });
  args.push('-i', PREFIXO_STORAGE + e.narracao);
  if (e.musica) args.push('-stream_loop', '-1', '-i', PREFIXO_STORAGE + e.musica);

  filtros.push(`${e.imagens.map((_, i) => `[v${i}]`).join('')}concat=n=${k}:v=1:a=0[v]`);
  const norm = `loudnorm=I=${r3(lufs)}:TP=-1.5:LRA=11`;
  if (e.musica) {
    filtros.push(`[${k + 1}:a]volume=0.12[m]`);
    filtros.push(`[${k}:a][m]amix=inputs=2:duration=first:dropout_transition=0,volume=2,${norm}[a]`);
  } else {
    filtros.push(`[${k}:a]${norm}[a]`);
  }

  args.push(
    '-filter_complex', filtros.join(';'),
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000',
    '-t', r3(e.duracaoSec),
    '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-flags:a', '+bitexact',
    '-movflags', '+faststart',
  );
  return args;
}

/** Troca `storage:<chave>` por URL assinada (só na hora de rodar o ffmpeg). */
export function resolverEntradas(args: string[], ttlSec = 6 * 3600): string[] {
  return args.map((a) => (a.startsWith(PREFIXO_STORAGE) ? presignGet(a.slice(PREFIXO_STORAGE.length), ttlSec) : a));
}

async function duracaoDe(key: string): Promise<number | null> {
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', presignGet(key, 900)], { timeout: 60_000 });
    const n = Number(stdout.trim());
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** Lê assets e template do banco e monta o comando. `duracaoPadrao` (videos.duration_sec) só vale se o ffprobe falhar. */
export async function montarArgs(videoId: string, templateId: string, duracaoPadrao: number | null): Promise<string[]> {
  const { rows: assets } = await pool.query<{ role: string; storage_key: string }>(
    `SELECT role, storage_key FROM assets WHERE video_id = $1 AND role IN ('imagem','audio') ORDER BY fetched_at, id`, [videoId]);
  const { rows: t } = await pool.query<{ spec: TemplateSpec }>(`SELECT spec FROM templates WHERE id = $1`, [templateId]);
  if (!t[0]) throw new Error('template inexistente');

  const imagens = assets.filter((a) => a.role === 'imagem').map((a) => a.storage_key);
  const audio = assets.find((a) => a.role === 'audio')?.storage_key;
  if (!audio) throw new Error('video sem audio de narracao');

  const duracaoSec = (await duracaoDe(audio)) ?? duracaoPadrao;
  if (!duracaoSec) throw new Error('nao foi possivel medir a duracao da narracao (ffprobe) e o video nao tem duration_sec');

  return construirArgs({ imagens, narracao: audio, musica: t[0].spec.musicBed ?? null, duracaoSec, spec: t[0].spec });
}
