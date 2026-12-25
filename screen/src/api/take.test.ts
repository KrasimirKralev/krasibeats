import { describe, expect, it } from 'vitest';
import { prerollBeats as corePreroll } from '../../../core/src/recorder.ts';
import { advanceTake, countAt, IDLE_TAKE, prerollBeats, type TakeContext } from './take.ts';
import type { TransportEvent } from './types.ts';

const ev = (o: Partial<TransportEvent>): TransportEvent => ({
  playing: true,
  recording: true,
  countIn: false,
  looping: false,
  beat: 0,
  ...o,
});
const ctx = (o: Partial<TakeContext> = {}): TakeContext => ({
  bars: 1,
  timeSig: [4, 4],
  loop: { on: false, start: 0, end: 0 },
  asked: null,
  ...o,
});

describe('pre-roll', () => {
  it('is the core’s: count-in bars plus half a time-signature beat', () => {
    for (const sig of [
      [4, 4],
      [3, 4],
      [6, 8],
      [2, 2],
      [7, 8],
    ] as [number, number][]) {
      for (const bars of [0, 1, 2]) expect(prerollBeats(bars, sig)).toBe(corePreroll(bars, sig));
    }
    expect(prerollBeats(1, [4, 4])).toBe(4.5);
  });
});

describe('the count during a count-in', () => {
  it('counts 1-4 on the clicks before the start, nothing in the half-beat lead-in', () => {
    // 1 bar of 4/4 before beat 88: the pre-roll starts at 83.5, the clicks fall on 84..87.
    expect(countAt(83.6, 88, 1, [4, 4])).toEqual({ beat: null, bar: 1, bars: 1 });
    expect(countAt(84, 88, 1, [4, 4])).toEqual({ beat: 1, bar: 1, bars: 1 });
    expect(countAt(85.99, 88, 1, [4, 4]).beat).toBe(2);
    expect(countAt(87.5, 88, 1, [4, 4]).beat).toBe(4);
  });

  it('says which bar of a 2-bar count-in, also at bar 1 (negative beats)', () => {
    expect(countAt(-8.2, 0, 2, [4, 4])).toEqual({ beat: null, bar: 1, bars: 2 });
    expect(countAt(-7.5, 0, 2, [4, 4])).toEqual({ beat: 1, bar: 1, bars: 2 });
    expect(countAt(-3.9, 0, 2, [4, 4])).toEqual({ beat: 1, bar: 2, bars: 2 });
    expect(countAt(-0.01, 0, 2, [4, 4])).toEqual({ beat: 4, bar: 2, bars: 2 });
  });

  it('counts the eighths of 6/8', () => {
    // 6/8: a bar is 3 quarter beats, a count step is an eighth (half a quarter beat).
    expect(countAt(-3, 0, 1, [6, 8]).beat).toBe(1);
    expect(countAt(-0.4, 0, 1, [6, 8]).beat).toBe(6);
  });
});

describe('the take as the window draws it', () => {
  it('works out the start from the first count-in beat, then from the hand-over', () => {
    let t = advanceTake(IDLE_TAKE, ev({ countIn: true, beat: 83.52 }), ctx());
    expect(t).toMatchObject({ active: true, recording: false, exact: false, bars: 1 });
    expect(t.from).toBeCloseTo(88.02, 9);
    t = advanceTake(t, ev({ countIn: true, beat: 85 }), ctx());
    expect(t.from).toBeCloseTo(88.02, 9);
    // The first recording report is at most one event late; the earlier of the two wins.
    t = advanceTake(t, ev({ beat: 88.01 }), ctx());
    expect(t).toMatchObject({ recording: true, reach: 88.01 });
    expect(t.from).toBeCloseTo(88.01, 9);
    t = advanceTake(t, ev({ beat: 90 }), ctx());
    expect(t.from).toBeCloseTo(88.01, 9);
    expect(t.reach).toBe(90);
  });

  it('takes the start this window asked for, or the loop start, as exact', () => {
    const asked = advanceTake(IDLE_TAKE, ev({ countIn: true, beat: 27.53 }), ctx({ asked: 32 }));
    expect(asked).toMatchObject({ from: 32, exact: true });
    expect(advanceTake(asked, ev({ beat: 32.03 }), ctx()).from).toBe(32);
    const loop = { on: true, start: 16, end: 24 };
    const looped = advanceTake(IDLE_TAKE, ev({ countIn: true, beat: 11.52 }), ctx({ loop }));
    expect(looped).toMatchObject({ from: 16, exact: true });
  });

  it('without a count-in starts at the first beat that records', () => {
    const t = advanceTake(IDLE_TAKE, ev({ beat: 12.02 }), ctx({ bars: 0 }));
    expect(t).toMatchObject({ active: true, recording: true, from: 12.02, reach: 12.02 });
  });

  it('covers the whole loop once the loop has come round', () => {
    const loop = { on: true, start: 16, end: 24 };
    let t = advanceTake(IDLE_TAKE, ev({ beat: 16.01, looping: true }), ctx({ loop }));
    t = advanceTake(t, ev({ beat: 23.97, looping: true }), ctx({ loop }));
    expect(t.wrapped).toBe(false);
    t = advanceTake(t, ev({ beat: 16.02, looping: true }), ctx({ loop }));
    expect(t).toMatchObject({ wrapped: true, reach: 24 });
  });

  it('stays where it got to after it stops (until the take shows), and starts afresh', () => {
    let t = advanceTake(IDLE_TAKE, ev({ beat: 4.01 }), ctx({ bars: 0 }));
    t = advanceTake(t, ev({ beat: 7 }), ctx());
    const stopped = advanceTake(t, ev({ playing: false, recording: false, beat: 7.02 }), ctx());
    expect(stopped).toMatchObject({ active: false, recording: false, from: 4.01, reach: 7 });
    expect(advanceTake(stopped, ev({ playing: false, recording: false }), ctx())).toBe(stopped);
    const next = advanceTake(stopped, ev({ countIn: true, beat: 20 }), ctx());
    expect(next).toMatchObject({ active: true, reach: null, wrapped: false, from: 24.5 });
  });

  it('a plain play is no take', () => {
    expect(advanceTake(IDLE_TAKE, ev({ recording: false, beat: 3 }), ctx())).toBe(IDLE_TAKE);
  });
});
