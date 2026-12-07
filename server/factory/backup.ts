// ============================================================
// server/factory/backup.ts  (18)
// Backup do Postgres: pg_dump -> gzip -> AES-256-GCM. Formato do arquivo:
//   [12 bytes IV]["v1"][dados criptografados][16 bytes de autenticação]
// ============================================================
import { createCipheriv, createHash, createHmac, randomBytes, scryptSync } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFileSync, createReadStream, createWriteStream, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import { createGzip } from 'node:zlib';

const DIR = process.env.BACKUP_DIR ?? '/data/backups';
const KEEP_DAYS = 30;

function key(): Buffer {
  const secret = process.env.BACKUP_KEY;
  if (!secret) throw new Error('BACKUP_KEY ausente');
  return scryptSync(secret, 'venice-factory-backup', 32);
}

export async function dumpEncrypted(): Promise<string> {
  mkdirSync(DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = join(DIR, `dump-${stamp}.enc`);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);

  const pg = spawn('pg_dump', ['--no-owner', '--format=custom', process.env.DATABASE_URL!], { stdio: ['ignore', 'pipe', 'pipe'] });
  let pgErr = '';
  pg.stderr.on('data', (b) => {
    pgErr = (pgErr + b).slice(-1000);
  });
  // se o pg_dump falhar, o backup NÃO pode parecer bom
  const pgDone = new Promise<void>((resolve, reject) => {
    pg.on('error', reject);
    pg.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`pg_dump ${code}: ${pgErr}`))));
  });

  writeFileSync(out, Buffer.concat([iv, Buffer.from('v1')]));
  try {
    await Promise.all([pipeline(pg.stdout, createGzip({ level: 9 }), cipher, createWriteStream(out, { flags: 'a' })), pgDone]);
    appendFileSync(out, cipher.getAuthTag());
  } catch (e) {
    try {
      unlinkSync(out);
    } catch {
      /* já não existe */
    }
    throw e;
  }
  return out;
}

export function prune(): string[] {
  const removed: string[] = [];
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  for (const f of readdirSync(DIR)) {
    const p = join(DIR, f);
    if (statSync(p).mtimeMs < cutoff) {
      unlinkSync(p);
      removed.push(f);
    }
  }
  return removed;
}

/** PUT assinado (SigV4) no R2/S3. */
async function putSigned(url: string, body: Buffer, accessKey: string, secret: string) {
  const u = new URL(url);
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = createHash('sha256').update(body).digest('hex');
  const canonicalHeaders = `host:${u.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signed = `host;x-amz-content-sha256;x-amz-date`;
  const canonical = ['PUT', u.pathname, '', canonicalHeaders, signed, payloadHash].join('\n');
  const scope = `${day}/auto/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
  const h = (k: Buffer | string, d: string) => createHmac('sha256', k).update(d).digest();
  const signing = h(h(h(h('AWS4' + secret, day), 'auto'), 's3'), 'aws4_request');
  const signature = createHmac('sha256', signing).update(toSign).digest('hex');

  const r = await fetch(url, {
    method: 'PUT',
    headers: {
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
      'Content-Type': 'application/octet-stream',
    },
    body,
  });
  if (!r.ok) throw new Error(`upload backup ${r.status}`);
}

export async function backupNow(): Promise<{ file: string; uploaded: boolean }> {
  const file = await dumpEncrypted();
  let uploaded = false;
  const { R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY, R2_SECRET_KEY } = process.env;
  if (R2_ENDPOINT && R2_BUCKET && R2_ACCESS_KEY && R2_SECRET_KEY) {
    const buf = await new Promise<Buffer>((res, rej) => {
      const chunks: Buffer[] = [];
      createReadStream(file)
        .on('data', (c) => chunks.push(c as Buffer))
        .on('end', () => res(Buffer.concat(chunks)))
        .on('error', rej);
    });
    await putSigned(`${R2_ENDPOINT}/${R2_BUCKET}/${file.split('/').pop()}`, buf, R2_ACCESS_KEY, R2_SECRET_KEY);
    uploaded = true;
  }
  return { file, uploaded };
}
