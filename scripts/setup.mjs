#!/usr/bin/env node
// Agent Office 3D — guided setup (npm run setup).
//
//   npm run setup -- [--yes] [--scope user|project] [--project <dir>] [--skip-hooks] [--rebuild]
//
// Steps: check Node/npm -> dependencies ("npm install" if missing) -> build -> local config -> detect
// Claude Code -> (optional) hook installation -> next steps.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { configPath, effectivePort, ensureConfig } from './lib/paths.mjs';
import { missingDependencies } from './lib/preflight.mjs';
import { SettingsError, userSettingsFile } from './lib/claude-settings.mjs';
import { UserAbort, detectClaude, installHooks, reportClaude } from './hooks.mjs';
import { ask, banner, c, choose, cmd, fail, hint, info, isInteractive, log, ok, step } from './lib/ui.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOTAL = 7;
const MIN_NODE = [20, 19, 0];

function nodeIsSupported(version = process.versions.node) {
  const v = version.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((v[i] || 0) !== MIN_NODE[i]) return (v[i] || 0) > MIN_NODE[i];
  }
  return true;
}

function parse(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      yes: { type: 'boolean', short: 'y', default: false },
      scope: { type: 'string' },
      project: { type: 'string' },
      shared: { type: 'boolean', default: false },
      'skip-hooks': { type: 'boolean', default: false },
      rebuild: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.scope !== undefined && values.scope !== 'user' && values.scope !== 'project') {
    throw new Error(`Invalid --scope "${values.scope}". Use "user" or "project".`);
  }
  if (values.project !== undefined && values.scope === undefined) values.scope = 'project';
  return values;
}

const USAGE = `Usage: npm run setup -- [options]
  --yes, -y               non-interactive: accept the hook installation for the given --scope
  --scope user|project    where to install the Claude Code hooks (user = ALL projects)
  --project <dir>         project folder for --scope project (default: current folder)
  --shared                use the project's shared .claude/settings.json
  --skip-hooks            do not install hooks now (run "npm run hooks:install" later)
  --rebuild               rebuild the app even if a build already exists`;

/**
 * Run a fixed npm command line in the repository. shell:true lets npm.cmd resolve on
 * Windows; the command never contains paths (cwd carries the repo folder, which may
 * contain spaces), so no quoting is involved.
 */
function runNpm(commandLine) {
  return new Promise((resolve) => {
    const child = spawn(commandLine, { cwd: ROOT, stdio: 'inherit', shell: true, windowsHide: true });
    child.on('error', () => resolve(1));
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

function runBuild() {
  return runNpm('npm run build');
}

async function installStep(opts) {
  if (opts['skip-hooks']) {
    info(`Skipped. Install later with ${cmd('npm run hooks:install')}`);
    return 'skipped';
  }
  let scope = opts.scope;
  let project = opts.project;
  if (!scope) {
    if (!isInteractive()) {
      info('Non-interactive terminal: skipping hook installation (it is never done without your choice).');
      hint(`Install later with ${cmd('npm run hooks:install -- --scope project --yes')} (this project)`);
      hint(`or ${cmd('npm run hooks:install -- --scope user --yes')} (ALL projects).`);
      return 'skipped';
    }
    const idx = await choose('Connect Claude Code to Agent Office 3D now?', [
      {
        label: `All projects ${c.yellow('(user settings — runs for EVERY Claude Code session)')}`,
        hint: userSettingsFile(),
      },
      { label: 'One project', hint: 'writes <project>/.claude/settings.local.json (not committed to git)' },
      { label: 'Skip for now', hint: 'you can run "npm run hooks:install" later' },
    ], 2);
    if (idx === 2) {
      info(`Skipped. Install later with ${cmd('npm run hooks:install')}`);
      return 'skipped';
    }
    if (idx === 0) {
      scope = 'user';
    } else {
      scope = 'project';
      const def = path.resolve(project || process.cwd());
      const answer = await ask(`Project folder ${c.dim(`[${def}]`)}:`);
      project = answer ? path.resolve(answer) : def;
    }
  }
  const r = await installHooks({ scope, project, shared: opts.shared, yes: opts.yes, checkClaude: false });
  return r.status;
}

async function main(argv) {
  let opts;
  try {
    opts = parse(argv);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
    log(USAGE);
    return 1;
  }
  if (opts.help) {
    log(USAGE);
    return 0;
  }

  banner('Setup', 'Your AI agents. Your virtual office. Everything stays on this computer.');

  // [1] Node + npm
  step(1, TOTAL, 'Checking Node.js and npm');
  if (!nodeIsSupported()) {
    fail(`Node.js ${process.versions.node} is too old. Agent Office 3D needs Node.js 20.19 or newer.`);
    hint('Download the LTS version from https://nodejs.org and run "npm run setup" again.');
    return 1;
  }
  ok(`Node.js ${process.versions.node}`);
  const npm = spawnSync('npm --version', { shell: true, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (npm.status !== 0) {
    fail('npm was not found on PATH. It ships with Node.js — reinstall Node.js from https://nodejs.org.');
    return 1;
  }
  ok(`npm ${npm.stdout.trim()}`);

  // [2] dependencies
  step(2, TOTAL, 'Checking dependencies');
  const missing = missingDependencies(ROOT);
  if (missing.length === 0) {
    ok('node_modules present.');
  } else {
    info(`Dependencies are not installed yet (missing: ${missing.join(', ')}).`);
    info('Running "npm install" (this can take a few minutes)...');
    const code = await runNpm('npm install');
    const still = missingDependencies(ROOT);
    if (code !== 0 || still.length > 0) {
      fail('"npm install" did not complete (see the output above).');
      hint(`Run ${cmd('npm install')} in ${ROOT} yourself, then ${cmd('npm run setup')} again.`);
      return 1;
    }
    ok('Dependencies installed.');
  }

  // [3] build
  step(3, TOTAL, 'Building the app');
  const built = fs.existsSync(path.join(ROOT, 'dist', 'index.html')) && fs.existsSync(path.join(ROOT, 'dist-server', 'server.mjs'));
  if (built && !opts.rebuild) {
    ok('Build found (use --rebuild to rebuild).');
  } else {
    info('Running "npm run build" (this can take a minute)...');
    const code = await runBuild();
    if (code !== 0) {
      fail('The build failed (see the output above).');
      hint(`Retry with ${cmd('npm run build')}, then ${cmd('npm run setup')}.`);
      hint('If it keeps failing, reinstall dependencies: delete node_modules and run "npm install".');
      return 1;
    }
    ok('Build complete.');
  }

  // [4] config
  step(4, TOTAL, 'Local configuration');
  let cfg;
  try {
    cfg = ensureConfig();
  } catch (err) {
    fail(`Could not create ${configPath()}: ${err instanceof Error ? err.message : String(err)}`);
    hint('Check that your home folder is writable, or set AGENT_OFFICE_HOME to another folder.');
    return 1;
  }
  ok(`Config: ${configPath()}`);
  hint(`Port ${effectivePort(cfg)} on 127.0.0.1. A private random token protects it (never printed).`);

  // [5] Claude Code
  step(5, TOTAL, 'Detecting Claude Code');
  const claude = detectClaude();
  reportClaude(claude);
  if (claude.skipped) info('Claude Code check skipped (AGENT_OFFICE_SKIP_CLAUDE_CHECK=1).');

  // [6] hooks
  step(6, TOTAL, 'Claude Code hooks');
  hint('Hooks let Claude Code tell the office what your agents are doing (metadata only, never prompts or code).');
  let hookStatus;
  try {
    hookStatus = await installStep(opts);
  } catch (err) {
    if (err instanceof UserAbort || err instanceof SettingsError) {
      fail(err.message);
      if (err instanceof SettingsError && err.code === 'INVALID_JSON') {
        hint(`Open ${err.file} and fix the JSON, then run ${cmd('npm run hooks:install')}.`);
      }
    } else {
      fail(`Hook installation failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    hint(`Everything else is set up. Retry with ${cmd('npm run hooks:install')}.`);
    hookStatus = 'failed';
  }

  // [7] next steps
  step(7, TOTAL, 'Next steps');
  log(`  ${c.bold('1.')} Start the office:  ${cmd('npm start')}`);
  log(`     Then open ${c.brand(`http://127.0.0.1:${effectivePort(cfg)}`)}`);
  if (hookStatus === 'installed' || hookStatus === 'unchanged') {
    log(`  ${c.bold('2.')} Open a NEW Claude Code session and watch your agent walk to its desk.`);
  } else {
    log(`  ${c.bold('2.')} Connect Claude Code: ${cmd('npm run hooks:install')}`);
    log(`     Or just explore the demo: ${cmd('npm start')} and click "Demo".`);
  }
  log(`  ${c.bold('3.')} Status: ${cmd('npm run hooks:status')}   Remove everything: ${cmd('npm run uninstall')}`);
  log();
  return hookStatus === 'failed' ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    fail(`Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  },
);
