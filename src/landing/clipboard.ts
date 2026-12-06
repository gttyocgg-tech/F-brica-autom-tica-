/**
 * Copy text to the clipboard.
 * Uses the async Clipboard API when available (secure contexts: https, localhost,
 * 127.0.0.1) and falls back to a hidden <textarea> + execCommand('copy') otherwise.
 * Resolves to true when the copy most likely succeeded.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && (typeof window === 'undefined' || window.isSecureContext !== false)) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // permission denied or unsupported: try the legacy path below
  }
  return legacyCopy(text);
}

function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '0';
  area.style.opacity = '0';
  area.style.pointerEvents = 'none';
  const previousFocus = document.activeElement as HTMLElement | null;
  document.body.appendChild(area);
  try {
    area.select();
    area.setSelectionRange(0, text.length);
    return typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
  } catch {
    return false;
  } finally {
    area.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

/** Text that should be copied from a terminal snippet: drops prompts ("> ", "$ ") and comment-only lines. */
export function commandsFromLines(lines: readonly string[]): string {
  return lines
    .map((l) => l.replace(/^\s*(?:>|\$|PS>)\s+/, ''))
    .filter((l) => l.trim() !== '' && !/^\s*#/.test(l))
    .join('\n');
}
