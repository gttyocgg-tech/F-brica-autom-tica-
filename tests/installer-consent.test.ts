// installHooks/uninstallHooks in-process with a fake interactive prompt, to check that
// changes made to the settings file WHILE the consent prompt is open are kept
// (Claude Code may add e.g. a permissions.allow rule meanwhile). Temp dirs only.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isolateHome, makeTempDir } from './helpers/tmp.ts';

const prompt = vi.hoisted(() => ({ onConfirm: (): void => {} }));

vi.mock('../scripts/lib/ui.mjs', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const quiet = () => {};
  return {
    ...real,
    log: quiet,
    ok: quiet,
    warn: quiet,
    fail: quiet,
    info: quiet,
    hint: quiet,
    isInteractive: () => true,
    confirm: async () => {
      prompt.onConfirm();
      return true;
    },
  };
});

const { installHooks, uninstallHooks } = await import('../scripts/hooks.mjs');
const { countAgentOfficeHooks } = await import('../scripts/lib/claude-settings.mjs');

let restore: () => void;
let project: { dir: string; cleanup: () => void };
let file: string;

beforeEach(() => {
  restore = isolateHome().restore;
  project = makeTempDir('ao3d-consent-');
  file = path.join(project.dir, '.claude', 'settings.local.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ permissions: { allow: ['Read'] } }, null, 2));
  prompt.onConfirm = () => {};
});

afterEach(() => {
  restore();
  project.cleanup();
});

function readJson() {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function addAllowRuleMeanwhile() {
  prompt.onConfirm = () => {
    const s = readJson();
    s.permissions.allow.push('Bash(npm test:*)');
    fs.writeFileSync(file, JSON.stringify(s, null, 2));
  };
}

describe('consent prompt does not cause lost updates', () => {
  it('install keeps a permission rule added while the prompt was open', async () => {
    addAllowRuleMeanwhile();
    const r = await installHooks({ scope: 'project', project: project.dir, checkClaude: false });
    expect(r.status).toBe('installed');
    const s = readJson();
    expect(s.permissions.allow).toEqual(['Read', 'Bash(npm test:*)']);
    expect(countAgentOfficeHooks(s)).toBeGreaterThan(0);
  });

  it('uninstall keeps a permission rule added while the prompt was open', async () => {
    await installHooks({ scope: 'project', project: project.dir, checkClaude: false });
    addAllowRuleMeanwhile();
    const r = await uninstallHooks({ scope: 'project', project: project.dir });
    expect(r.removedFrom).toHaveLength(1);
    expect(readJson()).toEqual({ permissions: { allow: ['Read', 'Bash(npm test:*)'] } });
  });
});
