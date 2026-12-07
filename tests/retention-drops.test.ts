// ============================================================
// tests/retention-drops.test.ts
// ============================================================
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';
});
import { detectDrops } from '../server/factory/retention.ts';

/** Curva sintética: 100 pontos de 0 a 1 de ratio de tempo. */
function curva(_duracao: number, valor: (t: number) => number): [number, number, number][] {
  return Array.from({ length: 100 }, (_, i) => {
    const t = i / 99;
    return [t, valor(t), 0] as [number, number, number];
  });
}

describe('detectDrops', () => {
  it('não marca nada em curva plana', () => {
    expect(detectDrops(curva(600, () => 0.8), 600)).toEqual([]);
  });

  it('marca o penhasco no segundo correto', () => {
    const rows = curva(600, (t) => (t < 0.4 ? 0.9 : t < 0.41 ? 0.55 : 0.5));
    const d = detectDrops(rows, 600);
    expect(d).toHaveLength(1);
    expect(d[0].atSec).toBeGreaterThanOrEqual(235);
    expect(d[0].atSec).toBeLessThanOrEqual(250);
    expect(d[0].slope).toBeLessThan(-0.12);
  });

  it('ignora queda suave abaixo do limiar', () => {
    const rows = curva(600, (t) => Math.max(0.2, 0.9 - t * 0.35));
    expect(detectDrops(rows, 600)).toEqual([]);
  });

  it('ignora queda que parte de retenção baixa', () => {
    const rows = curva(600, (t) => (t < 0.9 ? 0.2 : 0.02));
    expect(detectDrops(rows, 600)).toEqual([]);
  });

  it('suprime quedas vizinhas e mantém a mais íngreme', () => {
    const rows = curva(600, (t) => {
      if (t >= 0.30 && t < 0.31) return 0.80;
      if (t >= 0.31 && t < 0.32) return 0.62;
      if (t >= 0.32 && t < 0.33) return 0.20;
      if (t < 0.30) return 0.90;
      return 0.18;
    });
    const d = detectDrops(rows, 600);
    expect(d).toHaveLength(1);
    expect(d[0].atSec).toBeGreaterThanOrEqual(180);
    expect(d[0].atSec).toBeLessThanOrEqual(200);
  });

  it('respeita maxDrops', () => {
    const rows = curva(600, (t) => {
      if (t < 0.2) return 0.95;
      if (t < 0.4) return 0.7;
      if (t < 0.6) return 0.45;
      return 0.2;
    });
    expect(detectDrops(rows, 600, { maxDrops: 2 })).toHaveLength(2);
    expect(detectDrops(rows, 600)).toHaveLength(3);
  });

  it('trata entradas degeneradas', () => {
    expect(detectDrops([], 600)).toEqual([]);
    expect(detectDrops([[0.1, 0.9, 0]], 600)).toEqual([]);
    expect(detectDrops(curva(600, () => 0.9), 0)).toEqual([]);
  });

  it('devolve ordenado por tempo', () => {
    const rows = curva(600, (t) => {
      if (t < 0.15) return 0.95;
      if (t < 0.3) return 0.7;
      if (t < 0.45) return 0.45;
      return 0.2;
    });
    const d = detectDrops(rows, 600);
    expect(d.map((x) => x.atSec)).toEqual([...d.map((x) => x.atSec)].sort((a, b) => a - b));
  });
});