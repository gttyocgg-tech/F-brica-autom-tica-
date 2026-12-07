import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActivityEntry, AgentSnapshot, AgentState, OfficeSnapshot } from '../../shared/protocol.ts';
import { DemoSimulator, DEMO_PROFILES, mulberry32, type DemoSink } from './demo.ts';

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);

function recordingSink() {
  const agents = new Map<string, AgentSnapshot>();
  const activity: ActivityEntry[] = [];
  const sink: DemoSink = {
    applySnapshot: (s: OfficeSnapshot) => {
      agents.clear();
      for (const a of s.agents) agents.set(a.key, a);
    },
    upsertAgent: (a) => agents.set(a.key, a),
    removeAgent: (k) => agents.delete(k),
    pushActivity: (e) => activity.unshift(e),
  };
  return { sink, agents, activity };
}

function mains(sim: DemoSimulator): AgentSnapshot[] {
  return sim.engine.snapshot().agents.filter((a) => a.kind === 'main');
}

afterEach(() => {
  vi.useRealTimers();
});

describe('DemoSimulator', () => {
  it('shows exactly three simulated main agents within a second', () => {
    const sim = new DemoSimulator({ startTime: T0 });
    sim.step(1000);
    const m = mains(sim);
    expect(m).toHaveLength(3);
    expect(m.map((a) => a.sessionId).sort()).toEqual(['demo-backend', 'demo-frontend', 'demo-qa']);
    expect(m.map((a) => a.name).sort()).toEqual(['Backend Developer', 'Frontend Developer', 'QA Tester']);
    for (const a of m) {
      expect(a.simulated).toBe(true);
      expect(a.provider).toBe('demo');
    }
    // Project filter is demonstrable: two projects.
    expect(new Set(m.map((a) => a.projectName))).toEqual(new Set(['demo-shop', 'demo-api']));
    sim.dispose();
  });

  it('keeps exactly three main agents and marks every event simulated over a long run', () => {
    const { sink, agents, activity } = recordingSink();
    const sim = new DemoSimulator({ startTime: T0, sink });
    for (let i = 0; i < 20 * 60; i++) {
      sim.step(1000);
      expect(mains(sim)).toHaveLength(3);
    }
    expect([...agents.values()].filter((a) => a.kind === 'main')).toHaveLength(3);
    expect(activity.length).toBeGreaterThan(50);
    expect(activity.every((e) => e.simulated === true)).toBe(true);
    expect([...agents.values()].every((a) => a.simulated)).toBe(true);
    sim.dispose();
  });

  it('cycles through working, waiting, done and available', () => {
    const sim = new DemoSimulator({ startTime: T0 });
    const seen = new Map<string, Set<AgentState>>();
    for (let i = 0; i < 4 * 60 * 2; i++) {
      sim.step(500);
      for (const a of mains(sim)) {
        const s = seen.get(a.sessionId) ?? new Set<AgentState>();
        s.add(a.state);
        seen.set(a.sessionId, s);
      }
    }
    for (const p of DEMO_PROFILES) {
      const states = seen.get(p.sessionId)!;
      expect(states.has('working')).toBe(true);
      expect(states.has('done')).toBe(true);
      expect(states.has('available')).toBe(true);
    }
    const all = new Set([...seen.values()].flatMap((s) => [...s]));
    expect(all.has('waiting')).toBe(true);
    sim.dispose();
  });

  it('spawns Explore subagents, simulates QA tool failures and recovers from turn errors', () => {
    const sim = new DemoSimulator({ startTime: T0, seed: 7 });
    let sawSubagent = false;
    let sawQaFailure = false;
    let sawTurnError = false;
    let recovered = false;
    let erroredSession: string | null = null;
    for (let i = 0; i < 60 * 60; i++) {
      sim.step(1000);
      const snap = sim.engine.snapshot();
      for (const a of snap.agents) {
        if (a.kind === 'subagent') {
          sawSubagent = true;
          expect(a.parentKey).toBe('demo:demo-backend');
          expect(a.role).toBe('Explore');
        }
        if (a.sessionId === 'demo-qa' && a.kind === 'main' && a.errorCount > 0 && a.lastError?.tool === 'Bash') sawQaFailure = true;
        if (a.kind === 'main' && a.state === 'error') {
          sawTurnError = true;
          erroredSession = a.sessionId;
        } else if (a.kind === 'main' && erroredSession === a.sessionId && a.state === 'working') {
          recovered = true;
        }
      }
      if (sawSubagent && sawQaFailure && recovered) break;
    }
    expect(sawSubagent).toBe(true);
    expect(sawQaFailure).toBe(true);
    expect(sawTurnError).toBe(true);
    expect(recovered).toBe(true);
    sim.dispose();
  });

  it('is deterministic for a given seed', () => {
    const run = () => {
      const sim = new DemoSimulator({ startTime: T0, seed: 42 });
      sim.step(90_000);
      const out = sim.engine.snapshot().activity.map((e) => `${e.ts}:${e.agentKey}:${e.kind}`);
      sim.dispose();
      return out;
    };
    expect(run()).toEqual(run());
  });

  it('drives itself from wall-clock timers and cleans them up', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const { sink, agents } = recordingSink();
    const sim = new DemoSimulator({ sink });
    sim.start();
    vi.advanceTimersByTime(1000);
    expect([...agents.values()].filter((a) => a.kind === 'main')).toHaveLength(3);
    const before = [...agents.values()].map((a) => `${a.state}:${a.toolCount}`).join();
    vi.advanceTimersByTime(30_000);
    const after = [...agents.values()].map((a) => `${a.state}:${a.toolCount}`).join();
    expect(after).not.toEqual(before);
    sim.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the virtual clock aligned with wall time when ticks fire late', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const sim = new DemoSimulator();
    sim.start();
    for (let i = 0; i < 20; i++) {
      // Each tick arrives late (throttled tab / long frame), but under the catch-up limit.
      vi.setSystemTime(Date.now() + 700);
      vi.advanceTimersByTime(500);
    }
    expect(sim.now).toBe(Date.now());
    sim.dispose();
  });

  it('pauses (instead of resetting) the story after a long freeze', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const { sink, agents } = recordingSink();
    const sim = new DemoSimulator({ sink });
    sim.start();
    vi.advanceTimersByTime(5_000);
    const before = [...agents.values()].filter((a) => a.kind === 'main');
    expect(before).toHaveLength(3);
    const removed: string[] = [];
    const removeAgent = sink.removeAgent;
    sink.removeAgent = (k) => {
      removed.push(k);
      removeAgent(k);
    };
    // Laptop sleep / frozen tab for 4 hours (longer than the engine's default inactivity removal).
    vi.setSystemTime(Date.now() + 4 * 60 * 60_000);
    vi.advanceTimersByTime(500);
    expect(removed.filter((k) => before.some((a) => a.key === k))).toEqual([]);
    const after = [...agents.values()].filter((a) => a.kind === 'main');
    expect(after.map((a) => `${a.key}:${a.deskIndex}:${a.color}`).sort()).toEqual(before.map((a) => `${a.key}:${a.deskIndex}:${a.color}`).sort());
    expect(sim.now).toBe(Date.now());
    sim.dispose();
  });

  it('mulberry32 is seeded and uniform-ish', () => {
    const a = mulberry32(1);
    const b = mulberry32(1);
    const xs = Array.from({ length: 1000 }, () => a());
    expect(xs).toEqual(Array.from({ length: 1000 }, () => b()));
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
    expect(mean).toBeGreaterThan(0.4);
    expect(mean).toBeLessThan(0.6);
  });

  it('workOnly: agents leave through the door after working and come back for the next job', () => {
    const sim = new DemoSimulator({ startTime: T0, workOnly: true });
    let leftOnce = false;
    let returned = false;
    let wasPresent = false;
    for (let i = 0; i < 6 * 60 * 2; i++) {
      sim.step(500);
      const present = mains(sim).length === 3;
      if (present) wasPresent = true;
      if (wasPresent && mains(sim).length < 3) leftOnce = true;
      if (leftOnce && present) returned = true;
    }
    expect(leftOnce).toBe(true);
    expect(returned).toBe(true);
    sim.dispose();
  });
});
