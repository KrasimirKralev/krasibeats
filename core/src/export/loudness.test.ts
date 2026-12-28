// export.mp3 and export.wav with their loudness, on sounds of known level: what the engine renders
// is made here, ffmpeg is the real one, and the files it wrote are decoded again to check them.
import { execFile } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addAudioClip, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { readWavFrames, readWavInfo, writeFloatWav } from '../audio/wav.ts';
import { findExecutable } from '../locations.ts';
import { measureLoudness } from './loudness.ts';

const run = promisify(execFile);
const RATE = 48000;
const FIXED_NOW = new Date(2026, 11, 15, 10, 11, 12).getTime();
type Exported = { file: string; lufs: number; peakDb: number };
/** Sample `i` of what the engine renders. */
type Sound = (i: number) => number;

let ffmpeg: string;
let h: Harness;
beforeAll(async () => {
  ffmpeg = (await findExecutable('ffmpeg'))!;
  expect(ffmpeg, 'ffmpeg must be installed').toBeTruthy();
});
beforeEach(async () => {
  h = await startHarness({ now: () => FIXED_NOW });
  await h.run('song.rename', { name: 'Night Drive' });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.close();
});

const amp = (db: number) => 10 ** (db / 20);
const sine =
  (db: number, hz = 997): Sound =>
  (i) =>
    amp(db) * Math.sin((2 * Math.PI * hz * i) / RATE);
/** Short hits over a quiet tone: the hits stand far above the loudness. `db` moves it all. */
const hits =
  (db: number): Sound =>
  (i) => {
    const t = i / RATE;
    const hit = 0.8 * Math.exp(-40 * (t % 0.5)) * Math.sin(2 * Math.PI * 180 * t);
    return amp(db) * (hit + 0.12 * Math.sin(2 * Math.PI * 440 * t));
  };

/** The engine renders `sound` for `seconds`, the same on both sides. */
function rendersAs(sound: Sound, seconds = 10): void {
  const { engine } = h;
  const request = engine.request.bind(engine);
  engine.request = (async (req: Parameters<typeof request>[0]) => {
    if (req.type !== 'render') return request(req);
    const x = Float32Array.from({ length: seconds * RATE }, (_, i) => sound(i));
    await writeFloatWav(req.file, [x, x], RATE);
    return { file: req.file, seconds };
  }) as typeof engine.request;
}
const exported = (format: 'mp3' | 'wav', args: object = {}) =>
  h.run<Exported>(`export.${format}`, { start: 0, end: 20, ...args });

/** The left channel of a file, decoded by ffmpeg into floats. */
async function decoded(file: string): Promise<Float32Array> {
  const { stdout } = await run(
    ffmpeg,
    ['-v', 'error', '-i', file, '-af', 'pan=mono|c0=c0', '-f', 'f32le', '-'],
    { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 },
  );
  return new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 4));
}
const exportsOf = () => readdir(join(h.core.songDir, 'exports'));

describe('measureLoudness', () => {
  it.each([-14, -23])('a stereo 997 Hz sine at %d dBFS reads as many LUFS', async (level) => {
    const file = await h.wav('tone.wav', 0.01);
    const path = join(h.core.songDir, file);
    const x = Float32Array.from({ length: 10 * RATE }, (_, i) => sine(level)(i));
    await writeFloatWav(path, [x, x], RATE);
    const { lufs, peakDb } = await measureLoudness(ffmpeg, path);
    expect(Math.abs(lufs - level)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(peakDb - level)).toBeLessThanOrEqual(0.1);
  });

  it('of a stretch alone: what is louder before and after it does not count', async () => {
    const path = join(h.core.songDir, await h.wav('parts.wav', 0.01));
    // 3 s loud, 4 s soft, 3 s loud.
    const level = (i: number) => (i >= 3 * RATE && i < 7 * RATE ? -30 : -10);
    const x = Float32Array.from({ length: 10 * RATE }, (_, i) => sine(level(i))(i));
    await writeFloatWav(path, [x, x], RATE);
    const { lufs, peakDb } = await measureLoudness(ffmpeg, path, { start: 3, seconds: 4 });
    expect(Math.abs(lufs + 30)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(peakDb + 30)).toBeLessThanOrEqual(0.2);
    expect((await measureLoudness(ffmpeg, path)).lufs).toBeGreaterThan(-12);
  });

  it('a mono recording is as loud as the same sound on both sides, which is how it plays', async () => {
    const x = Float32Array.from({ length: 4 * RATE }, (_, i) => sine(-20)(i));
    const read = async (channels: Float32Array[]) => {
      const path = join(h.core.songDir, 'sides.wav');
      await writeFloatWav(path, channels, RATE);
      return (await measureLoudness(ffmpeg, path)).lufs;
    };
    expect(Math.abs((await read([x])) - (await read([x, x])))).toBeLessThanOrEqual(0.1);
  });
});

describe('the mix as it is', () => {
  it('export.mp3 says how loud the file is, and changes nothing about the sound', async () => {
    rendersAs(sine(-20));
    const result = await exported('mp3');
    expect(basename(result.file)).toBe('Night Drive-20261215-101112.mp3');
    expect(Math.abs(result.lufs + 20)).toBeLessThanOrEqual(0.2);
    expect(Math.abs(result.peakDb + 20)).toBeLessThanOrEqual(0.3);
    const x = await decoded(result.file);
    const middle = x.slice(2 * RATE, 8 * RATE);
    expect(Math.abs(20 * Math.log10(Math.max(...middle.subarray(0, 48000))) + 20)).toBeLessThan(
      0.3,
    );
    expect(await exportsOf()).toEqual([basename(result.file)]);
  });

  it('export.wav writes the render as 24 bits at the rate of the song, sample for sample', async () => {
    const sound = hits(-3);
    rendersAs(sound, 4);
    const { file, lufs, peakDb } = await exported('wav');
    expect(file).toBe(join(h.core.songDir, 'exports', 'Night Drive-20261215-101112.wav'));
    const info = await readWavInfo(file);
    expect(info).toMatchObject({
      format: 'int',
      bitsPerSample: 24,
      channels: 2,
      sampleRate: RATE,
      frames: 4 * RATE,
    });
    const [left] = await readWavFrames(file, info, 0, info.frames);
    let worst = 0;
    for (let i = 0; i < info.frames; i += 1)
      worst = Math.max(worst, Math.abs(left![i]! - sound(i)));
    expect(worst).toBeLessThan(1.5 / 2 ** 23);
    expect(await measureLoudness(ffmpeg, file)).toEqual({ lufs, peakDb });
    expect(await exportsOf()).toEqual([basename(file)]);
  });

  it('silence has a loudness JSON can carry', async () => {
    rendersAs(() => 0, 3);
    expect(await exported('wav')).toMatchObject({ lufs: -70, peakDb: -120 });
    expect(await exported('wav', { loudness: 'streaming' })).toMatchObject({ lufs: -70 });
  });
});

describe('streaming: -14 LUFS, no true peak above -1 dB', () => {
  const streaming = (format: 'mp3' | 'wav') => exported(format, { loudness: 'streaming' });

  it.each([
    ['wav', -30],
    ['mp3', -30],
    ['wav', -6],
    ['mp3', -6],
  ] as const)('%s of a sine at %d dB: only its level changes', async (format, level) => {
    rendersAs(sine(level));
    const { file, lufs, peakDb } = await streaming(format);
    expect(Math.abs(lufs + 14)).toBeLessThanOrEqual(0.2);
    expect(Math.abs(peakDb + 14)).toBeLessThanOrEqual(0.3);
    if (format === 'mp3') return;
    const x = await decoded(file);
    expect(x).toHaveLength(10 * RATE);
    const gain = amp(-14 - level);
    let worst = 0;
    for (let i = 0; i < x.length; i += 1)
      worst = Math.max(worst, Math.abs(x[i]! / gain - sine(level)(i)));
    // One gain for the whole song, within the tenth of a dB the measuring has.
    expect(worst / amp(level)).toBeLessThan(0.025);
  });

  it.each(['wav', 'mp3'] as const)(
    '%s of a sound whose peaks are in the way: they are held, the loudness is reached',
    async (format) => {
      rendersAs(hits(-6), 12);
      const before = await exported('wav');
      expect(before.lufs).toBeLessThan(-19);
      // Raised to -14 LUFS as it is, its peaks would be above 0 dB.
      expect(before.peakDb + (-14 - before.lufs)).toBeGreaterThan(-1);
      const { file, lufs, peakDb } = await streaming(format);
      expect(peakDb).toBeLessThanOrEqual(-1);
      expect(Math.abs(lufs + 14)).toBeLessThanOrEqual(0.3);
      expect(await measureLoudness(ffmpeg, file)).toEqual({ lufs, peakDb });
      if (format === 'mp3') return;
      const info = await readWavInfo(file);
      expect([info.frames, info.bitsPerSample]).toEqual([12 * RATE, 24]);
      // Nothing moved in time: the hit at 6 s still starts there.
      const [left] = await readWavFrames(file, info, 0, info.frames);
      const loudest = (x: (i: number) => number) => {
        let at = 0;
        for (let i = 6 * RATE - 480; i < 6 * RATE + 960; i += 1) {
          if (Math.abs(x(i)) > Math.abs(x(at)) || at === 0) at = i;
        }
        return at;
      };
      expect(Math.abs(loudest((i) => left![i]!) - loudest(hits(-6)))).toBeLessThanOrEqual(48);
    },
  );

  it('single hits in silence are not crushed to get there: the peak holds, the rest is told', async () => {
    rendersAs((i) => 0.5 * Math.exp((-200 * (i % RATE)) / RATE) * Math.sin(i / 4), 8);
    const { lufs, peakDb } = await streaming('wav');
    expect(peakDb).toBeLessThanOrEqual(-1);
    expect(lufs).toBeLessThan(-15);
  });

  it('a quiet verse stays quieter than the chorus', async () => {
    // 8 dB between the two halves, and peaks that have to be held in the second.
    rendersAs((i) => hits(i < 10 * RATE ? -12 : -4)(i), 20);
    const { file } = await streaming('wav');
    const info = await readWavInfo(file);
    const loudness = async (from: number) => {
      const half = await readWavFrames(file, info, from, 8 * RATE);
      const path = join(h.core.songDir, 'audio', 'half.wav');
      await writeFloatWav(path, half, RATE);
      return (await measureLoudness(ffmpeg, path)).lufs;
    };
    const difference = (await loudness(11 * RATE)) - (await loudness(1 * RATE));
    expect(difference).toBeGreaterThan(6);
  });
});

describe('refusals', () => {
  it('a wrong loudness, a running take, a second export, no ffmpeg', async () => {
    await addAudioClip(h, h.core.song.tracks[0]!.id, 0, 4, await h.wav('riff.wav', 2));
    for (const format of ['mp3', 'wav'] as const) {
      await expect(exported(format, { loudness: 'loud' })).rejects.toThrow(/one of mix, streaming/);
      const spy = vi.spyOn(h.core.recorder, 'isRecording', 'get').mockReturnValue(true);
      await expect(exported(format)).rejects.toThrow('Stop recording before exporting');
      spy.mockRestore();
      const first = exported(format);
      await expect(exported('mp3')).rejects.toThrow('Wait for the export to finish');
      expect((await stat((await first).file)).size).toBeGreaterThan(1000);
    }
    await h.close();
    h = await startHarness({ ffmpegPath: '/nowhere/ffmpeg' });
    const missing =
      'Exporting needs ffmpeg, which is not on this computer: install it and try again';
    await expect(exported('mp3')).rejects.toThrow(missing);
    await expect(exported('wav')).rejects.toThrow(missing);
    expect(await exportsOf()).toEqual([]);
  });
});
