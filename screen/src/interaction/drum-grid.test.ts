import { describe, expect, it } from 'vitest';
import type { DrumNote } from '../../../core/src/model/types.ts';
import {
  cellAt,
  cellMap,
  cellOf,
  columnCount,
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
