import { describe, expect, it } from 'vitest';
import { NavGrid } from '../nav/grid.ts';
import { Crowd, type CrowdAgent } from './crowd.ts';

const grid = new NavGrid();
const ANIM = { animate: true, speed: 1 };
const run = (c: Crowd, seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 30) c.update(1 / 30, ANIM);
};
const a = (key: string, state: CrowdAgent['state'], deskIndex: number): CrowdAgent => ({ key, state, deskIndex });

describe('Crowd removal (regression: ghosts left at the door)', () => {
  it('removes disconnected agents that were already parked at the exit when they disappear from the store', () => {
    const crowd = new Crowd(grid);
    run(crowd, 2);
    const keys = ['m', 's1', 's2', 's3', 's4', 's5'];
    crowd.sync(keys.map((k, i) => a(k, 'working', i)));
    run(crowd, 40);
    crowd.sync(keys.map((k, i) => a(k, 'disconnected', i)));
    run(crowd, 40);
    crowd.sync([]);
    run(crowd, 40);
    expect(crowd.list().map((s) => `${s.key}:${s.phase}`)).toEqual([]);
  });

  it('removes agents dropped while snapped (page opened with disconnected agents)', () => {
    const crowd = new Crowd(grid);
    crowd.sync([a('x', 'disconnected', 0), a('y', 'disconnected', 1)]);
    run(crowd, 3);
    crowd.sync([]);
    run(crowd, 40);
    expect(crowd.list().length).toBe(0);
  });
});
