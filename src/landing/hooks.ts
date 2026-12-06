/** Small hooks used by the landing page. */
import { useCallback, useEffect, useState, useSyncExternalStore, type RefObject } from 'react';

/**
 * True while the element is within `rootMargin` of the viewport.
 * When IntersectionObserver is unavailable it returns `fallback`.
 */
export function useNearViewport(
  ref: RefObject<Element | null>,
  { rootMargin = '0px', once = false, fallback = false }: { rootMargin?: string; once?: boolean; fallback?: boolean } = {},
): boolean {
  const [near, setNear] = useState(() => (typeof IntersectionObserver === 'undefined' ? fallback : false));

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((e) => e.isIntersecting);
        setNear(visible);
        if (visible && once) observer.disconnect();
      },
      { rootMargin },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, rootMargin, once]);

  return near;
}

/**
 * Follows `active`, but stays true for `releaseMs` after it turns false.
 * Avoids tearing down / recreating a WebGL context when the user scrolls back and forth.
 */
export function useHeldTrue(active: boolean, releaseMs: number): boolean {
  const [held, setHeld] = useState(active);
  useEffect(() => {
    if (active) {
      setHeld(true);
      return;
    }
    const id = window.setTimeout(() => setHeld(false), releaseMs);
    return () => window.clearTimeout(id);
  }, [active, releaseMs]);
  return active || held;
}

/** Reactive prefers-reduced-motion. */
export function usePrefersReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)';
  const subscribe = useCallback((cb: () => void) => {
    if (typeof window === 'undefined' || !window.matchMedia) return () => {};
    const mql = window.matchMedia(query);
    mql.addEventListener?.('change', cb);
    return () => mql.removeEventListener?.('change', cb);
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => (typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(query).matches),
    () => false,
  );
}

/** Best-effort WebGL capability check (no context is kept alive). */
export function detectWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}
