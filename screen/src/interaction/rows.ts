// The rows of the song's list: a header on the left, a lane beside it. Where each one lies is said
// here only, so that nobody else has to count lanes.
import type { Song } from '../../../core/src/model/types.ts';

/** A track's row. */
export const LANE_H = 85;

export interface Row {
  /** The tracks it stands for, in song order. */
  trackIds: readonly string[];
  /** Where the first of them is in the song. */
  index: number;
  top: number;
  height: number;
}

export interface Rows {
  list: readonly Row[];
  height: number;
}

export function songRows(song: Pick<Song, 'tracks'>): Rows {
  const list = song.tracks.map((track, index) => ({
    trackIds: [track.id],
    index,
    top: index * LANE_H,
    height: LANE_H,
  }));
  return { list, height: list.length * LANE_H };
}

/** The row at `y`; above the first and under the last one it is the nearest. -1: there is none. */
export function rowAt({ list }: Rows, y: number): number {
  const below = list.findIndex((row) => row.top > y);
  return below < 0 ? list.length - 1 : Math.max(0, below - 1);
}

/** The gap between two rows that is nearest to `y`: 0 over the first, their number under the last. */
export function slotAt({ list }: Rows, y: number): number {
  return list.filter((row) => row.top + row.height / 2 <= y).length;
}

/** Where a gap is, and where the row under it begins. */
export function slotTop({ list, height }: Rows, slot: number): number {
  return list[slot]?.top ?? height;
}

/** The row that shows a track. */
export function rowOf({ list }: Rows, trackId: string | null): Row | null {
  return list.find((row) => row.trackIds.some((id) => id === trackId)) ?? null;
}
