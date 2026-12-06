// @vitest-environment jsdom
/**
 * OfficeCanvas wiring around the R3F <Canvas>: context-lost handling across canvas remounts,
 * accessible name, and the WebGL probe. R3F and the scene are mocked; the mock Canvas mimics
 * R3F 9 teardown, which calls gl.forceContextLoss() on the old canvas after React has
 * unmounted it, so 'webglcontextlost' fires on a detached canvas.
 */
import { act, useImperativeHandle, useInsertionEffect, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOfficeStore } from '../state/store.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TEARDOWN_MS = 10;

vi.mock('@react-three/fiber', () => ({
  Canvas: function MockCanvas({
    ref,
    children,
    onCreated,
    // Props R3F consumes itself (not spread onto the wrapper div).
    orthographic: _orthographic,
    dpr: _dpr,
    shadows: _shadows,
    frameloop: _frameloop,
    camera: _camera,
    gl: _gl,
    ...props
  }: {
    ref?: Ref<HTMLCanvasElement>;
    children?: ReactNode;
    onCreated?: (state: { gl: { setClearColor: () => void; domElement: HTMLCanvasElement } }) => void;
    [key: string]: unknown;
  }) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    // R3F forwards its ref this way (no deps).
    useImperativeHandle(ref, () => canvasRef.current as HTMLCanvasElement);
    useLayoutEffect(() => {
      onCreated?.({ gl: { setClearColor: () => {}, domElement: canvasRef.current! } });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // R3F releases the root from an insertion-effect cleanup; the renderer's context is
    // force-lost later, outside React's commit.
    useInsertionEffect(
      () => () => {
        const canvas = canvasRef.current;
        setTimeout(() => canvas?.dispatchEvent(new Event('webglcontextlost', { cancelable: true })), TEARDOWN_MS);
      },
      [],
    );
    return (
      <div {...(props as Record<string, unknown>)} data-testid="r3f-wrapper">
        <canvas ref={canvasRef} />
        {children}
      </div>
    );
  },
}));

const scene = vi.hoisted(() => ({ throws: false }));
vi.mock('./Scene.tsx', () => ({
  Scene: () => {
    if (scene.throws) throw new Error('scene crashed');
    return null;
  },
}));
vi.mock('./webgl.ts', () => ({ detectWebGL: () => true }));

const { default: OfficeCanvas } = await import('./OfficeCanvas.tsx');

let container: HTMLDivElement;
let root: Root;

const fallbackShown = () => container.querySelector('[role="alert"]') !== null;
const liveCanvas = () => container.querySelector('canvas');

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  useOfficeStore.getState().updateSettings({ locale: 'en', quality: 'high' });
  act(() => root.render(<OfficeCanvas variant="app" />));
});

afterEach(() => {
  act(() => root.unmount());
  act(() => vi.runAllTimers());
  container.remove();
  vi.useRealTimers();
});

describe('OfficeCanvas context loss', () => {
  it('shows the context-lost fallback when the live canvas loses its context', () => {
    const canvas = liveCanvas()!;
    const event = new Event('webglcontextlost', { cancelable: true });
    act(() => {
      canvas.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(fallbackShown()).toBe(true);
    expect(container.textContent).toContain('The graphics context was lost');
  });

  it('ignores the context loss of the old canvas after a graphics-quality change', () => {
    const before = liveCanvas();
    act(() => useOfficeStore.getState().updateSettings({ quality: 'low' }));
    expect(liveCanvas()).not.toBe(before);
    act(() => vi.advanceTimersByTime(TEARDOWN_MS * 2));
    expect(fallbackShown()).toBe(false);
    expect(liveCanvas()).not.toBeNull();
  });

  it('keeps the crash screen (not the context-lost one) after a scene crash', () => {
    // The error boundary unmounts the Canvas, whose teardown then force-loses the context.
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      scene.throws = true;
      act(() => root.render(<OfficeCanvas variant="preview" />));
      expect(container.textContent).toContain('The 3D office hit a problem');
      act(() => vi.advanceTimersByTime(TEARDOWN_MS * 2));
      expect(container.textContent).toContain('The 3D office hit a problem');
      expect(container.textContent).not.toContain('The graphics context was lost');
    } finally {
      scene.throws = false;
      err.mockRestore();
    }
  });

  it('ignores the context loss of the old canvas after Retry', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      scene.throws = true;
      act(() => root.render(<OfficeCanvas variant="preview" />));
      scene.throws = false;
      const retry = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Reload 3D view');
      expect(retry).toBeDefined();
      act(() => retry!.click());
      expect(liveCanvas()).not.toBeNull();
      act(() => vi.advanceTimersByTime(TEARDOWN_MS * 2));
      expect(fallbackShown()).toBe(false);
      expect(liveCanvas()).not.toBeNull();
    } finally {
      scene.throws = false;
      err.mockRestore();
    }
  });
});

describe('OfficeCanvas accessibility', () => {
  it('gives the 3D office an accessible name via role="img"', () => {
    const wrapper = container.querySelector('[data-testid="r3f-wrapper"]')!;
    expect(wrapper.getAttribute('role')).toBe('img');
    expect(wrapper.getAttribute('aria-label')).toBe('3D office with your agents');
  });
});
