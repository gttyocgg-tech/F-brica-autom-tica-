import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AGENT_OFFICE_EVENTS,
  addAgentOfficeHooks,
  buildHookCommand,
  countAgentOfficeHooks,
  hasAgentOfficeHooks,
  isAgentOfficeHandler,
  readSettings,
  removeAgentOfficeHooks,
  writeSettingsAtomic,
} from '../scripts/lib/claude-settings.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOKS_CLI = path.join(ROOT, 'scripts', 'hooks.mjs');

const ORIGINAL = {
  model: 'opus',
  permissions: { allow: ['Bash(npm test:*)'], deny: ['Read(./.env)'] },
  env: { FOO: 'bar' },
  hooks: {
    SessionStart: [
      {
        matcher: 'startup',
        hooks: [{ type: 'command', command: 'powershell -NoProfile -File "C:/tools/greet.ps1"' }],
      },
    ],
    Stop: [{ hooks: [{ type: 'command', command: 'echo done >> /tmp/log.txt', timeout: 5 }] }],
  },
  statusLine: { type: 'command', command: 'node status.js' },
};

let tmp: string;
let home: string;
let claudeDir: string;
let settingsFile: string;

function run(args: string[], extraEnv: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AGENT_OFFICE_HOME: home,
    CLAUDE_CONFIG_DIR: claudeDir,
    AGENT_OFFICE_SKIP_CLAUDE_CHECK: '1',
    NO_COLOR: '1',
    ...extraEnv,
  };
  delete env.FORCE_COLOR;
  return spawnSync(process.execPath, [HOOKS_CLI, ...args], {
    cwd: tmp,
    env,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    input: '',
    timeout: 30000,
    windowsHide: true,
  });
}

function readJson(file: string) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao3d-installer-'));
  home = path.join(tmp, 'agent-home');
  claudeDir = path.join(tmp, 'claude-config');
  fs.mkdirSync(claudeDir, { recursive: true });
  settingsFile = path.join(tmp, 'project', '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify(ORIGINAL, null, 2));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('scripts/hooks.mjs (spawned, temp dirs)', () => {
  it('installs, is idempotent and uninstalls back to the original JSON', () => {
    const r1 = run(['install', '--settings-file', settingsFile, '--yes']);
    expect(r1.status, r1.stderr + r1.stdout).toBe(0);

    const installed = readJson(settingsFile);
    // Unrelated keys untouched.
    expect(installed.model).toBe('opus');
    expect(installed.permissions).toEqual(ORIGINAL.permissions);
    expect(installed.env).toEqual(ORIGINAL.env);
    expect(installed.statusLine).toEqual(ORIGINAL.statusLine);
    // Pre-existing hooks preserved, in their original position.
    expect(installed.hooks.SessionStart[0]).toEqual(ORIGINAL.hooks.SessionStart[0]);
    expect(installed.hooks.Stop[0]).toEqual(ORIGINAL.hooks.Stop[0]);
    // Ours added once for every event.
    for (const ev of AGENT_OFFICE_EVENTS) {
      const ours = installed.hooks[ev].flatMap((g: { hooks: { command: string }[] }) => g.hooks).filter((h: { command: string }) => h.command.includes('--agent-office-3d'));
      expect(ours, ev).toHaveLength(1);
      expect(ours[0]).toMatchObject({ type: 'command', async: true, timeout: 10 });
      expect(ours[0].command).toMatch(/^node ".+\/claude-code-hook\.mjs" --agent-office-3d$/);
      expect(ours[0].command).not.toContain('\\');
    }
    expect(countAgentOfficeHooks(installed)).toBe(AGENT_OFFICE_EVENTS.length);

    // Hook copied, config + backup + installation record created.
    expect(fs.existsSync(path.join(home, 'bin', 'claude-code-hook.mjs'))).toBe(true);
    expect(fs.existsSync(path.join(home, 'config.json'))).toBe(true);
    const backups = fs.readdirSync(path.join(home, 'backups'));
    expect(backups).toHaveLength(1);
    expect(readJson(path.join(home, 'backups', backups[0]))).toEqual(ORIGINAL);
    const records = readJson(path.join(home, 'installations.json'));
    expect(records).toHaveLength(1);
    expect(path.resolve(records[0].settingsFile)).toBe(path.resolve(settingsFile));
    expect(records[0].scope).toBe('custom');

    // The token is never printed.
    const token = readJson(path.join(home, 'config.json')).token;
    expect(r1.stdout + r1.stderr).not.toContain(token);

    // Second install: no duplicates.
    const r2 = run(['install', '--settings-file', settingsFile, '--yes']);
    expect(r2.status, r2.stderr).toBe(0);
    expect(readJson(settingsFile)).toEqual(installed);
    expect(readJson(path.join(home, 'installations.json'))).toHaveLength(1);

    // Status works and does not leak the token.
    const st = run(['status']);
    expect(st.status).toBe(0);
    expect(st.stdout).toContain(path.resolve(settingsFile));
    expect(st.stdout + st.stderr).not.toContain(token);

    // Uninstall (default = every recorded installation).
    const r3 = run(['uninstall', '--yes']);
    expect(r3.status, r3.stderr + r3.stdout).toBe(0);
    expect(readJson(settingsFile)).toEqual(ORIGINAL);
    expect(readJson(path.join(home, 'installations.json'))).toEqual([]);
  });

  it('refuses to touch a settings file with invalid JSON', () => {
    const broken = '{ "model": "opus", oops }';
    fs.writeFileSync(settingsFile, broken);
    const r = run(['install', '--settings-file', settingsFile, '--yes']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('not valid JSON');
    expect(r.stderr).toContain(settingsFile);
    expect(fs.readFileSync(settingsFile, 'utf8')).toBe(broken);
  });

  it('makes no changes without consent in a non-interactive terminal', () => {
    const before = fs.readFileSync(settingsFile, 'utf8');
    const r = run(['install', '--settings-file', settingsFile]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('--yes');
    expect(fs.readFileSync(settingsFile, 'utf8')).toBe(before);
    expect(fs.existsSync(path.join(home, 'backups'))).toBe(false);
    expect(fs.existsSync(path.join(home, 'installations.json'))).toBe(false);
  });

  it('never defaults to the user scope', () => {
    const r = run(['install', '--yes']);
    expect(r.status).not.toBe(0);
    expect(fs.existsSync(path.join(claudeDir, 'settings.json'))).toBe(false);
  });

  it('--dry-run writes nothing', () => {
    const before = fs.readFileSync(settingsFile, 'utf8');
    const r = run(['install', '--settings-file', settingsFile, '--dry-run']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('--agent-office-3d');
    expect(fs.readFileSync(settingsFile, 'utf8')).toBe(before);
    expect(fs.existsSync(home)).toBe(false);
  });

  it('installs into user scope (CLAUDE_CONFIG_DIR) and project scope, then uninstalls both', () => {
    const projectDir = path.join(tmp, 'proj2');
    fs.mkdirSync(projectDir);
    expect(run(['install', '--scope', 'user', '--yes']).status).toBe(0);
    expect(run(['install', '--scope', 'project', '--project', projectDir, '--yes']).status).toBe(0);
    const userFile = path.join(claudeDir, 'settings.json');
    const localFile = path.join(projectDir, '.claude', 'settings.local.json');
    expect(hasAgentOfficeHooks(readJson(userFile))).toBe(true);
    expect(hasAgentOfficeHooks(readJson(localFile))).toBe(true);
    // Missing files are recorded with a marker backup.
    expect(fs.readdirSync(path.join(home, 'backups')).filter((f) => f.endsWith('.missing.json'))).toHaveLength(2);

    expect(run(['uninstall', '--yes', '--purge']).status).toBe(0);
    // Files we created and that only held our hooks are removed again.
    expect(fs.existsSync(userFile)).toBe(false);
    expect(fs.existsSync(localFile)).toBe(false);
    expect(fs.existsSync(path.join(home, 'bin', 'claude-code-hook.mjs'))).toBe(false);
  });

  it("never touches the user's own hooks that merely mention agent-office-3d", () => {
    const userHooks = {
      model: 'opus',
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: 'bash ~/src/agent-office-3d/notify.sh' }] }],
        PostToolUse: [
          { matcher: 'Edit', hooks: [{ type: 'command', command: 'npx prettier --write . # ~/code/agent-office-3d' }] },
          { matcher: 'Write', hooks: [{ type: 'command', command: 'node ~/.agent-office-3d/my-tool.mjs --agent-office-3d-ish' }] },
        ],
      },
    };
    fs.writeFileSync(settingsFile, JSON.stringify(userHooks, null, 2));
    expect(countAgentOfficeHooks(userHooks)).toBe(0);

    expect(run(['install', '--settings-file', settingsFile, '--yes']).status).toBe(0);
    const installed = readJson(settingsFile);
    expect(installed.hooks.Stop[0]).toEqual(userHooks.hooks.Stop[0]);
    expect(installed.hooks.PostToolUse.slice(0, 2)).toEqual(userHooks.hooks.PostToolUse);
    expect(countAgentOfficeHooks(installed)).toBe(AGENT_OFFICE_EVENTS.length);

    expect(run(['uninstall', '--settings-file', settingsFile, '--yes']).status).toBe(0);
    expect(readJson(settingsFile)).toEqual(userHooks);
  });

  it('warns that --shared commits the absolute hook path', () => {
    const projectDir = path.join(tmp, 'shared-proj');
    fs.mkdirSync(projectDir);
    const r = run(['install', '--scope', 'project', '--project', projectDir, '--shared', '--yes']);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/committed to git/);
    expect(r.stdout).toMatch(/absolute path/);
  });

  it('uninstall --dry-run does not rewrite installations.json (stale records included)', () => {
    expect(run(['install', '--settings-file', settingsFile, '--yes']).status).toBe(0);
    fs.writeFileSync(settingsFile, JSON.stringify(ORIGINAL, null, 2)); // hooks removed by hand -> stale record
    const installations = path.join(home, 'installations.json');
    const before = fs.readFileSync(installations, 'utf8');
    const r = run(['uninstall', '--dry-run']);
    expect(r.status).toBe(0);
    expect(fs.readFileSync(installations, 'utf8')).toBe(before);
    expect(r.stdout).toContain('stale');
    // A real uninstall then forgets the stale record.
    expect(run(['uninstall', '--yes']).status).toBe(0);
    expect(readJson(installations)).toEqual([]);
  });

  it('--purge-data deletes only Agent Office files when AGENT_OFFICE_HOME holds other files', () => {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'my-notes.txt'), 'keep me');
    fs.mkdirSync(path.join(home, 'projects'));
    fs.writeFileSync(path.join(home, 'projects', 'a.txt'), 'keep me too');
    expect(run(['install', '--settings-file', settingsFile, '--yes']).status).toBe(0);
    expect(fs.existsSync(path.join(home, 'config.json'))).toBe(true);

    expect(run(['uninstall', '--yes', '--purge-data']).status).toBe(0);
    expect(fs.readFileSync(path.join(home, 'my-notes.txt'), 'utf8')).toBe('keep me');
    expect(fs.readFileSync(path.join(home, 'projects', 'a.txt'), 'utf8')).toBe('keep me too');
    for (const ours of ['config.json', 'installations.json', 'bin', 'backups']) {
      expect(fs.existsSync(path.join(home, ours)), ours).toBe(false);
    }
  });

  it('--purge-data removes the data folder when it only held Agent Office files', () => {
    expect(run(['install', '--settings-file', settingsFile, '--yes']).status).toBe(0);
    expect(run(['uninstall', '--yes', '--purge-data']).status).toBe(0);
    expect(fs.existsSync(home)).toBe(false);
  });
});

describe('scripts/lib/claude-settings.mjs', () => {
  const command = buildHookCommand('C:\\Users\\Some One\\.agent-office-3d\\bin\\claude-code-hook.mjs');

  it('builds a shell-safe command with forward slashes and the marker', () => {
    expect(command).toMatch(/^node "[^"\\]+claude-code-hook\.mjs" --agent-office-3d$/);
  });

  it('add/remove round-trips and preserves other hooks in mixed groups', () => {
    const mixed = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }, { type: 'command', command: 'node x.js --agent-office-3d' }] }],
        Notification: [],
      },
      other: 1,
    };
    const removed = removeAgentOfficeHooks(mixed);
    expect(removed).toEqual({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }], Notification: [] }, other: 1 });
    const added = addAgentOfficeHooks(ORIGINAL, command);
    expect(removeAgentOfficeHooks(added)).toEqual(ORIGINAL);
    expect(addAgentOfficeHooks(added, command)).toEqual(added);
    expect(Object.keys(removeAgentOfficeHooks(added))).toEqual(Object.keys(ORIGINAL));
    // Inputs are never mutated.
    expect(hasAgentOfficeHooks(ORIGINAL)).toBe(false);
  });

  it('recognizes only handlers whose command ends with the marker flag', () => {
    expect(isAgentOfficeHandler({ type: 'command', command })).toBe(true);
    expect(isAgentOfficeHandler({ type: 'command', command: `${command}  ` })).toBe(true);
    expect(isAgentOfficeHandler({ type: 'command', command: 'bash ~/src/agent-office-3d/notify.sh' })).toBe(false);
    expect(isAgentOfficeHandler({ type: 'command', command: 'node ~/.agent-office-3d/bin/x.mjs' })).toBe(false);
    expect(isAgentOfficeHandler({ type: 'command', command: 'tool --agent-office-3d --verbose' })).toBe(false);
    expect(isAgentOfficeHandler({ type: 'command', command: 'tool --agent-office-3d-extra' })).toBe(false);
    expect(isAgentOfficeHandler({ type: 'prompt', command })).toBe(false);
    expect(isAgentOfficeHandler(null)).toBe(false);
  });

  it.runIf(process.platform !== 'win32')('writeSettingsAtomic keeps the file mode of an existing file', () => {
    const f = path.join(tmp, 'mode.json');
    fs.writeFileSync(f, '{}');
    fs.chmodSync(f, 0o644);
    writeSettingsAtomic(f, { a: 1 });
    expect(fs.statSync(f).mode & 0o777).toBe(0o644);
    const created = path.join(tmp, 'new.json');
    writeSettingsAtomic(created, { b: 1 });
    expect(fs.statSync(created).mode & 0o777).toBe(0o600);
  });

  it('writeSettingsAtomic updates the target of a symlinked settings file and keeps the link', (ctx) => {
    const dotfiles = path.join(tmp, 'dotfiles');
    fs.mkdirSync(dotfiles);
    const real = path.join(dotfiles, 'settings.json');
    fs.writeFileSync(real, '{"model":"opus"}');
    const link = path.join(tmp, 'linked-settings.json');
    try {
      fs.symlinkSync(real, link, 'file');
    } catch {
      ctx.skip(); // Windows without the symlink privilege / developer mode
      return;
    }
    writeSettingsAtomic(link, { model: 'opus', hooks: {} });
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(JSON.parse(fs.readFileSync(real, 'utf8'))).toEqual({ model: 'opus', hooks: {} });
    expect(fs.readdirSync(dotfiles)).toEqual(['settings.json']); // no tmp leftovers
  });

  it('drops "hooks" only when we emptied it', () => {
    const added = addAgentOfficeHooks({ model: 'x' }, command);
    expect(removeAgentOfficeHooks(added)).toEqual({ model: 'x' });
    expect(removeAgentOfficeHooks({ hooks: {} })).toEqual({ hooks: {} });
  });

  it('readSettings: missing -> {}, invalid -> friendly error', () => {
    expect(readSettings(path.join(tmp, 'nope.json'))).toEqual({});
    const bad = path.join(tmp, 'bad.json');
    fs.writeFileSync(bad, '[1,2]');
    expect(() => readSettings(bad)).toThrow(/JSON object/);
    fs.writeFileSync(bad, '{,}');
    expect(() => readSettings(bad)).toThrow(/Nothing was changed/);
  });
});
