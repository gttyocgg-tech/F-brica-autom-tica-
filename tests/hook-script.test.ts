import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = path.join(ROOT, 'integrations', 'claude-code', 'hook.mjs');
const TOKEN = 'ab'.repeat(24);
const SID = '29cd8c38-26aa-4aaf-921a-80f9a9d36971';

interface Received {
  url?: string;
  method?: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

let home: string;
let server: http.Server;
let port: number;
const received: Received[] = [];
/** How the fake service answers (tests reset it to 202 when they change it). */
let replyStatus: number | 'hang' = 202;

function writeConfig(cfgPort: number, extra: Record<string, unknown> = {}) {
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({ version: 1, host: '127.0.0.1', port: cfgPort, token: TOKEN, ...extra }),
  );
}

function hookEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, AGENT_OFFICE_HOME: home, ...extra };
  delete e.AGENT_OFFICE_PORT;
  delete e.AGENT_OFFICE_DISABLED;
  delete e.AGENT_OFFICE_DEBUG;
  return { ...e, ...extra };
}

function runHook(stdin: string | null, extraEnv: Record<string, string> = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string; ms: number }>((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [HOOK, '--agent-office-3d'], {
      env: hookEnv(extraEnv),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr, ms: Date.now() - started }));
    if (stdin !== null) child.stdin.write(stdin);
    child.stdin.end();
  });
}

function waitFor(pred: () => boolean, ms = 3000) {
  return new Promise<void>((resolve, reject) => {
    const start = Date.now();
    const iv = setInterval(() => {
      if (pred()) {
        clearInterval(iv);
        resolve();
      } else if (Date.now() - start > ms) {
        clearInterval(iv);
        reject(new Error('timeout waiting for request'));
      }
    }, 20);
  });
}

async function closedPort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const p = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'ao3d-hook-'));
  server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(data);
      } catch {}
      received.push({ url: req.url, method: req.method, headers: req.headers, body });
      if (replyStatus === 'hang') return; // never answer
      res.writeHead(replyStatus, { 'content-type': 'application/json' });
      res.end(replyStatus === 202 ? '{"ok":true}' : '{"error":"nope"}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(home, { recursive: true, force: true });
});

describe('integrations/claude-code/hook.mjs (spawned)', () => {
  it('posts a sanitized envelope with the token header', async () => {
    writeConfig(port);
    received.length = 0;
    const payload = {
      session_id: SID,
      transcript_path: 'C:\\Users\\dev\\.claude\\projects\\x\\t.jsonl',
      cwd: 'C:\\Users\\dev\\projects\\demo-app',
      hook_event_name: 'PreToolUse',
      permission_mode: 'default',
      tool_name: 'Agent',
      tool_input: { description: 'Read a.txt content', prompt: 'TOP SECRET PROMPT', subagent_type: 'general-purpose' },
      tool_use_id: 'toolu_01EUAk1YFzk1W1oirxA5B7Se',
    };
    const before = Date.now();
    const r = await runHook(JSON.stringify(payload));
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
    await waitFor(() => received.length === 1);
    const req = received[0];
    expect(req.method).toBe('POST');
    expect(req.url).toBe('/api/events/claude-code');
    expect(req.headers['x-agent-office-token']).toBe(TOKEN);
    expect(req.headers['content-type']).toContain('application/json');
    expect(req.body.v).toBe(1);
    expect(req.body.source).toBe('hook');
    expect(req.body.ts).toBeGreaterThanOrEqual(before);
    expect(req.body.payload).toEqual({
      hook_event_name: 'PreToolUse',
      session_id: SID,
      cwd: 'C:\\Users\\dev\\projects\\demo-app',
      tool_name: 'Agent',
      tool_use_id: 'toolu_01EUAk1YFzk1W1oirxA5B7Se',
      permission_mode: 'default',
      tool_detail: { description: 'Read a.txt content', subagent_type: 'general-purpose' },
    });
    expect(JSON.stringify(req.body)).not.toContain('TOP SECRET');
    expect(JSON.stringify(req.body)).not.toContain('transcript');
  });

  it('honours AGENT_OFFICE_PORT and shareFileNames', async () => {
    writeConfig(1, { shareFileNames: true });
    received.length = 0;
    const r = await runHook(
      JSON.stringify({
        session_id: SID,
        hook_event_name: 'PostToolUseFailure',
        tool_name: 'Read',
        tool_input: { file_path: 'C:\\private\\zzz_missing.txt' },
        error: 'File does not exist. Note: your current working directory is C:\\private.',
        is_interrupt: false,
      }),
      { AGENT_OFFICE_PORT: String(port) },
    );
    expect(r.code).toBe(0);
    await waitFor(() => received.length === 1);
    const p = received[0].body.payload as Record<string, unknown>;
    expect(p.error_kind).toBe('not_found');
    expect(p.tool_detail).toEqual({ file: 'zzz_missing.txt' });
    expect(JSON.stringify(p)).not.toContain('private');
    expect(JSON.stringify(p)).not.toContain('does not exist');
  });

  it('does nothing when AGENT_OFFICE_DISABLED=1', async () => {
    writeConfig(port);
    received.length = 0;
    const r = await runHook(JSON.stringify({ session_id: SID, hook_event_name: 'Stop' }), { AGENT_OFFICE_DISABLED: '1' });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    await new Promise((res) => setTimeout(res, 200));
    expect(received).toHaveLength(0);
  });

  it('exits 0 silently and quickly when the service is down', async () => {
    writeConfig(await closedPort());
    const r = await runHook(JSON.stringify({ session_id: SID, hook_event_name: 'SessionStart', source: 'startup' }));
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
    expect(r.ms).toBeLessThan(2500);
  });

  it.each([
    ['invalid JSON', '{not json'],
    ['empty stdin', ''],
    ['JSON array', '[1,2,3]'],
    ['missing session id', '{"hook_event_name":"Stop"}'],
  ])('exits 0 with empty stdout on %s', async (_name, input) => {
    writeConfig(port);
    received.length = 0;
    const r = await runHook(input);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
    expect(received).toHaveLength(0);
  });

  it('exits 0 when no config exists', async () => {
    fs.rmSync(path.join(home, 'config.json'), { force: true });
    received.length = 0;
    const r = await runHook(JSON.stringify({ session_id: SID, hook_event_name: 'Stop' }));
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
    expect(received).toHaveLength(0);
  });

  it.each([
    ['a data folder that does not exist', (dir: string) => path.join(dir, 'missing', 'nested')],
    ['an invalid config.json', (dir: string) => {
      const d = path.join(dir, 'bad-config');
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'config.json'), '{ "port": 1, oops');
      return d;
    }],
    ['a config.json without a valid token', (dir: string) => {
      const d = path.join(dir, 'no-token');
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ version: 1, port, token: 'short' }));
      return d;
    }],
    ['a config folder that is a file', (dir: string) => {
      const f = path.join(dir, 'not-a-dir');
      fs.writeFileSync(f, 'x');
      return f;
    }],
  ])('is a silent no-op with %s', async (_name, makeHome) => {
    received.length = 0;
    const r = await runHook(JSON.stringify({ session_id: SID, hook_event_name: 'SessionStart', source: 'startup' }), {
      AGENT_OFFICE_HOME: makeHome(home),
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
    await new Promise((res) => setTimeout(res, 100));
    expect(received).toHaveLength(0);
  });

  it.each([401, 403, 404, 413, 429, 500, 503])('exits 0 silently when the service answers HTTP %i', async (status) => {
    writeConfig(port);
    received.length = 0;
    replyStatus = status;
    try {
      const r = await runHook(JSON.stringify({ session_id: SID, hook_event_name: 'Stop' }));
      expect(r.code).toBe(0);
      expect(r.stdout).toBe('');
      expect(r.stderr).toBe('');
      expect(received).toHaveLength(1); // it did try, once, and did not retry
    } finally {
      replyStatus = 202;
    }
  });

  it('gives up quietly when the service accepts but never answers', async () => {
    writeConfig(port);
    received.length = 0;
    replyStatus = 'hang';
    try {
      const r = await runHook(JSON.stringify({ session_id: SID, hook_event_name: 'Stop' }));
      expect(r.code).toBe(0);
      expect(r.stdout).toBe('');
      expect(r.stderr).toBe('');
      expect(r.ms).toBeLessThan(4000); // 1.5 s request timeout, well under the 10 s hook timeout
    } finally {
      replyStatus = 202;
    }
  });

  it('writes diagnostics only to stderr with AGENT_OFFICE_DEBUG=1', async () => {
    writeConfig(await closedPort());
    const r = await runHook('{not json', { AGENT_OFFICE_DEBUG: '1' });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('agent-office-3d');
  });

  it('can be imported without reading stdin or exiting', async () => {
    const mod = await import('../integrations/claude-code/hook.mjs');
    expect(typeof mod.sanitizePayload).toBe('function');
  });
});

describe('end to end: hook process -> local service -> engine (fixture replay)', () => {
  it('turns the real 3-subagent capture into 1 main + 3 subagents', async () => {
    const { startServer } = await import('../server/app.ts');
    const running = await startServer({ port: 0, token: TOKEN, staticDir: null, quiet: true });
    try {
      writeConfig(running.port);
      const lines = fs
        .readFileSync(path.join(ROOT, 'tests', 'fixtures', 'claude-code-3-subagents.jsonl'), 'utf8')
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as { payload: unknown });
      // Sequential, like Claude Code firing hooks one after another.
      for (const { payload } of lines) {
        const r = await runHook(JSON.stringify(payload));
        expect(r.code).toBe(0);
        expect(r.stdout).toBe('');
      }
      const agents = running.engine.snapshot().agents;
      const main = agents.filter((a) => a.kind === 'main');
      const subs = agents.filter((a) => a.kind === 'subagent');
      expect(main).toHaveLength(1);
      expect(subs).toHaveLength(3);
      expect(subs.map((s) => s.currentTask).sort()).toEqual(['Read a.txt content', 'Read b.txt content', 'Read c.txt content']);
      expect(main[0].errorCount).toBe(1);
      expect(main[0].state).toBe('disconnected');
      const json = JSON.stringify(running.engine.snapshot());
      for (const secret of ['Launch exactly three', 'hello alpha', 'File does not exist', 'transcript']) {
        expect(json).not.toContain(secret);
      }
    } finally {
      await running.close();
    }
  }, 60_000);
});
