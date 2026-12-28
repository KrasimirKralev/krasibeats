import { describe, expect, it } from 'vitest';
import { madeUpBeatWeights, madeUpNumbers } from '../fixtures/made-up-net.ts';
import { beatNet, hearBeats, MELS, PIECE } from './beat-net.ts';

/**
 * What the authors' own network (PyTorch) says with the same made-up weights to the same made-up
 * spectrogram: some of its 80 frames, among them both ends and where two blocks meet.
 */
const SAID: Record<number, [beat: number, first: number]> = {
  0: [-0.37272, -0.04843],
  1: [-0.4788, -0.32741],
  15: [-0.26658, -0.05637],
  16: [0.09102, 0.09743],
  40: [-0.05814, -0.10421],
  63: [-0.18024, -0.0676],
  64: [-0.24701, -0.14335],
  78: [-0.08531, 0.14948],
  79: [-0.01822, 0.34029],
};

describe('hearBeats', () => {
  const net = beatNet(madeUpBeatWeights);
  const number = madeUpNumbers(11);
  const spectrogram = Float32Array.from({ length: 80 * MELS }, () => number() * 6);

  it('says what the original network says', () => {
    const said = hearBeats(net, spectrogram);
    expect(said).toHaveLength(80 * 2);
    for (const [frame, [beat, first]] of Object.entries(SAID)) {
      expect(said[2 * Number(frame)]).toBeCloseTo(beat, 4);
      expect(said[2 * Number(frame) + 1]).toBeCloseTo(first, 4);
    }
  });

  it('keeps nothing of one piece for the next', () => {
    const before = hearBeats(net, spectrogram);
    const longer = hearBeats(
      net,
      Float32Array.from({ length: PIECE * MELS }, () => number() * 6),
    );
    expect(longer).toHaveLength(PIECE * 2);
    expect(longer.every(Number.isFinite)).toBe(true);
    expect(hearBeats(net, spectrogram)).toEqual(before);
  });
});
