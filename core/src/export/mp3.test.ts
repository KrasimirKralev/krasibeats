// MP3 export end to end: FakeEngine render → real ffmpeg (libmp3lame) → checked with ffprobe.
import { execFile } from 'node:child_process';
import { chmod, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { findExecutable } from '../locations.ts';
import { addAudioClip, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { makeTempDir } from '../../test/helpers.ts';

const run = promisify(execFile);
const FIXED_NOW = new Date(2026, 11, 15, 10, 11, 12).getTime();

let h: Harness | null = null;

afterEach(async () => {
  await h?.close();
  h = null;
});

async function probe(file: string) {
  const ffprobe = await findExecutable('ffprobe');
  if (!ffprobe) throw new Error('ffprobe is needed for this test');
  const { stdout } = await run(ffprobe, [
    '-v',
    'error',
    '-show_entries',
    'format=duration,bit_rate:format_tags=title:stream=codec_name,sample_rate,channels',
    '-of',
    'json',
    file,
  ]);
  const info = JSON.parse(stdout) as {
    format: { duration: string; bit_rate: string; tags?: { title?: string } };
    streams: { codec_name: string; sample_rate: string; channels: number }[];
  };
  return {
    seconds: Number(info.format.duration),
    bitRate: Number(info.format.bit_rate),
    title: info.format.tags?.title,
    stream: info.streams[0]!,
  };
}

async function songWithClip(ffmpegPath: string): Promise<Harness> {
  const harness = await startHarness({ ffmpegPath, now: () => FIXED_NOW });
  await harness.run('song.rename', { name: 'Night Drive' });
  const file = await harness.wav('guitar.wav', 4);
  // 8 beats at 120 BPM = 4 s of audio; the export adds a 2 s tail.
  await addAudioClip(harness, harness.core.song.tracks[0]!.id, 0, 8, file);
  return harness;
}

const exportsOf = (harness: Harness) => readdir(join(harness.core.songDir, 'exports'));

describe('export.mp3', () => {
  it('renders the song plus a 2 s tail at 320 kb/s with the song name as title', async () => {
    const ffmpeg = await findExecutable('ffmpeg');
    expect(ffmpeg, 'ffmpeg with libmp3lame must be installed').toBeTruthy();
    h = await songWithClip(ffmpeg!);
    const { file } = await h.run<{ file: string }>('export.mp3');
    expect(file).toBe(join(h.core.songDir, 'exports', 'Night Drive-20261215-101112.mp3'));
    const info = await probe(file);
    expect(info.seconds).toBeGreaterThan(5.95);
    expect(info.seconds).toBeLessThan(6.1);
    expect(info.title).toBe('Night Drive');
    expect(info.stream).toMatchObject({ codec_name: 'mp3', sample_rate: '48000', channels: 2 });
    expect(info.bitRate).toBeGreaterThan(300_000);
    // The render WAV is gone; only the MP3 is left.
    expect(await exportsOf(h)).toEqual([basename(file)]);
  });

  it('exports a span on request and never overwrites an earlier export', async () => {
    h = await songWithClip((await findExecutable('ffmpeg'))!);
    const first = await h.run<{ file: string }>('export.mp3', { start: 4, end: 8 });
    const second = await h.run<{ file: string }>('export.mp3', { start: 4, end: 8 });
    expect(basename(second.file)).toBe('Night Drive-20261215-101112-2.mp3');
    expect(first.file).not.toBe(second.file);
    const info = await probe(second.file);
    expect(info.seconds).toBeGreaterThan(1.95);
    expect(info.seconds).toBeLessThan(2.1);
  });

  it('refuses an empty song, a backwards span and a missing engine', async () => {
    h = await startHarness({ ffmpegPath: (await findExecutable('ffmpeg'))! });
    await expect(h.run('export.mp3')).rejects.toThrow(/Nothing to export yet/);
    await expect(h.run('export.mp3', { start: 8, end: 4 })).rejects.toThrow(/end must be after/);
    await h.engine.close();
    await expect(h.run('export.mp3', { start: 0, end: 4 })).rejects.toThrow(
      /engine is not running/,
    );
  });

  it('refuses play and record while the export renders, and allows them after', async () => {
    h = await songWithClip((await findExecutable('ffmpeg'))!);
    const engine = h.engine;
    await h.run('track.arm', { trackId: h.core.song.tracks[0]!.id, on: true });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let rendering!: () => void;
    const reached = new Promise<void>((r) => (rendering = r));
    const request = engine.request.bind(engine);
    // Holds the render open so the commands arrive while the export is busy.
    engine.request = (async (req: Parameters<typeof request>[0]) => {
      if (req.type === 'render') {
        rendering();
        await gate;
      }
      return request(req);
    }) as typeof engine.request;
    const exported = h.run<{ file: string }>('export.mp3');
    await reached;
    await expect(h.run('transport.play')).rejects.toThrow(/Wait for the export to finish/);
    await expect(h.run('transport.record')).rejects.toThrow(/Wait for the export to finish/);
    expect(h.core.transport.playing).toBe(false);
    expect(h.core.recorder.isRecording).toBe(false);
    release();
    expect((await exported).file).toMatch(/\.mp3$/);
    await h.run('transport.play');
    await h.run('transport.stop');
  });

  it('a failing encoder leaves neither the render nor a half-written MP3', async () => {
    const dir = await makeTempDir('broken-ffmpeg');
    try {
      const fake = join(dir, 'ffmpeg');
      // Writes the start of an MP3 to its last argument, then fails like a real encoder error.
      const script =
        '#!/bin/sh\nfor last; do :; done\nprintf ID3 > "$last"\n' +
        'echo "Unknown encoder libmp3lame" >&2\nexit 1\n';
      await writeFile(fake, script);
      await chmod(fake, 0o755);
      h = await startHarness({ ffmpegPath: fake });
      const file = await h.wav('guitar.wav', 1);
      await addAudioClip(h, h.core.song.tracks[0]!.id, 0, 2, file);
      await expect(h.run('export.mp3')).rejects.toThrow(/MP3 encoding failed: Unknown encoder/);
      expect(await exportsOf(h)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
