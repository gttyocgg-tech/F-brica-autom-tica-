// ============================================================
// server/factory/preflight.ts  (13)
// ============================================================
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pool } from './db.ts';
import { get } from './s3.ts';

const MIN_W = 1280;
const MIN_H = 720;
const TARGET_RATIO = 16 / 9;
const RATIO_TOL = 0.05;
const SAFE_BAND = 0.12; // fração inferior coberta pela UI do YouTube
const EDGE_LIMIT = 0.06; // densidade de borda aceitável na faixa segura

export interface PreflightResult {
  ok: boolean;
  checks: { id: string; ok: boolean; detail?: string }[];
}

function probe(path: string): Promise<{ w: number; h: number; dur: number }> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', path]);
    let out = '';
    p.stdout.on('data', (b) => {
      out += b;
    });
    p.on('error', reject);
    p.on('close', (c) => {
      if (c !== 0) return reject(new Error('ffprobe falhou'));
      const j = JSON.parse(out);
      resolve({ w: j.streams?.[0]?.width ?? 0, h: j.streams?.[0]?.height ?? 0, dur: Number(j.format?.duration ?? 0) });
    });
  });
}

/** Densidade de borda na faixa inferior, via raw pixels. */
function bandEdges(path: string, w: number, h: number): Promise<number> {
  const bandH = Math.max(2, Math.round(h * SAFE_BAND));
  const gw = 160;
  const gh = Math.max(2, Math.round((bandH / w) * gw));
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-v', 'error', '-i', path, '-vf', `crop=${w}:${bandH}:0:${h - bandH},scale=${gw}:${gh},format=gray`, '-f', 'rawvideo', '-']);
    const chunks: Buffer[] = [];
    p.stdout.on('data', (b) => chunks.push(b));
    p.on('error', reject);
    p.on('close', () => {
      const px = Buffer.concat(chunks);
      if (!px.length) return resolve(0);
      let edges = 0,
        n = 0;
      for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw - 1; x++) {
          if (Math.abs(px[y * gw + x] - px[y * gw + x + 1]) > 26) edges++;
          n++;
        }
      }
      resolve(n ? edges / n : 0);
    });
  });
}

export async function preflightAsset(assetId: string, storagePath: string): Promise<PreflightResult> {
  const checks: PreflightResult['checks'] = [];
  const push = (id: string, ok: boolean, detail?: string) => checks.push({ id, ok, detail });

  let info: { w: number; h: number; dur: number };
  try {
    info = await probe(storagePath);
  } catch (e) {
    push('legivel', false, (e as Error).message);
    const r = { ok: false, checks };
    await persist(assetId, r);
    return r;
  }

  const { w, h, dur } = info;
  push('legivel', true);
  push('dimensao', w >= MIN_W && h >= MIN_H, `${w}x${h}`);
  const ratio = w / h;
  push('proporcao', Math.abs(ratio - TARGET_RATIO) / TARGET_RATIO <= RATIO_TOL, ratio.toFixed(3));
  push('duracao', dur > 0.5, `${dur.toFixed(1)}s`);

  if (w && h) {
    const edges = await bandEdges(storagePath, w, h);
    push('area_segura', edges <= EDGE_LIMIT, `bordas ${(edges * 100).toFixed(1)}% na faixa inferior`);
  }

  const size = statSync(storagePath).size;
  push('tamanho', size > 1024, `${(size / 1024).toFixed(0)} KB`);

  const r = { ok: checks.every((c) => c.ok), checks };
  await persist(assetId, r);
  return r;
}

async function persist(assetId: string, r: PreflightResult) {
  await pool.query(`INSERT INTO preflight_results (asset_id, ok, checks) VALUES ($1,$2,$3)`, [assetId, r.ok, JSON.stringify(r.checks)]);
}

export async function assertAssetsApproved(videoId: string): Promise<void> {
  const { rows } = await pool.query<{ asset_id: string; role: string }>(
    `SELECT a.id AS asset_id, a.role FROM assets a
      WHERE a.video_id = $1
        AND NOT EXISTS (
          SELECT 1 FROM preflight_results p
           WHERE p.asset_id = a.id AND p.ok
             AND p.created_at > now() - interval '1 day')`,
    [videoId],
  );
  if (rows.length) throw new Error(`assets sem pré-voo aprovado: ${rows.map((r) => r.role).join(', ')}`);
}

/** Pré-voo de um asset que está no storage: baixa para um temporário, mede e apaga. */
export async function preflightAssetPorId(assetId: string): Promise<PreflightResult> {
  const { rows } = await pool.query<{ storage_key: string }>(`SELECT storage_key FROM assets WHERE id = $1`, [assetId]);
  const falha = async (id: string) => {
    const r = { ok: false, checks: [{ id, ok: false }] };
    await persist(assetId, r);
    return r;
  };
  if (!rows[0]) return { ok: false, checks: [{ id: 'existe', ok: false }] }; // sem asset não há onde gravar o resultado (FK)

  const bytes = await get(rows[0].storage_key);
  if (!bytes) return falha('baixavel');
  await pool.query(`UPDATE assets SET bytes = $2 WHERE id = $1`, [assetId, bytes.length]);

  const dir = mkdtempSync(join(tmpdir(), 'pf-'));
  try {
    const local = join(dir, 'a');
    writeFileSync(local, bytes);
    return await preflightAsset(assetId, local);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
