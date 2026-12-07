// ============================================================
// server/factory/projects.ts  — multi-projeto OAuth
// ============================================================
import { randomBytes, createHash } from 'node:crypto';
import { pool } from './db.ts';
import { vault } from './secrets.ts';

const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube', 'https://www.googleapis.com/auth/yt-analytics.readonly'].join(' ');

export function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export async function authorizeUrl(projectId: string, channelId: string, redirect: string) {
  const { rows } = await pool.query<{ client_id: string }>(`SELECT client_id FROM oauth_projects WHERE id = $1 AND active`, [projectId]);
  if (!rows[0]) throw new Error('projeto inexistente ou inativo');
  const { verifier, challenge } = pkce();
  await vault.set(`pkce:${projectId}:${channelId}`, verifier, 600);

  const q = new URLSearchParams({
    client_id: rows[0].client_id,
    redirect_uri: redirect,
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: `${projectId}:${channelId}`,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

export async function exchangeCode(projectId: string, channelId: string, code: string, redirect: string) {
  const { rows } = await pool.query<{ client_id: string }>(`SELECT client_id FROM oauth_projects WHERE id = $1`, [projectId]);
  const secret = await vault.get(`oauth_client_secret:${projectId}`);
  const verifier = await vault.get(`pkce:${projectId}:${channelId}`);

  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: rows[0].client_id,
      client_secret: secret,
      code,
      code_verifier: verifier,
      grant_type: 'authorization_code',
      redirect_uri: redirect,
    }),
  });
  if (!r.ok) throw new Error(`token ${r.status}: ${await r.text()}`);
  const j = (await r.json()) as { refresh_token: string; access_token: string; expires_in: number };

  await vault.set(`oauth_refresh:${projectId}:${channelId}`, j.refresh_token);
  await vault.set(`oauth_access:${projectId}:${channelId}`, j.access_token, j.expires_in - 60);
  await pool.query(
    `INSERT INTO channel_projects (channel_id, project_id) VALUES ($1,$2)
     ON CONFLICT DO NOTHING`,
    [channelId, projectId],
  );
}

export async function tokenFor(projectId: string, channelId: string): Promise<string> {
  const cached = await vault.get(`oauth_access:${projectId}:${channelId}`).catch(() => null);
  if (cached) return cached;

  const refresh = await vault.get(`oauth_refresh:${projectId}:${channelId}`);
  const { rows } = await pool.query<{ client_id: string }>(`SELECT client_id FROM oauth_projects WHERE id = $1`, [projectId]);
  const secret = await vault.get(`oauth_client_secret:${projectId}`);

  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: rows[0].client_id,
      client_secret: secret,
      refresh_token: refresh,
      grant_type: 'refresh_token',
    }),
  });
  if (!r.ok) throw new Error(`refresh ${r.status}: ${await r.text()}`);
  const j = (await r.json()) as { access_token: string; expires_in: number };
  await vault.set(`oauth_access:${projectId}:${channelId}`, j.access_token, j.expires_in - 60);
  return j.access_token;
}
