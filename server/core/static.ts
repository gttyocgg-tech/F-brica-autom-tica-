/**
 * Static file serving for the built UI (dist/), with SPA fallback and a
 * self-contained "not built yet" page. Paths are decoded, normalized and
 * verified to stay inside the root (no traversal, no NUL bytes).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.ktx2': 'image/ktx2',
  '.hdr': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

export function mimeType(filePath: string): string {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * Resolve a URL pathname to an absolute file path inside `root`.
 * Returns null for anything malformed or escaping the root.
 */
export function resolveSafePath(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const rootAbs = path.resolve(root);
  // Treat backslashes as separators everywhere so "..\\" cannot slip through on Windows.
  const relative = decoded.replace(/\\/g, '/').replace(/^\/+/, '');
  const target = path.resolve(rootAbs, relative);
  const rel = path.relative(rootAbs, target);
  if (rel === '') return target;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return target;
}

async function statFile(p: string): Promise<fs.Stats | null> {
  try {
    const s = await fs.promises.stat(p);
    return s.isFile() ? s : null;
  } catch {
    return null;
  }
}

function cacheControlFor(pathname: string): string {
  // Vite emits content-hashed files under /assets/.
  if (pathname.startsWith('/assets/')) return 'public, max-age=31536000, immutable';
  return 'no-cache';
}

async function sendFile(req: IncomingMessage, res: ServerResponse, file: string, stat: fs.Stats, cache: string): Promise<void> {
  res.statusCode = 200;
  res.setHeader('Content-Type', mimeType(file));
  res.setHeader('Content-Length', String(stat.size));
  res.setHeader('Cache-Control', cache);
  res.setHeader('Last-Modified', stat.mtime.toUTCString());
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  try {
    await pipeline(fs.createReadStream(file), res);
  } catch {
    // Client went away or the file vanished mid-stream; nothing useful to do.
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end();
    } else {
      res.destroy();
    }
  }
}

function sendText(res: ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8'): void {
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'no-cache');
  res.end(body);
}

/** Self-contained page (no external resources, no scripts) shown when dist/index.html is missing. */
export const NOT_BUILT_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Office 3D — UI not built</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b0d0c; color: #e6ebe7;
         font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 560px; padding: 32px; border: 1px solid #1f2622; border-radius: 16px; background: #111513; }
  h1 { margin: 0 0 8px; font-size: 22px; }
  h1 span { color: #77dd77; }
  code { background: #1a201c; padding: 2px 8px; border-radius: 6px; color: #77dd77;
         font-family: ui-monospace, "Cascadia Code", Menlo, Consolas, monospace; }
  p { margin: 12px 0; color: #b4bdb7; }
</style>
</head>
<body>
<main>
  <h1><span>Agent Office 3D</span> is running</h1>
  <p>The local service is up, but the web interface has not been built yet.</p>
  <p>In the project folder, run <code>npm run build</code> and reload this page.</p>
  <p>Or simply use <code>npm start</code>, which builds automatically when needed.</p>
</main>
</body>
</html>
`;

export interface StaticHandler {
  /** Serve a GET/HEAD request for a non-API path. Never throws. */
  serve(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void>;
  hasIndex(): boolean;
}

export function createStaticHandler(root: string | null): StaticHandler {
  const rootAbs = root ? path.resolve(root) : null;
  const indexPath = rootAbs ? path.join(rootAbs, 'index.html') : null;

  const hasIndex = () => {
    if (!indexPath) return false;
    try {
      return fs.statSync(indexPath).isFile();
    } catch {
      return false;
    }
  };

  async function serveIndex(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const stat = indexPath ? await statFile(indexPath) : null;
    if (indexPath && stat) return sendFile(req, res, indexPath, stat, 'no-cache');
    sendText(res, 200, req.method === 'HEAD' ? '' : NOT_BUILT_HTML, 'text/html; charset=utf-8');
  }

  async function serve(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendText(res, 405, 'Method Not Allowed');
      return;
    }
    if (pathname === '/' || pathname === '/index.html') return serveIndex(req, res);
    if (!rootAbs) return serveIndex(req, res);

    const file = resolveSafePath(rootAbs, pathname);
    if (!file) {
      sendText(res, 400, 'Bad Request');
      return;
    }
    const stat = await statFile(file);
    if (stat) return sendFile(req, res, file, stat, cacheControlFor(pathname));

    // Missing asset-like paths get a real 404 (never HTML served as JS/CSS);
    // everything else falls back to the SPA entry point.
    if (path.extname(pathname) !== '') {
      sendText(res, 404, 'Not Found');
      return;
    }
    return serveIndex(req, res);
  }

  return { serve, hasIndex };
}
