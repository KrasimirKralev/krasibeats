// track.consolidate on the FakeEngine: which song it renders, what of the render becomes the new
// recording, and when the tracks stay as they are. That the song sounds the same is checked on the
// real engine (tests/acceptance/one-track.spec.ts).
import { chmod, readdir, unlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addAudioClip, answerOf, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { readWavFrames, readWavInfo, writeFloatWav } from '../audio/wav.ts';
import type { EngineRequestBody } from '../engine/engine.ts';
import { cloneSong } from '../model/song-factory.ts';
import type { AudioClip, Song, Track } from '../model/types.ts';

type Render = Extract<EngineRequestBody, { type: 'render' }>;
type Made = { trackId: string; how: string; reverbInside: boolean };

const FIXED_NOW = new Date(2026, 11, 15, 10, 11, 12).getTime();
const RATE = 48000;
let h: Harness;
/** What the engine was asked to render, the song it held at that moment, and what came of it. */
let renders: { req: Render; song: Song; wave: Float32Array[] }[];
/** Runs before a render is answered: a test can hold it or make it fail. */
let onRender: () => Promise<void> | void;
/** The level that is heard at a second of the song; without it a tone wherever a clip is. */
let level: ((second: number) => number) | undefined;

const read = async (file: string): Promise<Float32Array[]> => {
  const info = await readWavInfo(file);
  return readWavFrames(file, info, 0, info.frames);
};

/** GUITAR plays the beats 0 to 8, VOCALS 4 to 12 (120 beats a minute). */
beforeEach(async () => {
  h = await startHarness({ now: () => FIXED_NOW });
  renders = [];
  onRender = () => {};
  level = undefined;
  const { engine } = h;
  const real = engine.request.bind(engine);
  engine.request = (async (req: EngineRequestBody) => {
    if (req.type !== 'render') return real(req);
    const song = cloneSong(engine.song!);
    await onRender();
    const reply = await real(req);
    if (level) {
      const { frames } = await readWavInfo(req.file);
      const side = Float32Array.from({ length: frames }, (_, i) => level!(i / RATE));
      await writeFloatWav(req.file, [side, side], RATE);
    }
    renders.push({ req, song, wave: await read(req.file) });
    return reply;
  }) as typeof engine.request;
  await addAudioClip(h, track('GUITAR').id, 0, 8, await h.wav('guitar.wav', 4));
  await addAudioClip(h, track('VOCALS').id, 4, 8, await h.wav('vocals.wav', 4));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.close();
});

const track = (name: string): Track => h.core.song.tracks.find((t) => t.name === name)!;
const PAIR = ['GUITAR', 'VOCALS'];
const make = (names = PAIR, more: object = {}, group?: string) =>
  h.run<Made>('track.consolidate', { trackIds: names.map((n) => track(n).id), ...more }, group);
const names = () => h.core.song.tracks.map((t) => t.name);
const clipsOf = (name: string) => track(name).clips as AudioClip[];
/** What lies in the song's audio and exports folders. */
const files = async () => {
  const of = (folder: string) => readdir(join(h.core.songDir, folder)).catch(() => []);
  return { audio: (await of('audio')).sort(), exports: await of('exports') };
};
const steps = () => h.core.undo.history().undo.length;
/** The song after the refusal is the one before it, and no file more than before is there. */
async function refused(run: () => Promise<unknown>): Promise<string> {
  const [song, before] = [h.core.song, await files()];
  const answer = await answerOf(run());
  expect(h.core.song).toBe(song);
  expect(await files()).toEqual(before);
  expect(h.engine.song).toEqual(song);
  expect(h.core.exporting).toBe(false);
  return answer;
}

describe('the song that is rendered', () => {
  it('is these tracks alone, from the start of the song, before reverb and master', async () => {
    const { trackId } = await h.run<{ trackId: string }>('track.add', { kind: 'audio' });
    await h.run('track.solo', { trackId, on: true });
    await h.run('group.create', { trackIds: [track('GUITAR').id], name: 'G' });
    await h.run('track.setPan', { trackId: track('GUITAR').id, pan: -1 });
    for (const name of PAIR) await h.run('track.setSend', { trackId: track(name).id, db: -9 });
    await h.run('effect.add', { target: track('VOCALS').id, type: 'eq' });
    await h.run('bus.setVolume', { bus: 'master', db: -6 });
    const { song } = h.core;
    expect(await make()).toMatchObject({ how: 'recording', reverbInside: false });

    expect(renders).toHaveLength(1);
    const { req, song: given } = renders[0]!;
    // To a second after the last clip.
    expect(req).toMatchObject({ from: 0, to: 14, sampleRate: RATE, float: true });
    expect(basename(req.file)).toMatch(/^\.render-/);
    for (const [i, own] of song.tracks.entries()) {
      const heard = PAIR.includes(own.name);
      expect(given.tracks[i]).toEqual({ ...own, reverbSend: -60 });
      expect(given.session.tracks[own.id]).toMatchObject({ mute: !heard, solo: false });
    }
    expect(given.reverb.volume).toBe(-60);
    expect(given.master.volume).toBe(0);
    expect(given.master.effects.filter((e) => e.on)).toEqual([]);
    // And the engine has the song of the window again.
    expect(h.engine.song).toEqual(h.core.song);
  });

  it('holds what the reverb makes of them when they send different amounts to it', async () => {
    await h.run('track.setSend', { trackId: track('GUITAR').id, db: -9 });
    await h.run('bus.setVolume', { bus: 'reverb', db: -4 });
    await h.run('track.setSend', { trackId: track('DRUMS').id, db: -3 });
    expect(await make()).toMatchObject({ how: 'recording', reverbInside: true });
    const { req, song: given } = renders[0]!;
    expect(given.tracks.map((t) => t.reverbSend)).toEqual([-9, -60, -60]);
    expect(given.reverb).toEqual(h.core.song.reverb);
    expect(req.to).toBeGreaterThan(14);
    expect(track('GUITAR').reverbSend).toBe(-60);
  });

  it.each<[string, () => Promise<unknown>, number]>([
    // Half as loud every 0.5 s: 18 rounds until a loud sound is gone.
    [
      'a delay',
      async () => {
        const target = track('GUITAR').id;
        const { effectId } = await h.run<{ effectId: string }>('effect.add', {
          ...{ target, type: 'delay' },
        });
        await h.run('effect.set', { target, effectId, params: { time: 500, feedback: 50 } });
      },
      1 + 9,
    ],
    [
      'drums',
      async () => {
        await h.run('drums.addClip', { trackId: track('DRUMS').id, start: 8, length: 4 });
      },
      1 + 3,
    ],
  ])('goes on for as long as %s may ring', async (_what, change, seconds) => {
    await change();
    await make([...PAIR, 'DRUMS']);
    expect(renders[0]!.req.to).toBeCloseTo(12 + 2 * seconds, 9);
  });
});

describe('the recording', () => {
  it('is cut out of the render to the sample, and every clip starts where it did', async () => {
    await h.run('song.setTempo', { bpm: 97 });
    // The clips keep their seconds: the second one ends at beat 9.7 now.
    await h.run('clip.trim', { clipId: clipsOf('GUITAR')[0]!.id, edge: 'start', to: 1.37 });
    await addAudioClip(h, track('VOCALS').id, 30.4, 2, 'audio/vocals.wav');
    const { trackId } = await make();
    expect(renders).toHaveLength(1);
    expect(await files()).toEqual({
      audio: ['guitar-joined-20261215-101112.wav', 'guitar.wav', 'vocals.wav'],
      exports: [],
    });
    const second = (beat: number) => (beat * 60) / 97;
    const first = Math.floor(second(1.37) * RATE);
    const clips = clipsOf('GUITAR');
    expect(track('GUITAR').id).toBe(trackId);
    expect(clips.map((c) => [c.start, c.length])).toEqual([
      [1.37, expect.closeTo(9.7 - 1.37, 6)],
      [30.4, expect.closeTo(2, 6)],
    ]);
    for (const { start, takes } of clips) {
      expect(takes).toHaveLength(1);
      expect(takes[0]!.offset).toBeCloseTo(second(start) - first / RATE, 8);
    }
    const path = join(h.core.songDir, clips[0]!.takes[0]!.file);
    expect(await readWavInfo(path)).toMatchObject({
      ...{ channels: 2, sampleRate: RATE, format: 'float', bitsPerSample: 32 },
    });
    const [left] = await read(path);
    const rendered = renders[0]!.wave[0]!.slice(first, first + left!.length);
    expect(left!.length).toBe(Math.ceil(second(32.4) * RATE) - first);
    expect(Buffer.from(left!.buffer).equals(Buffer.from(rendered.buffer))).toBe(true);
    expect(left!.some((sample) => sample > 0.2)).toBe(true);
  });

  it('goes on with what rings after the last clip, up to the next sixteenth', async () => {
    // The last clip ends at 6 s, beat 12; what is under -90 dB is not heard.
    level = (s) => (s < 6 ? 0.5 : s < 6.3 ? 4e-5 : 3e-5);
    await make();
    expect(clipsOf('GUITAR').map((c) => [c.start, c.length])).toEqual([[0, 12.75]]);
  });

  it('and up to the next clip when it still rings there', async () => {
    await addAudioClip(h, track('GUITAR').id, 21.3, 2, 'audio/guitar.wav');
    level = (s) => (s < 11 ? 0.01 : 0);
    await make();
    expect(clipsOf('GUITAR').map((c) => [c.start, c.start + c.length])).toEqual([
      [0, 21.3],
      [21.3, 23.3],
    ]);
  });

  it('is made again, longer, while it does not end in silence, three times at the most', async () => {
    level = (s) => (s < 7.5 ? 0.1 : 0);
    await make();
    expect(renders.map(({ req }) => req.to)).toEqual([14, 16, 20]);
    expect(clipsOf('GUITAR').map((c) => c.length)).toEqual([15]);
    await h.run('undo');
    level = () => 0.1;
    await make();
    expect(renders).toHaveLength(6);
    expect(clipsOf('GUITAR').map((c) => c.length)).toEqual([20]);
  });

  it('has the name that is given to it', async () => {
    await make(PAIR, { name: 'Big Riff' });
    expect(names()).toEqual(['Big Riff', 'DRUMS']);
    expect((await files()).audio).toContain('big-riff-joined-20261215-101112.wav');
  });
});

describe('undo', () => {
  it('brings all of the tracks back in one step, and the recording stays for a redo', async () => {
    const before = h.core.song;
    const at = steps();
    await make();
    const after = h.core.song;
    expect(steps()).toBe(at + 1);
    expect(h.core.undo.undoLabel).toBe('Make one track');
    await h.run('undo');
    expect(h.core.song).toEqual(before);
    await h.run('redo');
    expect(h.core.song.tracks).toEqual(after.tracks);
    expect((await files()).audio).toHaveLength(3);
  });

  it('is gone in the next song; the song with all of the tracks is kept as a version', async () => {
    await h.core.flush();
    // After the last version, and too soon for another one by itself.
    await h.run('track.setVolume', { trackId: track('VOCALS').id, db: -7 });
    const before = h.core.song;
    await make();
    type List = { versions: { id: string; tracks: number }[] };
    const { versions } = await h.run<List>('song.versions');
    expect(versions.map((v) => v.tracks)).toEqual([3, 3]);
    await h.run('song.restoreVersion', { id: versions[0]!.id });
    expect(h.core.song.tracks).toEqual(before.tracks);
  });

  it('takes it back with the rest of what the agent did in one go', async () => {
    const before = h.core.song;
    const at = steps();
    h.core.beginGroup('turn-1', 'Agent');
    await h.run('track.setVolume', { trackId: track('GUITAR').id, db: -3 }, 'turn-1');
    await make(PAIR, {}, 'turn-1');
    await h.run('track.rename', { trackId: track('GUITAR').id, name: 'ALL' }, 'turn-1');
    h.core.endGroup('turn-1');
    expect(steps()).toBe(at + 1);
    await h.run('undo');
    expect(h.core.song.tracks).toEqual(before.tracks);
  });
});

describe('without a recording', () => {
  it('the clips move, nothing is rendered, and the song plays on', async () => {
    await h.run('clip.move', { clipIds: [clipsOf('VOCALS')[0]!.id], delta: 4 });
    const [before, had, at] = [h.core.song, await files(), steps()];
    await h.run('transport.play');
    expect(await make()).toEqual({
      trackId: track('GUITAR').id,
      how: 'clips',
      reverbInside: false,
    });
    expect(renders).toEqual([]);
    expect(await files()).toEqual(had);
    expect(h.core.transport.playing).toBe(true);
    expect(names()).toEqual(['GUITAR', 'DRUMS']);
    expect(clipsOf('GUITAR').map((c) => c.takes[0]!.file)).toEqual([
      'audio/guitar.wav',
      'audio/vocals.wav',
    ]);
    expect([steps(), h.core.undo.undoLabel]).toEqual([at + 1, 'Make one track']);
    await h.run('undo');
    expect(h.core.song.tracks).toEqual(before.tracks);
  });

  it('the song with all of the tracks is kept as a version too', async () => {
    await h.core.flush();
    // After the last version, and too soon for another one by itself.
    await h.run('clip.move', { clipIds: [clipsOf('VOCALS')[0]!.id], delta: 4 });
    const before = h.core.song;
    expect((await make()).how).toBe('clips');
    const { versions } = await h.run<{ versions: { id: string }[] }>('song.versions');
    expect(versions).toHaveLength(2);
    await h.run('song.restoreVersion', { id: versions[0]!.id });
    expect(h.core.song.tracks).toEqual(before.tracks);
  });
});

describe('the tracks stay as they are', () => {
  it('when nothing is heard on them', async () => {
    level = () => 3e-5;
    expect(await refused(() => make())).toBe(
      'Nothing is heard on these tracks, so they stay as they are',
    );
  });

  it('when the song cannot be kept as it is now', async () => {
    await h.core.flush();
    await h.run('track.setVolume', { trackId: track('VOCALS').id, db: -7 });
    const versions = join(h.core.songDir, 'versions');
    await chmod(versions, 0o500);
    try {
      expect(await refused(() => make())).toBe(
        'Could not keep the song as it is now, so nothing was changed. Free disk space and try again',
      );
    } finally {
      await chmod(versions, 0o700);
    }
  });

  it('when a recording is missing: it would play as silence, and for good', async () => {
    await unlink(join(h.core.songDir, 'audio/vocals.wav'));
    expect(await refused(() => make())).toBe(
      'The recording audio/vocals.wav of clip Clip is missing or cannot be read. The tracks stay ' +
        'as they are: bring the file back, or delete that clip first',
    );
    expect(renders).toEqual([]);
  });

  it('when they cannot be one track, before anything is rendered', async () => {
    await h.run('track.mute', { trackId: track('VOCALS').id, on: true });
    expect(await refused(() => make())).toMatch(/^VOCALS is muted/);
    expect(await refused(() => make(['GUITAR']))).toMatch(/at least 2/);
    await h.run('track.mute', { trackId: track('VOCALS').id, on: false });
    // 3 hours at 48 kHz are the most that a file holds.
    await addAudioClip(h, track('VOCALS').id, 30_000, 2, 'audio/vocals.wav');
    expect(await refused(() => make())).toBe(
      'These tracks end too late in the song to be recorded into one file',
    );
    expect(renders).toEqual([]);
  });

  it('when the engine cannot render them', async () => {
    onRender = () => {
      throw new Error('disk full');
    };
    expect(await refused(() => make())).toBe('The sound engine could not render: disk full');
  });

  it('while a take is recorded, or another export is made', async () => {
    const spy = vi.spyOn(h.core.recorder, 'isRecording', 'get').mockReturnValue(true);
    expect(await refused(() => make())).toMatch(/Stop recording first/);
    spy.mockRestore();
    onRender = async () => {
      const wait = 'Wait until the one track is made';
      expect(h.core.activity).toBe('exporting');
      expect(await answerOf(make())).toBe(wait);
      expect(await answerOf(h.run('transport.play'))).toBe(wait);
      expect(await answerOf(h.run('transport.record'))).toBe(wait);
    };
    expect((await make()).how).toBe('recording');
    expect(names()).toEqual(['GUITAR', 'DRUMS']);
  });

  it('when they were changed meanwhile, and the recording is gone', async () => {
    await h.core.flush();
    const [before, versions] = [await files(), await h.run('song.versions')];
    onRender = async () => {
      await h.run('track.setVolume', { trackId: track('VOCALS').id, db: -3 });
    };
    expect(await answerOf(make())).toBe(
      'The tracks were changed meanwhile, so they stay as they are',
    );
    expect(names()).toEqual([...PAIR, 'DRUMS']);
    expect(track('VOCALS').volume).toBe(-3);
    expect(await files()).toEqual(before);
    expect(await h.run('song.versions')).toEqual(versions);
    expect(h.engine.song).toEqual(h.core.song);
  });

  it('but another change of the song meanwhile is no reason, and is not lost', async () => {
    onRender = async () => {
      await h.run('track.setVolume', { trackId: track('DRUMS').id, db: -3 });
      await h.run('track.rename', { trackId: track('GUITAR').id, name: 'RIFF' });
    };
    await make();
    expect(names()).toEqual(['RIFF', 'DRUMS']);
    expect(track('DRUMS').volume).toBe(-3);
    expect(h.engine.song).toEqual(h.core.song);
  });

  it('when another song was opened meanwhile', async () => {
    const { songDir } = h.core;
    const before = await files();
    onRender = async () => {
      await h.run('song.new', { name: 'Other' });
    };
    expect(await answerOf(make())).toBe(
      'Another song was opened meanwhile, so nothing was changed',
    );
    expect(h.core.song.name).toBe('Other');
    expect((await readdir(join(songDir, 'audio'))).sort()).toEqual(before.audio);
    expect(await readdir(join(songDir, 'exports'))).toEqual([]);
    expect(h.engine.song).toEqual(h.core.song);
  });
});
