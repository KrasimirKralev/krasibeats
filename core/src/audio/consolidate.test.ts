import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setLogSink } from '../log.ts';
import type { AudioClip } from '../model/types.ts';
import { makeTempDir } from '../../test/helpers.ts';
import { consolidateClips } from './consolidate.ts';
import { readWavFrames, readWavInfo, writeFloatWav } from './wav.ts';

// 1000 Hz and 120 bpm keep positions exact: one beat = 0.5 s = 500 frames.
const RATE = 1000;
const TEMPO = 120;

let songDir: string;
let counter = 0;

beforeAll(async () => {
  songDir = await makeTempDir('consolidate');
  await mkdir(join(songDir, 'audio'));
  await writeFloatWav(join(songDir, 'audio/const.wav'), [new Float32Array(2000).fill(0.5)], RATE);
  await writeFloatWav(
    join(songDir, 'audio/ramp.wav'),
    [Float32Array.from({ length: 2000 }, (_, i) => i / 2000)],
    RATE,
  );
  await writeFloatWav(
    join(songDir, 'audio/stereo.wav'),
    [new Float32Array(1000).fill(0.25), new Float32Array(1000).fill(-0.25)],
    RATE,
  );
});
afterAll(async () => {
  await rm(songDir, { recursive: true, force: true });
});

function clip(over: Partial<AudioClip> & { file: string; offset?: number }): AudioClip {
  const { file, offset = 0, ...rest } = over;
  return {
    id: `c${++counter}`,
    kind: 'audio',
    name: 'C',
    start: 0,
    length: 1,
    gain: 0,
    fadeIn: 0,
    fadeOut: 0,
    takes: [{ id: `t${counter}`, file, offset }],
    activeTake: 0,
    ...rest,
  };
}

async function run(clips: AudioClip[], sampleRate = RATE) {
  const outFile = join(songDir, `audio/out-${++counter}.wav`);
  const result = await consolidateClips({ songDir, tempo: TEMPO, sampleRate, clips, outFile });
  const info = await readWavInfo(outFile);
  const channels = await readWavFrames(outFile, info, 0, info.frames);
  return { result, info, channels };
}

describe('consolidateClips', () => {
  it('mixes two clips with a gap at their positions, gain applied', async () => {
    const { result, info, channels } = await run([
      clip({ file: 'audio/const.wav', start: 0, length: 1 }),
      clip({ file: 'audio/ramp.wav', start: 2, length: 1, offset: 1, gain: 20 * Math.log10(0.5) }),
    ]);
    expect(result).toEqual({ frames: 1500, channels: 1, seconds: 1.5 });
    expect(info).toMatchObject({
      format: 'float',
      bitsPerSample: 32,
      sampleRate: RATE,
      frames: 1500,
    });
    const [out] = channels;
    expect(out![0]).toBeCloseTo(0.5, 6);
    expect(out![499]).toBeCloseTo(0.5, 6);
    expect(out![500]).toBe(0);
    expect(out![999]).toBe(0);
    expect(out![1000]).toBeCloseTo(0.5 * (1000 / 2000), 5);
    expect(out![1499]).toBeCloseTo(0.5 * (1499 / 2000), 5);
  });

  it('plays silence before a negative offset and after the file end', async () => {
    const { channels } = await run([
      clip({ file: 'audio/const.wav', start: 0, length: 6, offset: -0.2 }),
    ]);
    const [out] = channels;
    expect(out!.length).toBe(3000);
    expect(out![199]).toBe(0);
    expect(out![200]).toBeCloseTo(0.5, 6);
    expect(out![2199]).toBeCloseTo(0.5, 6);
    expect(out![2200]).toBe(0);
  });

  it('writes stereo when one source is stereo; mono sources go to both sides', async () => {
    const { result, channels } = await run([
      clip({ file: 'audio/const.wav', start: 0, length: 1 }),
      clip({ file: 'audio/stereo.wav', start: 1, length: 1 }),
    ]);
    expect(result.channels).toBe(2);
    const [left, right] = channels;
    expect(left![0]).toBeCloseTo(0.5, 6);
    expect(right![0]).toBeCloseTo(0.5, 6);
    expect(left![500]).toBeCloseTo(0.25, 6);
    expect(right![500]).toBeCloseTo(-0.25, 6);
  });

  it('bakes only the inner fades', async () => {
    const { channels } = await run([
      clip({ file: 'audio/const.wav', start: 0, length: 1, fadeIn: 0.1, fadeOut: 0.1 }),
      clip({
        file: 'audio/const.wav',
        start: 1,
        length: 1,
        fadeIn: 0.1,
        fadeOut: 0.1,
        offset: 0.5,
      }),
    ]);
    const [out] = channels;
    // Outer fades stay clip fades, so the outer edges are untouched.
    expect(out![0]).toBeCloseTo(0.5, 6);
    expect(out![999]).toBeCloseTo(0.5, 6);
    // Inner fade-out of clip 1 and fade-in of clip 2 are in the audio.
    expect(out![450]).toBeCloseTo(0.25, 6);
    expect(out![499]).toBeLessThan(0.01);
    expect(out![500]).toBe(0);
    expect(out![550]).toBeCloseTo(0.25, 6);
    expect(out![700]).toBeCloseTo(0.5, 6);
  });

  it('resamples a 44.1 kHz take to the song rate', async () => {
    const path = join(songDir, 'audio/ramp44.wav');
    await writeFloatWav(path, [Float32Array.from({ length: 44100 }, (_, i) => i / 44100)], 44100);
    const { result, channels } = await run(
      [clip({ file: 'audio/ramp44.wav', start: 0, length: 2 })],
      48000,
    );
    expect(result.frames).toBe(48000);
    const [out] = channels;
    expect(out![24000]).toBeCloseTo(0.5, 4);
    expect(out![12000]).toBeCloseTo(0.25, 4);
  });

  it('uses the active take', async () => {
    const c = clip({ file: 'audio/const.wav', start: 0, length: 1 });
    c.takes.push({ id: 'other', file: 'audio/ramp.wav', offset: 0.5 });
    c.activeTake = 1;
    const [out] = (await run([c])).channels;
    expect(out![0]).toBeCloseTo(500 / 2000, 6);
  });

  it('plays a missing take file as silence', async () => {
    const lines: string[] = [];
    setLogSink((_level, line) => lines.push(line));
    try {
      const { result, channels } = await run([clip({ file: 'audio/missing.wav', length: 1 })]);
      expect(result).toEqual({ frames: 500, channels: 1, seconds: 0.5 });
      expect(channels[0]!.every((v) => v === 0)).toBe(true);
    } finally {
      setLogSink(null);
    }
    expect(lines.join('\n')).toContain('audio/missing.wav');
  });
});

describe('consolidateClips paths', () => {
  it('refuses a take file outside the song audio folder', async () => {
    const clip: AudioClip = {
      id: 'c1',
      kind: 'audio',
      name: 'x',
      start: 0,
      length: 1,
      gain: 0,
      fadeIn: 0,
      fadeOut: 0,
      takes: [{ id: 't1', file: '../../.ssh/id_rsa', offset: 0 }],
      activeTake: 0,
    };
    const outFile = join(songDir, 'audio', 'refused.wav');
    await expect(
      consolidateClips({ songDir, tempo: 120, sampleRate: 48000, clips: [clip], outFile }),
    ).rejects.toThrow(/plain file name inside audio/);
  });
});
