/**
 * Global keyboard shortcuts for the office:
 *   [ sidebar · R reset · +/- zoom · Q/E rotate · arrows pan · F fullscreen · Esc close/deselect
 * Ignored while typing in form fields or when a modifier key is held. Arrow keys are left
 * to focused lists, radio groups and scroll areas outside the office canvas.
 */
import { useEffect, useRef } from 'react';
import { useOfficeStore, type CameraCommandType } from '../state/store.ts';
import { isTypingTarget } from './hooks.ts';

export interface ShortcutHandlers {
  toggleSidebar: () => void;
  toggleFullscreen: () => void;
  onEscape: () => void;
}

const CAMERA_KEYS: Record<string, CameraCommandType> = {
  r: 'reset',
  '+': 'zoomIn',
  '=': 'zoomIn',
  '-': 'zoomOut',
  _: 'zoomOut',
  q: 'rotateLeft',
  e: 'rotateRight',
  ArrowLeft: 'panLeft',
  ArrowRight: 'panRight',
  ArrowUp: 'panUp',
  ArrowDown: 'panDown',
};

const ARROW_ACTIONS = new Set<string>(['panLeft', 'panRight', 'panUp', 'panDown']);

/** Widgets and regions that use the arrow keys themselves (selection, scrolling). */
const ARROW_OWNERS = '[role="radiogroup"],[role="tablist"],[role="tabpanel"],[role="listbox"],[role="menu"],[role="dialog"],[role="alertdialog"],section';

/**
 * Arrow keys pan the camera only when focus is on the page itself or inside the office
 * area (canvas, camera controls). Anywhere else (sidebar lists, detail panel, radio groups,
 * dialogs) they keep their default action, e.g. scrolling. Exported for tests.
 */
export function arrowKeysPanCamera(target: EventTarget | null): boolean {
  const el = target as Element | null;
  if (!el || typeof el.closest !== 'function') return true; // window / document
  if (el === document.body || el === document.documentElement) return true;
  return el.closest('main') !== null && el.closest(ARROW_OWNERS) === null;
}

/** Map a keyboard event to an action name (exported for tests). */
export function shortcutFor(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>): CameraCommandType | 'sidebar' | 'fullscreen' | 'escape' | null {
  if (e.key === 'Escape') return 'escape';
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.key === '[') return 'sidebar';
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === 'f') return 'fullscreen';
  return CAMERA_KEYS[k] ?? null;
}

export function useKeyboardShortcuts(handlers: ShortcutHandlers): void {
  const ref = useRef(handlers);
  useEffect(() => {
    ref.current = handlers;
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const action = shortcutFor(e);
      if (!action) return;
      if (action === 'escape') {
        // Let native controls (e.g. an open <select>) handle Esc themselves.
        if (isTypingTarget(e.target) && (e.target as HTMLElement).tagName !== 'INPUT') return;
        ref.current.onEscape();
        return;
      }
      if (isTypingTarget(e.target)) return;
      if (ARROW_ACTIONS.has(action) && !arrowKeysPanCamera(e.target)) return;
      e.preventDefault();
      if (action === 'sidebar') ref.current.toggleSidebar();
      else if (action === 'fullscreen') ref.current.toggleFullscreen();
      else useOfficeStore.getState().camera(action);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
