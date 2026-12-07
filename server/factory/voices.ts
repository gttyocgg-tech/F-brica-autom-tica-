// ============================================================
// server/factory/voices.ts  (11)
// ============================================================
import { createHash } from 'node:crypto';
import { pool } from './db.ts';

export interface VoiceSpec {
  provider: string;
  voiceId: string;
  rate: number;
  pitch: number;
  breathMs: number;
}

export function voiceHash(s: VoiceSpec): string {
  const norm = [s.provider, s.voiceId, s.rate.toFixed(2), s.pitch.toFixed(2), s.breathMs].join('|');
  return createHash('sha256').update(norm).digest('hex');
}

export async function setVoice(channelId: string, s: VoiceSpec) {
  const { rows } = await pool.query(
    `INSERT INTO voice_profiles (channel_id, provider, voice_id, rate, pitch, breath_ms, profile_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (channel_id) DO UPDATE
       SET provider = EXCLUDED.provider, voice_id = EXCLUDED.voice_id,
           rate = EXCLUDED.rate, pitch = EXCLUDED.pitch,
           breath_ms = EXCLUDED.breath_ms, profile_hash = EXCLUDED.profile_hash
     RETURNING *`,
    [channelId, s.provider, s.voiceId, s.rate, s.pitch, s.breathMs, voiceHash(s)],
  );
  return rows[0];
}

export async function getVoice(channelId: string) {
  const { rows } = await pool.query(`SELECT * FROM voice_profiles WHERE channel_id = $1`, [channelId]);
  if (!rows[0]) throw new Error(`canal ${channelId} sem perfil de voz`);
  return rows[0];
}

/** Chamado antes do render: falha se a voz do job não é a voz vigente do canal. */
export async function assertVoiceMatches(channelId: string, profileId: string): Promise<void> {
  const v = await getVoice(channelId);
  if (v.id !== profileId) {
    throw new Error(`voz divergente: canal usa ${v.profile_hash.slice(0, 8)}, job usa outro perfil`);
  }
}
