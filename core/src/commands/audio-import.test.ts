// audio.import with the real ffmpeg: every kind of file becomes a WAV at the song's rate, whole to
// the sample; where the clips go; and what the player reads when a file cannot be brought in.
import { execFile } from 'node:child_process';
import { chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addAudioClip, answerOf, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { makeTempDir, waitFor } from '../../test/helpers.ts';
import { buildWav, sine } from '../../test/wav-builder.ts';
import { fileExists, readWavFrames, readWavInfo } from '../audio/wav.ts';
import { findExecutable } from '../locations.ts';
import { nextTakeNumber } from '../model/recording.ts';
import type { AudioClip, Track } from '../model/types.ts';
import { isWrittenBassFile } from '../music/bass-name.ts';

interface Imported {
  clips: { clipId: string; trackId: string; name: string; seconds: number }[];
  skipped: { path: string; why: string }[];
  note?: string;
}

const run = promisify(execFile);
const FIXED_NOW = new Date(2026, 4, 6, 7, 8, 9).getTime();
const NOT_SOUND = 'it is not a sound file, or it is damaged';

let ffmpeg: string;
let from: string;
let h: Harness;
const song = () => h.core.song;
const track = (name: string) => song().tracks.find((t) => t.name === name) as Track;
const names = () => song().tracks.map((t) => t.name);
const clipOf = (id: string) =>
  song()
    .tracks.flatMap((t) => t.clips)
    .find((c) => c.id === id) as AudioClip;
const audioFiles = () => readdir(join(h.core.songDir, 'audio'));
const add = (paths: string[], extra: object = {}, group?: string) =>
  h.run<Imported>('audio.import', { paths, ...extra }, group);

/** The WAV a clip plays, decoded. */
async function sound(clipId: string) {
  const path = join(h.core.songDir, clipOf(clipId).takes[0]!.file);
  const info = await readWavInfo(path);
  return { info, channels: await readWavFrames(path, info, 0, info.frames) };
}

/** `seconds` of a sine as a 16-bit WAV in the source folder. */
async function tone(name: string, seconds: number, channels = 1, rate = 48000): Promise<string> {
  const x = sine(Math.round(seconds * rate), 440, 0.5, rate);
  const path = join(from, name);
  await writeFile(
    path,
    buildWav({
      format: 'int',
      bits: 16,
      sampleRate: rate,
      channels: Array.from({ length: channels }, () => x),
    }),
  );
  return path;
}

beforeAll(async () => {
  ffmpeg = (await findExecutable('ffmpeg'))!;
  expect(ffmpeg, 'ffmpeg must be installed').toBeTruthy();
});
beforeEach(async () => {
  from = await makeTempDir('import-from');
  h = await startHarness({ now: () => FIXED_NOW });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.close();
  await rm(from, { recursive: true, force: true });
});
afterAll(() => vi.restoreAllMocks());

describe('what lands is the whole sound at the rate of the song', () => {
  it('44.1 kHz mono: the right length to the sample, the last tick still there', async () => {
    const frames = 100_003;
    const x = sine(frames, 440, 0.25, 44100);
    // The last 5 ms are loud: a decoder that drops its tail loses them.
    for (let i = frames - 220; i < frames; i += 1) x[i] = 0.9;
    const path = join(from, 'Riff in E.wav');
    await writeFile(path, buildWav({ format: 'int', bits: 16, sampleRate: 44100, channels: [x] }));
    const { clips, skipped } = await add([path], { at: 6 });
    expect(skipped).toEqual([]);
    const { info, channels } = await sound(clips[0]!.clipId);
    expect(info).toMatchObject({ sampleRate: 48000, channels: 1, format: 'float' });
    expect(Math.abs(info.frames - (frames * 48000) / 44100)).toBeLessThanOrEqual(1);
    const tail = channels[0]!.slice(info.frames - 200, info.frames - 40);
    expect(Math.min(...tail)).toBeGreaterThan(0.8);
    // 440 Hz stays 440 Hz: it was resampled, not only relabelled.
    let ups = 0;
    for (let i = 1; i < 48000; i += 1) {
      if (channels[0]![i - 1]! < 0 && channels[0]![i]! >= 0) ups += 1;
    }
    expect(Math.abs(ups - 440)).toBeLessThanOrEqual(1);
    const clip = clipOf(clips[0]!.clipId);
    expect(clip).toMatchObject({ kind: 'audio', name: 'Riff in E', start: 6, gain: 0 });
    expect(clip.takes).toEqual([{ id: expect.any(String), file: expect.any(String), offset: 0 }]);
    expect(clips[0]!.seconds).toBeCloseTo(info.frames / 48000, 6);
    // The clip is as long as the file, at 120 bpm.
    expect(clip.length).toBeCloseTo((info.frames / 48000) * 2, 6);
  });

  const KINDS: [string, string[]][] = [
    ['loop.mp3', ['-c:a', 'libmp3lame', '-b:a', '192k']],
    ['loop.flac', ['-c:a', 'flac']],
    ['loop.ogg', ['-c:a', 'libvorbis']],
    ['loop.opus', ['-c:a', 'libopus']],
    ['loop.m4a', ['-c:a', 'aac']],
    ['loop.aiff', ['-c:a', 'pcm_s16be']],
    ['loop.24.wav', ['-c:a', 'pcm_s24le']],
  ];
  it('reads mp3, flac, ogg, opus, m4a, aiff and wav: stereo stays stereo', async () => {
    const source = await tone('source.wav', 2, 2, 44100);
    const paths: string[] = [];
    for (const [name, args] of KINDS) {
      const path = join(from, name);
      await run(ffmpeg, ['-v', 'error', '-i', source, ...args, path]);
      paths.push(path);
    }
    const { clips, skipped } = await add(paths);
    expect(skipped).toEqual([]);
    expect(clips.map((c) => c.name)).toEqual([...Array(6).fill('loop'), 'loop.24']);
    for (const [i, clip] of clips.entries()) {
      const { info, channels } = await sound(clip.clipId);
      expect([KINDS[i]![0], info.sampleRate, info.channels]).toEqual([KINDS[i]![0], 48000, 2]);
      // The packed kinds pad to whole blocks; none may lose the end.
      expect(clip.seconds).toBeGreaterThan(1.995);
      expect(clip.seconds).toBeLessThan(2.06);
      const middle = channels[1]!.slice(48000, 48000 + 4800);
      expect(Math.max(...middle)).toBeGreaterThan(0.45);
      expect(Math.max(...middle)).toBeLessThan(0.55);
    }
  });

  it('takes the sound of a video, and folds more than two channels into stereo', async () => {
    const source = await tone('source.wav', 1, 2);
    const video = join(from, 'clip.mp4');
    const picture = 'testsrc=size=64x64:rate=10:duration=1';
    await run(ffmpeg, [
      ...['-v', 'error', '-f', 'lavfi', '-i', picture, '-i', source],
      ...['-c:v', 'mpeg4', '-c:a', 'aac', '-shortest', video],
    ]);
    const surround = join(from, 'surround.wav');
    await run(ffmpeg, [
      ...['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=channel_layout=5.1:duration=1'],
      surround,
    ]);
    const { clips } = await add([video, surround]);
    expect(clips.map((c) => c.name)).toEqual(['clip', 'surround']);
    for (const clip of clips) expect((await sound(clip.clipId)).info.channels).toBe(2);
  });
});

describe('where the clips go', () => {
  it('one file lands on the audio track it was dropped on when its place there is free', async () => {
    const guitar = track('GUITAR').id;
    const kept = await h.wav('riff.wav', 2);
    await addAudioClip(h, guitar, 8, 4, kept);
    // 4 s are 8 beats: exactly up to the clip that is there.
    const path = await tone('intro.wav', 4);
    const result = await add([path], { trackId: guitar });
    expect(result.note).toBeUndefined();
    expect(result.clips).toMatchObject([{ trackId: guitar, name: 'intro', seconds: 4 }]);
    expect(names()).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
    expect(track('GUITAR').clips.map((c) => [c.start, c.length])).toEqual([
      [0, 8],
      [8, 4],
    ]);
  });

  it('never overwrites: a taken place or a drum track gives a new track right below, and says so', async () => {
    const guitar = track('GUITAR').id;
    const before = await addAudioClip(h, guitar, 8, 4, await h.wav('riff.wav', 2));
    const path = await tone('Lead 1.wav', 4.1);
    const onGuitar = await add([path], { trackId: guitar });
    expect(onGuitar.note).toBe('GUITAR already plays there, so the file is on a new track');
    expect(track('GUITAR').clips.map((c) => c.id)).toEqual([before]);
    expect(names()).toEqual(['GUITAR', 'Lead 1', 'VOCALS', 'DRUMS']);
    expect(track('Lead 1')).toMatchObject({ kind: 'audio', id: onGuitar.clips[0]!.trackId });
    expect(song().session.tracks[track('Lead 1').id]!.armed).toBe(false);
    const onDrums = await add([path], { trackId: track('DRUMS').id, at: 4 });
    expect(onDrums.note).toBe('DRUMS is a drum track, so the file is on a new track');
    expect(names()).toEqual(['GUITAR', 'Lead 1', 'VOCALS', 'DRUMS', 'Lead 1 2']);
  });

  it('several files get a track each, in order, in one undo step; undo leaves the files', async () => {
    const paths = [await tone('kick.wav', 1), await tone('snare.wav', 1), await tone('hat.wav', 1)];
    const depth = h.core.undo.history().undo.length;
    const { clips, note } = await add(paths, { trackId: track('GUITAR').id, at: 4 });
    expect(note).toBe('Each file is on a new track of its own');
    expect(names()).toEqual(['GUITAR', 'kick', 'snare', 'hat', 'VOCALS', 'DRUMS']);
    expect(clips.map((c) => clipOf(c.clipId).start)).toEqual([4, 4, 4]);
    expect(h.core.undo.history().undo).toHaveLength(depth + 1);
    expect(h.core.undo.undoLabel).toBe('Import audio');
    await h.run('undo');
    expect(names()).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
    expect(await audioFiles()).toHaveLength(3);
    await h.run('redo');
    expect(names()).toEqual(['GUITAR', 'kick', 'snare', 'hat', 'VOCALS', 'DRUMS']);
  });

  it('without a track: new tracks at the bottom, and nothing to explain', async () => {
    const { note } = await add([await tone('pad.wav', 1)]);
    expect(note).toBeUndefined();
    expect(names()).toEqual(['GUITAR', 'VOCALS', 'DRUMS', 'pad']);
  });

  it('into a group: each on a new track at its end, whatever is free in it', async () => {
    const ids = ['GUITAR', 'VOCALS'].map((name) => track(name).id);
    const { groupId } = await h.run<{ groupId: string }>('group.create', { trackIds: ids });
    const before = names();
    const paths = [await tone('one.wav', 1), await tone('two.wav', 1)];
    expect((await add([paths[0]!], { groupId, at: 400 })).note).toBeUndefined();
    await add([paths[1]!], { groupId });
    const at = before.indexOf('VOCALS') + 1;
    expect(names()).toEqual([...before.slice(0, at), 'one', 'two', ...before.slice(at)]);
    expect([track('one').groupId, track('two').groupId]).toEqual([groupId, groupId]);
    expect(track('one').clips[0]!.start).toBe(400);
  });

  it('says at once that a group is not there, or that a track and a group are too much', async () => {
    const paths = [await tone('one.wav', 1)];
    expect(await answerOf(add(paths, { groupId: 'nope' }))).toBe('No group nope');
    const { groupId } = await h.run<{ groupId: string }>('group.create', {
      trackIds: [track('GUITAR').id],
    });
    expect(await answerOf(add(paths, { groupId, trackId: track('GUITAR').id }))).toBe(
      'Give a trackId or a groupId, not both',
    );
  });

  it('two files of one name do not overwrite each other', async () => {
    await mkdir(join(from, 'other'));
    const a = await tone('loop.wav', 1);
    const b = await tone('other/loop.wav', 2);
    const { clips } = await add([a, b]);
    const files = clips.map((c) => clipOf(c.clipId).takes[0]!.file);
    expect(files).toEqual([
      'audio/loop-import-20260506-070809.wav',
      'audio/loop-import-20260506-070809-2.wav',
    ]);
    expect(names().slice(3)).toEqual(['loop', 'loop 2']);
    expect((await sound(clips[0]!.clipId)).info.frames).toBe(48000);
    expect((await sound(clips[1]!.clipId)).info.frames).toBe(96000);
    // Two commands at once ask for the same name too.
    await Promise.all([add([a]), add([b])]);
    expect(await audioFiles()).toHaveLength(4);
  });

  it('a file named like a take or a written bass counts as neither', async () => {
    const { clips } = await add([
      await tone('guitar-take-41-20250101-101010.wav', 1),
      await tone('bass-20250101-101010.wav', 1),
    ]);
    expect(nextTakeNumber(await audioFiles())).toBe(1);
    const bass = clipOf(clips[1]!.clipId).takes[0]!.file;
    expect(isWrittenBassFile(bass)).toBe(false);
    await expect(h.run('bass.notes', { clipId: clips[1]!.clipId })).rejects.toThrow(
      'This clip was not written by the bass writer',
    );
  });
});

describe('what cannot be brought in', () => {
  /** One of each kind of file that holds no sound, with the reason the player reads. */
  async function unreadable(): Promise<[string, string][]> {
    const text = join(from, 'lyrics.mp3');
    await writeFile(text, 'Verse one\nChorus\n'.repeat(400));
    const empty = join(from, 'empty.wav');
    await writeFile(empty, '');
    const broken = join(from, 'broken.wav');
    await writeFile(broken, Buffer.concat([Buffer.from('RIFF????WAVE'), Buffer.alloc(3000, 7)]));
    const silentMovie = join(from, 'movie.mp4');
    await run(ffmpeg, [
      ...['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=10:duration=1'],
      ...['-c:v', 'mpeg4', silentMovie],
    ]);
    return [
      [text, NOT_SOUND],
      [empty, 'the file is empty'],
      [broken, NOT_SOUND],
      [silentMovie, 'there is no sound in it'],
      [join(from, 'gone.wav'), 'there is no such file'],
      [from, 'it is a folder, not a file'],
      ['loop.wav', 'its full path is needed'],
      ['/dev/zero', 'it is not a file'],
    ];
  }

  it('is skipped with its reason; the readable ones land; nothing half-made stays', async () => {
    const good = await tone('good.wav', 1);
    const bad = await unreadable();
    const { clips, skipped } = await add([...bad.map(([path]) => path), good]);
    expect(clips.map((c) => c.name)).toEqual(['good']);
    expect(skipped).toEqual(bad.map(([path, why]) => ({ path, why })));
    expect(await audioFiles()).toEqual(['good-import-20260506-070809.wav']);
  });

  it('nothing readable is a 400 with the reason of the first file, and changes nothing', async () => {
    const { rev } = h.core;
    for (const [path, why] of await unreadable()) {
      const name = path.split('/').at(-1);
      await expect(add([path, join(from, 'gone.wav')])).rejects.toThrow(
        `Could not import ${name}: ${why}`,
      );
    }
    expect(h.core.rev).toBe(rev);
    expect(h.core.undo.canUndo).toBe(false);
    expect(await audioFiles()).toEqual([]);
  });

  it('plain refusals: no file, too many, an unknown track, a running take, no ffmpeg', async () => {
    const path = await tone('a.wav', 1);
    await expect(add([])).rejects.toThrow(/needs at least 1/);
    await expect(add(Array(33).fill(path))).rejects.toThrow(/more than 32/);
    await expect(add([path], { trackId: 'nope' })).rejects.toThrow(/No track nope/);
    await expect(add([path], { at: -1 })).rejects.toThrow(/between 0 and/);
    const recording = vi.spyOn(h.core.recorder, 'isRecording', 'get').mockReturnValue(true);
    await expect(add([path])).rejects.toThrow(/^Stop recording first$/);
    recording.mockRestore();
    expect(await audioFiles()).toEqual([]);
    await h.close();
    h = await startHarness({ ffmpegPath: join(from, 'no-ffmpeg') });
    await expect(add([path])).rejects.toThrow(
      'Importing audio needs ffmpeg, which is not on this computer: install it and try again',
    );
  });
});

it('a song folder that takes no new file is named as the reason, not the sound file', async () => {
  const path = await tone('good.wav', 1);
  const audio = join(h.core.songDir, 'audio');
  await chmod(audio, 0o555);
  try {
    await expect(add([path])).rejects.toThrow(
      "Could not write into the song's folder, so nothing was imported",
    );
  } finally {
    await chmod(audio, 0o755);
  }
  expect(h.core.undo.canUndo).toBe(false);
});

describe('while the files are read', () => {
  /** A core whose ffmpeg waits for `go` before it does its work. */
  async function slowFfmpeg() {
    await h.close();
    const script = join(from, 'slow-ffmpeg');
    const started = join(from, 'started');
    const go = join(from, 'go');
    await writeFile(
      script,
      `#!/bin/sh\ntouch '${started}'\nwhile [ ! -e '${go}' ]; do sleep 0.02; done\n` +
        `exec '${ffmpeg}' "$@"\n`,
    );
    await chmod(script, 0o755);
    h = await startHarness({ now: () => FIXED_NOW, ffmpegPath: script });
    return {
      started: () => waitFor(() => fileExists(started), { what: 'ffmpeg started' }),
      go: () => writeFile(go, ''),
    };
  }

  it('other commands run; the clip lands beside what they did', async () => {
    const path = await tone('long.wav', 1);
    const slow = await slowFfmpeg();
    const guitar = track('GUITAR').id;
    const importing = add([path], { trackId: guitar });
    await slow.started();
    // A clip put there meanwhile takes the place: the file goes on a new track.
    const placed = await addAudioClip(h, guitar, 0, 4, await h.wav('riff.wav', 2));
    await slow.go();
    const { note } = await importing;
    expect(note).toBe('GUITAR already plays there, so the file is on a new track');
    expect(track('GUITAR').clips.map((c) => c.id)).toEqual([placed]);
  });

  it('a take that started, or another song that opened: nothing lands and no file stays', async () => {
    const path = await tone('long.wav', 1);
    const slow = await slowFfmpeg();
    const { songDir } = h.core;
    const importing = add([path]).then(
      () => 'landed',
      (error: Error) => error.message,
    );
    await slow.started();
    await h.run('song.new', { name: 'Other' });
    await slow.go();
    expect(await importing).toBe('Another song was opened meanwhile, so nothing was imported');
    expect(names()).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
    expect(await readdir(join(songDir, 'audio'))).toEqual([]);
    expect(await audioFiles()).toEqual([]);
  });

  it('an agent turn that was stopped: nothing lands and no file stays', async () => {
    const path = await tone('long.wav', 1);
    const slow = await slowFfmpeg();
    h.core.beginGroup('turn-1', 'Agent: import the riff');
    const importing = answerOf(add([path], {}, 'turn-1'));
    await slow.started();
    h.core.endGroup('turn-1');
    await slow.go();
    expect(await importing).toBe('This agent turn is over, so nothing was changed');
    expect(names()).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
    expect(await audioFiles()).toEqual([]);
  });

  it('closing the core ends the reading', async () => {
    const path = await tone('long.wav', 1);
    const slow = await slowFfmpeg();
    const importing = add([path]).then(
      () => 'landed',
      (error: Error) => error.message,
    );
    await slow.started();
    await h.core.close();
    expect(await importing).toMatch(/^Could not import long\.wav: /);
  });
});

it('in an agent turn the import is part of the turn, and its focus is where the clip is', async () => {
  const path = await tone('loop.wav', 2);
  h.core.beginGroup('turn-1', 'Agent: import the loop');
  await h.run('marker.add', { beat: 8, name: 'VERSE' }, 'turn-1');
  await add([path], { at: 8 }, 'turn-1');
  expect(h.core.endGroup('turn-1')).toEqual({ changed: true, focus: { start: 8, end: 12 } });
  expect(h.core.undo.history().undo).toEqual([
    { label: 'Agent: import the loop', group: 'turn-1' },
  ]);
});
