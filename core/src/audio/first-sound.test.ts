import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../test/helpers.ts';
import { buildWav, sine } from '../../test/wav-builder.ts';
import { firstSound, playingLevel } from './first-sound.ts';
import { writeFloatWav } from './wav.ts';

const RATE = 48000;
const db = (v: number) => 10 ** (v / 20);

let dir = '';
beforeAll(async () => {
  dir = await makeTempDir('first-sound');
});
afterAll(() => rm(dir, { recursive: true, force: true }));

/** Noise of an input, the same in every run: `level` is its RMS in dB. */
function noise(seconds: number, level: number): Float32Array {
  let seed = 1;
  return Float32Array.from({ length: Math.round(seconds * RATE) }, () => {
    seed = (seed * 48271) % 2147483647;
    return (seed / 2147483647 - 0.5) * Math.sqrt(12) * db(level);
  });
}

/** Adds a 196 Hz tone with a peak of `level` dB from one second to another. */
function tone(into: Float32Array, from: number, to: number, level: number): Float32Array {
  for (let i = Math.round(from * RATE); i < Math.min(into.length, Math.round(to * RATE)); i++) {
    into[i]! += db(level) * Math.sin((2 * Math.PI * 196 * i) / RATE);
  }
  return into;
}

async function file(name: string, samples: Float32Array): Promise<string> {
  const path = join(dir, name);
  await writeFloatWav(path, [samples], RATE);
  return path;
}

describe('firstSound', () => {
  it('is where the playing begins after bars of waiting', async () => {
    const path = await file('wait.wav', tone(noise(12, -70), 9.8, 12, -12));
    const level = await playingLevel(path, 2.1);
    expect(await firstSound(path, level, 2.1)).toBeCloseTo(9.8, 1);
  });

  it('is the point it was asked for when somebody plays already', async () => {
    const path = await file('plays.wav', tone(noise(4, -70), 1.5, 4, -12));
    expect(await firstSound(path, await playingLevel(path, 1), 2)).toBeCloseTo(2, 2);
  });

  it('is null in a take nobody played in, and past the end of one', async () => {
    const path = await file('nothing.wav', noise(3, -70));
    const level = await playingLevel(path, 1);
    expect(await firstSound(path, level, 1)).toBeNull();
    expect(await firstSound(path, level, 8)).toBeNull();
  });

  it('a place no recording has, from a broken song file, is no search without an end', async () => {
    const path = await file('place.wav', tone(noise(3, -70), 1, 3, -12));
    expect(await firstSound(path, -60, -1e300)).toBeCloseTo(1, 1);
    expect(await firstSound(path, -60, -Infinity)).toBeCloseTo(1, 1);
    expect(await firstSound(path, -60, Infinity)).toBeNull();
    expect(await firstSound(path, -60, NaN)).toBeNull();
  });

  it('a count-in longer than the file is read as far as the file goes', async () => {
    const path = await file('long-count.wav', noise(2, -52));
    expect(await playingLevel(path, 1e12)).toBeCloseTo(-42, 0);
    expect(await playingLevel(path, Infinity)).toBeCloseTo(-42, 0);
    expect(await playingLevel(path, NaN)).toBe(-60);
  });

  it('hum of the input is not playing: the count-in says how loud it is', async () => {
    const path = await file('hum.wav', tone(noise(6, -52), 4, 6, -20));
    const level = await playingLevel(path, 2);
    expect(level).toBeCloseTo(-42, 0);
    expect(await firstSound(path, level, 2)).toBeCloseTo(4, 1);
  });

  it('without a count-in, or with a player who plays through it, the bounds hold', async () => {
    const path = await file('through.wav', tone(noise(3, -70), 0, 3, -12));
    expect(await playingLevel(path, 0)).toBe(-60);
    expect(await playingLevel(path, 0.3)).toBe(-60);
    expect(await playingLevel(path, 2)).toBe(-40);
  });

  it('a click of the metronome in the microphone is not playing', async () => {
    const samples = noise(6, -70);
    for (const at of [2, 2.5, 3, 3.5]) tone(samples, at, at + 0.02, -20);
    const path = await file('clicks.wav', tone(samples, 4, 6, -12));
    expect(await firstSound(path, await playingLevel(path, 1.9), 1.9)).toBeCloseTo(4, 1);
  });

  it('a note that swells out of nothing begins where it can first be heard', async () => {
    // From -90 dB to -12 dB in three seconds: it passes -60 dB (RMS) after 1.27 s.
    const samples = noise(6, -80);
    for (let i = 2 * RATE; i < 5 * RATE; i++) {
      const level = -90 + (26 * (i - 2 * RATE)) / RATE;
      samples[i]! += db(level) * Math.sin((2 * Math.PI * 196 * i) / RATE);
    }
    const path = await file('swell.wav', samples);
    const at = (await firstSound(path, await playingLevel(path, 2), 2))!;
    expect(at).toBeGreaterThan(3);
    expect(at).toBeLessThan(3.4);
  });

  it('looks no further than it is told', async () => {
    const path = await file('until.wav', tone(noise(6, -70), 4, 6, -12));
    expect(await firstSound(path, -60, 1, 4)).toBeNull();
    expect(await firstSound(path, -60, 1, 4.2)).toBeCloseTo(4, 1);
  });

  it('a take that starts late in the song is silent before its file', async () => {
    const path = await file('late.wav', tone(noise(2, -70), 0.5, 2, -12));
    expect(await firstSound(path, -60, -3)).toBeCloseTo(0.5, 1);
  });

  it('hears either side of a stereo file, at any rate and depth, and no DC offset', async () => {
    const rate = 44100;
    const quiet = Array.from({ length: 3 * rate }, () => 0.2);
    const right = [...quiet.slice(rate * 2), ...sine(rate, 196, 0.3, rate).map((v) => v + 0.2)];
    const path = join(dir, 'stereo.wav');
    const left = quiet.slice(0, right.length);
    await writeFile(
      path,
      buildWav({ format: 'int', bits: 24, sampleRate: rate, channels: [left, right] }),
    );
    expect(await firstSound(path, -60, 0)).toBeCloseTo(1, 1);
  });
});
