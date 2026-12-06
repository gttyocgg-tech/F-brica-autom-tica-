import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface FixtureLine {
  offsetMs: number;
  payload: Record<string, unknown>;
}

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

/** Load a JSONL fixture of {offsetMs, payload} lines (real captured Claude Code hook payloads). */
export function loadHookFixture(name = 'claude-code-3-subagents.jsonl'): FixtureLine[] {
  return fs
    .readFileSync(path.join(FIXTURES, name), 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as FixtureLine);
}
