import { describe, expect, it } from 'vitest';
import { beatBands } from './beat-bands.ts';
import { MELS } from './beat-net.ts';
import { DRUM_RATE } from './drum-bands.ts';

/** Four tones: how fast and how loud. */
const TONES = [
  [110, 0.3],
  [880, 0.2],
  [3000, 0.1],
  [9000, 0.05],
] as const;

/** What the authors' own code hears of them at its rate of 22.05 kHz: the loud bands of a frame. */
// prettier-ignore
const HEARD: Record<number, number[]> = {
  0: [3.326, 6.711, 7.882, 7.204, 3.792, 2.368, 1.549],
  29: [1.873, 3.131, 6.15, 7.308, 7.011, 5.167, 2.362],
  76: [0.706, 1.871, 6.343, 6.992, 3.094, 0.936, 0.379],
  119: [0.104, 6.218, 5.73, 0.049],
};

describe('beatBands', () => {
  it('hears at 44.1 kHz what the original hears at half of it', () => {
    const x = Float32Array.from({ length: 4 * DRUM_RATE }, (_, i) =>
      TONES.reduce(
        (sum, [hz, loud]) => sum + loud * Math.sin((2 * Math.PI * hz * i) / DRUM_RATE),
        0,
      ),
    );
    const bands = beatBands(x, 200);
    expect(bands).toHaveLength(200 * MELS);
    for (const [first, values] of Object.entries(HEARD)) {
      const from = 100 * MELS + Number(first);
      const ours = [...bands.subarray(from, from + values.length)];
      for (const [i, value] of values.entries()) expect(ours[i]).toBeCloseTo(value, 1);
    }
    // Nothing of the lowest tone is heard between it and the next.
    expect(Math.max(...bands.subarray(100 * MELS + 48, 100 * MELS + 68))).toBeLessThan(0.05);
  });

  it('is silent where there is no sound, and past its end', () => {
    expect(beatBands(new Float32Array(DRUM_RATE), 60).every((v) => v === 0)).toBe(true);
  });
});
