import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setLogSink } from '../log.ts';
import { makeTempDir } from '../../test/helpers.ts';
import { noiseFloorDb } from './analysis.ts';
import { writeFloatWav } from './wav.ts';

const RATE = 48000;
let dir: string;
let mixed: string;
let silent: string;
let stereo: string;

/** 200 Hz: exactly 10 cycles per 50 ms window, so each window's RMS is amp/√2. */
function tone(frames: number, amp: number, firstFrame = 0): Float32Array {
  return Float32Array.from(
    { length: frames },
    (_, i) => amp * Math.sin((2 * Math.PI * 200 * (i + firstFrame)) / RATE),
  );
}

beforeAll(async () => {
  dir = await makeTempDir('analysis');
  // 2 s: the first 0.4 s at -40 dBFS RMS (amp 0.01·√2), then a loud tone (amp 0.5).
  const quietFrames = 0.4 * RATE;
  const samples = new Float32Array(2 * RATE);
  samples.set(tone(quietFrames, 0.01 * Math.SQRT2));
  samples.set(tone(2 * RATE - quietFrames, 0.5, quietFrames), quietFrames);
  mixed = join(dir, 'mixed.wav');
  await writeFloatWav(mixed, [samples], RATE);
  silent = join(dir, 'silent.wav');
  await writeFloatWav(silent, [new Float32Array(RATE)], RATE);
  // Opposite channels cancel in the mono mix.
  stereo = join(dir, 'stereo.wav');
  await writeFloatWav(stereo, [tone(RATE, 0.5), tone(RATE, -0.5)], RATE);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('noiseFloorDb', () => {
  it('finds the quiet part (10th percentile of 50 ms RMS windows)', async () => {
    const db = await noiseFloorDb([{ file: mixed, offsetSeconds: 0, durationSeconds: 2 }]);
    expect(db).not.toBeNull();
    expect(db!).toBeGreaterThan(-42);
    expect(db!).toBeLessThan(-38);
  });

  it('gives -120 for digital silence, never -Infinity', async () => {
    expect(await noiseFloorDb([{ file: silent, offsetSeconds: 0, durationSeconds: 1 }])).toBe(-120);
  });

  it('only counts the region the clip plays', async () => {
    const db = await noiseFloorDb([{ file: mixed, offsetSeconds: 0.5, durationSeconds: 1 }]);
    expect(db!).toBeCloseTo(20 * Math.log10(0.5 / Math.SQRT2), 1);
  });

  it('ignores the parts of a region outside the file', async () => {
    const db = await noiseFloorDb([{ file: mixed, offsetSeconds: 1.5, durationSeconds: 10 }]);
    expect(db!).toBeCloseTo(20 * Math.log10(0.5 / Math.SQRT2), 1);
    expect(await noiseFloorDb([{ file: mixed, offsetSeconds: -5, durationSeconds: 1 }])).toBeNull();
  });

  it('uses one window for a region shorter than a window', async () => {
    const db = await noiseFloorDb([{ file: mixed, offsetSeconds: 1, durationSeconds: 0.01 }]);
    expect(db!).toBeGreaterThan(-12);
    expect(db!).toBeLessThan(-6);
  });

  it('measures the mono mix', async () => {
    expect(await noiseFloorDb([{ file: stereo, offsetSeconds: 0, durationSeconds: 1 }])).toBe(-120);
  });

  it('pools windows from several sources and skips missing files', async () => {
    const lines: string[] = [];
    setLogSink((_level, line) => lines.push(line));
    try {
      const db = await noiseFloorDb([
        { file: join(dir, 'missing.wav'), offsetSeconds: 0, durationSeconds: 1 },
        { file: mixed, offsetSeconds: 0.5, durationSeconds: 1 },
        { file: silent, offsetSeconds: 0, durationSeconds: 1 },
      ]);
      expect(db).toBe(-120);
    } finally {
      setLogSink(null);
    }
    expect(lines.join('\n')).toContain('missing.wav');
  });

  it('gives null without any audio', async () => {
    expect(await noiseFloorDb([])).toBeNull();
  });
});
