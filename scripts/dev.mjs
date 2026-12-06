#!/usr/bin/env node
// npm run dev: local service (esbuild watch + auto-restart) and Vite dev server, side by side.
//   UI with hot reload: http://127.0.0.1:5173/#/office  (Vite proxies /api and /ws to the service)
// Extra arguments are forwarded to the service (e.g. npm run dev -- --verbose).
// Ctrl+C stops everything (Windows-safe: process trees are killed with taskkill).
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { missingDependencies } from './lib/preflight.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const missing = missingDependencies(ROOT_DIR);
if (missing.length > 0) {
  console.error(
    `\n  Dependencies are not installed (missing: ${missing.join(', ')}).\n` +
      `  Run "npm install" in ${ROOT_DIR}, then "npm run dev" again.\n`,
  );
  process.exit(1);
}

// Loaded after the check so a fresh clone gets the message above, not ERR_MODULE_NOT_FOUND.
const esbuild = await import('esbuild');
const { ROOT, SERVER_OUTFILE, serverBuildOptions } = await import('./build-server.mjs');

const isWin = process.platform === 'win32';
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const PREFIX = { server: paint('32', '[server]'), vite: paint('36', '[vite]  '), dev: paint('35', '[dev]   ') };

const log = (who, line) => process.stdout.write(`${PREFIX[who]} ${line}\n`);

function pipeLines(stream, who) {
  if (!stream) return;
  readline.createInterface({ input: stream }).on('line', (line) => log(who, line));
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.pid === undefined) return;
  if (isWin) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      // Children started with detached:true lead their own process group.
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  }
}

const serverArgs = process.argv.slice(2);

/** `--port <n>` / `--port=<n>` given to the service, so Vite proxies to the same port. */
function servicePortArg(args) {
  for (let i = 0; i < args.length; i++) {
    const v = args[i] === '--port' ? args[i + 1] : args[i].startsWith('--port=') ? args[i].slice(7) : undefined;
    if (v !== undefined && /^\d+$/.test(v) && Number(v) > 0 && Number(v) < 65536) return v;
  }
  return undefined;
}
const portOverride = servicePortArg(serverArgs);

let server = null;
let shuttingDown = false;
let restartQueued = false;

function startServer() {
  // --dev: the service trusts the Vite dev origin (127.0.0.1:5173) only while developing.
  server = spawn(process.execPath, ['--enable-source-maps', SERVER_OUTFILE, '--dev', ...serverArgs], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: !isWin,
  });
  pipeLines(server.stdout, 'server');
  pipeLines(server.stderr, 'server');
  const self = server;
  self.on('exit', (code, signal) => {
    if (server === self) server = null;
    if (!shuttingDown && !restartQueued) log('dev', `service exited (${signal ?? `code ${code}`}); waiting for changes...`);
  });
}

async function restartServer() {
  restartQueued = true;
  const old = server;
  if (old && old.exitCode === null) {
    const exited = new Promise((r) => old.once('exit', r));
    killTree(old);
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
  }
  restartQueued = false;
  if (!shuttingDown) startServer();
}

let firstBuild = true;
const restartPlugin = {
  name: 'restart-service',
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length > 0) {
        log('dev', `service build failed (${result.errors.length} error(s)); keeping the previous process.`);
        return;
      }
      log('dev', firstBuild ? 'service built; starting...' : 'service rebuilt; restarting...');
      firstBuild = false;
      void restartServer();
    });
  },
};

const ctx = await esbuild.context(serverBuildOptions({ sourcemap: 'inline', logLevel: 'error', plugins: [restartPlugin] }));
await ctx.watch();

// Vite's own CLI through this Node binary: no shell, no npx.cmd, no quoting issues with
// spaces in the repository path, and taskkill/kill reach the real process.
// vite.config.ts proxies /api and /ws to $AGENT_OFFICE_PORT, else the config.json port.
const VITE_BIN = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const vite = spawn(process.execPath, [VITE_BIN], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: !isWin,
  env: {
    ...process.env,
    FORCE_COLOR: useColor ? '1' : '0',
    ...(portOverride ? { AGENT_OFFICE_PORT: portOverride } : {}),
  },
});
pipeLines(vite.stdout, 'vite');
pipeLines(vite.stderr, 'vite');
vite.on('exit', (code) => {
  if (!shuttingDown) {
    log('dev', `vite exited (code ${code}); stopping.`);
    void shutdown(code ?? 1);
  }
});

log('dev', 'UI (hot reload): http://127.0.0.1:5173/#/office  ·  service API: proxied to the local service');
log('dev', 'Press Ctrl+C to stop both.');

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('dev', 'stopping...');
  try {
    await ctx.dispose();
  } catch {
    // ignore
  }
  killTree(server);
  killTree(vite);
  process.exit(code);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
if (isWin) process.on('SIGBREAK', () => void shutdown(0));
