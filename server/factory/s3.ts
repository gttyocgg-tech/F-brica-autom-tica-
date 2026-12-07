// ============================================================
// server/factory/s3.ts — SigV4 único para PUT, GET, DELETE, HEAD
// ============================================================
import { createHash, createHmac } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { Readable } from 'node:stream';

interface Conf {
  endpoint: string; bucket: string; accessKey: string; secretKey: string; region: string; virtual: boolean;
}

function conf(): Conf {
  const endpoint = process.env.R2_ENDPOINT;
  const bucket = process.env.R2_BUCKET;
  const accessKey = process.env.R2_ACCESS_KEY;
  const secretKey = process.env.R2_SECRET_KEY;
  if (!endpoint || !bucket || !accessKey || !secretKey) throw new Error('storage nao configurado');
  return { endpoint: endpoint.replace(/\/$/, ''), bucket, accessKey, secretKey, region: process.env.R2_REGION ?? 'auto',
    // R2_URL_STYLE=virtual: https://bucket.endpoint/chave (Railway Buckets). Padrão: https://endpoint/bucket/chave (R2, MinIO).
    virtual: (process.env.R2_URL_STYLE ?? 'path') === 'virtual',
  };
}

function objUrl(c: Conf, key: string): URL {
  const caminho = key.split('/').map(enc).join('/');
  if (!c.virtual) return new URL(`${c.endpoint}/${c.bucket}/${caminho}`);
  const base = new URL(c.endpoint);
  return new URL(`${base.protocol}//${c.bucket}.${base.host}/${caminho}`);
}

/** RFC 3986 estrito, como o S3 exige. `encodeURIComponent` sozinho não basta. */
function enc(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function hmac(k: Buffer | string, d: string): Buffer {
  return createHmac('sha256', k).update(d).digest();
}

function assinar(
  metodo: string, url: URL, payloadHash: string, headers: Record<string, string>,
): Record<string, string> {
  const c = conf();
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dia = amzDate.slice(0, 8);

  const todos: Record<string, string> = {
    host: url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...headers,
  };
  const nomes = Object.keys(todos).sort();
  const canonHeaders = nomes.map((k) => `${k}:${todos[k].trim()}\n`).join('');
  const signed = nomes.join(';');

  const canonQuery = [...url.searchParams.entries()]
    .map(([k, v]) => [enc(k), enc(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const canonReq = [metodo, url.pathname, canonQuery, canonHeaders, signed, payloadHash].join('\n');
  const escopo = `${dia}/${c.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, escopo,
    createHash('sha256').update(canonReq).digest('hex')].join('\n');

  const chave = hmac(hmac(hmac(hmac(`AWS4${c.secretKey}`, dia), c.region), 's3'), 'aws4_request');
  const assinatura = createHmac('sha256', chave).update(toSign).digest('hex');

  return {
    ...todos,
    Authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKey}/${escopo}, SignedHeaders=${signed}, Signature=${assinatura}`,
  };
}

export interface Opcoes {
  body?: Buffer;
  contentType?: string;
  query?: Record<string, string>;
}

async function chamar(metodo: string, key: string, o: Opcoes = {}): Promise<Response> {
  const c = conf();
  const url = objUrl(c, key);
  for (const [k, v] of Object.entries(o.query ?? {})) url.searchParams.set(k, v);

  const corpo = o.body ?? Buffer.alloc(0);
  const hash = createHash('sha256').update(corpo).digest('hex');
  const extra: Record<string, string> = {};
  if (o.contentType) extra['content-type'] = o.contentType;

  const headers = assinar(metodo, url, hash, extra);
  return fetch(url, {
    method: metodo,
    headers,
    body: metodo === 'GET' || metodo === 'HEAD' ? undefined : corpo,
  });
}

export async function put(key: string, body: Buffer, contentType = 'application/octet-stream') {
  const r = await chamar('PUT', key, { body, contentType });
  if (!r.ok) throw new Error(`s3 put ${r.status}: ${await r.text()}`);
}

/** Limite de um PUT único no S3/R2. Acima disso precisa de multipart (não implementado). */
const MAX_PUT = 5 * 1024 ** 3;

function sha256Arquivo(caminho: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(caminho)
      .on('data', (c) => h.update(c))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}

/** Envia um arquivo do disco por streaming: a memória não cresce com o tamanho do arquivo. */
export async function putFile(key: string, caminho: string, contentType = 'application/octet-stream'): Promise<{ sha256: string; bytes: number }> {
  const bytes = statSync(caminho).size;
  if (bytes > MAX_PUT) throw new Error(`arquivo de ${(bytes / 1024 ** 3).toFixed(1)} GiB passa do limite de 5 GiB por envio`);

  const c = conf();
  const url = objUrl(c, key);
  const hash = await sha256Arquivo(caminho); // o S3 exige o hash do corpo antes do envio
  const headers = assinar('PUT', url, hash, { 'content-type': contentType });

  const r = await fetch(url, {
    method: 'PUT',
    headers: { ...headers, 'content-length': String(bytes) },
    body: Readable.toWeb(createReadStream(caminho)),
    duplex: 'half',
  } as RequestInit);
  if (!r.ok) throw new Error(`s3 put ${r.status}: ${await r.text()}`);
  return { sha256: hash, bytes };
}

export async function del(key: string): Promise<boolean> {
  const r = await chamar('DELETE', key);
  if (r.status === 404) return false;
  if (!r.ok) throw new Error(`s3 delete ${r.status}: ${await r.text()}`);
  return true;
}

export async function get(key: string): Promise<Buffer | null> {
  const r = await chamar('GET', key);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`s3 get ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

export async function existe(key: string): Promise<boolean> {
  const r = await chamar('HEAD', key);
  return r.ok;
}

/** URL pré-assinada de leitura, para servir capa e prévia no painel. */
export function presignGet(key: string, ttlSec = 900): string {
  const c = conf();
  const url = objUrl(c, key);
  url.searchParams.set('X-Amz-Algorithm', 'AWS4-HMAC-SHA256');
  url.searchParams.set('X-Amz-Expires', String(Math.min(604800, ttlSec)));

  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dia = amzDate.slice(0, 8);
  url.searchParams.set('X-Amz-Date', amzDate);
  url.searchParams.set('X-Amz-Credential', `${c.accessKey}/${dia}/${c.region}/s3/aws4_request`);
  // faz parte da query canônica que é assinada
  url.searchParams.set('X-Amz-SignedHeaders', 'host');

  const canonQuery = [...url.searchParams.entries()]
    .map(([k, v]) => [enc(k), enc(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const canonReq = ['GET', url.pathname, canonQuery, `host:${url.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const escopo = `${dia}/${c.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, escopo, createHash('sha256').update(canonReq).digest('hex')].join('\n');
  const chave = hmac(hmac(hmac(hmac(`AWS4${c.secretKey}`, dia), c.region), 's3'), 'aws4_request');
  const assinatura = createHmac('sha256', chave).update(toSign).digest('hex');

  url.searchParams.set('X-Amz-Signature', assinatura);
  return url.toString();
}