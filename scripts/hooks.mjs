#!/usr/bin/env node
// Agent Office 3D — install / uninstall / inspect the Claude Code hooks.
//
//   node scripts/hooks.mjs install   [--scope user|project] [--project <dir>] [--shared]
//                                    [--settings-file <path>] [--yes] [--dry-run]
//   node scripts/hooks.mjs uninstall [--scope user|project] [--project <dir>] [--shared]
//                                    [--settings-file <path>] [--yes] [--purge] [--purge-data]
//   node scripts/hooks.mjs status
//
// Safety: explains exactly what changes, asks for consent (or --yes), backs up
// every file before writing, and only ever touches handlers carrying our marker.
// It never modifies model, auth, permissions, env or any other setting.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  binDir,
  backupsDir,
  configPath,
  dataDir,
  effectivePort,
  ensureConfig,
  readConfig,
} from './lib/paths.mjs';
import {
  AGENT_OFFICE_EVENTS,
  HOOK_FILE_NAME,
  SettingsError,
  addAgentOfficeHooks,
  backupFile,
  buildHookCommand,
  countAgentOfficeHooks,
  findInstallation,
  purgeDataDir,
  readInstallations,
  readSettings,
  recordInstallation,
  removeAgentOfficeHooks,
  removeInstallation,
  samePath,
  settingsFileFor,
  userSettingsFile,
  writeSettingsAtomic,
} from './lib/claude-settings.mjs';
import { ask, banner, c, choose, cmd, confirm, fail, hint, info, isInteractive, log, ok, warn } from './lib/ui.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const HOOK_SOURCE = path.resolve(HERE, '..', 'integrations', 'claude-code', 'hook.mjs');
/** Minimum Claude Code version with async hooks + SubagentStart/agent_id in hook payloads. */
export const MIN_CLAUDE_VERSION = '2.1.0';

export class UserAbort extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'UserAbort';
    this.exitCode = exitCode;
  }
}

export function installedHookPath() {
  return path.join(binDir(), HOOK_FILE_NAME);
}

/* --------------------------------- helpers --------------------------------- */

function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Detect Claude Code via "claude --version".
 * @returns {{ found: boolean, version?: string, supported?: boolean, skipped?: boolean }}
 */
export function detectClaude() {
  if (process.env.AGENT_OFFICE_SKIP_CLAUDE_CHECK === '1') return { found: false, skipped: true };
  try {
    const r = spawnSync('claude --version', { shell: true, encoding: 'utf8', timeout: 20000, windowsHide: true });
    if (r.status !== 0 || !r.stdout) return { found: false };
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(r.stdout);
    if (!m) return { found: true };
    const version = `${m[1]}.${m[2]}.${m[3]}`;
    return { found: true, version, supported: compareVersions(version, MIN_CLAUDE_VERSION) >= 0 };
  } catch {
    return { found: false };
  }
}

export function reportClaude(result = detectClaude()) {
  if (result.skipped) return result;
  if (!result.found) {
    warn('Claude Code was not found on PATH ("claude --version" failed).');
    hint('Install it from https://docs.claude.com/en/docs/claude-code — the hooks will start working once it runs.');
  } else if (!result.version) {
    warn('Claude Code is installed but its version could not be read.');
  } else if (!result.supported) {
    warn(`Claude Code ${result.version} detected. Agent Office 3D needs >= ${MIN_CLAUDE_VERSION} (async + subagent hooks).`);
    hint(`Update it with ${cmd('claude update')}.`);
  } else {
    ok(`Claude Code ${result.version} detected.`);
  }
  return result;
}

function describeScope(scope) {
  if (scope === 'user') return `${c.bold('user')} ${c.yellow('— applies to ALL your Claude Code projects')}`;
  if (scope === 'project') return `${c.bold('project')} — only Claude Code sessions started in this project`;
  return `${c.bold('custom file')}`;
}

function friendlyWriteError(err, file) {
  if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
    return new SettingsError(
      `Permission denied writing ${file}. Nothing was changed. ` +
        'Close any program that may lock the file, check its permissions, then try again.',
      { code: 'PERMISSION', file, cause: err },
    );
  }
  return err;
}

async function getConsent({ yes, question, defaultYes = false }) {
  if (yes) return true;
  if (!isInteractive()) {
    throw new UserAbort(
      'No changes were made: this terminal is not interactive, so consent cannot be asked. ' +
        'Re-run with --yes to confirm (e.g. "npm run hooks:install -- --scope project --yes").',
    );
  }
  return confirm(question, defaultYes);
}

function scopeOf({ scope, settingsFile }) {
  return settingsFile ? 'custom' : scope;
}

/** Ask the user where to install when no scope was given (interactive only). */
export async function promptForScope({ project } = {}) {
  const projectDir = path.resolve(project || process.cwd());
  const idx = await choose('Where should Agent Office 3D listen to Claude Code?', [
    {
      label: `All projects ${c.yellow('(user settings — affects EVERY Claude Code session)')}`,
      hint: userSettingsFile(),
    },
    { label: 'One project (recommended to start)', hint: `asks for the folder; default: ${projectDir}` },
    { label: 'Cancel' },
  ], 1);
  if (idx === 0) return { scope: 'user' };
  if (idx === 2) return null;
  const answer = await ask(`Project folder ${c.dim(`[${projectDir}]`)}:`);
  return { scope: 'project', project: answer ? path.resolve(answer) : projectDir };
}

function assertProjectDir(project) {
  const dir = path.resolve(project || process.cwd());
  let st;
  try {
    st = fs.statSync(dir);
  } catch {
    throw new SettingsError(`Project folder not found: ${dir}`, { code: 'NO_PROJECT' });
  }
  if (!st.isDirectory()) throw new SettingsError(`Not a folder: ${dir}`, { code: 'NO_PROJECT' });
  return dir;
}

/* --------------------------------- install --------------------------------- */

/**
 * Install the hooks into one settings file.
 * @param {{ scope?: 'user'|'project', project?: string, shared?: boolean, settingsFile?: string,
 *           yes?: boolean, dryRun?: boolean, checkClaude?: boolean }} opts
 * @returns {Promise<{ status: 'installed'|'unchanged'|'dry-run'|'cancelled', settingsFile: string, backup?: string }>}
 */
export async function installHooks(opts) {
  const { scope, shared = false, settingsFile, yes = false, dryRun = false, checkClaude = true } = opts;
  if (!settingsFile && scope !== 'user' && scope !== 'project') {
    throw new SettingsError('Choose where to install: --scope user, --scope project or --settings-file <path>.', {
      code: 'BAD_SCOPE',
    });
  }
  const project = scope === 'project' && !settingsFile ? assertProjectDir(opts.project) : undefined;
  const target = settingsFileFor({ scope, project, shared, settingsFile });
  const kind = scopeOf({ scope, settingsFile });

  const current = readSettings(target); // throws a friendly SettingsError on invalid JSON
  const existed = fs.existsSync(target);
  const hookPath = installedHookPath();
  const command = buildHookCommand(hookPath);
  const next = addAgentOfficeHooks(current, command);

  if (dryRun) {
    log();
    info(`Dry run — nothing will be written. Target: ${c.bold(target)}`);
    log(JSON.stringify({ hooks: next.hooks }, null, 2));
    return { status: 'dry-run', settingsFile: target };
  }

  if (!fs.existsSync(HOOK_SOURCE)) {
    throw new SettingsError(`Hook script not found at ${HOOK_SOURCE}. Is the repository complete?`, { code: 'NO_HOOK' });
  }

  const unchanged = existed && JSON.stringify(current) === JSON.stringify(next);
  log();
  log(c.bold('Claude Code hook installation'));
  info(`Scope:   ${describeScope(kind)}`);
  info(`File:    ${c.bold(target)} ${existed ? '' : c.dim('(will be created)')}`);
  info(`Adds:    one async hook for each of ${AGENT_OFFICE_EVENTS.length} events:`);
  hint(AGENT_OFFICE_EVENTS.join(', '));
  info(`Runs:    ${c.cyan(command)}`);
  hint('Async: never blocks or slows Claude Code. Sends only sanitized metadata (no prompts, code,');
  hint('commands or tool output) to the local service on 127.0.0.1. Silently does nothing if it is off.');
  info('Keeps:   every other setting and hook (model, permissions, env, your own hooks...).');
  info(`Backup:  the current file is copied to ${backupsDir()} first.`);
  if (kind === 'user') warn('User scope: the hooks will run for ALL projects where you use Claude Code.');
  if (shared && kind === 'project') {
    warn('--shared: this file is usually committed to git and shared with your team.');
    warn(`The hook command contains YOUR absolute path (${hookPath}),`);
    warn('which reveals your username/home folder if committed. Teammates without Agent Office 3D');
    warn('at that exact path get hook errors; each of them must run setup themselves.');
    hint(`Prefer the default (no --shared): ${path.join('.claude', 'settings.local.json')} is personal and git-ignored.`);
  }
  if (unchanged) info('The hooks are already installed and up to date in this file.');
  log();

  const accepted = await getConsent({
    yes,
    question: unchanged ? 'Refresh the hook script anyway?' : `Apply these changes to ${path.basename(target)}?`,
  });
  if (!accepted) {
    info('Cancelled. Nothing was changed.');
    return { status: 'cancelled', settingsFile: target };
  }

  ensureConfig();
  fs.mkdirSync(binDir(), { recursive: true });
  fs.copyFileSync(HOOK_SOURCE, hookPath);
  ok(`Hook script installed: ${hookPath}`);

  // The consent prompt may have waited for minutes: Claude Code (or the user) may have
  // changed the file meanwhile (e.g. a new permissions.allow rule). Re-read it right
  // before writing so those changes are kept, not overwritten by the stale copy.
  const fresh = readSettings(target);
  const freshExisted = fs.existsSync(target);
  const freshNext = addAgentOfficeHooks(fresh, command);
  const freshUnchanged = freshExisted && JSON.stringify(fresh) === JSON.stringify(freshNext);

  let backup;
  if (!freshUnchanged) {
    backup = backupFile(target);
    ok(`Backup saved: ${backup}`);
    try {
      writeSettingsAtomic(target, freshNext);
    } catch (err) {
      throw friendlyWriteError(err, target);
    }
    ok(`Hooks added to ${target}`);
  }
  recordInstallation({ settingsFile: target, scope: kind, createdFile: !freshExisted });

  if (checkClaude) reportClaude();
  return { status: freshUnchanged ? 'unchanged' : 'installed', settingsFile: target, backup };
}

/* -------------------------------- uninstall -------------------------------- */

function uniquePaths(paths) {
  const out = [];
  for (const p of paths) if (!out.some((q) => samePath(p, q))) out.push(path.resolve(p));
  return out;
}

/** Settings files to inspect for uninstall. */
export function uninstallTargets({ scope, project, shared, settingsFile } = {}) {
  if (settingsFile) return [path.resolve(settingsFile)];
  if (scope === 'user') return [userSettingsFile()];
  if (scope === 'project') {
    const files = [settingsFileFor({ scope, project, shared: true })];
    if (!shared) files.unshift(settingsFileFor({ scope, project, shared: false }));
    return files;
  }
  return uniquePaths([...readInstallations().map((e) => e.settingsFile), userSettingsFile()]);
}

/**
 * Remove Agent Office hooks.
 * @returns {Promise<{ removedFrom: string[], errors: { file: string, message: string }[], status: string }>}
 */
export async function uninstallHooks(opts = {}) {
  const { yes = false, purge = false, purgeData = false, dryRun = false } = opts;
  const targets = uninstallTargets(opts);
  const plan = [];
  const errors = [];
  const stale = [];

  for (const file of targets) {
    try {
      const settings = readSettings(file);
      const n = countAgentOfficeHooks(settings);
      if (n > 0) plan.push({ file, count: n });
      else if (findInstallation(file)) stale.push(file); // recorded, but no hooks left
    } catch (err) {
      errors.push({ file, message: err instanceof Error ? err.message : String(err) });
    }
  }

  if (plan.length === 0) {
    info('No Agent Office 3D hooks found in:');
    for (const f of targets) hint(f);
  } else {
    log();
    log(c.bold('Removing Agent Office 3D hooks'));
    for (const p of plan) info(`${c.bold(p.file)} ${c.dim(`(${p.count} hook entries)`)}`);
    hint('Only entries ending with "--agent-office-3d" are removed; everything else stays as is.');
    hint(`Each file is backed up to ${backupsDir()} first.`);
    log();
  }

  if (dryRun) {
    for (const f of stale) hint(`Would forget the stale install record for ${f} (no hooks left there).`);
    return { removedFrom: [], errors, status: 'dry-run' };
  }

  for (const f of stale) removeInstallation(f);

  const removedFrom = [];
  if (plan.length > 0) {
    const accepted = await getConsent({ yes, question: 'Remove the Agent Office 3D hooks from these files?' });
    if (!accepted) {
      info('Cancelled. Nothing was changed.');
      return { removedFrom, errors, status: 'cancelled' };
    }
    for (const p of plan) {
      try {
        // Re-read after the consent prompt so concurrent edits (e.g. permissions Claude
        // Code added while we waited) are kept instead of overwritten by a stale copy.
        const next = removeAgentOfficeHooks(readSettings(p.file));
        const record = findInstallation(p.file);
        const backup = backupFile(p.file);
        if (record?.createdFile && Object.keys(next).length === 0) {
          fs.unlinkSync(p.file); // we created it and it only held our hooks
        } else {
          writeSettingsAtomic(p.file, next);
        }
        removeInstallation(p.file);
        removedFrom.push(p.file);
        ok(`Removed from ${p.file} ${c.dim(`(backup: ${backup})`)}`);
      } catch (err) {
        const e = friendlyWriteError(err, p.file);
        errors.push({ file: p.file, message: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  for (const e of errors) fail(e.message);

  const remaining = readInstallations();
  if ((purge || purgeData) && remaining.length === 0) {
    try {
      fs.rmSync(installedHookPath(), { force: true });
      ok('Removed the copied hook script.');
    } catch {}
  } else if (purge && remaining.length > 0) {
    warn('Kept the hook script: some settings files still reference it.');
  }

  if (purgeData) {
    if (remaining.length > 0 || errors.length > 0) {
      warn(`Kept ${dataDir()} because some hooks could not be removed.`);
    } else {
      const accepted = await getConsent({ yes, question: `Delete ${dataDir()} (config, token, backups)?` });
      if (accepted) purgeDataReport();
    }
  }

  return { removedFrom, errors, status: errors.length ? 'partial' : 'ok' };
}

/**
 * Delete only the files Agent Office 3D created in the data folder, then the folder if
 * empty (never a blind recursive delete: AGENT_OFFICE_HOME may be a shared folder).
 */
export function purgeDataReport() {
  const r = purgeDataDir();
  if (r.removedDir) {
    ok(`Deleted ${r.dir}`);
  } else if (r.kept.length > 0) {
    ok(`Deleted the Agent Office 3D files in ${r.dir}`);
    warn(`Kept the folder itself: it also holds other files (${r.kept.slice(0, 5).join(', ')}${r.kept.length > 5 ? ', ...' : ''}).`);
  }
  return r;
}

/* ---------------------------------- status --------------------------------- */

async function probeService(port) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: controller.signal });
    let body = null;
    try {
      body = await res.json();
    } catch {}
    return { up: res.ok, status: res.status, body };
  } catch {
    return { up: false };
  } finally {
    clearTimeout(timer);
  }
}

export async function showStatus({ checkClaude = true } = {}) {
  const cfg = readConfig();
  const port = effectivePort(cfg);
  log();
  log(c.bold('Agent Office 3D — status'));
  info(`Data folder: ${dataDir()}`);
  if (cfg) ok(`Config: ${configPath()} ${c.dim(`(port ${port}; token present, not shown)`)}`);
  else warn(`Config: ${configPath()} not found — run ${cmd('npm run setup')}`);
  const hookPath = installedHookPath();
  if (fs.existsSync(hookPath)) ok(`Hook script: ${hookPath}`);
  else info(`Hook script: not installed (${hookPath})`);

  const files = uniquePaths([
    ...readInstallations().map((e) => e.settingsFile),
    userSettingsFile(),
    settingsFileFor({ scope: 'project', shared: false }),
    settingsFileFor({ scope: 'project', shared: true }),
  ]);
  log();
  log(c.bold('Claude Code settings'));
  let installedCount = 0;
  for (const f of files) {
    const record = findInstallation(f);
    try {
      const n = countAgentOfficeHooks(readSettings(f));
      if (n > 0) {
        installedCount++;
        ok(`${f} ${c.dim(`— ${n} hook entries${record ? `, ${record.scope} scope` : ''}`)}`);
      } else if (record) {
        warn(`${f} — recorded as installed but no hooks found (edited manually?)`);
      } else {
        hint(`${f} — not installed`);
      }
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  }
  if (installedCount === 0) hint(`Install with ${cmd('npm run hooks:install')}`);

  log();
  log(c.bold('Local service'));
  const probe = await probeService(port);
  if (probe.up) {
    const version = probe.body && typeof probe.body.version === 'string' ? ` v${probe.body.version}` : '';
    ok(`Running${version} at http://127.0.0.1:${port}`);
  } else if (probe.status) {
    warn(`Something answered on port ${port} with HTTP ${probe.status} — is it Agent Office 3D?`);
  } else {
    info(`Not running on port ${port}. Start it with ${cmd('npm start')}`);
  }

  if (checkClaude) {
    log();
    log(c.bold('Claude Code'));
    reportClaude();
  }
  return { installedCount, serviceUp: probe.up };
}

/* ----------------------------------- CLI ----------------------------------- */

const USAGE = `Usage:
  npm run hooks:install   -- [options]     (node scripts/hooks.mjs install)
  npm run hooks:uninstall -- [options]     (node scripts/hooks.mjs uninstall)
  npm run hooks:status                     (node scripts/hooks.mjs status)

Options:
  --scope user|project    user = ALL projects (~/.claude/settings.json);
                          project = one project (.claude/settings.local.json)
  --project <dir>         project folder for --scope project (default: current folder)
  --shared                use the project's shared .claude/settings.json (committed to git;
                          the command embeds YOUR absolute home path, and every teammate
                          must run setup themselves)
  --settings-file <path>  explicit settings file (advanced)
  --yes, -y               do not ask for confirmation
  --dry-run               show the resulting hooks block, write nothing
  --purge                 (uninstall) also delete the copied hook script
  --purge-data            (uninstall) also delete Agent Office files in the data folder
                          (config, token, backups); other files there are kept
  --help, -h              show this help`;

export function parseCli(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      scope: { type: 'string' },
      project: { type: 'string' },
      shared: { type: 'boolean', default: false },
      'settings-file': { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      'dry-run': { type: 'boolean', default: false },
      purge: { type: 'boolean', default: false },
      'purge-data': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.scope !== undefined && values.scope !== 'user' && values.scope !== 'project') {
    throw new SettingsError(`Invalid --scope "${values.scope}". Use "user" or "project".`, { code: 'BAD_SCOPE' });
  }
  if (values.project !== undefined && values.scope === undefined) values.scope = 'project';
  return {
    command: positionals[0],
    scope: values.scope,
    project: values.project,
    shared: values.shared,
    settingsFile: values['settings-file'],
    yes: values.yes,
    dryRun: values['dry-run'],
    purge: values.purge,
    purgeData: values['purge-data'],
    help: values.help,
  };
}

async function main(argv) {
  let args;
  try {
    args = parseCli(argv);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
    log(USAGE);
    return 1;
  }
  if (args.help || !args.command) {
    log(USAGE);
    return args.help ? 0 : 1;
  }

  try {
    switch (args.command) {
      case 'install': {
        banner('Claude Code hooks', 'Connects Claude Code to your local Agent Office.');
        let target = { scope: args.scope, project: args.project };
        if (!args.settingsFile && !args.scope) {
          if (!isInteractive()) {
            throw new UserAbort(
              'No changes were made. Choose a scope explicitly: --scope project (this project only) ' +
                'or --scope user (ALL projects), plus --yes in non-interactive terminals.',
            );
          }
          const picked = await promptForScope({ project: args.project });
          if (!picked) {
            info('Cancelled. Nothing was changed.');
            return 0;
          }
          target = picked;
        }
        const r = await installHooks({ ...args, ...target });
        if (r.status === 'installed' || r.status === 'unchanged') {
          log();
          ok(c.bold('Done.'));
          hint(`1. Start the office:        ${cmd('npm start')}  ->  http://127.0.0.1:${effectivePort(readConfig())}`);
          hint('2. Start a NEW Claude Code session (running sessions keep their old hooks).');
          hint(`3. Check anytime with:      ${cmd('npm run hooks:status')}`);
        }
        return 0;
      }
      case 'uninstall': {
        banner('Remove Claude Code hooks');
        const r = await uninstallHooks(args);
        return r.errors.length > 0 ? 1 : 0;
      }
      case 'status':
        await showStatus();
        return 0;
      default:
        fail(`Unknown command "${args.command}".`);
        log(USAGE);
        return 1;
    }
  } catch (err) {
    if (err instanceof UserAbort) {
      fail(err.message);
      return err.exitCode;
    }
    if (err instanceof SettingsError) {
      fail(err.message);
      return 1;
    }
    fail(`Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

function isMainModule() {
  try {
    if (!process.argv[1]) return false;
    const self = fs.realpathSync(fileURLToPath(import.meta.url));
    const entry = fs.realpathSync(path.resolve(process.argv[1]));
    return process.platform === 'win32' ? self.toLowerCase() === entry.toLowerCase() : self === entry;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
