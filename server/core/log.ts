/**
 * Minimal logger. The service only ever logs event kinds, counts and short
 * status lines — never request bodies, prompts, paths, commands or tokens.
 */
export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
  /** Only printed with --verbose. */
  debug(msg: string): void;
}

export interface LoggerOptions {
  quiet?: boolean;
  verbose?: boolean;
}

function stamp(): string {
  return new Date().toISOString().slice(11, 19);
}

export function createLogger(opts: LoggerOptions = {}): Logger {
  const quiet = Boolean(opts.quiet);
  const verbose = Boolean(opts.verbose) && !quiet;
  return {
    info: (msg) => {
      if (!quiet) console.log(`[${stamp()}] ${msg}`);
    },
    warn: (msg) => {
      if (!quiet) console.warn(`[${stamp()}] warn: ${msg}`);
    },
    // Errors are printed even in quiet mode.
    error: (msg) => console.error(`[${stamp()}] error: ${msg}`),
    debug: (msg) => {
      if (verbose) console.log(`[${stamp()}] ${msg}`);
    },
  };
}

export const silentLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
};
