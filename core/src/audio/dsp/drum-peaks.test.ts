import { describe, expect, it } from 'vitest';
import { AHEAD, drumPeaks } from './drum-peaks.ts';
import { HEARD } from './drum-net.ts';

/** Curves of `frames` frames with a bump of `height` around each time (seconds). */
function curves(frames: number, bumps: [curve: number, time: number, height: number][], floor = 0) {
  const out = new Float32Array(frames * HEARD.length).fill(floor);
  for (const [curve, time, height] of bumps) {
    for (let f = 0; f < frames; f++) {
      const away = f - time * 100;
      out[f * HEARD.length + curve]! += height * Math.exp(-0.5 * (away / 1.2) ** 2);
    }
  }
  return out;
}

describe('drumPeaks', () => {
  it('finds a hit between two frames, a little after the curve', () => {
    const [hit, ...more] = drumPeaks(curves(100, [[0, 0.3037, 0.9]]));
    expect(more).toEqual([]);
    expect(hit!.time).toBeCloseTo(0.3037 + AHEAD, 3);
    expect(hit).toMatchObject({ curve: 0 });
    expect(hit!.height).toBeGreaterThan(0.85);
  });

  it('gives the hits of all curves in the order of time', () => {
    const hits = drumPeaks(
      curves(200, [
        [3, 0.5, 0.8],
        [0, 0.5, 0.9],
        [1, 1.0, 0.7],
        [3, 0.75, 0.8],
        [0, 1.98, 0.9],
      ]),
    );
    expect(hits.map((h) => [h.curve, h.time.toFixed(2)])).toEqual([
      [0, '0.51'],
      [3, '0.51'],
      [3, '0.76'],
      [1, '1.01'],
      [0, '1.99'],
    ]);
  });

  it('leaves out what is too low or does not stand out', () => {
    expect(drumPeaks(curves(100, [[0, 0.5, 0.2]]))).toEqual([]);
    // High all the time: nobody hits there.
    expect(drumPeaks(curves(100, [[4, 0.5, 0.05]], 0.6))).toEqual([]);
    expect(drumPeaks(new Float32Array(0))).toEqual([]);
  });

  it('believes a tom that comes with a kick or a snare only when it is surer', () => {
    const toms = (height: number, ...others: [curve: number, time: number, height: number][]) =>
      drumPeaks(curves(100, [[2, 0.5, height], ...others])).filter((h) => h.curve === 2).length;
    expect(toms(0.6)).toBe(1);
    expect(toms(0.6, [0, 0.5, 0.9])).toBe(0);
    expect(toms(0.6, [1, 0.51, 0.9])).toBe(0);
    // A floor tom that goes along with the kick.
    expect(toms(0.8, [0, 0.5, 0.9])).toBe(1);
    // A stroke of its own, just after the snare; a hi-hat says nothing about toms.
    expect(toms(0.6, [1, 0.45, 0.9])).toBe(1);
    expect(toms(0.6, [3, 0.5, 0.9])).toBe(1);
  });

  it('takes two peaks side by side for one hit, and two 60 ms apart for two', () => {
    const at = (gap: number) =>
      drumPeaks(
        curves(100, [
          [1, 0.5, 0.8],
          [1, 0.5 + gap, 0.8],
        ]),
      ).length;
    expect(at(0.02)).toBe(1);
    expect(at(0.06)).toBe(2);
  });
});
