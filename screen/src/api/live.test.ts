import { describe, expect, it } from 'vitest';
import { interpolateBeat, MAX_EXTRAPOLATION_MS, shownBeat } from './live.ts';

const t = (o: Partial<Parameters<typeof interpolateBeat>[0]> = {}) => ({
  playing: true,
  recording: false,
  countIn: false,
  looping: false,
  beat: 10,
  at: 1000,
  ...o,
});
const noLoop = { on: false, start: 0, end: 0 };

describe('play position between transport events', () => {
  it('stands still when stopped', () => {
    expect(interpolateBeat(t({ playing: false }), 120, noLoop, 5000)).toBe(10);
  });

  it('runs on by tempo', () => {
    // 120 bpm = 2 beats a second; 100 ms later is 0.2 beats on.
    expect(interpolateBeat(t(), 120, noLoop, 1100)).toBeCloseTo(10.2, 9);
    expect(interpolateBeat(t({ playing: false, recording: true }), 60, noLoop, 1100)).toBeCloseTo(
      10.1,
      9,
    );
  });

  it('stops guessing when the engine goes quiet', () => {
    const capped = 10 + (MAX_EXTRAPOLATION_MS / 1000) * 2;
    expect(interpolateBeat(t(), 120, noLoop, 9000)).toBeCloseTo(capped, 9);
  });

  it('wraps at the loop end while looping', () => {
    const loop = { on: true, start: 8, end: 10.1 };
    expect(interpolateBeat(t({ looping: true }), 120, loop, 1100)).toBeCloseTo(8.1, 9);
    expect(interpolateBeat(t({ looping: false }), 120, loop, 1100)).toBeCloseTo(10.2, 9);
  });
});

describe('the play position as drawn', () => {
  it('is the cursor when stopped and never left of bar 1 while rolling', () => {
    expect(shownBeat(t({ playing: false }), 120, noLoop, 5000, 33)).toBe(33);
    // A count-in at bar 1: the engine reports the pre-roll as negative beats.
    expect(shownBeat(t({ recording: true, countIn: true, beat: -4.4 }), 120, noLoop, 1000, 7)).toBe(
      0,
    );
    expect(shownBeat(t({ beat: 10 }), 120, noLoop, 1100, 0)).toBeCloseTo(10.2, 9);
  });
});
