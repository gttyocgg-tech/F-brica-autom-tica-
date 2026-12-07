// ============================================================
// server/factory/render-r2.ts — ffmpeg -> temp -> storage -> apaga temp
// ============================================================
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pool } from './db.ts';
import { putFile, presignGet } from './s3.ts';
import { trackObject, promoteFinal } from './lifecycle.ts';
import { recordCost } from './cost.ts';
import { resolverEntradas } from './ffmpeg-args.ts';

export interface SaidaRender { key: string; bytes: number; sha256: string; url: string; duracao: number }

const exec = promisify(execFile);

/** Menor duração aceita, em segundos (RENDER_MIN_SEC; padrão 30). */
const minSegundos = (): number => {
  const n = Number(process.env.RENDER_MIN_SEC);
  return process.env.RENDER_MIN_SEC !== undefined && Number.isFinite(n) ? n : 30;
};

/** Duração real em segundos. Falha alto: sem ela, capítulo e progresso quebram. */
async function duracaoReal(arquivo: string): Promise<number> {
  const { stdout } = await exec('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', arquivo,
  ], { timeout: 15_000 });
  const d = Number(stdout.trim());
  if (!Number.isFinite(d) || d <= 0) throw new Error(`duracao invalida: ${stdout.trim()}`);
  return Math.round(d);
}

/** Saída menor que isto quase certamente é um arquivo quebrado. */
const MIN_BYTES = 10_000;

export interface OpcoesRender {
  /** Duração esperada do vídeo, em ms: com ela o progresso sai em 0-100. */
  totalMs?: number;
  onProgress?: (pct: number) => void;
  /** Cancelamento (ex.: teto de custo): mata o ffmpeg e o render falha com o motivo (`signal.reason`). */
  signal?: AbortSignal;
}

function runFfmpeg(args: string[], destino: string, o: OpcoesRender): Promise<void> {
  const { signal } = o;
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', ...args, destino], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    p.stderr.on('data', (b) => { err = (err + b).slice(-4000); });

    // o ffmpeg chama de out_time_ms um valor em MICROssegundos; em ms é a divisão por 1000
    let resto = '';
    p.stdout.on('data', (b) => {
      resto += b;
      const linhas = resto.split('\n');
      resto = linhas.pop() ?? '';
      if (!o.totalMs || !o.onProgress) return;
      for (const l of linhas) {
        const m = /^out_time_(?:ms|us)=(\d+)/.exec(l);
        if (m) o.onProgress(Math.min(100, (Number(m[1]) / 1000 / o.totalMs) * 100));
      }
    });

    const aoCancelar = () => {
      p.kill('SIGTERM');
      reject(signal?.reason ?? new Error('render cancelado'));
    };
    if (signal?.aborted) aoCancelar();
    else signal?.addEventListener('abort', aoCancelar, { once: true });

    p.on('error', reject);
    p.on('close', (code) => {
      signal?.removeEventListener('abort', aoCancelar);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg ${code}: ${err.slice(-600)}`));
    });
  });
}

/**
 * Renderiza para disco local efêmero, sobe para o storage e apaga.
 * Não depende de volume compartilhado — pode rodar em qualquer host.
 * `args` NÃO inclui o arquivo de saída: ele é acrescentado aqui.
 * O arquivo sobe por streaming (memória constante), até 5 GiB.
 */
export async function renderParaStorage(
  jobId: string, videoId: string, args: string[], o: OpcoesRender = {}, prefixo = 'render',
): Promise<SaidaRender> {
  const tmp = mkdtempSync(join(tmpdir(), `r-${jobId.slice(0, 8)}-`));
  const local = join(tmp, 'saida.mp4');
  const inicio = Date.now();

  try {
    await runFfmpeg(resolverEntradas(args), local, o);

    const bytes = statSync(local).size;
    if (bytes < MIN_BYTES) throw new Error(`saida suspeita: ${bytes} bytes`);
    const duracao = await duracaoReal(local);
    if (duracao < minSegundos()) throw new Error(`video curto demais: ${duracao}s`);

    const key = `${prefixo}/${videoId}/${jobId}.mp4`;
    const { sha256 } = await putFile(key, local, 'video/mp4');
    await trackObject(key, videoId, 'intermediate', bytes, sha256);
    await pool.query(`UPDATE videos SET rendered_key = $2 WHERE id = $1`, [videoId, key]);
    await recordCost(videoId, null, 'cpu_min', (Date.now() - inicio) / 60_000);

    return { key, bytes, sha256, duracao, url: presignGet(key, 3600) };
  } finally {
    // some a pasta temporária inteira, mesmo se o render ou o envio falharem
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Lê do storage como stream, para alimentar o upload sem gravar em disco.
 * Com `offset`, pede só do byte `offset` em diante (retomada); `bytes` é então o que falta, não o total.
 * Efeito colateral intencional: o arquivo que vai ser publicado vira "final" (não é mais apagado).
 */
export async function abrirDoStorage(key: string, offset = 0): Promise<{ stream: ReadableStream; bytes: number }> {
  const r = await fetch(presignGet(key, 3600), { headers: offset > 0 ? { Range: `bytes=${offset}-` } : {} });
  if (!r.ok || !r.body) throw new Error(`leitura do storage ${r.status}`);
  if (offset > 0 && r.status !== 206) {
    await r.body.cancel().catch(() => {});
    throw new Error(`storage ignorou o Range (status ${r.status}); retomada impossivel`);
  }

  const bytes = Number(r.headers.get('content-length') ?? 0);
  if (!bytes) {
    await r.body.cancel().catch(() => {});
    throw new Error('storage sem content-length');
  }

  await promoteFinal(key);
  return { stream: r.body, bytes };
}
