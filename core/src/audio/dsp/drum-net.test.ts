import { describe, expect, it } from 'vitest';
import { madeUpNumbers, madeUpWeights } from '../fixtures/made-up-net.ts';
import { BANDS, drumNet, HEARD, hearDrums } from './drum-net.ts';

/**
 * What the authors' own network (PyTorch) says with the same made-up weights to the same made-up
 * spectrogram: some of its 260 frames, among them both ends and where two blocks meet.
 */
const SAID: Record<number, number[]> = {
  0: [0.098381, 0.252471, 0.826671, 0.235473, 0.290686],
  1: [0.06581, 0.089326, 0.803146, 0.094135, 0.320192],
  40: [0.016181, 0.070826, 0.891151, 0.006796, 0.71529],
  191: [0.006398, 0.113762, 0.925339, 0.001176, 0.761595],
  192: [0.004743, 0.099288, 0.928617, 0.001049, 0.772382],
  193: [0.005009, 0.103714, 0.919826, 0.001083, 0.803066],
  258: [0.046205, 0.324555, 0.786803, 0.004226, 0.675821],
  259: [0.085318, 0.445064, 0.721639, 0.008612, 0.647687],
};

describe('hearDrums', () => {
  it('says what the original network says', () => {
    const net = drumNet(madeUpWeights);
    const number = madeUpNumbers(7);
    const curves = hearDrums(
      net,
      Float32Array.from({ length: 260 * BANDS }, () => number() * 3),
    );
    expect(curves).toHaveLength(260 * HEARD.length);
    for (const [frame, said] of Object.entries(SAID)) {
      const from = Number(frame) * HEARD.length;
      const ours = [...curves.subarray(from, from + HEARD.length)];
      for (const [i, value] of said.entries()) expect(ours[i]).toBeCloseTo(value, 5);
    }
  });
});
