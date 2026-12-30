// The measuring itself: two mixes are the same only when all of both was compared.
import { expect, test } from '@playwright/test';
import { differenceDb } from './wav.ts';

const side = (...samples: number[]) => Float32Array.from(samples);

test('the difference between two sounds: nothing at all, or the largest one', () => {
  expect(differenceDb([side(0.25, 0.5)], [side(0.25, 0.5)])).toBe(-Infinity);
  expect(differenceDb([side(0.25, 0.5)], [side(0.25, 0.4)])).toBeCloseTo(-20, 4);
});

test('a sound that is shorter, lacks a channel or holds no number is not the same', () => {
  const sound = [side(0.25, 0.5), side(0, 0)];
  for (const other of [
    [side(0.25), side(0)],
    [side(0.25, 0.5)],
    [side(0.25, 0.5), side(0, 0), side(0, 0)],
    [side(0.25, NaN), side(0, 0)],
  ]) {
    expect(() => differenceDb(sound, other)).toThrow(/^cannot compare/);
    expect(() => differenceDb(other, sound)).toThrow(/^cannot compare/);
  }
  expect(() => differenceDb([], [])).toThrow(/^cannot compare/);
});
