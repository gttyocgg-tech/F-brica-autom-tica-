// ============================================================
// server/factory/voiceClone.ts  (15)
// Clonagem só com consentimento registrado do dono da voz (texto e áudio com hash no banco).
// ============================================================
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { pool } from './db.ts';
import { chaveElevenLabs } from './chaves.ts';
import { setVoice, voiceHash } from './voices.ts';

const PROVIDER = process.env.CLONE_PROVIDER ?? 'elevenlabs';
const API_KEY = () => {
  const k = chaveElevenLabs();
  if (!k) throw new Error('chave da ElevenLabs ausente (CLONE_API_KEY)');
  return k;
};

export const CONSENT_STATEMENT = 'Autorizo o uso da minha voz para síntese por clonagem nos vídeos dos canais ' + 'operados por este projeto, sem prazo de validade e sem remuneração adicional.';

/** SNR aproximada via volumedetect: diferença entre pico e ruído de fundo. */
function snrDb(path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-v', 'info', '-i', path, '-af', 'volumedetect', '-f', 'null', '-']);
    let err = '';
    p.stderr.on('data', (b) => {
      err += b;
    });
    p.on('error', reject);
    p.on('close', () => {
      const mean = /mean_volume:\s*(-?[\d.]+) dB/.exec(err);
      const max = /max_volume:\s*(-?[\d.]+) dB/.exec(err);
      if (!mean || !max) return resolve(0);
      resolve(Number(max[1]) - Number(mean[1]));
    });
  });
}

async function duration(path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path]);
    let out = '';
    p.stdout.on('data', (b) => {
      out += b;
    });
    p.on('error', reject);
    p.on('close', () => resolve(Number(out.trim()) || 0));
  });
}

export interface EnrollInput {
  channelId: string;
  signer: string;
  samples: string[]; // caminhos locais, wav/mp3 limpos
  rate?: number;
  pitch?: number;
}

export async function enrollVoice(i: EnrollInput) {
  if (i.samples.length < 3) throw new Error('mínimo 3 amostras');

  let total = 0;
  for (const s of i.samples) {
    const d = await duration(s);
    total += d;
    const snr = await snrDb(s);
    if (snr < 12) throw new Error(`${s}: SNR ${snr.toFixed(1)} dB, mínimo 12 — regrave com menos ruído`);
  }
  if (total < 600) throw new Error(`amostras somam ${total.toFixed(0)}s, mínimo 600s`);

  const form = new FormData();
  form.set('name', `canal-${i.channelId.slice(0, 8)}`);
  for (const s of i.samples) {
    form.append('files', new Blob([await readFile(s)], { type: 'audio/wav' }), s.split('/').pop()!);
  }

  const r = await fetch(`https://api.elevenlabs.io/v1/voices/add`, {
    method: 'POST',
    headers: { 'xi-api-key': API_KEY() },
    body: form,
  });
  if (!r.ok) throw new Error(`clonagem ${r.status}: ${await r.text()}`);
  const { voice_id } = (await r.json()) as { voice_id: string };

  const audioHash = createHash('sha256')
    .update(i.samples.map((s) => createHash('sha256').update(s).digest('hex')).join('|'))
    .digest('hex');
  const statementHash = createHash('sha256').update(CONSENT_STATEMENT).digest('hex');

  await pool.query(
    `INSERT INTO voice_consents (channel_id, signer, statement_sha256, audio_sha256, audio_sec)
     VALUES ($1,$2,$3,$4,$5)`,
    [i.channelId, i.signer, statementHash, audioHash, Math.round(total)],
  );

  const spec = { provider: PROVIDER, voiceId: voice_id, rate: i.rate ?? 1, pitch: i.pitch ?? 0, breathMs: 180 };
  const profile = await setVoice(i.channelId, spec);
  return { voiceId: voice_id, profileHash: voiceHash(spec), profile };
}

export async function consentFor(channelId: string) {
  const { rows } = await pool.query(
    `SELECT signer, audio_sec, signed_at FROM voice_consents
      WHERE channel_id = $1 ORDER BY signed_at DESC LIMIT 1`,
    [channelId],
  );
  return rows[0] ?? null;
}

/** Sintetiza com a voz clonada; registra custo por caractere. */
export async function synth(voiceId: string, text: string): Promise<Buffer> {
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
    method: 'POST',
    headers: { 'xi-api-key': API_KEY(), 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({
      text,
      model_id: 'eleven_multilingual_v2',
      voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.2, use_speaker_boost: true },
    }),
  });
  if (!r.ok) throw new Error(`tts ${r.status}: ${await r.text()}`);
  return Buffer.from(await r.arrayBuffer());
}
