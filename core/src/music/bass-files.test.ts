// A failed bass file says what failed, with the disk hint only when the disk is full,
// and the WAV's file handle is closed even when its last write fails.
import { chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../test/helpers.ts';
import { FloatWavWriter } from '../audio/wav.ts';
import { bassFileError, writeBassFiles } from './bass-files.ts';

let dir: string;
beforeAll(async () => {
  dir = await makeTempDir();
});
afterAll(async () => {
  await chmod(join(dir, 'audio'), 0o700).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

const withCode = (code: string) => Object.assign(new Error(code), { code });

describe('a bass file that cannot be written', () => {
  it('says "Could not write the bass file", and asks for disk space only when the disk is full', () => {
    expect(bassFileError(withCode('ENOSPC')).message).toBe(
      'Could not write the bass file. Free some disk space and try again',
    );
    expect(bassFileError(withCode('EACCES')).message).toBe('Could not write the bass file');
    expect(bassFileError(new RangeError('Array buffer allocation failed')).message).toBe(
      'Could not write the bass file',
    );
  });

  it('a folder it may not write gives the plain words and leaves no part file', async () => {
    await mkdir(join(dir, 'audio'), { recursive: true });
    await chmod(join(dir, 'audio'), 0o500);
    await expect(
      writeBassFiles({
        songDir: dir,
        now: new Date(),
        notes: [{ beat: 0, length: 1, midi: 28 }],
        tempo: 120,
        sampleRate: 48000,
        sound: 'pluck',
        lengthBeats: 4,
      }),
    ).rejects.toThrow(/^Could not write the bass file$/);
    expect(await readdir(join(dir, 'audio'))).toEqual([]);
  });

  it("the WAV writer closes its file even when the header can't be written", async () => {
    const writer = await FloatWavWriter.create(join(dir, 'huge.wav'), 1, 48000);
    // Past 4 GB the header's size field cannot hold the length: the header write throws.
    (writer as unknown as { frames: number }).frames = 2 ** 31;
    await expect(writer.close()).rejects.toThrow(RangeError);
    expect((writer as unknown as { fh: { fd: number } }).fh.fd).toBe(-1);
  });
});

describe('a render cut off by a crash', () => {
  it('the next bass render removes the old bass part files, never other files', async () => {
    const song = await makeTempDir();
    await mkdir(join(song, 'audio'), { recursive: true });
    await writeFile(join(song, 'audio', 'bass-20261221-010000.wav.part'), 'cut off');
    await writeFile(join(song, 'audio', 'take-1.wav.part'), 'not ours');
    // A recorded bass take's name starts with "bass-" too: only the writer's own names go.
    await writeFile(join(song, 'audio', 'bass-take-1-20261221-030000.wav.part'), 'not ours');
    const { file } = await writeBassFiles({
      songDir: song,
      now: new Date(),
      notes: [{ beat: 0, length: 1, midi: 28 }],
      tempo: 120,
      sampleRate: 48000,
      sound: 'pluck',
      lengthBeats: 4,
    });
    const left = (await readdir(join(song, 'audio'))).sort();
    expect(left).toEqual(
      [
        file.slice('audio/'.length),
        `${file.slice('audio/'.length)}.notes.json`,
        'take-1.wav.part',
        'bass-take-1-20261221-030000.wav.part',
      ].sort(),
    );
    await rm(song, { recursive: true, force: true });
  });
});
