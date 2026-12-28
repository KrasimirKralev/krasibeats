import { describe, expect, it } from 'vitest';
import type { Bars } from './drum-bars.ts';
import type { HeardHit } from './drum-beats.ts';
import { comingBack, isDoubtful, meterOfRecord } from './record-meter.ts';

const BEAT = 0.5;
/** `bars` bars of so many beats at 120 bpm, counted that way. */
const counted = (perBar: number, bars = 40): Bars => ({
  ...{ times: Array.from({ length: perBar * bars + 1 }, (_, i) => i * BEAT), first: 0, perBar },
  ...{ quarters: 1, bpm: 120, sure: 1 },
});
/** Kicks, snares and hats on these beats of every bar. */
const played = (perBar: number, kick: number[], snare: number[], bars = 40): HeardHit[] =>
  Array.from({ length: perBar * bars * 2 }, (_, i) => i / 2).flatMap((beat) => {
    const curves = [3];
    if (kick.includes(beat % perBar)) curves.push(0);
    if (snare.includes(beat % perBar)) curves.push(1);
    return curves.map((curve) => ({ time: beat * BEAT, curve, strength: 1 }));
  });

describe('the time signature of a record', () => {
  it('is that of the bar after which the kicks and snares come back', () => {
    const five = played(5, [0, 2.5], [3, 4]);
    expect(comingBack(five, counted(5))).toBeCloseTo(1, 5);
    expect(comingBack(five, counted(4))).toBeLessThan(0.25);
    expect(isDoubtful(five, counted(4))).toBe(true);
    expect(isDoubtful(five, counted(5))).toBe(false);
    expect(
      meterOfRecord(five, [
        { timeSig: [3, 4], bars: counted(3) },
        { timeSig: [5, 4], bars: counted(5) },
        { timeSig: [7, 8], bars: null },
      ]),
    ).toEqual([5, 4]);
  });

  it('is told by the snares alone when there are no kicks', () => {
    const five = played(5, [], [1, 3]);
    expect(isDoubtful(five, counted(4))).toBe(true);
    expect(meterOfRecord(five, [{ timeSig: [5, 4], bars: counted(5) }])).toEqual([5, 4]);
  });

  it('is not in doubt where every bar is a little different, or there is little to go by', () => {
    const number = (i: number) => ((i * 7919) % 101) / 101;
    // One in four is left out here and there.
    const four = played(4, [0, 2.5], [1, 3]).filter((h, i) => h.curve === 3 || number(i) > 0.25);
    expect(isDoubtful(four, counted(4))).toBe(false);
    const short = played(5, [0], [3], 6);
    expect(comingBack(short, counted(4, 8))).toBeNull();
    expect(isDoubtful(short, counted(4, 8))).toBe(false);
  });

  it('is left open when the drums come back after no bar at all', () => {
    const number = (i: number) => ((i * 7919) % 101) / 101;
    const free = Array.from({ length: 300 }, (_, i) => ({
      ...{ time: (i + number(i)) * BEAT, curve: i % 2, strength: 1 },
    }));
    expect(isDoubtful(free, counted(4))).toBe(true);
    expect(meterOfRecord(free, [{ timeSig: [5, 4], bars: counted(5) }])).toBeNull();
  });
});
