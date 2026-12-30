import { describe, expect, it } from 'vitest';
import type { Song } from '../../../core/src/model/types.ts';
import { LANE_H, rowAt, rowOf, slotAt, slotTop, songRows, type Rows } from './rows.ts';

const song = (ids: string[]) => ({ tracks: ids.map((id) => ({ id })) }) as unknown as Song;
const five = songRows(song(['a', 'b', 'c', 'd', 'e']));
const none = songRows(song([]));

describe('the rows of a song', () => {
  it('has one for every track, one under the other', () => {
    expect(five.list.map((r) => r.top)).toEqual([0, 85, 170, 255, 340]);
    expect(five.list.map((r) => r.index)).toEqual([0, 1, 2, 3, 4]);
    expect(five.list.every((r) => r.height === LANE_H)).toBe(true);
    expect(five.height).toBe(5 * LANE_H);
    expect(none).toEqual({ list: [], height: 0 });
  });

  it('finds the one under the pointer, and beside the list the nearest', () => {
    expect(rowAt(five, 0)).toBe(0);
    expect(rowAt(five, 84)).toBe(0);
    expect(rowAt(five, 85)).toBe(1);
    expect(rowAt(five, 9999)).toBe(4);
    expect(rowAt(five, -20)).toBe(0);
    expect(rowAt(none, 10)).toBe(-1);
  });

  it('finds the gap that a row would be dropped into', () => {
    expect(slotAt(five, 10)).toBe(0);
    expect(slotAt(five, 50)).toBe(1);
    expect(slotAt(five, 300)).toBe(4);
    expect(slotAt(five, 1000)).toBe(5);
    expect(slotAt(five, -40)).toBe(0);
    expect(slotAt(none, 10)).toBe(0);
    expect([0, 4, 5].map((slot) => slotTop(five, slot))).toEqual([0, 340, 425]);
  });

  it('finds the one that shows a track', () => {
    expect(rowOf(five, 'c')?.top).toBe(170);
    expect(rowOf(five, 'gone')).toBeNull();
    expect(rowOf(five, null)).toBeNull();
  });

  it('works with rows of different heights', () => {
    const mixed: Rows = {
      list: [
        { trackIds: ['a', 'b'], index: 0, top: 0, height: 44 },
        { trackIds: ['c'], index: 2, top: 44, height: 85 },
      ],
      height: 129,
    };
    expect([43, 44, 128, 500].map((y) => rowAt(mixed, y))).toEqual([0, 1, 1, 1]);
    expect([21, 22, 86, 87].map((y) => slotAt(mixed, y))).toEqual([0, 1, 1, 2]);
    expect([0, 1, 2].map((slot) => slotTop(mixed, slot))).toEqual([0, 44, 129]);
    expect(rowOf(mixed, 'b')?.index).toBe(0);
  });
});
