// ============================================================
// server/factory/assets.ts  (2)
// ============================================================
import { createHash } from 'node:crypto';
import { pool } from './db.ts';

export type LicenseKind = 'public_domain' | 'cc0' | 'cc_by' | 'cc_by_sa' | 'own';

export async function addAsset(input: { videoId: string; role: 'imagem' | 'audio' | 'clipe' | 'capa'; storageKey: string; bytes: Buffer; phash?: string }) {
  const hash = createHash('sha256').update(input.bytes).digest('hex');
  const { rows } = await pool.query(
    `INSERT INTO assets (video_id, role, storage_key, content_hash, phash)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [input.videoId, input.role, input.storageKey, hash, input.phash ?? null],
  );
  return rows[0];
}

export async function attachLicense(
  assetId: string,
  l: {
    license: LicenseKind;
    sourceUrl: string;
    licenseUrl?: string;
    attribution?: string;
    verifiedBy: string;
  },
) {
  await pool.query(
    `INSERT INTO asset_licenses (asset_id, license, source_url, license_url, attribution, verified_at, verified_by)
     VALUES ($1,$2,$3,$4,$5, now(), $6)
     ON CONFLICT (asset_id) DO UPDATE
       SET license = EXCLUDED.license, source_url = EXCLUDED.source_url,
           license_url = EXCLUDED.license_url, attribution = EXCLUDED.attribution,
           verified_at = now(), verified_by = EXCLUDED.verified_by`,
    [assetId, l.license, l.sourceUrl, l.licenseUrl ?? null, l.attribution ?? null, l.verifiedBy],
  );
}

export async function unlicensedAssets(videoId: string) {
  const { rows } = await pool.query(
    `SELECT a.id, a.role, a.storage_key FROM assets a
       LEFT JOIN asset_licenses l ON l.asset_id = a.id
      WHERE a.video_id = $1 AND l.asset_id IS NULL`,
    [videoId],
  );
  return rows;
}

/** Bloco de créditos gerado do ledger. */
export async function attributionBlock(videoId: string): Promise<string> {
  const { rows } = await pool.query<{
    license: LicenseKind;
    source_url: string;
    attribution: string | null;
    role: string;
  }>(
    `SELECT l.license, l.source_url, l.attribution, a.role
       FROM asset_licenses l JOIN assets a ON a.id = l.asset_id
      WHERE a.video_id = $1 AND l.license IN ('cc_by','cc_by_sa')
      ORDER BY a.fetched_at`,
    [videoId],
  );
  if (!rows.length) return '';
  const lines = rows.map((r) => `- ${r.attribution ?? 'Autor desconhecido'} (${r.license.toUpperCase()}) — ${r.source_url}`);
  return `Créditos:\n${lines.join('\n')}`;
}
