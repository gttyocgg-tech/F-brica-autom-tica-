/**
 * Diagnostic switches for GPU-specific rendering glitches, read from the page URL:
 *   ?dbg=noaa      MSAA off
 *   ?dbg=flat      floor drawn unlit (MeshBasicMaterial)
 *   ?dbg=nofloor   floor hidden
 * Several can be combined with commas. Nothing changes without the parameter.
 */
function read(): Set<string> {
  try {
    const raw = new URLSearchParams(window.location.search).get('dbg') ?? '';
    return new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
  } catch {
    return new Set();
  }
}

export const DBG: ReadonlySet<string> = typeof window === 'undefined' ? new Set<string>() : read();
