// ============================================================
// server/factory/thumbnails.ts  (9 + 8)
// ============================================================
import { spawn } from 'node:child_process';
import { pool } from './db.ts';
import { get } from './s3.ts';

export interface ThumbReport {
  contrast: number;
  inkCoverage: number;
  smallLegibility: number;
}

const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Analisa RGBA cru: contraste WCAG, área de tinta e energia de borda em 168x94. */
export function analyzeThumbnail(rgba: Uint8Array, width: number, height: number): ThumbReport {
  const hist = new Uint32Array(256);
  const n = width * height;
  let ink = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const L = Math.round(lum(rgba[o], rgba[o + 1], rgba[o + 2]));
    hist[L]++;
    // tinta = pixels muito claros ou muito escuros, indicativo de texto chapado
    if (L < 40 || L > 215) ink++;
  }
  // contraste = razão entre o luminante médio do cluster escuro e do claro
  let sumDark = 0,
    cntDark = 0,
    sumLight = 0,
    cntLight = 0;
  for (let L = 0; L < 256; L++) {
    if (L <= 127) {
      sumDark += L * hist[L];
      cntDark += hist[L];
    } else {
      sumLight += L * hist[L];
      cntLight += hist[L];
    }
  }
  const rel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  // imagem de um tom só (um dos grupos vazio) não tem contraste nenhum
  const yDark = rel(cntDark ? sumDark / cntDark : 0);
  const yLight = rel(cntLight ? sumLight / cntLight : 255);
  const contrast = cntDark && cntLight ? (Math.max(yDark, yLight) + 0.05) / (Math.min(yDark, yLight) + 0.05) : 1;

  // legibilidade em 168x94: energia de borda horizontal normalizada
  let edges = 0;
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width - 4; x += 4) {
      const a = lum(rgba[(y * width + x) * 4], rgba[(y * width + x) * 4 + 1], rgba[(y * width + x) * 4 + 2]);
      const b = lum(rgba[(y * width + x + 4) * 4], rgba[(y * width + x + 4) * 4 + 1], rgba[(y * width + x + 4) * 4 + 2]);
      if (Math.abs(a - b) > 28) edges++;
    }
  }
  const samples = Math.ceil(height / 4) * Math.ceil((width - 4) / 4);

  return {
    contrast: Number(contrast.toFixed(2)),
    inkCoverage: Number((ink / n).toFixed(4)),
    smallLegibility: Number(Math.min(1, edges / Math.max(1, samples)).toFixed(3)),
  };
}

export async function addVariant(videoId: string, variantNo: number, storageKey: string, report: ThumbReport) {
  if (report.contrast < 4.5) throw new Error(`contraste ${report.contrast} abaixo de 4.5`);
  await pool.query(
    `INSERT INTO thumbnail_variants (video_id, variant_no, storage_key, contrast, ink_coverage, small_legibility)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [videoId, variantNo, storageKey, report.contrast, report.inkCoverage, report.smallLegibility],
  );
}

/** Sobe até 3 variantes e marca a de melhor score para o teste. */
export async function uploadVariants(accessToken: string, youtubeId: string, videoId: string) {
  const { rows } = await pool.query<{ id: string; storage_key: string; contrast: number; small_legibility: number }>(
    `SELECT id, storage_key, contrast, small_legibility FROM thumbnail_variants
      WHERE video_id = $1 AND uploaded_at IS NULL ORDER BY contrast DESC LIMIT 3`,
    [videoId],
  );
  for (const r of rows) {
    const bytes = await (await fetch(r.storage_key)).arrayBuffer();
    const put = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${youtubeId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'image/jpeg' },
      body: bytes,
    });
    if (put.ok) await pool.query(`UPDATE thumbnail_variants SET uploaded_at = now() WHERE id = $1`, [r.id]);
  }
}

export async function recordCtr(videoId: string, ctrByVariant: Record<number, number>) {
  for (const [no, ctr] of Object.entries(ctrByVariant)) {
    await pool.query(`UPDATE thumbnail_variants SET ctr_7d = $3 WHERE video_id = $1 AND variant_no = $2`, [videoId, Number(no), ctr]);
  }
  const { rows } = await pool.query<{ id: string }>(
    `UPDATE thumbnail_variants SET winner = true
      WHERE id = (SELECT id FROM thumbnail_variants WHERE video_id = $1 AND ctr_7d IS NOT NULL ORDER BY ctr_7d DESC LIMIT 1)
      RETURNING id`,
    [videoId],
  );
  return rows[0]?.id ?? null;
}

/** Baixa a capa do storage, converte para RGBA 640x360 e mede. */
export async function analisarCapa(key: string): Promise<ThumbReport> {
  const bytes = await get(key);
  if (!bytes) throw new Error('capa nao encontrada');

  const W = 640, H = 360;
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
    const chunks: Buffer[] = [];
    p.stdout.on('data', (b) => chunks.push(b));
    p.stderr.on('data', () => {});
    p.stdin.on('error', () => {}); // ffmpeg pode fechar a entrada antes de ler tudo
    p.on('error', reject);
    p.on('close', () => {
      const px = Buffer.concat(chunks);
      if (px.length < W * H * 4) return reject(new Error('frame incompleto (imagem invalida?)'));
      resolve(analyzeThumbnail(px, W, H));
    });
    p.stdin.end(bytes);
  });
}
