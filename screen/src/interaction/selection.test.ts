import { describe, expect, it } from 'vitest';
import type { Song } from '../../../core/src/model/types.ts';
import {
  clipRefs,
  findClip,
  isRange,
  pruneSelection,
  rangeSelection,
  spanOf,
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
  it('spans every track between the two rows, in either direction', () => {
    const sel = rangeSelection(9.1, 3.2, 2, 0, ['a', 'b', 'c'], 0.25, true);
    expect(sel).toEqual({ start: 3.25, end: 9, trackIds: ['a', 'b', 'c'] });
    expect(rangeSelection(1, 2, 1, 1, ['a', 'b', 'c'], 0.25, false).trackIds).toEqual(['b']);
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
