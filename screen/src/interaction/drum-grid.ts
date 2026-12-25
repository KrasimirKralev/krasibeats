// Drum grid math: one row per drum, columns of 1/8, 1/16 or 1/32 notes.
import type { Beats, DrumId, DrumNote } from '../../../core/src/model/types.ts';

export const DRUM_STEPS = { '1/8': 0.5, '1/16': 0.25, '1/32': 0.125 } as const;
export type DrumRes = keyof typeof DRUM_STEPS;

export const DRUM_LABELS: Record<DrumId, string> = {
  kick: 'KICK',
  snare: 'SNARE',
  hatClosed: 'HAT',
  hatOpen: 'OPEN HAT',
  tomHigh: 'HIGH TOM',
  tomMid: 'MID TOM',
  tomFloor: 'FLOOR TOM',
  crash: 'CRASH',
  ride: 'RIDE',
};

export const NEW_HIT_VELOCITY = 100;

export function columnCount(length: Beats, step: Beats): number {
  return Math.max(1, Math.ceil(length / step - 1e-9));
}

/**
 * Played hits are humanized (65.019), so a note belongs to its nearest cell, not the one below. One
 * played just before the end is in the last column: past it, it would sound and not be seen.
 */
export function cellOf(beat: Beats, step: Beats, cols: number): number {
  return Math.min(cols - 1, Math.round(beat / step));
}

export function notesInCell(
  notes: readonly DrumNote[],
  drum: DrumId,
  col: number,
  step: Beats,
  cols: number,
): DrumNote[] {
  return notes.filter((n) => n.drum === drum && cellOf(n.beat, step, cols) === col);
}

/** Strongest hit per cell for drawing: key `${drum}:${col}`. */
export function cellMap(
  notes: readonly DrumNote[],
  step: Beats,
  cols: number,
): Map<string, DrumNote> {
  const map = new Map<string, DrumNote>();
  for (const n of notes) {
    const key = `${n.drum}:${cellOf(n.beat, step, cols)}`;
    const prev = map.get(key);
    if (!prev || n.velocity > prev.velocity) map.set(key, n);
  }
  return map;
}

/**
 * Where the play line stands, from the left edge of the first column, or null while the song is not
 * in this clip. A column's hits sound when the line is at its left edge.
 */
export function playLineX(
  beat: Beats,
  clip: { start: Beats; length: Beats },
  step: Beats,
  cellW: number,
): number | null {
  const at = beat - clip.start;
  if (at < -1e-6 || at >= clip.length) return null;
  return (Math.max(0, at) / step) * cellW;
}

/**
 * How far a grid is scrolled so that the play line at `x` shows, by whole pages as the song above
 * is: `left`, where it is now, while the line is in sight. `shown` of its `all` px of columns show.
 */
export function gridPage(x: number, left: number, shown: number, all: number): number {
  const last = Math.max(0, all - shown);
  const ahead = x > left + shown - 8 && left < last - 1;
  return ahead || x < left ? Math.min(last, Math.max(0, x - 24)) : left;
}

/** Dragging up makes a hit louder: the full 1..127 range over 127 px. */
export function velocityFromDrag(start: number, dy: number): number {
  return Math.min(127, Math.max(1, Math.round(start - dy)));
}

export function cellAt(
  x: number,
  y: number,
  cellW: number,
  rowH: number,
  cols: number,
  rows: number,
): { col: number; row: number } | null {
  if (x < 0 || y < 0) return null;
  const col = Math.floor(x / cellW);
  const row = Math.floor(y / rowH);
  if (col >= cols || row >= rows) return null;
  return { col, row };
}
