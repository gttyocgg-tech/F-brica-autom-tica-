// ============================================================
// server/factory/duplicate.ts  (13)
// ============================================================
import { pool } from './db.ts';

const TOKEN = /[a-zà-ú0-9]+/gi;

export function simhash64(text: string, shingle = 3): bigint {
  const words = text.toLowerCase().match(TOKEN) ?? [];
  const grams: string[] = [];
  for (let i = 0; i + shingle <= words.length; i++) grams.push(words.slice(i, i + shingle).join(' '));
  if (grams.length === 0) grams.push(words.join(' '));

  const vec = new Array<number>(64).fill(0);
  for (const g of grams) {
    let h = 0xcbf29ce484222325n;
    for (let i = 0; i < g.length; i++) {
      h ^= BigInt(g.charCodeAt(i));
      h = BigInt.asUintN(64, h * 0x100000001b3n);
    }
    for (let b = 0; b < 64; b++) vec[b] += (h >> BigInt(b)) & 1n ? 1 : -1;
  }
  let out = 0n;
  for (let b = 0; b < 64; b++) if (vec[b] > 0) out |= 1n << BigInt(b);
  return out;
}

/** dHash 9x8 a partir de buffer RGBA. */
export function dhash64(rgba: Uint8Array, width: number, height: number): bigint {
  const gw = 9,
    gh = 8;
  const gray = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const sx = Math.min(width - 1, Math.floor(((x + 0.5) / gw) * width));
      const sy = Math.min(height - 1, Math.floor(((y + 0.5) / gh) * height));
      const i = (sy * width + sx) * 4;
      gray[y * gw + x] = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
    }
  }
  let out = 0n,
    bit = 0n;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw - 1; x++) {
      if (gray[y * gw + x] > gray[y * gw + x + 1]) out |= 1n << bit;
      bit++;
    }
  }
  return out;
}

export function hamming(a: bigint, b: bigint): number {
  let x = a ^ b,
    n = 0;
  while (x) {
    x &= x - 1n;
    n++;
  }
  return n;
}

export const NEAR_DUP = 10; // de 64 bits

export async function registerFingerprint(videoId: string, channelId: string, script: string, visualPhash?: string) {
  await pool.query(
    `INSERT INTO content_fingerprints (video_id, channel_id, script_simhash, visual_phash)
     VALUES ($1,$2,$3,$4) ON CONFLICT (video_id) DO UPDATE
       SET script_simhash = EXCLUDED.script_simhash, visual_phash = EXCLUDED.visual_phash`,
    [videoId, channelId, simhash64(script).toString(16), visualPhash ?? null],
  );
}

export interface DupHit {
  videoId: string;
  channelId: string;
  distance: number;
  kind: 'texto' | 'visual';
}

export async function checkDuplicates(channelId: string, script: string, visualPhash?: string, limit = 5): Promise<DupHit[]> {
  void channelId;
  const s = simhash64(script);
  const { rows } = await pool.query<{
    video_id: string;
    channel_id: string;
    script_simhash: string;
    visual_phash: string | null;
  }>(`SELECT video_id, channel_id, script_simhash, visual_phash
        FROM content_fingerprints
       WHERE created_at > now() - interval '180 days'
       LIMIT 5000`);

  const hits: DupHit[] = [];
  for (const r of rows) {
    const dText = hamming(s, BigInt('0x' + r.script_simhash));
    if (dText <= NEAR_DUP) {
      hits.push({ videoId: r.video_id, channelId: r.channel_id, distance: dText, kind: 'texto' });
      continue;
    }
    if (visualPhash && r.visual_phash) {
      const dVis = hamming(BigInt('0x' + visualPhash), BigInt('0x' + r.visual_phash));
      if (dVis <= NEAR_DUP) hits.push({ videoId: r.video_id, channelId: r.channel_id, distance: dVis, kind: 'visual' });
    }
  }
  return hits.sort((a, b) => a.distance - b.distance).slice(0, limit);
}
