import { describe, expect, it } from 'vitest';
import type { DrumNote } from '../../../core/src/model/types.ts';
import {
  barsOver,
  cellAt,
  cellMap,
  cellOf,
  columnByKey,
  columnCount,
  columnInSight,
  columnsBefore,
  drawnColumns,
  gridPage,
  notesInCell,
  playLineX,
  velocityFromDrag,
} from './drum-grid.ts';

const notes: DrumNote[] = [
  { id: 'n1', beat: 0, drum: 'kick', velocity: 100 },
  { id: 'n2', beat: 1.019, drum: 'snare', velocity: 90 },
  { id: 'n3', beat: 0.999, drum: 'snare', velocity: 110 },
  { id: 'n4', beat: 0.495, drum: 'hatClosed', velocity: 70 },
];

describe('drum grid', () => {
  it('counts columns for the clip length', () => {
    expect(columnCount(16, 0.25)).toBe(64);
    expect(columnCount(16, 0.125)).toBe(128);
    expect(columnCount(16, 0.5)).toBe(32);
    expect(columnCount(0.1, 0.25)).toBe(1);
  });

  it('draws the columns in sight and some beside them, the whole of a short clip', () => {
    // 4 bars, all in sight.
    expect(drawnColumns(0, 1300, 20, 64)).toEqual({ from: 0, to: 64 });
    // 279 bars of sixteenths, 1300 px of them in sight: a fixed number, wherever it is scrolled to.
    const cols = 279 * 16;
    expect(drawnColumns(0, 1300, 20, cols)).toEqual({ from: 0, to: 161 });
    expect(drawnColumns(2000 * 20, 1300, 20, cols)).toEqual({ from: 1920, to: 2129 });
    expect(drawnColumns(cols * 20 - 1300, 1300, 20, cols).to).toBe(cols);
    // Whatever is in sight is drawn, at every place it can be scrolled to.
    for (let left = 0; left < 4000; left += 7) {
      const { from, to } = drawnColumns(left, 1300, 20, cols);
      expect(from * 20).toBeLessThanOrEqual(left);
      expect(to * 20).toBeGreaterThanOrEqual(left + 1300);
    }
    // They change once in 48 columns, not with every pixel.
    expect(drawnColumns(959, 1300, 20, cols)).toEqual(drawnColumns(0, 1300, 20, cols));
    // Not measured yet: nothing in sight.
    expect(drawnColumns(0, -46, 20, cols).from).toBe(0);
  });

  it('scrolls just far enough to a column that is out of sight', () => {
    expect(columnInSight(10, 0, 1300, 20)).toBe(0);
    expect(columnInSight(65, 0, 1300, 20)).toBe(20);
    expect(columnInSight(9, 400, 1300, 20)).toBe(180);
  });

  it('names the bars over the columns as the ruler of the song does', () => {
    const at = { start: 64, step: 0.25, barBeats: 4 };
    expect(barsOver(at, 0, 40)).toEqual([
      { bar: 17, from: 0, to: 16 },
      { bar: 18, from: 16, to: 32 },
      { bar: 19, from: 32, to: 40 },
    ]);
    // Of those that are drawn, the first one is whole: its number stands where it begins.
    expect(barsOver(at, 20, 40)[0]).toEqual({ bar: 18, from: 16, to: 32 });
  });

  it('names them where they are also over a clip that starts within a bar, or a little off', () => {
    const third = { start: 66, step: 0.25, barBeats: 4 };
    expect(barsOver(third, 0, 20)).toEqual([
      { bar: 17, from: 0, to: 8 },
      { bar: 18, from: 8, to: 20 },
    ]);
    for (const start of [64.019, 63.98])
      expect(barsOver({ ...third, start }, 0, 17).at(-1), String(start)).toEqual({
        ...{ bar: 18, from: 16, to: 17 },
      });
    // 7/8 in eighths, and 12/8.
    expect(barsOver({ start: 0, step: 0.5, barBeats: 3.5 }, 0, 14)[1]).toEqual({
      ...{ bar: 2, from: 7, to: 14 },
    });
    expect(barsOver({ start: 0, step: 0.5, barBeats: 6 }, 0, 24).map((b) => b.from)).toEqual([
      0, 12,
    ]);
  });

  it('has its lines where the bars begin, wherever the clip starts', () => {
    expect(columnsBefore({ start: 66, step: 0.25, barBeats: 4 })).toBe(8);
    for (const barBeats of [4, 3.5, 3])
      for (const step of [0.5, 0.25, 0.125])
        for (let start = 60; start < 68; start += 1 / 64) {
          const under = { start, step, barBeats };
          const cols = 40;
          const before = columnsBefore(under);
          const lines = Array.from({ length: cols }, (_, col) => col).filter(
            (col) => (col + before) % (barBeats / step) === 0,
          );
          const heads = barsOver(under, 0, cols).map((bar) => bar.from);
          // The first head also stands over a bar that began before the clip.
          const begun = lines.includes(0) ? heads : heads.slice(1);
          expect(lines, `${start} in ${step}, bars of ${barBeats}`).toEqual(begun);
        }
  });

  it('goes by a column, by a bar, or to the ends, and never out of the clip', () => {
    const to = (key: string, col: number) => columnByKey(key, col, 16, 1000);
    expect([to('ArrowLeft', 20), to('ArrowRight', 20)]).toEqual([19, 21]);
    expect([to('PageUp', 20), to('PageDown', 20)]).toEqual([4, 36]);
    expect([to('Home', 20), to('End', 20)]).toEqual([0, 999]);
    expect([to('PageUp', 4), to('ArrowLeft', 0), to('PageDown', 990)]).toEqual([0, 0, 999]);
    expect([to('Enter', 20), to('ArrowUp', 20)]).toEqual([null, null]);
  });

  it('puts a played hit in its nearest cell, not the one below', () => {
    expect(cellOf(0.999, 0.25, 64)).toBe(4);
    expect(cellOf(1.019, 0.25, 64)).toBe(4);
    expect(cellOf(0.495, 0.25, 64)).toBe(2);
    expect(notesInCell(notes, 'snare', 4, 0.25, 64).map((n) => n.id)).toEqual(['n2', 'n3']);
    expect(notesInCell(notes, 'kick', 4, 0.25, 64)).toEqual([]);
  });

  it('shows a hit played just before the end in the last column: it sounds, so it can be seen', () => {
    const early: DrumNote[] = [{ id: 'n9', beat: 15.96, drum: 'kick', velocity: 100 }];
    expect(cellMap(early, 0.25, 64).get('kick:63')?.id).toBe('n9');
    expect(notesInCell(early, 'kick', 63, 0.25, 64)).toEqual(early);
  });

  it('draws the strongest hit of a cell', () => {
    expect(cellMap(notes, 0.25, 64).get('snare:4')?.id).toBe('n3');
    expect(cellMap(notes, 0.25, 64).get('hatClosed:2')?.velocity).toBe(70);
  });

  it('turns a vertical drag into velocity 1..127', () => {
    expect(velocityFromDrag(100, -20)).toBe(120);
    expect(velocityFromDrag(100, 40)).toBe(60);
    expect(velocityFromDrag(100, -400)).toBe(127);
    expect(velocityFromDrag(100, 400)).toBe(1);
  });

  it('has the play line at the left edge of a column when the hits of that column sound', () => {
    const clip = { start: 80, length: 16 };
    expect(playLineX(80, clip, 0.25, 20)).toBe(0);
    expect(playLineX(82.25, clip, 0.25, 20)).toBe(9 * 20);
    expect(playLineX(82.25, clip, 0.5, 20)).toBe(4.5 * 20);
  });

  it('has the play line only while the song is in the clip: its end belongs to what is next', () => {
    const clip = { start: 80, length: 16 };
    expect(playLineX(79.99, clip, 0.25, 20)).toBeNull();
    expect(playLineX(95.99, clip, 0.25, 20)).toBeCloseTo(15.99 * 80);
    expect(playLineX(96, clip, 0.25, 20)).toBeNull();
    // A cursor that was snapped to the start of a clip is a rounding error away from it.
    expect(playLineX(96.834 - 1e-9, { start: 96.834, length: 4 }, 0.25, 20)).toBe(0);
  });

  it('turns a page when the play line leaves the columns in sight', () => {
    // 2048 px of columns, 600 of them in sight.
    const page = (x: number, left: number) => gridPage(x, left, 600, 2048);
    expect(page(300, 0)).toBe(0);
    expect(page(591, 0)).toBe(0);
    expect(page(593, 0)).toBe(593 - 24);
    // The loop came round: back to the start.
    expect(page(10, 569)).toBe(0);
    expect(page(400, 569)).toBe(400 - 24);
    // The last page ends with the last column, and is not turned again for the last few pixels.
    expect(page(1500, 569)).toBe(1448);
    expect(page(2045, 1448)).toBe(1448);
    // Everything is in sight.
    expect(gridPage(595, 0, 600, 600)).toBe(0);
  });

  it('finds the cell under a point', () => {
    expect(cellAt(25, 31, 20, 30, 64, 9)).toEqual({ col: 1, row: 1 });
    expect(cellAt(-1, 5, 20, 30, 64, 9)).toBeNull();
    expect(cellAt(20 * 64, 5, 20, 30, 64, 9)).toBeNull();
  });
});
