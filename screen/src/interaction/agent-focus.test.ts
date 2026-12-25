import { describe, expect, it } from 'vitest';
import type { Song } from '../../../core/src/model/types.ts';
import { agentFocus } from './agent-focus.ts';

/** Guitar: clips on bars 5-9 and 11-12. Vocals: one on bar 6. Drums: nothing. */
const song = {
  timeSig: [4, 4],
  tracks: [
    {
      id: 't1',
      name: 'Guitar',
      clips: [
        { id: 'c1', start: 16, length: 20 },
        { id: 'c2', start: 40, length: 8 },
      ],
    },
    { id: 't2', name: 'Vocals', clips: [{ id: 'c3', start: 20, length: 4 }] },
    { id: 't3', name: 'Drums', clips: [] },
  ],
} as unknown as Song;

const time = (start: number, end: number, ...trackIds: string[]) => ({
  selection: { start, end, trackIds },
  selectedClips: [],
});
const clips = (...selectedClips: string[]) => ({ selection: null, selectedClips });
/** The chip as it reads. */
const words = (chosen: Parameters<typeof agentFocus>[1]) => {
  const about = agentFocus(song, chosen);
  return about && `${about.who}, ${about.bars}`;
};

describe('what the agent is told is selected', () => {
  it('is nothing when nothing is selected, or only a place was clicked', () => {
    expect(agentFocus(song, clips())).toBeNull();
    expect(agentFocus(song, time(16, 16, 't1'))).toBeNull();
    expect(agentFocus(song, time(16, 36))).toBeNull();
  });

  it('is a stretch of time on its tracks', () => {
    expect(words(time(16, 36, 't1'))).toBe('GUITAR, bars 5–9');
    expect(agentFocus(song, time(16, 36, 't1'))?.focus).toEqual({
      trackIds: ['t1'],
      start: 16,
      end: 36,
    });
    expect(words(time(16, 20, 't1', 't2'))).toBe('2 TRACKS, bar 5');
    expect(words(time(0, 48, 't1', 't2', 't3'))).toBe('ALL TRACKS, bars 1–12');
  });

  it('is the chosen clips, with the bars they span', () => {
    expect(words(clips('c1'))).toBe('GUITAR, bars 5–9');
    expect(agentFocus(song, clips('c1'))?.focus).toEqual({
      trackIds: ['t1'],
      clipIds: ['c1'],
      start: 16,
      end: 36,
    });
    expect(words(clips('c1', 'c2'))).toBe('GUITAR · 2 CLIPS, bars 5–12');
    expect(words(clips('c3', 'c1'))).toBe('2 CLIPS, bars 5–9');
    expect(agentFocus(song, clips('c3', 'c1'))?.focus.trackIds).toEqual(['t1', 't2']);
  });

  it('leaves out what is gone from the song', () => {
    expect(words(clips('c1', 'gone'))).toBe('GUITAR, bars 5–9');
    expect(agentFocus(song, clips('gone'))).toBeNull();
    expect(words(time(16, 36, 't1', 'gone'))).toBe('GUITAR, bars 5–9');
    expect(agentFocus(song, time(16, 36, 'gone'))).toBeNull();
  });

  it('is another one when something else is chosen, not when a chosen clip moves', () => {
    const key = (chosen: Parameters<typeof agentFocus>[1], s = song) => agentFocus(s, chosen)?.key;
    const moved = structuredClone(song);
    moved.tracks[0]!.clips[0]!.start = 24;
    expect(key(clips('c1'), moved)).toBe(key(clips('c1')));
    expect(key(clips('c1', 'c2'))).not.toBe(key(clips('c1')));
    expect(key(time(16, 36, 't1'))).not.toBe(key(time(16, 32, 't1')));
    expect(key(time(16, 36, 't1'))).not.toBe(key(clips('c1')));
  });
});
