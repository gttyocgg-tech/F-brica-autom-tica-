// Terminal helpers for Agent Office 3D scripts (zero dependencies).
// Colors are disabled when NO_COLOR is set, when TERM=dumb, or when stdout is
// not a TTY (unless FORCE_COLOR is set to something other than 0).
import readline from 'node:readline';

function colorEnabled() {
  if ('NO_COLOR' in process.env && process.env.NO_COLOR !== '') return false;
  const force = process.env.FORCE_COLOR;
  if (force !== undefined && force !== '') return force !== '0' && force !== 'false';
  if (process.env.TERM === 'dumb') return false;
  return Boolean(process.stdout.isTTY);
}

const USE_COLOR = colorEnabled();

function wrap(open, close) {
  return (s) => (USE_COLOR ? `\x1b[${open}m${s}\x1b[${close}m` : String(s));
}

export const c = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  blue: wrap(34, 39),
  magenta: wrap(35, 39),
  cyan: wrap(36, 39),
  gray: wrap(90, 39),
  brand: (s) => (USE_COLOR ? `\x1b[38;2;119;221;119m${s}\x1b[39m` : String(s)),
};

const ASCII = process.platform === 'win32' && !process.env.WT_SESSION && !process.env.TERM_PROGRAM;
const SYM = ASCII
  ? { ok: '[ok]', warn: '[!]', err: '[x]', info: '[i]', arrow: '>' }
  : { ok: '✔', warn: '⚠', err: '✖', info: 'ℹ', arrow: '›' };

export function log(msg = '') {
  process.stdout.write(`${msg}\n`);
}

export function banner(title, subtitle) {
  log();
  log(`${c.brand(c.bold('■ Agent Office 3D'))} ${c.dim('—')} ${c.bold(title)}`);
  if (subtitle) log(c.dim(subtitle));
  log();
}

export function step(n, total, title) {
  log();
  log(`${c.brand(c.bold(`[${n}/${total}]`))} ${c.bold(title)}`);
}

export function ok(msg) {
  log(`  ${c.green(SYM.ok)} ${msg}`);
}

export function warn(msg) {
  log(`  ${c.yellow(SYM.warn)} ${c.yellow(msg)}`);
}

export function fail(msg) {
  process.stderr.write(`  ${c.red(SYM.err)} ${c.red(msg)}\n`);
}

export function info(msg) {
  log(`  ${c.cyan(SYM.info)} ${msg}`);
}

/** Indented secondary line (explanations, next steps). */
export function hint(msg) {
  log(`    ${c.dim(msg)}`);
}

/** A command the user can copy. */
export function cmd(command) {
  return c.cyan(command);
}

export function isInteractive() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

/** Ask a free-text question. Resolves to the trimmed answer ('' when the user just presses Enter). */
export function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.on('close', () => {
      if (!answered) resolve('');
    });
    rl.question(`  ${c.bold('?')} ${question} `, (answer) => {
      answered = true;
      rl.close();
      resolve(answer.trim());
    });
  });
}

/** Yes/No question. Only an explicit "y"/"yes"/"s"/"sim" counts as yes unless defaultYes. */
export async function confirm(question, defaultYes = false) {
  const suffix = defaultYes ? c.dim('[Y/n]') : c.dim('[y/N]');
  const answer = (await ask(`${question} ${suffix}`)).toLowerCase();
  if (!answer) return defaultYes;
  return ['y', 'yes', 's', 'sim'].includes(answer);
}

/**
 * Numbered choice. `options` = [{ label, hint? }]. Returns the 0-based index.
 * Re-asks on invalid input; Enter selects `defaultIndex`.
 */
export async function choose(question, options, defaultIndex = options.length - 1) {
  log(`  ${c.bold('?')} ${question}`);
  options.forEach((o, i) => {
    log(`    ${c.bold(String(i + 1) + ')')} ${o.label}`);
    if (o.hint) log(`       ${c.dim(o.hint)}`);
  });
  for (;;) {
    const answer = await ask(`Choose 1-${options.length} ${c.dim(`[${defaultIndex + 1}]`)}:`);
    if (!answer) return defaultIndex;
    const n = Number(answer);
    if (Number.isInteger(n) && n >= 1 && n <= options.length) return n - 1;
    warn(`Please type a number between 1 and ${options.length}.`);
  }
}
