import { describe, expect, it } from 'vitest';
import { coveredBy, coverText, nudged, nudgeStep, shiftText } from './nudge.ts';

describe('a nudge of the chosen clips (Alt+← and Alt+→)', () => {
  it('goes by a grid step, with Shift by 10 ms at the tempo of the song', () => {
    expect(nudgeStep(1, false, 0.25, 120)).toBe(0.25);
    expect(nudgeStep(-1, false, 4, 120)).toBe(-4);
    // 10 ms is 0.02 beats at 120 bpm and 0.015 at 90.
    expect(nudgeStep(1, true, 0.25, 120)).toBeCloseTo(0.02, 9);
    expect(nudgeStep(-1, true, 0.25, 90)).toBeCloseTo(-0.015, 9);
  });

  it('adds up, and the first clip of the group stops at bar 1', () => {
    expect(nudged(0.25, 0.25, 96)).toBe(0.5);
    expect(nudged(0, -0.25, 0.1)).toBeCloseTo(-0.1, 9);
    expect(nudged(-0.1, -0.25, 0.1)).toBeCloseTo(-0.1, 9);
    expect(nudged(0, -0.25, 0)).toBe(0);
  });

  it('there and back is no move, whatever the floats say', () => {
    let delta = 0;
    for (let i = 0; i < 7; i++) delta = nudged(delta, 0.02, 96);
    for (let i = 0; i < 7; i++) delta = nudged(delta, -0.02, 96);
    expect(delta).toBe(0);
  });

  it('is said in the words of the grid, a fine one in milliseconds', () => {
    const sixteenth = { step: 0.25, label: '1/16' };
    const bar = { step: 4, label: '1 BAR' };
    expect(shiftText(0.25, sixteenth, 120, false)).toBe('1/16 later');
    expect(shiftText(-0.75, sixteenth, 120, false)).toBe('3 × 1/16 earlier');
    expect(shiftText(4, bar, 120, false)).toBe('1 bar later');
    expect(shiftText(-8, bar, 120, false)).toBe('2 bars earlier');
    expect(shiftText(0.06, sixteenth, 120, true)).toBe('30 ms later');
    // Fine steps that come to a whole grid step stay milliseconds: the count goes on.
    expect(shiftText(0.25, sixteenth, 60, true)).toBe('250 ms later');
    // Held back by the start of the song: no whole step.
    expect(shiftText(-0.1, sixteenth, 120, false)).toBe('50 ms earlier');
  });
});

describe('what a nudge covers', () => {
  const at = (clipId: string, trackId: string, start: number, length: number) => ({
    clipId,
    trackId,
    start,
    length,
  });
  const song = [
    at('a', 't1', 0, 4),
    at('b', 't1', 4, 4),
    at('short', 't1', 8, 0.5),
    at('long', 't1', 9, 20),
    at('e', 't2', 3, 4),
  ];

  it('is the end of the clip before, or the start of the next one, on the same track', () => {
    expect(coveredBy(song, ['b'], -0.02)).toEqual([{ clipId: 'a', part: 'end' }]);
    expect(coveredBy(song, ['b'], 0.02)).toEqual([{ clipId: 'short', part: 'start' }]);
    expect(coveredBy(song, ['a'], 0.02)).toEqual([{ clipId: 'b', part: 'start' }]);
    expect(coveredBy(song, ['e'], 4)).toEqual([]);
  });

  it('is a whole short clip, or a part inside a long one', () => {
    expect(coveredBy(song, ['b'], 1)).toEqual([{ clipId: 'short', part: 'all' }]);
    expect(coveredBy(song, ['short'], 4)).toEqual([{ clipId: 'long', part: 'middle' }]);
    expect(coveredBy(song, ['b'], 4)).toEqual([
      { clipId: 'short', part: 'all' },
      { clipId: 'long', part: 'start' },
    ]);
  });

  it('is nothing of the clips that go along, and nothing where they only touch', () => {
    expect(coveredBy(song, ['a', 'b'], 0.02)).toEqual([{ clipId: 'short', part: 'start' }]);
    expect(coveredBy(song, ['b'], 0)).toEqual([]);
    // What adding floats leaves behind is no overlap.
    expect(coveredBy([at('a', 't', 0, 4.0000000001), at('b', 't', 4, 1)], ['b'], 0)).toEqual([]);
  });

  it('is said with the name of the clip, or with how many there are', () => {
    const name = (id: string) => `TAKE ${id.toUpperCase()}`;
    const say = (one: boolean, ...parts: ('start' | 'end' | 'middle' | 'all')[]) =>
      coverText(
        parts.map((part, i) => ({ clipId: 'abc'[i]!, part })),
        name,
        one,
      );
    expect(say(true)).toBe('');
    expect(say(true, 'end')).toBe('covers the end of TAKE A');
    expect(say(true, 'start')).toBe('covers the start of TAKE A');
    expect(say(true, 'middle')).toBe('covers a part of TAKE A');
    expect(say(true, 'all')).toBe('covers TAKE A');
    expect(say(false, 'end')).toBe('cover the end of TAKE A');
    expect(say(true, 'all', 'all')).toBe('covers 2 clips');
    expect(say(true, 'all', 'start')).toBe('covers parts of 2 clips');
  });
});
