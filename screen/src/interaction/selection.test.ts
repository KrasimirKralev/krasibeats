import { describe, expect, it } from 'vitest';
import type { Song } from '../../../core/src/model/types.ts';
import {
  clipRefs,
  dragGroup,
  findClip,
  isRange,
  chosenAfter,
  pruneSelection,
  rangeSelection,
  spanOf,
  sweptClips,
  toggleClip,
} from './selection.ts';

const song = {
  tracks: [
    {
      id: 'a',
      clips: [
        { id: 'a1', start: 0, length: 4 },
        { id: 'a2', start: 8, length: 2 },
      ],
    },
    { id: 'b', clips: [{ id: 'b1', start: 2, length: 4 }] },
    { id: 'c', clips: [] },
  ],
} as unknown as Song;

describe('selection', () => {
  it('is a stretch of time on the grid, drawn in either direction', () => {
    const sel = rangeSelection(9.1, 3.2, ['a', 'b', 'c'], 0.25, true);
    expect(sel).toEqual({ start: 3.25, end: 9, trackIds: ['a', 'b', 'c'] });
    expect(rangeSelection(1.1, 2, ['b'], 0.25, false).start).toBe(1.1);
    expect(rangeSelection(-3, 2, ['b'], 0.25, true).start).toBe(0);
  });

  it('treats a zero-length selection as none', () => {
    expect(isRange(null)).toBe(false);
    expect(isRange({ start: 4, end: 4, trackIds: ['a'] })).toBe(false);
    expect(isRange({ start: 4, end: 5, trackIds: [] })).toBe(false);
    expect(isRange({ start: 4, end: 5, trackIds: ['a'] })).toBe(true);
  });

  it('replaces on click and toggles with Shift', () => {
    expect(toggleClip(['a1'], 'b1', false)).toEqual(['b1']);
    expect(toggleClip(['a1'], 'b1', true)).toEqual(['a1', 'b1']);
    expect(toggleClip(['a1', 'b1'], 'a1', true)).toEqual(['b1']);
  });

  it('finds clips, their span, and drops ids that are gone', () => {
    expect(findClip(song, 'b1')?.trackIndex).toBe(1);
    expect(findClip(song, 'zz')).toBeNull();
    expect(spanOf(clipRefs(song, ['a1', 'a2', 'b1']))).toEqual({ start: 0, end: 10 });
    expect(spanOf([])).toBeNull();
    expect(pruneSelection(song, ['a1', 'gone', 'b1'])).toEqual(['a1', 'b1']);
  });
});

describe('what stays chosen when the song changes', () => {
  /** Tracks a, b and c with a clip each; those in `inG` are in the group G. */
  const song = (open: boolean, inG = ['a', 'b']): Song =>
    ({
      tracks: ['a', 'b', 'c'].map((id) => ({
        id,
        ...(inG.includes(id) ? { groupId: 'G' } : {}),
        clips: [{ id: `${id}1`, start: 0, length: 4 }],
      })),
      groups: [{ id: 'G', name: 'G', color: 'pink' }],
      session: { tracks: {}, groups: { G: { open, mute: false, solo: false } } },
    }) as unknown as Song;
  const over = (...trackIds: string[]) => ({ start: 0, end: 4, trackIds });
  const clips = (was: Song | null, now: Song, selectedClips: string[]) =>
    chosenAfter(was, now, { selection: null, selectedClips }).selectedClips;
  const stretch = (was: Song, now: Song, ...trackIds: string[]) =>
    chosenAfter(was, now, { selection: over(...trackIds), selectedClips: [] }).selection;

  it('is no clip that is gone', () => {
    expect(clips(null, song(true), ['a1', 'gone', 'c1'])).toEqual(['a1', 'c1']);
  });

  it('is no clip of a track that goes out of sight in a closed group', () => {
    expect(clips(song(true), song(false), ['a1', 'b1', 'c1'])).toEqual(['c1']);
    // b goes into it; a was there and chosen on the row of the group.
    expect(clips(song(false, ['a']), song(false), ['a1', 'b1', 'c1'])).toEqual(['a1', 'c1']);
  });

  it('is what was chosen on the row of a closed group', () => {
    expect(clips(song(false), song(false), ['a1', 'b1'])).toEqual(['a1', 'b1']);
    expect(clips(song(false), song(true), ['a1', 'b1'])).toEqual(['a1', 'b1']);
  });

  it('is a stretch of time as long as whole rows show it', () => {
    expect(stretch(song(true), song(false), 'a', 'b', 'c')).toEqual(over('a', 'b', 'c'));
    expect(stretch(song(true), song(false), 'c')).toEqual(over('c'));
    expect(stretch(song(true), song(false), 'b', 'c')).toBeNull();
    // It was on all of the group; now the group is more than that.
    expect(stretch(song(false, ['a']), song(false), 'a')).toBeNull();
  });
});

describe('the clips a stretch of time is over', () => {
  const clips: Record<string, { clip: { id: string }; start: number; length: number }[]> = {
    a: [
      { clip: { id: 'a2' }, start: 12, length: 16 },
      { clip: { id: 'a1' }, start: 0, length: 12 },
      { clip: { id: 'a3' }, start: 28, length: 12 },
    ],
    b: [{ clip: { id: 'b1' }, start: 0, length: 100 }],
  };
  const over = (start: number, end: number, trackIds: string[]) =>
    sweptClips({ start, end, trackIds }, (id) => clips[id] ?? []);

  it('takes a clip it covers by half or more, in time order; one it brushes is not meant', () => {
    expect(over(1.3, 28.5, ['a'])).toEqual(['a1', 'a2']);
    expect(over(0, 40, ['a'])).toEqual(['a1', 'a2', 'a3']);
    expect(over(6, 13, ['a'])).toEqual(['a1']);
  });

  it('takes a long clip it lies in, on every track of the stretch', () => {
    expect(over(14, 18, ['a', 'b'])).toEqual(['b1', 'a2']);
    expect(over(14, 18, ['zz'])).toEqual([]);
    expect(over(14, 14, ['a'])).toEqual([]);
    expect(sweptClips(null, () => clips.a!)).toEqual([]);
  });
});

describe('what a drag that begins on a clip takes along', () => {
  const none = { bar: false, shift: false, ctrl: false, picked: null, swept: [] };
  const group = (clipId: string, selected: string[], how: object) =>
    dragGroup({ ...none, clipId, selected, ...how });

  it('from the body only clips picked one by one; one chosen clip selects time there', () => {
    expect(group('a', ['a', 'b'], { picked: ['a', 'b'] })).toEqual(['a', 'b']);
    expect(group('a', ['a'], { picked: ['a'] })).toBeNull();
    // Pasted, or Ctrl+A: chosen, but nobody has them in the hand.
    expect(group('a', ['a', 'b'], {})).toBeNull();
    expect(group('a', ['a', 'b'], { picked: ['b', 'c'] })).toBeNull();
    expect(group('c', ['a', 'b'], { picked: ['a', 'b'] })).toBeNull();
    expect(group('a', [], { swept: ['a', 'b'] })).toBeNull();
  });

  it('from the top bar: what is chosen, what a stretch of time is over, else that clip alone', () => {
    const bar = true;
    expect(group('a', ['a', 'b'], { bar })).toEqual(['a', 'b']);
    expect(group('a', [], { bar, swept: ['a', 'b'] })).toEqual(['a', 'b']);
    expect(group('c', [], { bar, swept: ['a', 'b'] })).toEqual(['c']);
    expect(group('c', ['a', 'b'], { bar, picked: ['a', 'b'] })).toEqual(['c']);
  });

  it('with Shift the clip joins the chosen ones, with Ctrl only those picked by hand', () => {
    expect(group('c', ['a'], { shift: true })).toEqual(['a', 'c']);
    expect(group('c', ['a'], { ctrl: true })).toEqual(['c']);
    expect(group('c', ['a'], { ctrl: true, picked: ['a'] })).toEqual(['a', 'c']);
    // On one of them, wherever: all of them.
    for (const key of ['shift', 'ctrl'])
      expect(group('a', ['a', 'b'], { [key]: true })).toEqual(['a', 'b']);
    expect(group('a', [], { ctrl: true, swept: ['a', 'b'] })).toEqual(['a', 'b']);
  });
});
