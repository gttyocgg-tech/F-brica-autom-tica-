/**
 * Viewer token for a hosted (remote) service. Open the app once with `?token=<viewer token>`
 * (e.g. from the QR/link you saved on the phone): the token is stored in this browser and
 * removed from the address bar. Without a token nothing changes (local loopback use).
 */
const KEY = 'agent-office-3d:view-token';

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadViewToken(): string | null {
  try {
    return safeStorage()?.getItem(KEY) || null;
  } catch {
    return null;
  }
}

/** Reads `?token=` from the URL, stores it and cleans the address bar. Safe to call at startup. */
export function captureViewTokenFromUrl(): void {
  try {
    const url = new URL(window.location.href);
    const token = url.searchParams.get('token');
    if (!token) return;
    safeStorage()?.setItem(KEY, token);
    url.searchParams.delete('token');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  } catch {
    // ignore: the app still works without a stored token
  }
}
