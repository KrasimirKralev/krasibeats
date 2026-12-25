import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../test/helpers.ts';
import { buildWav } from '../../test/wav-builder.ts';
import { computePeaks, FRAMES_PER_PEAK, getPeaks } from './peaks.ts';
import { writeFloatWav } from './wav.ts';

let dir: string;
beforeAll(async () => {
  dir = await makeTempDir('peaks');
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** 600 frames: a bucket of 0.5, a bucket from -0.25 to 0.75, then a partial bucket out of range. */
function knownMono(): Float32Array {
  const s = new Float32Array(600);
  for (let i = 0; i < 256; i++) s[i] = 0.5;
  for (let i = 256; i < 512; i++) s[i] = i === 300 ? -0.25 : i === 400 ? 0.75 : 0.25;
  for (let i = 512; i < 600; i++) s[i] = i % 2 ? 1.5 : -2;
  return s;
}

describe('computePeaks', () => {
  it('gives [min, max] Int8 pairs per 256 frames, the last bucket partial', async () => {
    const path = join(dir, 'mono.wav');
    await writeFloatWav(path, [knownMono()], 48000);
    const peaks = await computePeaks(path);
    expect(FRAMES_PER_PEAK).toBe(256);
    expect(peaks).toMatchObject({ framesPerPeak: 256, sampleRate: 48000, frames: 600 });
    expect(Array.from(peaks.data)).toEqual([64, 64, -32, 95, -127, 127]);
  });

  it('mixes stereo int16 down to mono', async () => {
    const left = Array.from({ length: 300 }, (_, i) => (i < 256 ? 0.5 : -0.5));
    const right = Array.from({ length: 300 }, () => 0);
    const path = join(dir, 'stereo16.wav');
    await writeFile(path, buildWav({ format: 'int', bits: 16, channels: [left, right] }));
    const peaks = await computePeaks(path);
    expect(peaks.frames).toBe(300);
    expect(Array.from(peaks.data)).toEqual([32, 32, -32, -32]);
  });

  it('reads int24 and an unfinished header', async () => {
    const samples = Array.from({ length: 256 }, (_, i) => (i % 2 ? 0.5 : -0.5));
    const path = join(dir, 'crash24.wav');
    await writeFile(
      path,
      buildWav({
        format: 'int',
        bits: 24,
        channels: [samples],
        headerDataSize: 0,
        sampleRate: 44100,
      }),
    );
    const peaks = await computePeaks(path);
    expect(peaks).toMatchObject({ frames: 256, sampleRate: 44100 });
    expect(Array.from(peaks.data)).toEqual([-63, 64]);
  });

  it('gives no data for an empty take', async () => {
    const path = join(dir, 'empty.wav');
    await writeFile(path, buildWav({ format: 'float', bits: 32, channels: [[]] }));
    const peaks = await computePeaks(path);
    expect(peaks.frames).toBe(0);
    expect(peaks.data.length).toBe(0);
  });
});

describe('getPeaks', () => {
  it('writes <file>.peaks and reuses it while the WAV is unchanged', async () => {
    const path = join(dir, 'cached.wav');
    await writeFloatWav(path, [knownMono()], 48000);
    const first = await getPeaks(path);
    expect(Array.from(first.data)).toEqual([64, 64, -32, 95, -127, 127]);
    const cache = await readFile(`${path}.peaks`);
    // Tamper with the cached data: a reused cache returns the tampered bytes.
    const tampered = Buffer.from(cache);
    tampered[tampered.length - 1] = 7;
    await writeFile(`${path}.peaks`, tampered);
    const second = await getPeaks(path);
    expect(Array.from(second.data)).toEqual([64, 64, -32, 95, -127, 7]);
    expect(second).toMatchObject({ frames: 600, sampleRate: 48000, framesPerPeak: 256 });
  });

  it('recomputes when the WAV grows (a take being recorded)', async () => {
    const path = join(dir, 'growing.wav');
    await writeFloatWav(path, [new Float32Array(256).fill(0.5)], 48000);
    expect(Array.from((await getPeaks(path)).data)).toEqual([64, 64]);
    const before = await stat(`${path}.peaks`);
    await writeFloatWav(path, [new Float32Array(512).fill(-0.5)], 48000);
    const grown = await getPeaks(path);
    expect(grown.frames).toBe(512);
    expect(Array.from(grown.data)).toEqual([-63, -63, -63, -63]);
    const after = await stat(`${path}.peaks`);
    expect(after.size).toBeGreaterThan(before.size);
  });

  it('ignores a broken cache file', async () => {
    const path = join(dir, 'broken.wav');
    await writeFloatWav(path, [new Float32Array(10).fill(0.5)], 48000);
    await writeFile(`${path}.peaks`, Buffer.from('not a peaks file'));
    expect(Array.from((await getPeaks(path)).data)).toEqual([64, 64]);
  });

  it('rejects when the WAV is missing', async () => {
    await expect(getPeaks(join(dir, 'nope.wav'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
