import { describe, expect, it } from 'vitest';
import { agentPlace, POP_H, POP_MIN_H, POP_W } from './agent-place.ts';

const whole = (p: { x: number; y: number; height: number }, w: number, h: number) =>
  p.x >= 0 && p.y >= 0 && p.x + POP_W <= w && p.y + p.height <= h;

describe('agent pop-up place', () => {
  it('opens where the mockup has it', () => {
    expect(agentPlace(null, 1600, 1000)).toEqual({ x: 1060, y: 168, height: POP_H });
    expect(agentPlace(null, 1280, 720)).toEqual({ x: 740, y: 60, height: POP_H });
  });

  it('keeps a place that fits', () => {
    expect(agentPlace({ x: 760, y: 268 }, 1600, 1000)).toEqual({ x: 760, y: 268, height: POP_H });
  });

  it('moves in when the window is made smaller (the audit: 1440x900 → 1280x720)', () => {
    const p = agentPlace({ x: 900, y: 168 }, 1280, 720);
    expect(whole(p, 1280, 720)).toBe(true);
    expect(p.y).toBe(168);
  });

  it('never leaves the window, whatever a drag asks for', () => {
    for (const [x, y] of [
      [-500, -500],
      [5000, 5000],
      [1270, 10],
      [10, 715],
    ]) {
      const p = agentPlace({ x: x!, y: y! }, 1280, 720);
      expect(whole(p, 1280, 720)).toBe(true);
      expect(p.height).toBeGreaterThanOrEqual(POP_MIN_H);
    }
  });
});
