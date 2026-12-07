import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startServer } from '../server/app.ts';
import { FactoryError, FactoryStore, slugify } from '../server/factory/store.ts';
import { TOKEN_HEADER } from '../shared/protocol.ts';
import { rawRequest } from './helpers/http.ts';

const T0 = Date.UTC(2026, 11, 7, 12, 0, 0);
const DAY = 86_400_000;
let dir: string;
let clock = T0;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-'));
  clock = T0;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const meta = { name: 'Canal de Carros', origin: 'novo' as const, niche: 'carros', language: 'Português', format: 'longo' as const, referenceChannels: '', referenceThumbs: '', editingIdea: '' };
const store = () => new FactoryStore(dir, () => clock);
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof FactoryError ? e.code : 'other';
  }
  return 'none';
};

describe('FactoryStore', () => {
  it('slugifies names safely', () => {
    expect(slugify('Canal de História!')).toBe('canal-de-historia');
    expect(slugify('../../etc')).toBe('etc');
    expect(slugify('***')).toBe('item');
  });

  it('creates a channel and a video with one folder per agent', () => {
    const s = store();
    const c = s.createChannel(meta);
    expect(c.id).toBe('canal-de-carros');
    expect(s.createChannel(meta).id).toBe('canal-de-carros-2');
    const v = s.createVideo(c.id, 'Por que o V8 não morreu');
    expect(v.id).toBe('2026-12-07_por-que-o-v8-nao-morreu');
    const folders = fs.readdirSync(path.join(dir, 'canais', c.id, v.id)).sort();
    expect(folders).toEqual(['01-pauteiro', '02-roteirista', '03-narrador', '04-designer', '05-editor', '06-auditor', '07-publicador', 'manifest.json']);
    expect(s.listVideos(c.id)).toHaveLength(1);
    expect(s.listChannels()[0].videos).toBe(1);
  });

  it('lets an agent write only in its own folder and records it in the manifest', () => {
    const s = store();
    const c = s.createChannel(meta);
    const v = s.createVideo(c.id, 'Teste');
    const m = s.writeFile('roteirista', c.id, v.id, 'roteiro.md', Buffer.from('olá'));
    expect(m.files).toEqual([{ path: '02-roteirista/roteiro.md', size: 4, role: 'roteirista', at: T0 }]);
    expect(fs.readFileSync(path.join(dir, 'canais', c.id, v.id, '02-roteirista', 'roteiro.md'), 'utf8')).toBe('olá');
    expect(code(() => s.writeFile('mordomo', c.id, v.id, 'x.txt', Buffer.from('x')))).toBe('forbidden');
    expect(code(() => s.writeFile('hacker', c.id, v.id, 'x.txt', Buffer.from('x')))).toBe('bad_request');
  });

  it('rejects path traversal and hidden or absolute paths', () => {
    const s = store();
    const c = s.createChannel(meta);
    const v = s.createVideo(c.id, 'Teste');
    for (const bad of ['../03-narrador/x', '/etc/passwd', 'a/../../b', '.env', 'a//b', 'a\\b', '']) {
      expect(code(() => s.writeFile('roteirista', c.id, v.id, bad, Buffer.from('x')))).toBe('bad_request');
    }
    expect(code(() => s.createVideo('../..', 'x'))).toBe('bad_request');
    expect(code(() => s.getVideo(c.id, '../canal-de-carros'))).toBe('bad_request');
    expect(fs.readdirSync(path.join(dir, 'canais', c.id, v.id, '03-narrador'))).toEqual([]);
  });

  it('does not follow a symlink out of the agent folder', () => {
    const s = store();
    const c = s.createChannel(meta);
    const v = s.createVideo(c.id, 'Teste');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'fora-'));
    fs.symlinkSync(outside, path.join(dir, 'canais', c.id, v.id, '02-roteirista', 'link'));
    expect(code(() => s.writeFile('roteirista', c.id, v.id, 'link/x.txt', Buffer.from('x')))).toBe('forbidden');
    expect(fs.readdirSync(outside)).toEqual([]);
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('enforces read permissions between agents', () => {
    const s = store();
    const c = s.createChannel(meta);
    const v = s.createVideo(c.id, 'Teste');
    s.writeFile('roteirista', c.id, v.id, 'roteiro.md', Buffer.from('texto'));
    s.writeFile('editor', c.id, v.id, 'video.mp4', Buffer.from('mp4'));
    expect(s.readFileAs('narrador', c.id, v.id, '02-roteirista/roteiro.md').toString()).toBe('texto');
    expect(s.readFileAs('auditor', c.id, v.id, '05-editor/video.mp4').toString()).toBe('mp4');
    expect(code(() => s.readFileAs('pauteiro', c.id, v.id, '02-roteirista/roteiro.md'))).toBe('forbidden');
    expect(code(() => s.readFileAs('narrador', c.id, v.id, '05-editor/video.mp4'))).toBe('forbidden');
    expect(code(() => s.readFileAs('roteirista', c.id, v.id, '02-roteirista/nao-existe.md'))).toBe('not_found');
  });

  it('trash keeps a video for 7 days, then tidy purges it', () => {
    const s = store();
    const c = s.createChannel(meta);
    const v = s.createVideo(c.id, 'Teste');
    const name = s.trashVideo(c.id, v.id);
    expect(s.listVideos(c.id)).toHaveLength(0);
    clock = T0 + 6 * DAY;
    expect(s.tidy(c.id).purged).toEqual([]);
    clock = T0 + 7 * DAY;
    expect(s.tidy(c.id).purged).toEqual([name]);
    expect(fs.readdirSync(path.join(dir, 'canais', c.id, '_lixeira'))).toEqual([]);
  });

  it('restores from the trash and repairs missing agent folders', () => {
    const s = store();
    const c = s.createChannel(meta);
    const v = s.createVideo(c.id, 'Teste');
    const name = s.trashVideo(c.id, v.id);
    expect(s.restoreVideo(c.id, name)).toBe(v.id);
    fs.rmSync(path.join(dir, 'canais', c.id, v.id, '03-narrador'), { recursive: true });
    expect(s.tidy(c.id).repaired).toEqual([`${v.id}/03-narrador`]);
  });
});

describe('/api/fabrica', () => {
  const TOKEN = 'a'.repeat(48);
  it('needs the admin token to write, and only the view token to read', async () => {
    const VIEW = 'v'.repeat(32);
    const srv = await startServer({
      port: 0, host: '0.0.0.0', token: TOKEN, viewToken: VIEW, staticDir: null, quiet: true,
      allowRemote: true, allowedHosts: ['office.example'], factoryDir: dir,
    });
    try {
      const host = { host: `office.example:${srv.port}` };
      const post = (p: string, body: unknown, tok?: string) =>
        rawRequest(srv.port, { method: 'POST', path: p, headers: { ...host, 'content-type': 'application/json', ...(tok ? { [TOKEN_HEADER]: tok } : {}) }, body: JSON.stringify(body) });
      expect((await post('/api/fabrica/canais', { nome: 'X' })).status).toBe(403);
      expect((await post('/api/fabrica/canais', { nome: 'X' }, VIEW)).status).toBe(403);
      const created = await post('/api/fabrica/canais', { nome: 'Canal Teste', nicho: 'carros' }, TOKEN);
      expect(created.status).toBe(201);
      const list = (tok?: string) => rawRequest(srv.port, { path: '/api/fabrica/canais', headers: { ...host, ...(tok ? { [TOKEN_HEADER]: tok } : {}) } });
      expect((await list()).status).toBe(401);
      const ok = await list(VIEW);
      expect(ok.status).toBe(200);
      expect(JSON.parse(ok.body).canais[0].name).toBe('Canal Teste');
      const vid = await post('/api/fabrica/canais/canal-teste/videos', { titulo: 'Primeiro' }, TOKEN);
      expect(vid.status).toBe(201);
      const id = JSON.parse(vid.body).video.id;
      const bad = await rawRequest(srv.port, { method: 'PUT', path: `/api/fabrica/canais/canal-teste/videos/${id}/arquivo?agente=roteirista&caminho=..%2Fx`, headers: { ...host, [TOKEN_HEADER]: TOKEN }, body: 'x' });
      expect(bad.status).toBe(400);
      const put = await rawRequest(srv.port, { method: 'PUT', path: `/api/fabrica/canais/canal-teste/videos/${id}/arquivo?agente=roteirista&caminho=roteiro.md`, headers: { ...host, [TOKEN_HEADER]: TOKEN }, body: 'texto' });
      expect(put.status).toBe(200);
      const get = await rawRequest(srv.port, { path: `/api/fabrica/canais/canal-teste/videos/${id}/arquivo?caminho=02-roteirista%2Froteiro.md`, headers: { ...host, [TOKEN_HEADER]: VIEW } });
      expect(get.status).toBe(200);
      expect(get.body).toBe('texto');
    } finally {
      await srv.close();
    }
  });

  it('keys: admin only, value never comes back', async () => {
    const VIEW = 'v'.repeat(32);
    const srv = await startServer({
      port: 0, host: '0.0.0.0', token: TOKEN, viewToken: VIEW, staticDir: null, quiet: true,
      allowRemote: true, allowedHosts: ['office.example'], factoryDir: dir,
    });
    try {
      const h = (tok?: string) => ({ host: `office.example:${srv.port}`, 'content-type': 'application/json', ...(tok ? { [TOKEN_HEADER]: tok } : {}) });
      expect((await rawRequest(srv.port, { path: '/api/fabrica/chaves', headers: h(VIEW) })).status).toBe(403);
      const put = await rawRequest(srv.port, { method: 'PUT', path: '/api/fabrica/chaves/youtube', headers: h(TOKEN), body: JSON.stringify({ valor: 'AIza-segredo-7777' }) });
      expect(put.status).toBe(200);
      const list = await rawRequest(srv.port, { path: '/api/fabrica/chaves', headers: h(TOKEN) });
      expect(list.body).not.toContain('segredo');
      expect(JSON.parse(list.body).chaves.find((k: { id: string }) => k.id === 'youtube').final).toBe('7777');
      const del = await rawRequest(srv.port, { method: 'DELETE', path: '/api/fabrica/chaves/youtube', headers: h(TOKEN) });
      expect(del.status).toBe(200);
    } finally {
      await srv.close();
    }
  });
});
