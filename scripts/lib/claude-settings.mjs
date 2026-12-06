// Safe, testable helpers to add/remove the Agent Office 3D hooks in Claude Code
// settings files (zero dependencies).
//
// Rules:
//  - Never overwrite a settings file we cannot parse (friendly error instead).
//  - Only touch handlers whose command ends with our marker flag; every other key,
//    hook, matcher group and their order are preserved byte-for-byte in JSON terms.
//  - Always back up before writing; write atomically (tmp file + rename).
import fs from 'node:fs';
import path from 'node:path';
import { backupsDir, binDir, claudeConfigDir, configPath, dataDir, toPosixPath } from './paths.mjs';

/** Argument appended to our hook command; identifies handlers we own. */
export const MARKER_FLAG = '--agent-office-3d';

/** Hook events Agent Office 3D listens to (Claude Code >= 2.1). */
export const AGENT_OFFICE_EVENTS = Object.freeze([
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PermissionDenied',
  'Notification',
  'Stop',
  'StopFailure',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
]);

export const HOOK_TIMEOUT_SECONDS = 10;
export const HOOK_FILE_NAME = 'claude-code-hook.mjs';

export class SettingsError extends Error {
  /**
   * @param {string} message
   * @param {{ code: string, file?: string, cause?: unknown }} details
   */
  constructor(message, details) {
    super(message, details.cause ? { cause: details.cause } : undefined);
    this.name = 'SettingsError';
    this.code = details.code;
    this.file = details.file;
  }
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function clone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

/* ------------------------------- settings file ------------------------------ */

/** Path of the Claude Code settings file for a scope. */
export function settingsFileFor({ scope, project, shared = false, settingsFile } = {}) {
  if (settingsFile) return path.resolve(settingsFile);
  if (scope === 'user') return path.join(claudeConfigDir(), 'settings.json');
  if (scope === 'project') {
    const dir = path.resolve(project || process.cwd());
    return path.join(dir, '.claude', shared ? 'settings.json' : 'settings.local.json');
  }
  throw new SettingsError(`Unknown scope "${scope}". Use "user" or "project".`, { code: 'BAD_SCOPE' });
}

export function userSettingsFile() {
  return settingsFileFor({ scope: 'user' });
}

/**
 * Read a settings file. Missing or empty file -> {}.
 * Invalid JSON or a non-object root -> SettingsError (the file is left untouched).
 */
export function readSettings(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return {};
    if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
      throw new SettingsError(`Permission denied reading ${file}.`, { code: 'PERMISSION', file, cause: err });
    }
    if (err && err.code === 'EISDIR') {
      throw new SettingsError(`${file} is a directory, not a settings file.`, { code: 'NOT_A_FILE', file, cause: err });
    }
    throw err;
  }
  text = text.replace(/^\uFEFF/, '');
  if (!text.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new SettingsError(
      `${file} is not valid JSON (${err instanceof Error ? err.message : 'parse error'}). ` +
        'Nothing was changed. Fix the file (or restore it from a backup) and try again.',
      { code: 'INVALID_JSON', file, cause: err },
    );
  }
  if (!isPlainObject(parsed)) {
    throw new SettingsError(`${file} must contain a JSON object at the top level. Nothing was changed.`, {
      code: 'INVALID_JSON',
      file,
    });
  }
  return parsed;
}

/* ---------------------------------- hooks ---------------------------------- */

/** Our commands always END with the marker flag as a separate argument. */
const MARKER_FLAG_AT_END = new RegExp(`(^|\\s)${MARKER_FLAG}\\s*$`);

/**
 * True when a hook handler was installed by Agent Office 3D.
 * Only the exact shape we generate counts (command ending with " --agent-office-3d"):
 * a user's own hook that merely mentions "agent-office-3d" (e.g. a script inside a
 * clone of this repo, or a path under ~/.agent-office-3d) is never touched.
 */
export function isAgentOfficeHandler(handler) {
  return (
    isPlainObject(handler) &&
    (handler.type === undefined || handler.type === 'command') &&
    typeof handler.command === 'string' &&
    MARKER_FLAG_AT_END.test(handler.command)
  );
}

/**
 * Shell command stored in settings. Forward slashes + double quotes work in both
 * Git Bash and PowerShell (the shells Claude Code uses for hooks on Windows).
 */
export function buildHookCommand(hookScriptPath) {
  const p = toPosixPath(path.resolve(hookScriptPath));
  if (/["`$\r\n]/.test(p)) {
    throw new SettingsError(
      `The hook path "${p}" contains characters (" \` $) that cannot be quoted safely for every shell. ` +
        'Set AGENT_OFFICE_HOME to a simpler folder inside your user profile (e.g. %LOCALAPPDATA%\\agent-office-3d or ~/.agent-office-3d) and try again.',
      { code: 'UNSAFE_PATH' },
    );
  }
  return `node "${p}" ${MARKER_FLAG}`;
}

/** Number of Agent Office handlers in a settings object. */
export function countAgentOfficeHooks(settings) {
  if (!isPlainObject(settings) || !isPlainObject(settings.hooks)) return 0;
  let n = 0;
  for (const groups of Object.values(settings.hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      if (isPlainObject(g) && Array.isArray(g.hooks)) n += g.hooks.filter(isAgentOfficeHandler).length;
    }
  }
  return n;
}

export function hasAgentOfficeHooks(settings) {
  return countAgentOfficeHooks(settings) > 0;
}

/**
 * Return a copy of `settings` without any Agent Office handler.
 * - matcher groups are dropped only if they contained our handler and became empty
 * - event arrays are dropped only if we emptied them
 * - "hooks" is dropped only if we emptied it
 * Everything else (other keys, other hooks, order) is preserved.
 */
export function removeAgentOfficeHooks(settings) {
  const out = clone(isPlainObject(settings) ? settings : {});
  if (!isPlainObject(out.hooks)) return out;
  let removedAny = false;
  for (const event of Object.keys(out.hooks)) {
    const groups = out.hooks[event];
    if (!Array.isArray(groups)) continue;
    let removedHere = false;
    const kept = [];
    for (const g of groups) {
      if (isPlainObject(g) && Array.isArray(g.hooks) && g.hooks.some(isAgentOfficeHandler)) {
        removedHere = true;
        const rest = g.hooks.filter((h) => !isAgentOfficeHandler(h));
        if (rest.length > 0) kept.push({ ...g, hooks: rest });
      } else {
        kept.push(g);
      }
    }
    if (!removedHere) continue;
    removedAny = true;
    if (kept.length === 0) delete out.hooks[event];
    else out.hooks[event] = kept;
  }
  if (removedAny && Object.keys(out.hooks).length === 0) delete out.hooks;
  return out;
}

/** The handler group we add for every event. */
export function agentOfficeHookGroup(command) {
  return { hooks: [{ type: 'command', command, async: true, timeout: HOOK_TIMEOUT_SECONDS }] };
}

/**
 * Return a copy of `settings` with exactly one Agent Office handler group per event
 * (idempotent: existing Agent Office handlers are removed first).
 */
export function addAgentOfficeHooks(settings, command) {
  if (typeof command !== 'string' || !MARKER_FLAG_AT_END.test(command)) {
    throw new SettingsError('Internal error: hook command must contain the Agent Office marker.', { code: 'BAD_COMMAND' });
  }
  const out = removeAgentOfficeHooks(settings);
  if (out.hooks !== undefined && !isPlainObject(out.hooks)) {
    throw new SettingsError('"hooks" in this settings file is not an object; refusing to modify it. Nothing was changed.', {
      code: 'INVALID_HOOKS',
    });
  }
  if (out.hooks === undefined) out.hooks = {};
  for (const event of AGENT_OFFICE_EVENTS) {
    const existing = out.hooks[event];
    if (existing !== undefined && !Array.isArray(existing)) {
      throw new SettingsError(`"hooks.${event}" is not an array; refusing to modify it. Nothing was changed.`, {
        code: 'INVALID_HOOKS',
      });
    }
    out.hooks[event] = [...(existing ?? []), agentOfficeHookGroup(command)];
  }
  return out;
}

/** Just the "hooks" entries Agent Office 3D adds (for --dry-run / docs). */
export function agentOfficeHooksBlock(command) {
  const hooks = {};
  for (const event of AGENT_OFFICE_EVENTS) hooks[event] = [agentOfficeHookGroup(command)];
  return { hooks };
}

/* --------------------------------- writing --------------------------------- */

function timestampForFile(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

function sanitizeForFileName(p) {
  const s = path.resolve(p).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return s.length > 150 ? s.slice(s.length - 150) : s;
}

/**
 * Back up a settings file into backupsDir().
 * Returns the backup path. If the file does not exist, writes a small marker file
 * recording that (so restoring means deleting the file).
 */
export function backupFile(file) {
  const dir = backupsDir();
  fs.mkdirSync(dir, { recursive: true });
  const base = `${timestampForFile()}-${sanitizeForFileName(file)}`;
  const exists = fs.existsSync(file);
  const ext = exists ? '.json' : '.missing.json';
  let target = path.join(dir, base + ext);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(dir, `${base}-${i}${ext}`);
  if (exists) {
    fs.copyFileSync(file, target);
  } else {
    const marker = {
      agentOffice3dBackup: true,
      originalPath: path.resolve(file),
      existed: false,
      note: 'The settings file did not exist before Agent Office 3D modified it. To restore, delete it.',
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(target, JSON.stringify(marker, null, 2) + '\n');
  }
  return target;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Write JSON (2-space indent + trailing newline) atomically: tmp file + rename.
 * A symlinked target (dotfile managers: stow, chezmoi, yadm...) is resolved first so the
 * link survives and its real file is updated; an existing file keeps its permission bits.
 * New files are created with mode 0600.
 */
export function writeSettingsAtomic(file, obj) {
  let real = path.resolve(file);
  try {
    if (fs.lstatSync(real).isSymbolicLink()) real = fs.realpathSync(real);
  } catch {
    // missing file (or dangling link): write a regular file at the given path
  }
  let mode;
  try {
    mode = fs.statSync(real).mode & 0o777;
  } catch {
    mode = undefined;
  }
  const dir = path.dirname(real);
  fs.mkdirSync(dir, { recursive: true });
  const text = JSON.stringify(obj, null, 2) + '\n';
  const tmp = path.join(dir, `.${path.basename(real)}.agent-office-3d.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, text, { mode: mode ?? 0o600 });
  if (mode !== undefined) {
    try {
      fs.chmodSync(tmp, mode); // writeFileSync's mode is filtered by the umask
    } catch {}
  }
  // Windows may briefly lock the target (editors, antivirus): retry a few times.
  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmp, real);
      return;
    } catch (err) {
      lastErr = err;
      if (!err || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) break;
      sleepSync(60 * (attempt + 1));
    }
  }
  try {
    fs.unlinkSync(tmp);
  } catch {}
  throw lastErr;
}

/* ------------------------------ installations ------------------------------ */

export function installationsPath() {
  return path.join(dataDir(), 'installations.json');
}

function samePath(a, b) {
  const x = path.resolve(a);
  const y = path.resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/** @returns {{ settingsFile: string, scope: string, installedAt: string, createdFile?: boolean }[]} */
export function readInstallations() {
  try {
    const list = JSON.parse(fs.readFileSync(installationsPath(), 'utf8'));
    return Array.isArray(list)
      ? list.filter((e) => isPlainObject(e) && typeof e.settingsFile === 'string' && e.settingsFile)
      : [];
  } catch {
    return [];
  }
}

function writeInstallations(list) {
  writeSettingsAtomic(installationsPath(), list);
}

export function recordInstallation({ settingsFile, scope, createdFile = false }) {
  const list = readInstallations();
  const existing = list.find((e) => samePath(e.settingsFile, settingsFile));
  const entry = {
    settingsFile: path.resolve(settingsFile),
    scope,
    installedAt: new Date().toISOString(),
    ...(createdFile || existing?.createdFile ? { createdFile: true } : {}),
  };
  const next = list.filter((e) => !samePath(e.settingsFile, settingsFile));
  next.push(entry);
  writeInstallations(next);
  return entry;
}

export function findInstallation(settingsFile) {
  return readInstallations().find((e) => samePath(e.settingsFile, settingsFile));
}

export function removeInstallation(settingsFile) {
  const list = readInstallations();
  const next = list.filter((e) => !samePath(e.settingsFile, settingsFile));
  if (next.length !== list.length) writeInstallations(next);
}

/* --------------------------------- purging --------------------------------- */

function isEmptyDir(dir) {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

/**
 * Delete what Agent Office 3D keeps in dataDir() (config.json, installations.json,
 * bin/<hook script>, backups/ and our leftover tmp files), then the folder itself
 * ONLY if it ended up empty. Never deletes the folder recursively: AGENT_OFFICE_HOME
 * may point to a folder that also holds the user's own files.
 * @returns {{ dir: string, removedDir: boolean, kept: string[] }}
 */
export function purgeDataDir() {
  const dir = dataDir();
  if (!fs.existsSync(dir)) return { dir, removedDir: false, kept: [] };
  fs.rmSync(configPath(), { force: true });
  fs.rmSync(installationsPath(), { force: true });
  fs.rmSync(path.join(binDir(), HOOK_FILE_NAME), { force: true });
  if (isEmptyDir(binDir())) fs.rmdirSync(binDir());
  fs.rmSync(backupsDir(), { recursive: true, force: true });
  const ownTmp = /^\.(config|installations)\.json\.agent-office-3d\.\d+\.\d+\.tmp$/;
  for (const name of fs.readdirSync(dir)) {
    if (ownTmp.test(name)) fs.rmSync(path.join(dir, name), { force: true });
  }
  const kept = fs.readdirSync(dir);
  if (kept.length === 0) {
    fs.rmdirSync(dir);
    return { dir, removedDir: true, kept };
  }
  return { dir, removedDir: false, kept };
}

export { samePath };
