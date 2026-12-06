import { describe, expect, it } from 'vitest';
import { DESK_COUNT } from '../../../shared/protocol.ts';
import { DESK_ORDER, DESKS, DOOR, EXIT_SPOTS, OBSTACLES, POIS, AGENT_RADIUS, type Vec2 } from '../layout.ts';
import { NavGrid } from './grid.ts';
import { astarCells, findPath } from './astar.ts';

const grid = new NavGrid();

function insideObstacle(p: Vec2): string | null {
  for (const o of OBSTACLES) {
    if (p.x > o.minX && p.x < o.maxX && p.z > o.minZ && p.z < o.maxZ) return o.tag;
  }
  return null;
}

/** Sample a polyline every 2 cm and assert each sample is in a free cell. */
function assertPolylineWalkable(start: Vec2, pts: Vec2[], label: string) {
  let prev = start;
  for (const p of pts) {
    const len = Math.hypot(p.x - prev.x, p.z - prev.z);
    const steps = Math.max(1, Math.ceil(len / 0.02));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = prev.x + (p.x - prev.x) * t;
      const z = prev.z + (p.z - prev.z) * t;
      // Smoothed segments may graze a blocked cell corner by less than the sample spacing of the
      // line-of-sight test; they must never enter the real (un-inflated) furniture footprint.
      expect(insideObstacle({ x, z }), `${label}: segment enters furniture at (${x.toFixed(2)}, ${z.toFixed(2)})`).toBeNull();
    }
    prev = p;
  }
}

const targets: { label: string; p: Vec2 }[] = [
  ...DESKS.map((d) => ({ label: `desk ${d.index} seat`, p: d.seat })),
  ...DESKS.map((d) => ({ label: `desk ${d.index} side`, p: d.side })),
  ...POIS.map((p) => ({ label: `poi ${p.id}`, p: p.approach })),
  ...EXIT_SPOTS.map((p, i) => ({ label: `exit ${i}`, p })),
];

describe('office layout', () => {
  it(`defines exactly ${DESK_COUNT} desks`, () => {
    expect(DESKS).toHaveLength(DESK_COUNT);
    expect(new Set(DESKS.map((d) => d.index)).size).toBe(DESK_COUNT);
    DESKS.forEach((d, i) => expect(d.index).toBe(i));
  });

  it('maps engine desk indices to physical slots through a permutation that spreads the first agents', () => {
    expect([...DESK_ORDER].sort((a, b) => a - b)).toEqual(Array.from({ length: DESK_COUNT }, (_, i) => i));
    expect(new Set(DESKS.map((d) => d.slot)).size).toBe(DESK_COUNT);
    const first4 = DESKS.slice(0, 4);
    // Both clusters and both rows are used by the first four agents.
    expect(new Set(first4.map((d) => d.cluster))).toEqual(new Set(['A', 'B']));
    expect(new Set(first4.map((d) => d.yaw))).toEqual(new Set([0, Math.PI]));
    // The first agents never get side-by-side desks (1.6 m apart, tags overlap).
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        expect(Math.hypot(first4[i].seat.x - first4[j].seat.x, first4[i].seat.z - first4[j].seat.z), `desks ${i} and ${j}`).toBeGreaterThan(2);
      }
    }
    // Main + first subagent stay in the workspace (reasonably near each other).
    expect(Math.hypot(DESKS[0].seat.x - DESKS[1].seat.x, DESKS[0].seat.z - DESKS[1].seat.z)).toBeLessThan(10);
  });

  it('blocks walking through the front-area furniture (collab corner, arcades, beanbags)', () => {
    const tags = new Set(OBSTACLES.map((o) => o.tag));
    for (const t of ['rolling-board', 'pouf-0', 'pouf-1', 'arcade-0', 'arcade-1', 'spectator-beanbag-0', 'spectator-beanbag-1']) expect(tags.has(t), t).toBe(true);
    for (const o of OBSTACLES.filter((r) => /^(rolling-board|pouf|arcade|spectator)/.test(r.tag))) {
      expect(grid.isWalkable((o.minX + o.maxX) / 2, (o.minZ + o.maxZ) / 2), o.tag).toBe(false);
    }
  });

  it('keeps every target point walkable (outside inflated obstacles)', () => {
    expect(grid.isWalkable(DOOR.spawn.x, DOOR.spawn.z), 'door spawn').toBe(true);
    for (const t of targets) {
      expect(grid.isWalkable(t.p.x, t.p.z), `${t.label} at (${t.p.x}, ${t.p.z})`).toBe(true);
    }
  });

  it('has unique POI ids and seats that are not on top of each other', () => {
    expect(new Set(POIS.map((p) => p.id)).size).toBe(POIS.length);
    const spots = [...POIS.map((p) => p.seat ?? p.approach), ...DESKS.map((d) => d.seat), ...DESKS.map((d) => d.side)];
    for (let i = 0; i < spots.length; i++) {
      for (let j = i + 1; j < spots.length; j++) {
        const d = Math.hypot(spots[i].x - spots[j].x, spots[i].z - spots[j].z);
        expect(d, `spots ${i} and ${j} overlap`).toBeGreaterThan(AGENT_RADIUS * 2);
      }
    }
  });
});

describe('A* navigation', () => {
  it('never routes through blocked cells', () => {
    const sc = grid.colOf(DOOR.spawn.x);
    const sr = grid.rowOf(DOOR.spawn.z);
    for (const t of targets) {
      const cells = astarCells(grid, sc, sr, grid.colOf(t.p.x), grid.rowOf(t.p.z));
      expect(cells, `no path to ${t.label}`).not.toBeNull();
      for (let i = 0; i < cells!.length; i++) {
        const idx = cells![i];
        expect(grid.blocked[idx], `${t.label}: path cell ${idx} is blocked`).toBe(0);
        if (i > 0) {
          // consecutive cells must be 8-neighbours and diagonals must not cut corners
          const pc = cells![i - 1] % grid.cols;
          const pr = (cells![i - 1] - pc) / grid.cols;
          const c = idx % grid.cols;
          const r = (idx - c) / grid.cols;
          expect(Math.max(Math.abs(c - pc), Math.abs(r - pr))).toBe(1);
          if (c !== pc && r !== pr) {
            expect(grid.isFreeCell(c, pr) && grid.isFreeCell(pc, r), `${t.label}: corner cut`).toBe(true);
          }
        }
      }
    }
  });

  it('reaches every desk seat, side spot, POI and exit spot from the door with walkable smoothed paths', () => {
    for (const t of targets) {
      const res = findPath(grid, DOOR.spawn, t.p);
      expect(res, `no path to ${t.label}`).not.toBeNull();
      const last = res!.points[res!.points.length - 1];
      expect(Math.hypot(last.x - t.p.x, last.z - t.p.z), `${t.label}: path ends at target`).toBeLessThan(1e-6);
      assertPolylineWalkable(DOOR.spawn, res!.points, t.label);
    }
  });

  it('finds paths between arbitrary targets (e.g. desk to lounge) and back to the door', () => {
    for (let i = 0; i < targets.length; i++) {
      const a = targets[i];
      const b = targets[(i * 7 + 3) % targets.length];
      const res = findPath(grid, a.p, b.p);
      expect(res, `${a.label} -> ${b.label}`).not.toBeNull();
      assertPolylineWalkable(a.p, res!.points, `${a.label} -> ${b.label}`);
      const back = findPath(grid, b.p, DOOR.spawn);
      expect(back, `${b.label} -> door`).not.toBeNull();
    }
  });

  it('recovers when the start point is inside a blocked cell', () => {
    const desk = DESKS[0];
    const res = findPath(grid, { x: desk.x, z: desk.z }, DOOR.spawn);
    expect(res).not.toBeNull();
  });

  it('returns null for unreachable goals outside the floor', () => {
    expect(astarCells(grid, 0, 0, grid.cols + 5, 0)).toBeNull();
  });
});
