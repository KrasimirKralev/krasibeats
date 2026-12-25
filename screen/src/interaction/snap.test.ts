import { describe, expect, it } from 'vitest';
import { coarser, finer, floorToStep, gridStep, GRID_LABELS, snapBeat } from './snap.ts';

describe('snap', () => {
  it('has 1/32 to a bar, 1/16 being a quarter of a beat', () => {
    expect(GRID_LABELS[1]).toBe('1/16');
    expect(gridStep(0, [4, 4])).toBe(0.125);
    expect(gridStep(1, [4, 4])).toBe(0.25);
    expect(gridStep(3, [4, 4])).toBe(1);
    expect(gridStep(5, [4, 4])).toBe(4);
    expect(gridStep(5, [6, 8])).toBe(3);
  });

  it('goes finer and coarser within the list', () => {
    expect(finer(1)).toBe(0);
    expect(finer(0)).toBe(0);
    expect(coarser(1)).toBe(2);
    expect(coarser(5)).toBe(5);
  });

  it('snaps to the nearest step only when on', () => {
    expect(snapBeat(1.13, 0.25, true)).toBe(1.25);
    expect(snapBeat(1.12, 0.25, true)).toBe(1);
    expect(snapBeat(1.13, 0.25, false)).toBe(1.13);
    expect(floorToStep(7.99, 4)).toBe(4);
    expect(floorToStep(8, 4)).toBe(8);
  });
});
