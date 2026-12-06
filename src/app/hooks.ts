/** Small React hooks used by the app shell. */
import { useCallback, useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { useOfficeStore, type ConnectionInfo } from '../state/store.ts';

/** Current time, refreshed every `intervalMs` (for relative times and countdowns). */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** Reactive CSS media query. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      if (typeof window === 'undefined' || !window.matchMedia) return () => {};
      const mql = window.matchMedia(query);
      mql.addEventListener('change', cb);
      return () => mql.removeEventListener('change', cb);
    },
    [query],
  );
  const get = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false);
  return useSyncExternalStore(subscribe, get, () => false);
}

/** Fullscreen API state, kept in sync with Esc / browser UI exits. */
export function useFullscreen() {
  const supported = typeof document !== 'undefined' && !!document.fullscreenEnabled;
  const subscribe = useCallback((cb: () => void) => {
    document.addEventListener('fullscreenchange', cb);
    return () => document.removeEventListener('fullscreenchange', cb);
  }, []);
  const active = useSyncExternalStore(
    subscribe,
    () => !!document.fullscreenElement,
    () => false,
  );
  const toggle = useCallback(() => {
    if (!document.fullscreenEnabled) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void document.documentElement.requestFullscreen().catch(() => {});
  }, []);
  return { supported, active, toggle };
}

/** Close a popover when clicking/tapping outside of the given elements. */
export function useOutsideClick(refs: RefObject<HTMLElement | null>[], open: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && refs.some((r) => r.current?.contains(target))) return;
      onClose();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
    // refs are stable RefObjects
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, onClose]);
}

/**
 * Give focus back to whatever had it before a popover / drawer / panel opened. The element
 * focused when `active` turns true is remembered; when `active` turns false (or the component
 * unmounts) it is focused again, but only if focus was lost (it is on <body> or on an element
 * that is gone), so a deliberate move elsewhere is never undone. Declare it before any effect
 * that moves focus into the opened element.
 */
export function useRestoreFocus(active: boolean): void {
  useEffect(() => {
    if (!active || typeof document === 'undefined') return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      const current = document.activeElement;
      if (current && current !== document.body && current.isConnected) return;
      if (previous && previous !== document.body && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [active]);
}

/**
 * Keep Tab / Shift+Tab inside `container` (for modal drawers). Use as an onKeyDown handler on
 * the container element.
 */
export function trapTabKey(e: { key: string; shiftKey: boolean; preventDefault: () => void }, container: HTMLElement | null): void {
  if (e.key !== 'Tab' || !container) return;
  const items = [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.hasAttribute('disabled') && el.tabIndex >= 0);
  if (items.length === 0) {
    e.preventDefault();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !container.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || !container.contains(active))) {
    e.preventDefault();
    first.focus();
  }
}

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';

/** True when keyboard shortcuts must not fire (typing in a field, using a select/slider...). */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

/**
 * Live mode, agents on screen, but the connection to the local service is not open:
 * what is shown is the last known state, not live data (exported for tests).
 */
export function isStaleLive(connection: Pick<ConnectionInfo, 'mode' | 'status'>, agentCount: number): boolean {
  return connection.mode === 'live' && connection.status !== 'open' && agentCount > 0;
}

/** Reactive version of {@link isStaleLive} bound to the global store. */
export function useStaleLive(): boolean {
  return useOfficeStore((s) => isStaleLive(s.connection, Object.keys(s.agents).length));
}
