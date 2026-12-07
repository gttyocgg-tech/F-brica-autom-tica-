// ============================================================
// server/factory/manifest.ts  (20)
// ============================================================
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pool } from './db.ts';

export interface Manifest {
  jobId: string;
  videoId: string;
  templateId: string;
  templateSpec: unknown;
  voiceProfileId: string;
  voiceHash: string;
  assets: { role: string; contentHash: string }[];
  args: string[];
  seed: number;
  ffmpegVersion: string;
  cta: unknown;
}

/** JSON com chaves em ordem, em todos os níveis (o hash não pode ignorar nada aninhado). */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .filter((k) => o[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

export function manifestHash(m: Manifest): string {
  return createHash('sha256').update(stable(m)).digest('hex');
}

export function ffmpegVersion(): string {
  try {
    return execFileSync('ffmpeg', ['-version']).toString().split('\n')[0].trim();
  } catch {
    return 'indisponivel';
  }
}

export async function writeManifest(jobId: string, m: Omit<Manifest, 'jobId' | 'ffmpegVersion'>) {
  const full: Manifest = { ...m, jobId, ffmpegVersion: ffmpegVersion() };
  const hash = manifestHash(full);
  await pool.query(
    `INSERT INTO render_manifests (job_id, manifest, manifest_sha256, ffmpeg_version, seed)
     VALUES ($1,$2,$3,$4,$5) ON CONFLICT (job_id) DO NOTHING`,
    [jobId, JSON.stringify(full), hash, full.ffmpegVersion, full.seed],
  );
  return hash;
}

/** Re-render: recusa se alguma entrada mudou e não houve --force. */
export async function verifyManifest(jobId: string, force = false): Promise<void> {
  const { rows } = await pool.query<{ manifest: Manifest; manifest_sha256: string }>(`SELECT manifest, manifest_sha256 FROM render_manifests WHERE job_id = $1`, [jobId]);
  if (!rows[0]) throw new Error('job sem manifest — não reproduzível');
  const atual = manifestHash(rows[0].manifest);
  if (atual !== rows[0].manifest_sha256 && !force) {
    throw new Error(`manifest divergente (${rows[0].manifest_sha256.slice(0, 8)} -> ${atual.slice(0, 8)}); use force`);
  }
  if (rows[0].manifest.ffmpegVersion !== ffmpegVersion() && !force) {
    throw new Error(`ffmpeg mudou desde o manifest (${rows[0].manifest.ffmpegVersion})`);
  }
}

/** Reenfileira um job anterior com as mesmas entradas e mesmo seed. */
export async function rerender(jobId: string) {
  const { rows } = await pool.query<{ video_id: string; template_id: string; voice_profile_id: string; manifest: Manifest }>(
    `SELECT j.video_id, j.template_id, j.voice_profile_id, m.manifest
       FROM render_jobs j JOIN render_manifests m ON m.job_id = j.id
      WHERE j.id = $1`,
    [jobId],
  );
  const r = rows[0];
  if (!r) throw new Error('job original inexistente');
  const { rows: novo } = await pool.query<{ id: string }>(
    `INSERT INTO render_jobs (video_id, template_id, voice_profile_id, args)
     VALUES ($1,$2,$3,$4::jsonb) RETURNING id`,
    [r.video_id, r.template_id, r.voice_profile_id, JSON.stringify(r.manifest.args)],
  );
  await pool.query(
    `INSERT INTO render_manifests (job_id, manifest, manifest_sha256, ffmpeg_version, seed)
     SELECT $1, manifest, manifest_sha256, ffmpeg_version, seed FROM render_manifests WHERE job_id = $2`,
    [novo[0].id, jobId],
  );
  return novo[0].id;
}
