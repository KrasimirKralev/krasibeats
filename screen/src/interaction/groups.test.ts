import { describe, expect, it } from 'vitest';
import type { Song } from '../../../core/src/model/types.ts';
import {
  barsIn,
  groupMenuItems,
  groupWith,
  likeIt,
  membersOf,
  soloNames,
  switchWords,
} from './groups.ts';
import { SIGNS } from './signs.ts';

type Switches = { mute?: boolean; solo?: boolean };
/** Tracks by name, `G:name` for one in the group G. The names are the ids. */
const song = (names: string[], tracks: Record<string, Switches> = {}, groups = {}): Song => {
  const all = names.map((text) => {
    const [name = '', groupId] = text.split(':').reverse();
    return { id: name, name, ...(groupId ? { groupId } : {}) };
  });
  const ids = [...new Set(all.flatMap((t) => t.groupId ?? []))];
  return {
    tracks: all,
    groups: ids.map((id) => ({ id, name: id, color: 'pink' })),
    session: { tracks, groups },
  } as unknown as Song;
};

describe('the group a track is in', () => {
  const s = song(['a', 'G:b'], {}, { G: { open: true, mute: true, solo: false } });

  it('is the group and what its M and S say', () => {
    expect(groupWith(s, 'G')).toEqual({
      id: 'G',
      name: 'G',
      color: 'pink',
      mute: true,
      solo: false,
    });
    expect(groupWith(s, undefined)).toBeNull();
    expect(groupWith(s, 'gone')).toBeNull();
    s.session.groups = {};
    expect(groupWith(s, 'G')).toMatchObject({ mute: false, solo: false });
  });
});

describe("a track's M and S in a group", () => {
  const group = { id: 'G', name: 'GUITARS', color: 'pink' as const, mute: true, solo: false };

  it("say so when the group's one is on and their own is off", () => {
    expect(switchWords('mute', false, group)).toEqual({
      title: 'Muted with GUITARS',
      by: ', muted with GUITARS',
    });
    expect(switchWords('solo', false, { ...group, solo: true })).toEqual({
      title: 'Solo with GUITARS',
      by: ', solo with GUITARS',
    });
  });

  it('say what they are otherwise', () => {
    expect(switchWords('mute', true, group)).toEqual({ title: SIGNS.mute, by: '' });
    expect(switchWords('solo', false, group)).toEqual({ title: SIGNS.solo, by: '' });
    expect(switchWords('mute', false, null)).toEqual({ title: SIGNS.mute, by: '' });
  });
});

describe('who is soloed', () => {
  it('names the groups and the tracks with S on, from top to bottom', () => {
    const on = { solo: true };
    expect(soloNames(song(['a', 'b']))).toEqual([]);
    expect(soloNames(song(['a', 'b', 'c'], { a: on, c: on }))).toEqual(['a', 'c']);
    expect(soloNames(song(['a', 'G:b', 'G:c', 'd'], { d: on, a: {} }, { G: on }))).toEqual([
      'G',
      'd',
    ]);
    // A track with an S of its own in a group whose S is on: both are to be cleared.
    expect(soloNames(song(['G:b', 'G:c'], { c: on }, { G: on }))).toEqual(['G', 'c']);
  });
});

describe('who is checked first when tracks are to be grouped', () => {
  it('is the track itself and those whose names begin with the same word', () => {
    const names = ['Guitar Rithm 1', 'GUITAR 2', 'Bass', 'guitar', 'Guitarist'];
    expect(likeIt(song(names), 'GUITAR 2')).toEqual(['Guitar Rithm 1', 'GUITAR 2', 'guitar']);
    expect(likeIt(song(names), 'Bass')).toEqual(['Bass']);
  });

  it('is none that is in another group already', () => {
    expect(likeIt(song(['Vox 1', 'G:Vox 2', 'Vox 3']), 'Vox 3')).toEqual(['Vox 1', 'Vox 3']);
  });
});

describe('the tracks of a group', () => {
  it('are counted in words', () => {
    expect([1, 2, 12].map((n) => membersOf(n))).toEqual(['1 track', '2 tracks', '12 tracks']);
  });
});

describe('the menu of a group', () => {
  const at = { up: false, down: true };
  const oneTrack = (why: string | null, working = false) =>
    groupMenuItems({ ...at, oneTrack: { why, working } }).ways[0];

  it('ends with the two ways out of a group, UNGROUP last', () => {
    const { items, ways } = groupMenuItems({ ...at, oneTrack: { why: null, working: false } });
    expect(items.map((item) => [item.label, item.enabled])).toEqual([
      ['RENAME', true],
      ['MOVE UP', false],
      ['MOVE DOWN', true],
      ['TRACKS…', true],
    ]);
    expect(ways.map((item) => [item.label, item.enabled, item.line])).toEqual([
      ['MAKE ONE TRACK…', true, 'All its tracks in one that sounds as before'],
      ['UNGROUP', true, 'Its tracks stay where they are and sound as before'],
    ]);
  });

  it('says why its tracks cannot become one, or that they are being made one', () => {
    expect(oneTrack('It has only one track')).toMatchObject({
      label: 'MAKE ONE TRACK…',
      enabled: false,
      line: 'It has only one track',
    });
    expect(oneTrack(null, true)).toEqual({
      action: 'oneTrack',
      label: 'MAKING ONE TRACK…',
      enabled: false,
    });
  });
});

describe("the thin bars on a group's lane", () => {
  it('are one row for a track, inside the lane, however many there are', () => {
    expect(barsIn(1)).toEqual([{ top: 17, height: 10 }]);
    expect(barsIn(3)).toEqual([
      { top: 5, height: 9 },
      { top: 17, height: 9 },
      { top: 29, height: 9 },
    ]);
    for (const n of [2, 5, 8, 13, 40]) {
      const bars = barsIn(n);
      expect(bars).toHaveLength(n);
      expect(bars[0]!.top).toBeGreaterThanOrEqual(4);
      expect(bars.at(-1)!.top + bars.at(-1)!.height).toBeLessThanOrEqual(40);
      expect(bars.every((b, i) => i === 0 || b.top >= bars[i - 1]!.top + 0.8)).toBe(true);
      expect(bars.every((b) => b.height >= 0.7)).toBe(true);
    }
  });
});
