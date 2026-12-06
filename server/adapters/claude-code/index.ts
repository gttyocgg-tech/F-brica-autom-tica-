import type { ProviderAdapter } from '../types.ts';
import { normalizeClaudeCode } from './normalize.ts';

export { CLAUDE_EVENT_MAP, normalizeClaudeCode } from './normalize.ts';

/** Claude Code adapter: hook events posted by integrations/claude-code/hook.mjs. */
export const claudeCodeAdapter: ProviderAdapter = {
  id: 'claude-code',
  displayName: 'Claude Code',
  implemented: true,
  normalize: normalizeClaudeCode,
};
