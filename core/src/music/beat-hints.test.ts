import { describe, expect, it } from 'vitest';
import { agreementWith, HINTS_A_SECOND } from './beat-hints.ts';
import type { BeatHints } from './beat-hints.ts';

/** What the network says where it hears something, and where it hears nothing. */
const [YES, NO] = [4, -5];

/** Fifteen seconds from `start` on, with a beat at each of `beats` and a bar at each of `firsts`. */
function heard(start: number, beats: number[], firsts: number[]): BeatHints {
  const said = new Float32Array(2 * 15 * HINTS_A_SECOND).fill(NO);
  for (const [kind, times] of [beats, firsts].entries()) {
    for (const time of times) {
      const frame = Math.round((time - start) * HINTS_A_SECOND);
      if (frame >= 0 && 2 * frame < said.length) said[2 * frame + kind] = YES;
    }
  }
  return { start, said };
}

/** Every `every` seconds from `from` on, for a minute. */
const row = (from: number, every: number) =>
  Array.from({ length: Math.ceil(60 / every) }, (_, i) => from + i * every);

describe('agreementWith', () => {
  const beats = row(0.3, 0.5);
  const firsts = row(0.8, 2);
  const agrees = agreementWith([heard(0, beats, firsts), heard(30, beats, firsts)])!;
  const right = agrees(beats, firsts);

  it('likes the count that was heard', () => {
    expect(right).toBeGreaterThan(-0.1);
    // A little early or late is the same.
    const early = (times: number[]) => times.map((t) => t - 0.03);
    expect(agrees(early(beats), early(firsts))).toBeGreaterThan(-0.1);
  });

  it.each([
    ['half the tempo', row(0.8, 1), row(0.8, 4)],
    ['twice the tempo', row(0.3, 0.25), row(0.8, 1)],
    ['three for two', row(0.3, 1 / 3), row(0.3, 4 / 3)],
    ['a bar that starts elsewhere', beats, row(0.3, 2)],
    ['beats between the beats', row(0.55, 0.5), row(0.55, 2)],
  ])('has something against %s', (_, other, starts) => {
    expect(agrees(other, starts)).toBeLessThan(right - 1);
  });

  it('says nothing when next to nothing was heard', () => {
    expect(agreementWith([])).toBeNull();
    expect(agreementWith([heard(0, [], [])])).toBeNull();
    expect(agreementWith([heard(0, [3, 5], [3])])).toBeNull();
  });

  it('goes by the beats alone when no bar was heard', () => {
    const only = agreementWith([heard(0, beats, [])])!;
    expect(only(beats, firsts)).toBe(only(beats, row(0.3, 2)));
    expect(only(beats, firsts)).toBeGreaterThan(only(row(0.8, 1), []) + 1);
  });
});
