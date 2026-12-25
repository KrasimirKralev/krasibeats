import { describe, expect, it } from 'vitest';
import { restMs, tapBpm, tapped, tapText } from './tap-tempo.ts';

/** Taps `beat` ms apart, each off by what the hand is off. */
const taps = (beat: number, count: number, off: readonly number[] = []) =>
  Array.from({ length: count }, (_, i) => 5000 + i * beat + (off[i] ?? 0));

describe('a tapped tempo', () => {
  it('comes with the fourth tap, to a tenth', () => {
    expect(tapBpm(taps(500, 3))).toBeNull();
    expect(tapBpm(taps(500, 4))).toBe(120);
    expect(tapBpm(taps(467.3, 4))).toBe(128.4);
    expect(tapBpm(taps(1333, 6))).toBe(45);
  });

  it('goes by every tap, not by the first and the last alone', () => {
    // Eight beats at 120, the last one 40 ms late: first to last would say 118.7.
    const late = taps(500, 8, [0, 0, 0, 0, 0, 0, 0, 40]);
    expect(Math.abs(tapBpm(late)! - 120)).toBeLessThan(0.9);
    const loose = taps(500, 12, [12, -9, 15, -14, 6, 0, -11, 17, -8, 10, -15, 4]);
    expect(Math.abs(tapBpm(loose)! - 120)).toBeLessThan(0.3);
  });

  it('begins anew after a pause, and when the pace is another one', () => {
    expect(tapped([], 100)).toEqual([100]);
    expect(tapped([100, 600], 1100)).toEqual([100, 600, 1100]);
    // 40 bpm, the slowest tempo, is a tap every 1.5 s: that is no pause yet.
    expect(tapped([100], 1600)).toEqual([100, 1600]);
    expect(tapped([100, 600], 2700)).toEqual([2700]);
    // Twice as fast from here on: the last tap was the first one of the new pace.
    expect(tapped([0, 500, 1000, 1500], 1750)).toEqual([1500, 1750]);
    expect(tapped([0, 250, 500], 1000)).toEqual([500, 1000]);
  });

  it('is done when the next beat has not come', () => {
    expect(restMs([100])).toBe(2000);
    expect(restMs(taps(500, 5))).toBe(750);
    // A fast pace leaves the hand some time, a slow one does not wait for ever.
    expect(restMs(taps(200, 5))).toBe(600);
    expect(restMs(taps(1500, 5))).toBe(2000);
  });

  it('says how many taps are missing, then the tempo; one the song cannot have is no tempo', () => {
    expect(tapText(1, null)).toBe('Tap the beat: 3 more');
    expect(tapText(3, null)).toBe('Tap the beat: 1 more');
    expect(tapText(4, 128.4)).toBe('Tempo 128.4: tap on, or stop to set it');
    expect(tapText(4, 39.9)).toBe('39.9 is too slow: a tempo is 40 to 300');
    expect(tapText(9, 311)).toBe('311 is too fast: a tempo is 40 to 300');
  });
});
