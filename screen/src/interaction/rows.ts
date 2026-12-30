// The rows of the song's list: a header on the left, a lane beside it. Where each one lies, and where
// a track or a group can go, is said here only, so that nobody else has to count lanes.
import type { Song } from '../../../core/src/model/types.ts';

/** A track's row. */
export const LANE_H = 85;
/** The row of a group itself. */
export const GROUP_H = 44;

export interface Row {
  /** Set on the row of a group itself. */
  groupId?: string;
  /** Of a group: its tracks have rows of their own under it. */
  open?: boolean;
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

type Listed = Pick<Song, 'tracks' | 'groups' | 'session'>;

export const isOpen = ({ session }: Pick<Song, 'session'>, groupId: string): boolean =>
  session.groups[groupId]?.open !== false;

export function songRows(song: Listed): Rows {
  const list: Row[] = [];
  let height = 0;
  const add = (row: Omit<Row, 'top'>) => {
    list.push({ ...row, top: height });
    height += row.height;
  };
  song.tracks.forEach(({ id, groupId }, index) => {
    if (groupId !== undefined && song.tracks[index - 1]?.groupId !== groupId) {
      const trackIds = song.tracks.filter((t) => t.groupId === groupId).map((t) => t.id);
      add({ groupId, open: isOpen(song, groupId), trackIds, index, height: GROUP_H });
    }
    if (groupId === undefined || isOpen(song, groupId))
      add({ trackIds: [id], index, height: LANE_H });
  });
  return { list, height };
}

/** The row at `y`; above the first and under the last one it is the nearest. -1: there is none. */
export function rowAt({ list }: Rows, y: number): number {
  const below = list.findIndex((row) => row.top > y);
  return below < 0 ? list.length - 1 : Math.max(0, below - 1);
}

/** The row of a group, or the one that shows a track: its group's while that is closed. */
export function rowOf({ list }: Rows, id: string | null): Row | null {
  return list.findLast((row) => row.groupId === id || row.trackIds.some((t) => t === id)) ?? null;
}

/** What a row is known by when the rows change: its group or its track. */
export const idOf = (row: Row | undefined): string | null =>
  row?.groupId ?? row?.trackIds[0] ?? null;

/** Where that row is now. -1: there is none. */
export const rowIndex = (rows: Rows, id: string | null): number =>
  rows.list.findIndex((row) => row === rowOf(rows, id));

/**
 * The tracks between two rows, for a sweep from one to the other. The row of an open group stands
 * for all of its tracks only where the sweep begins or ends: gone by, they have their own rows.
 */
export function tracksBetween({ list }: Rows, a: number, b: number): string[] {
  const [first, last] = [Math.max(0, Math.min(a, b)), Math.max(a, b)];
  const ids = list
    .slice(first, last + 1)
    .flatMap((row, i) => (row.open && first + i !== a && first + i !== b ? [] : row.trackIds));
  return [...new Set(ids)];
}

/** A place in the list for what is moved, as the commands name it. */
export interface Place {
  /** Where the line is that shows it. */
  top: number;
  /** Counted without what is moved. */
  toIndex: number;
  /** The group it is in there; null: in none. */
  groupId: string | null;
  /** It is there now. */
  here: boolean;
}

interface Gap {
  top: number;
  /** Where in the song: before the track with this number. */
  index: number;
  groupId: string | null;
}

/**
 * The gaps of the list from top to bottom. At the end of an open group there are two at one height:
 * the last place in it, and the first one after it.
 */
function gaps(song: Listed, { list, height }: Rows): Gap[] {
  const all: Gap[] = [];
  const groupOf = (i: number) => {
    const row = list[i];
    return row && row.groupId === undefined ? (song.tracks[row.index]?.groupId ?? null) : null;
  };
  for (let i = 0; i <= list.length; i++) {
    const { top, index } = list[i] ?? { top: height, index: song.tracks.length };
    const [above, below] = [groupOf(i - 1), groupOf(i)];
    if (above !== null && above !== below) all.push({ top, index, groupId: above });
    all.push({ top, index, groupId: below });
  }
  return all;
}

/** Everywhere a track can go: also into an open group and out of it. */
function trackPlaces(song: Listed, rows: Rows, trackId: string): Place[] {
  const from = song.tracks.findIndex((t) => t.id === trackId);
  const own = song.tracks[from]?.groupId ?? null;
  return gaps(song, rows).map(({ top, index, groupId }) => {
    const toIndex = index > from ? index - 1 : index;
    return { top, toIndex, groupId, here: toIndex === from && groupId === own };
  });
}

/** Everywhere a group can go: over and under the others, never into one. */
function groupPlaces(song: Listed, rows: Rows, groupId: string): Place[] {
  const others = (index: number) =>
    song.tracks.slice(0, index).filter((t) => t.groupId !== groupId).length;
  const from = others(song.tracks.findIndex((t) => t.groupId === groupId));
  return gaps(song, rows)
    .filter((gap) => gap.groupId === null)
    .map(({ top, index }) => {
      const toIndex = others(index);
      return { top, toIndex, groupId: null, here: toIndex === from };
    });
}

export const isGroup = ({ groups }: Pick<Song, 'groups'>, id: string): boolean =>
  groups.some((group) => group.id === id);

/** Everywhere a track or a group can go, from top to bottom. */
export const placesOf = (song: Listed, rows: Rows, id: string): Place[] =>
  isGroup(song, id) ? groupPlaces(song, rows, id) : trackPlaces(song, rows, id);

/**
 * The place nearest to `y`. Of the two at the end of an open group it is the one in it as long as the
 * hand is over that line, on the last track; under the line it is the one after the group.
 */
export function placeAt(places: readonly Place[], y: number): Place | null {
  const far = ({ top }: Place) => Math.abs(top - y);
  const nearest = Math.min(...places.map(far));
  const top = places.findLast((p) => far(p) === nearest)?.top ?? 0;
  const near = places.filter((p) => p.top === top);
  return (y < top ? near[0] : near.at(-1)) ?? null;
}

/** Where the keys take a track or a group: one place up or down. Null: there is none that way. */
export function stepOf(song: Listed, id: string, dir: -1 | 1): Place | null {
  const places = placesOf(song, songRows(song), id);
  const from = dir < 0 ? places.findIndex((p) => p.here) : places.findLastIndex((p) => p.here);
  return from < 0 ? null : (places[from + dir] ?? null);
}
