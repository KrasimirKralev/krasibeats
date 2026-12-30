import { describe, expect, it } from 'vitest';
import type { Song } from '../../../core/src/model/types.ts';
import {
  GROUP_H,
  idOf,
  LANE_H,
  placeAt,
  placesOf,
  rowAt,
  rowIndex,
  rowOf,
  songRows,
  stepOf,
  tracksBetween,
  type Place,
} from './rows.ts';

/** `a G:b G:c d`: the tracks from top to bottom, and the group that one is in before the colon. */
const song = (text: string, closed: string[] = []): Song => {
  const tracks = text.split(' ').flatMap((word) => {
    const [id = '', groupId] = word.split(':').reverse();
    return id ? [{ id, ...(groupId ? { groupId } : {}) }] : [];
  });
  const ids = [...new Set(tracks.flatMap((t) => t.groupId ?? []))];
  const groups = Object.fromEntries(ids.map((id) => [id, { open: !closed.includes(id) }]));
  return { tracks, groups: ids.map((id) => ({ id })), session: { groups } } as unknown as Song;
};
const five = songRows(song('a b c d e'));
const none = songRows(song(''));
/** The rows in a word each: a group's own one in brackets. */
const words = (s: Song) =>
  songRows(s).list.map((r) =>
    r.groupId ? `[${r.groupId}:${r.trackIds.join('')}]` : r.trackIds[0],
  );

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

  it('finds the one that shows a track', () => {
    expect(rowOf(five, 'c')?.top).toBe(170);
    expect(rowOf(five, 'gone')).toBeNull();
    expect(rowOf(five, null)).toBeNull();
  });
});

describe('the row of a group', () => {
  it('stands over its tracks, and in their place while it is closed', () => {
    expect(words(song('a G:b G:c d'))).toEqual(['a', '[G:bc]', 'b', 'c', 'd']);
    expect(words(song('a G:b G:c d', ['G']))).toEqual(['a', '[G:bc]', 'd']);
    expect(words(song('G:a H:b H:c', ['H']))).toEqual(['[G:a]', 'a', '[H:bc]']);
  });

  it('is lower than that of a track', () => {
    const open = songRows(song('a G:b G:c d'));
    expect(open.list.map((r) => r.top)).toEqual([0, 85, 129, 214, 299]);
    expect(open.list.map((r) => r.height)).toEqual([LANE_H, GROUP_H, LANE_H, LANE_H, LANE_H]);
    expect(open.list.map((r) => r.index)).toEqual([0, 1, 1, 2, 3]);
    expect(open.height).toBe(384);
    const closed = songRows(song('a G:b G:c d', ['G']));
    expect(closed.list.map((r) => [r.top, r.index])).toEqual([
      [0, 0],
      [85, 1],
      [129, 3],
    ]);
    expect(closed.height).toBe(214);
    expect([84, 85, 128, 129].map((y) => rowAt(closed, y))).toEqual([0, 1, 1, 2]);
  });

  it('is open unless the song says that it is closed', () => {
    const s = song('G:a G:b');
    s.session.groups = {};
    expect(words(s)).toEqual(['[G:ab]', 'a', 'b']);
  });

  it('says whether it is open', () => {
    const open = (closed: string[]) => songRows(song('a G:b', closed)).list.map((r) => r.open);
    expect(open([])).toEqual([undefined, true, undefined]);
    expect(open(['G'])).toEqual([undefined, false]);
  });

  it('shows a track that is in it while it is closed, and is found by its own id', () => {
    const [open, closed] = [songRows(song('a G:b G:c')), songRows(song('a G:b G:c', ['G']))];
    expect([rowOf(open, 'c')?.top, rowOf(closed, 'c')?.top]).toEqual([214, 85]);
    expect([rowOf(open, 'G')?.top, rowOf(closed, 'G')?.top]).toEqual([85, 85]);
  });
});

describe('a row known by its track or its group', () => {
  const at = (text: string, id: string | null, closed?: string[]) =>
    rowIndex(songRows(song(text, closed)), id);

  it('is found again wherever it is now', () => {
    const { list } = songRows(song('G:a G:b c'));
    expect(list.map(idOf)).toEqual(['G', 'a', 'b', 'c']);
    expect(idOf(undefined)).toBeNull();
    expect([at('G:a G:b c', 'c'), at('c G:a G:b', 'c'), at('G:a G:b c', 'c', ['G'])]).toEqual([
      3, 0, 1,
    ]);
  });

  it('is that of its group while that is closed, and none once it is gone', () => {
    expect([at('c G:a G:b', 'b', ['G']), at('c G:a G:b', 'G')]).toEqual([1, 1]);
    expect([at('c d', 'a'), at('', null)]).toEqual([-1, -1]);
  });
});

describe('the tracks between two rows', () => {
  const between = (text: string, a: number, b: number, closed?: string[]) =>
    tracksBetween(songRows(song(text, closed)), a, b).join('');

  it('are all of them, from either side', () => {
    expect([between('a b c d', 1, 2), between('a b c d', 2, 1)]).toEqual(['bc', 'bc']);
    expect([between('a b c d', 3, 9), between('a b c d', -1, 0)]).toEqual(['d', 'a']);
    expect(between('', -1, -1)).toBe('');
  });

  it('are all of a closed group', () => {
    expect(between('a G:b G:c d', 0, 1, ['G'])).toBe('abc');
    expect(between('a G:b G:c d', 0, 2, ['G'])).toBe('abcd');
    expect(between('a G:b G:c d', 1, 1, ['G'])).toBe('bc');
  });

  it('are all of an open one where the hand is on its row, and those it reaches where it went by', () => {
    expect(between('a G:b G:c d', 0, 1)).toBe('abc');
    expect(between('a G:b G:c d', 1, 2)).toBe('bc');
    expect(between('a G:b G:c d', 0, 2)).toBe('ab');
    expect(between('a G:b G:c d', 3, 0)).toBe('abc');
  });
});

describe('the places a track can go to', () => {
  const at = (p: Place | null) => p && `${p.toIndex}${p.groupId ?? ''}@${p.top}`;
  const all = (s: Song, id: string) => placesOf(s, songRows(s), id).map(at);
  /** Where the keys take it, one step after the other, until there is nothing more that way. */
  const walk = (text: string, id: string, dir: -1 | 1, closed?: string[]) => {
    const seen: string[] = [];
    let s = song(text, closed);
    for (;;) {
      const next = stepOf(s, id, dir);
      if (!next) return seen;
      const [track] = s.tracks.splice(
        s.tracks.findIndex((t) => t.id === id),
        1,
      );
      const { groupId, ...rest } = track!;
      s.tracks.splice(next.toIndex, 0, {
        ...rest,
        ...(next.groupId ? { groupId: next.groupId } : {}),
      });
      const now = s.tracks.map((t) => `${t.groupId ? `${t.groupId}:` : ''}${t.id}`).join(' ');
      seen.push(now);
      s = song(now, closed);
    }
  };

  it('are the gaps between the tracks, counted without it', () => {
    expect(all(song('a b c'), 'b')).toEqual(['0@0', '1@85', '1@170', '2@255']);
    expect(all(song('a b c'), 'a')).toEqual(['0@0', '0@85', '1@170', '2@255']);
  });

  it('are in an open group too, from its row down to its end, where both sides are one place', () => {
    expect(all(song('a G:b G:c d'), 'a')).toEqual([
      '0@0',
      '0@85',
      '0G@129',
      '1G@214',
      '2G@299',
      '2@299',
      '3@384',
    ]);
    expect(all(song('G:a G:b'), 'a')).toEqual(['0@0', '0G@44', '0G@129', '1G@214', '1@214']);
  });

  it('are beside a closed group only', () => {
    expect(all(song('a G:b G:c d', ['G']), 'a')).toEqual(['0@0', '0@85', '2@129', '3@214']);
  });

  it('is the nearest one for the hand, by the middle of a row', () => {
    const drop = (text: string, id: string, y: number, closed?: string[]) => {
      const s = song(text, closed);
      return at(placeAt(placesOf(s, songRows(s), id), y));
    };
    expect([-40, 42, 43, 127, 128, 900].map((y) => drop('a b c', 'c', y))).toEqual([
      '0@0',
      '0@0',
      '1@85',
      '1@85',
      '2@170',
      '2@255',
    ]);
    // The row of the group is 44 px: over its middle, under its middle.
    expect([106, 108].map((y) => drop('a G:b G:c d', 'a', y))).toEqual(['0@85', '0G@129']);
    expect([106, 108].map((y) => drop('a G:b G:c d', 'a', y, ['G']))).toEqual(['0@85', '2@129']);
  });

  it('at the end of a group is in it for a hand over the line there, after it for one under it', () => {
    const drop = (id: string, y: number, text = 'a G:b G:c d') => {
      const s = song(text);
      return at(placeAt(placesOf(s, songRows(s), id), y));
    };
    expect(['a', 'b', 'd'].map((id) => drop(id, 295))).toEqual(['2G@299', '2G@299', '3G@299']);
    expect(['a', 'b', 'd'].map((id) => drop(id, 303))).toEqual(['2@299', '2@299', '3@299']);
    // The last group of the song: under it is where a track leaves it.
    expect([290, 299, 900].map((y) => drop('c', y, 'a G:b G:c'))).toEqual([
      '2G@299',
      '2@299',
      '2@299',
    ]);
    // Between the end of one group and the row of the next: never in the second.
    expect([210, 218].map((y) => drop('a', y, 'G:b G:c H:a'))).toEqual(['2G@214', '2@214']);
  });

  it('are walked by the keys one by one, in and out of a group', () => {
    expect(walk('a G:b G:c d', 'a', 1)).toEqual([
      'G:a G:b G:c d',
      'G:b G:a G:c d',
      'G:b G:c G:a d',
      'G:b G:c a d',
      'G:b G:c d a',
    ]);
    expect(walk('a G:b G:c d', 'd', -1)).toEqual([
      'a G:b G:c G:d',
      'a G:b G:d G:c',
      'a G:d G:b G:c',
      'a d G:b G:c',
      'd a G:b G:c',
    ]);
    expect(walk('a G:b G:c d', 'a', 1, ['G'])).toEqual(['G:b G:c a d', 'G:b G:c d a']);
    expect(walk('a G:b c', 'b', 1)).toEqual(['a b c', 'a c b']);
    expect(walk('a b', 'a', -1)).toEqual([]);
  });
});

describe('the places a group can go to', () => {
  const all = (s: Song, id: string) =>
    placesOf(s, songRows(s), id).map((p) => `${p.toIndex}${p.groupId ?? ''}@${p.top}`);

  it('are never in another group, and counted without its own tracks', () => {
    const s = song('a G:b G:c H:d H:e f');
    expect(all(s, 'G')).toEqual(['0@0', '1@85', '1@299', '3@513', '4@598']);
    expect(all(s, 'H')).toEqual(['0@0', '1@85', '3@299', '3@513', '4@598']);
    expect(all(song('a G:b G:c H:d H:e f', ['G', 'H']), 'G')).toEqual([
      '0@0',
      '1@85',
      '1@129',
      '3@173',
      '4@258',
    ]);
  });

  it('are walked by the keys over all of the next one', () => {
    const steps = (text: string, id: string, dir: -1 | 1) =>
      stepOf(song(text), id, dir)?.toIndex ?? null;
    expect(steps('a G:b G:c H:d H:e f', 'G', 1)).toBe(3);
    expect(steps('a G:b G:c H:d H:e f', 'G', -1)).toBe(0);
    expect(steps('a G:b G:c H:d H:e f', 'H', -1)).toBe(1);
    expect(steps('G:b G:c a', 'G', -1)).toBeNull();
    expect(steps('a G:b G:c', 'G', 1)).toBeNull();
  });
});
