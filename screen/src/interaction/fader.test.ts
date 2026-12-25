import { describe, expect, it } from 'vitest';
import { decayed, faderDb, faderPos, litSegments, meterLevel, segmentBand } from './fader.ts';

describe('fader', () => {
  it('uses the mockup curve and inverts it', () => {
    expect(faderPos(6)).toBe(0);
    expect(faderPos(-60)).toBe(1);
    expect(faderPos(0)).toBeCloseTo(Math.pow(6 / 66, 0.6), 9);
    for (const db of [-48, -24, -10.5, -6, 0, 3, 6])
      expect(faderDb(faderPos(db))).toBeCloseTo(db, 1);
    expect(faderDb(2)).toBe(-60);
    expect(faderDb(-1)).toBe(6);
  });
});

describe('meters', () => {
  it('maps dBFS onto 0..1 over 60 dB', () => {
    expect(meterLevel(0)).toBe(1);
    expect(meterLevel(-60)).toBe(0);
    expect(meterLevel(-30)).toBe(0.5);
    expect(meterLevel(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(meterLevel(6)).toBe(1);
  });

  it('lights segments like the mockup segs()', () => {
    expect(litSegments(0.62, 16)).toBe(9);
    expect(litSegments(0.78, 16)).toBe(12);
    expect(litSegments(1, 9)).toBe(9);
    expect(segmentBand(0, 16)).toBe('lo');
    expect(segmentBand(11, 16)).toBe('mid');
    expect(segmentBand(15, 16)).toBe('hi');
  });

  it('rises at once and falls slowly', () => {
    expect(decayed(-30, -10, 0.1)).toBe(-10);
    expect(decayed(-10, -60, 0.1)).toBeCloseTo(-13.6, 6);
    expect(decayed(-59, -60, 1)).toBe(-60);
  });
});
