// ============================================================
// server/factory/render-r2.ts — ffmpeg -> temp -> storage -> apaga temp
// ============================================================
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pool } from './db.ts';
import { putFile, presignGet } from './s3.ts';
import { trackObject, promoteFinal } from './lifecycle.ts';
import { recordCost } from './cost.ts';

export interface SaidaRender { key: string; bytes: number; sha256: string; url: string }

/** Saída menor que isto quase certamente é um arquivo quebrado. */
const MIN_BYTES = 10_000;

function runFfmpeg(args: string[], destino: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args, destino], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let err = '';
    p.stderr.on('data', (b) => { err = (err + b).slice(-4000); });

    // cancelamento (ex.: teto de custo): mata o ffmpeg e falha com o motivo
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
  jobId: string, videoId: string, args: string[], prefixo: string, signal?: AbortSignal,
): Promise<SaidaRender> {
  const tmp = mkdtempSync(join(tmpdir(), `r-${jobId.slice(0, 8)}-`));
  const local = join(tmp, 'saida.mp4');
  const inicio = Date.now();

  try {
    await runFfmpeg(args, local, signal);

    const bytes = statSync(local).size;
    if (bytes < MIN_BYTES) throw new Error(`saida suspeita: ${bytes} bytes`);

    const key = `${prefixo}/${videoId}/${jobId}.mp4`;
    const { sha256 } = await putFile(key, local, 'video/mp4');
    await trackObject(key, videoId, 'intermediate', bytes, sha256);
    await pool.query(`UPDATE videos SET rendered_key = $2 WHERE id = $1`, [videoId, key]);
    await recordCost(videoId, null, 'cpu_min', (Date.now() - inicio) / 60_000);

    return { key, bytes, sha256, url: presignGet(key, 3600) };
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
