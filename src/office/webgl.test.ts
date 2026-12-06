// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectWebGL, resetWebGLDetection } from './webgl.ts';

afterEach(() => {
  vi.restoreAllMocks();
  resetWebGLDetection();
});

describe('detectWebGL', () => {
  it('releases the probe context and caches the answer', () => {
    const loseContext = vi.fn();
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(((type: string) =>
        type === 'webgl2' ? { getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext } : null) } : null) as never);

    expect(detectWebGL()).toBe(true);
    expect(loseContext).toHaveBeenCalledTimes(1);
    expect(detectWebGL()).toBe(true);
    expect(getContext).toHaveBeenCalledTimes(1);
  });

  it('returns false without WebGL', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    expect(detectWebGL()).toBe(false);
  });

  it('returns false when the probe throws', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(detectWebGL()).toBe(false);
  });
});
