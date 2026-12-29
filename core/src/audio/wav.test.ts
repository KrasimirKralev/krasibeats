import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../test/helpers.ts';
import { buildWav, sine } from '../../test/wav-builder.ts';
import {
  FloatWavWriter,
  forEachWavBlock,
  readWavFrames,
  readWavInfo,
  repairWavHeader,
  WavError,
  writeFloatWav,
} from './wav.ts';
import { rm } from 'node:fs/promises';

let dir: string;
beforeAll(async () => {
  dir = await makeTempDir('wav');
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('wav', () => {
  it('writes and reads a mono float WAV', async () => {
    const path = join(dir, 'mono.wav');
    const samples = Float32Array.from(sine(4800, 220, 0.3));
    await writeFloatWav(path, [samples], 48000);
    const info = await readWavInfo(path);
    expect(info).toMatchObject({
      format: 'float',
      bitsPerSample: 32,
      channels: 1,
      sampleRate: 48000,
      frames: 4800,
      needsRepair: false,
    });
    const [ch] = await readWavFrames(path, info, 100, 10);
    expect(Array.from(ch!)).toEqual(Array.from(samples.subarray(100, 110)));
  });

  it('reads silence outside the file', async () => {
    const path = join(dir, 'short.wav');
    await writeFloatWav(path, [Float32Array.from([0.5, 0.5])], 48000);
    const info = await readWavInfo(path);
    const [ch] = await readWavFrames(path, info, -2, 6);
    expect(Array.from(ch!)).toEqual([0, 0, 0.5, 0.5, 0, 0]);
  });

  it('streams a stereo file in blocks with the streaming writer', async () => {
    const path = join(dir, 'stream.wav');
    const writer = await FloatWavWriter.create(path, 2, 44100);
    for (let i = 0; i < 3; i++) {
      await writer.write([
        new Float32Array(1000).fill(i / 10),
        new Float32Array(1000).fill(-i / 10),
      ]);
    }
    expect(await writer.close()).toBe(3000);
    const info = await readWavInfo(path);
    expect(info.frames).toBe(3000);
    const firsts: number[] = [];
    await forEachWavBlock(path, info, 1024, (chs, frames, first) => {
      firsts.push(first);
      expect(chs[0]![0]).toBeCloseTo(Math.floor(first / 1000) / 10, 6);
      expect(chs[1]![frames - 1]).toBeCloseTo(-Math.floor((first + frames - 1) / 1000) / 10, 6);
    });
    expect(firsts).toEqual([0, 1024, 2048]);
  });

  it.each([
    [16, 1 / 32768],
    [24, 1 / 8388608],
    [32, 1 / 2147483648],
    [8, 1 / 128],
  ] as const)('reads %i-bit PCM with JUNK before fmt and LIST before data', async (bits, step) => {
    const left = [0, 0.25, -0.5, 0.75];
    const right = [0.1, -0.1, 0.2, -0.2];
    const path = join(dir, `pcm${bits}.wav`);
    await writeFile(
      path,
      buildWav({
        format: 'int',
        bits,
        channels: [left, right],
        before: [{ id: 'JUNK', bytes: 28 }],
        between: [{ id: 'LIST', bytes: 13 }],
      }),
    );
    const info = await readWavInfo(path);
    expect(info).toMatchObject({ format: 'int', bitsPerSample: bits, channels: 2, frames: 4 });
    const [l, r] = await readWavFrames(path, info, 0, 4);
    // Samples come back as float32, which cannot hold 32-bit int steps exactly.
    const tolerance = Math.max(step * 1.01, 1e-7);
    left.forEach((v, i) => expect(Math.abs(l![i]! - v)).toBeLessThanOrEqual(tolerance));
    right.forEach((v, i) => expect(Math.abs(r![i]! - v)).toBeLessThanOrEqual(tolerance));
  });

  it('reads WAVE_FORMAT_EXTENSIBLE float and int24', async () => {
    const pathF = join(dir, 'extf.wav');
    await writeFile(
      pathF,
      buildWav({ format: 'float', bits: 32, channels: [[0.5, -0.5]], extensible: true }),
    );
    const infoF = await readWavInfo(pathF);
    expect(infoF.format).toBe('float');
    expect(Array.from((await readWavFrames(pathF, infoF, 0, 2))[0]!)).toEqual([0.5, -0.5]);
    const pathI = join(dir, 'exti.wav');
    await writeFile(
      pathI,
      buildWav({ format: 'int', bits: 24, channels: [[0.5, -0.5]], extensible: true }),
    );
    const infoI = await readWavInfo(pathI);
    expect(infoI).toMatchObject({ format: 'int', bitsPerSample: 24 });
    expect(Array.from((await readWavFrames(pathI, infoI, 0, 2))[0]!)).toEqual([0.5, -0.5]);
  });

  it('rejects a header with a rate or a channel count that no sound has', async () => {
    const sound = buildWav({ format: 'int', bits: 16, channels: [[0, 0.5, 0, -0.5]] });
    // Where the header of a plain WAV has them: whoever reads a second of it reserves that much.
    for (const [name, change] of [
      ['rate', (b: Buffer) => b.writeUInt32LE(4_000_000_000, 24)],
      ['no-rate', (b: Buffer) => b.writeUInt32LE(0, 24)],
      ['channels', (b: Buffer) => b.writeUInt16LE(65_535, 22)],
    ] as const) {
      const bytes = Buffer.from(sound);
      change(bytes);
      const path = join(dir, `${name}.wav`);
      await writeFile(path, bytes);
      await expect(readWavInfo(path), name).rejects.toBeInstanceOf(WavError);
    }
  });

  it('rejects files that are not WAV', async () => {
    const path = join(dir, 'junk.wav');
    await writeFile(path, Buffer.from('hello world, not a wav at all'));
    await expect(readWavInfo(path)).rejects.toBeInstanceOf(WavError);
  });
});

describe('repairWavHeader', () => {
  it('repairs a crashed take whose header still says 0 length (cuts the half frame)', async () => {
    const path = join(dir, 'crash.wav');
    const samples = sine(1000, 220, 0.3);
    await writeFile(
      path,
      buildWav({
        format: 'float',
        bits: 32,
        channels: [samples],
        headerDataSize: 0,
        headerRiffSize: 36,
        trailing: 2,
      }),
    );
    const before = await readWavInfo(path);
    expect(before.needsRepair).toBe(true);
    expect(before.frames).toBe(1000);
    const result = await repairWavHeader(path);
    expect(result).toEqual({ repaired: true, frames: 1000, sampleRate: 48000, channels: 1 });
    const after = await readWavInfo(path);
    expect(after.needsRepair).toBe(false);
    expect(after.headerDataBytes).toBe(4000);
    expect((await stat(path)).size).toBe(44 + 4000);
    const bytes = await readFile(path);
    expect(bytes.readUInt32LE(4)).toBe(bytes.length - 8);
    const [ch] = await readWavFrames(path, after, 999, 1);
    expect(ch![0]).toBeCloseTo(samples[999]!, 6);
    expect((await repairWavHeader(path)).repaired).toBe(false);
  });

  it('repairs an extensible int24 stereo take with JUNK and bext chunks', async () => {
    const path = join(dir, 'crash24.wav');
    const l = sine(500, 220, 0.5);
    const r = sine(500, 330, 0.5);
    await writeFile(
      path,
      buildWav({
        format: 'int',
        bits: 24,
        channels: [l, r],
        extensible: true,
        before: [{ id: 'JUNK', bytes: 52 }],
        between: [{ id: 'bext', bytes: 602 }],
        headerDataSize: 0xffffffff,
        trailing: 4,
      }),
    );
    const result = await repairWavHeader(path);
    expect(result).toMatchObject({ repaired: true, frames: 500, channels: 2 });
    const info = await readWavInfo(path);
    expect(info).toMatchObject({ needsRepair: false, frames: 500, headerDataBytes: 3000 });
    const [left, right] = await readWavFrames(path, info, 499, 1);
    expect(left![0]).toBeCloseTo(l[499]!, 5);
    expect(right![0]).toBeCloseTo(r[499]!, 5);
  });

  it('repairs a crashed take whose header kept a stale size from an earlier flush', async () => {
    const path = join(dir, 'stale.wav');
    const samples = sine(1000, 220, 0.3);
    // The engine's layout (JUNK, bext, smpl); its last header update said 600 frames.
    await writeFile(
      path,
      buildWav({
        format: 'float',
        bits: 32,
        channels: [samples],
        before: [{ id: 'JUNK', bytes: 52 }],
        between: [
          { id: 'bext', bytes: 604 },
          { id: 'smpl', bytes: 60 },
        ],
        headerDataSize: 600 * 4,
        headerRiffSize: 1000,
        trailing: 2,
      }),
    );
    const result = await repairWavHeader(path);
    expect(result).toEqual({ repaired: true, frames: 1000, sampleRate: 48000, channels: 1 });
    const after = await readWavInfo(path);
    expect(after).toMatchObject({ needsRepair: false, frames: 1000, headerDataBytes: 4000 });
    const bytes = await readFile(path);
    expect(bytes.length).toBe(after.dataOffset + 4000);
    expect(bytes.readUInt32LE(4)).toBe(bytes.length - 8);
    const [ch] = await readWavFrames(path, after, 999, 1);
    expect(ch![0]).toBeCloseTo(samples[999]!, 6);
  });

  it('leaves a finished file with a LIST chunk after data untouched', async () => {
    const path = join(dir, 'list-after.wav');
    const head = buildWav({ format: 'float', bits: 32, channels: [sine(100, 220, 0.3)] });
    const list = Buffer.alloc(8 + 26);
    list.write('LIST', 0, 'ascii');
    list.writeUInt32LE(26, 4);
    list.write('INFOINAM', 8, 'ascii');
    const wav = Buffer.concat([head, list]);
    wav.writeUInt32LE(wav.length - 8, 4);
    await writeFile(path, wav);
    expect((await repairWavHeader(path)).repaired).toBe(false);
    expect((await readFile(path)).equals(wav)).toBe(true);
  });

  it('leaves a valid file with chunks after data untouched', async () => {
    const path = join(dir, 'valid.wav');
    const wav = Buffer.concat([buildWav({ format: 'float', bits: 32, channels: [[0.1, 0.2]] })]);
    await writeFile(path, wav);
    expect((await repairWavHeader(path)).repaired).toBe(false);
    expect((await readFile(path)).equals(wav)).toBe(true);
  });

  it('throws on a file without a header', async () => {
    const path = join(dir, 'empty.wav');
    await writeFile(path, Buffer.alloc(0));
    await expect(repairWavHeader(path)).rejects.toBeInstanceOf(WavError);
  });
});
