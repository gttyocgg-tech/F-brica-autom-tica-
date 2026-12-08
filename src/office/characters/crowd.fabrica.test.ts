import { describe, expect, it } from 'vitest';
import { NavGrid } from '../nav/grid.ts';
import { Crowd, type CrowdAgent } from './crowd.ts';

const grid = new NavGrid();
const run = (crowd: Crowd, seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 30) crowd.update(1 / 30, { animate: true, speed: 1 });
};

describe('equipe da fábrica no escritório', () => {
  it('a equipe entra pela porta; quem começa a trabalhar troca de mesa com quem está parado e senta no PC', () => {
    const crowd = new Crowd(grid);
    run(crowd, 2);
    // 10 já sentados nas 10 mesas (parados) e 2 recém-chegados sem mesa
    const base: CrowdAgent[] = Array.from({ length: 10 }, (_, i) => ({ key: `m${i}`, state: 'available', deskIndex: i }));
    const novos: CrowdAgent[] = [{ key: 'rot', state: 'available', deskIndex: -1 }, { key: 'des', state: 'available', deskIndex: -1 }];
    crowd.sync([...base, ...novos]);
    expect(crowd.get('rot')!.phase).toBe('entering');
    run(crowd, 40);
    // o Roteirista começa a trabalhar: o motor tira a mesa 0 de m0 e dá para ele
    // (no ao vivo pode chegar primeiro "trabalhando sem mesa" e a mesa logo depois)
    crowd.sync([...base, { key: 'rot', state: 'working', deskIndex: -1 }, novos[1]]);
    run(crowd, 0.5);
    crowd.sync([{ ...base[0], deskIndex: -1 }, ...base.slice(1), { key: 'rot', state: 'working', deskIndex: 0 }, novos[1]]);
    run(crowd, 60);
    const r = crowd.get('rot')!;
    expect(r.seatedDesk).toBe(0);
    expect(r.activity).toBe('type');
    expect(crowd.get('m0')!.seatedDesk).toBe(-1);
  });
});
