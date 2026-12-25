// clip.trim's answer, clip.removeTake, clip.normalize and the end of a song on a real core with
// real WAV files.
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerOf, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { fileExists, writeFloatWav } from '../audio/wav.ts';
import type { AudioClip, Clip, DrumClip } from '../model/types.ts';

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.close();
});

const track = (name: string) => h.core.song.tracks.find((t) => t.name === name)!;
const clipOf = <T extends Clip = AudioClip>(id: string) =>
  h.core.song.tracks.flatMap((t) => t.clips).find((c) => c.id === id) as T;
const undoSteps = () => h.core.undo.history().undo.length;

/** An audio clip on GUITAR with the given takes; `extra` sets its other fields. */
async function clip(
  start: number,
  length: number,
  takes: { file: string; offset?: number }[],
  extra: Partial<AudioClip> = {},
): Promise<string> {
  const { created } = await h.run<{ created: string[] }>('clip.paste', {
    trackId: track('GUITAR').id,
    at: start,
    clips: [
      {
        kind: 'audio',
        name: 'Clip',
        start: 0,
        length,
        takes: takes.map((t) => ({ offset: 0, ...t })),
        ...extra,
      },
    ],
  });
  return created[0]!;
}

/** Song-changing commands meet a running take. */
async function duringTake(name: string, args: unknown) {
  const spy = vi.spyOn(h.core.recorder, 'isRecording', 'get').mockReturnValue(true);
  await expect(h.run(name, args)).rejects.toThrow(/^Stop recording first$/);
  spy.mockRestore();
}

// The take is the newest step: undo would have to take it back before it brings a clip back.
describe('while a take records, no clip goes', () => {
  it('deleting, joining and removing a track wait for its end', async () => {
    const file = await h.wav('riff.wav', 4);
    const clipIds = [await clip(0, 4, [{ file }]), await clip(8, 4, [{ file }])];
    const trackIds = [track('GUITAR').id];
    const { rev } = h.core;
    await duringTake('clip.delete', { clipIds: [clipIds[0]] });
    await duringTake('range.delete', { trackIds, start: 1, end: 2 });
    // It would also hold the queue while it renders, and STOP waits in there.
    await duringTake('clip.join', { clipIds });
    await duringTake('track.remove', { trackId: track('VOCALS').id });
    expect(h.core.rev).toBe(rev);
  });

  it('no other edit may cover one whole; edits that take nothing away go on', async () => {
    const file = await h.wav('riff.wav', 4);
    const trackId = track('GUITAR').id;
    const riff = await clip(0, 4, [{ file }], { name: 'RIFF' });
    const hook = await clip(4, 2, [{ file }], { name: 'HOOK' });
    const answers = async (...calls: [string, unknown][]) => {
      const spy = vi.spyOn(h.core.recorder, 'isRecording', 'get').mockReturnValue(true);
      const said: string[] = [];
      for (const [name, args] of calls) said.push(await answerOf(h.run(name, args)));
      spy.mockRestore();
      return said;
    };
    const refused = 'Stop recording first: this would take the clip HOOK away';
    const { clips } = await h.run<{ clips: { clips: Clip[] }[] }>('range.copy', {
      trackIds: [trackId],
      start: 0,
      end: 4,
    });
    expect(
      await answers(
        ['clip.move', { clipIds: [riff], delta: 3 }],
        ['clip.duplicate', { clipIds: [riff] }],
        ['range.duplicate', { trackIds: [trackId], start: 0, end: 4 }],
        ['clip.paste', { trackId, at: 4, clips: clips[0]!.clips }],
      ),
    ).toEqual([refused, refused, refused, refused]);
    // A part that is covered can be pulled out again by the clip's edge.
    expect(
      await answers(
        ['clip.move', { clipIds: [riff], delta: 1 }],
        ['clip.split', { clipIds: [riff], at: 2 }],
        ['clip.setGain', { clipId: hook, db: -3 }],
      ),
    ).toEqual(['ok', 'ok', 'ok']);
    expect([clipOf(hook).start, clipOf(hook).length]).toEqual([5, 1]);
  });
});

describe('clip.trim says where the edge ended', () => {
  const trim = (clipId: string, edge: 'start' | 'end', to: number) =>
    h.run<{ start: number; length: number; note?: string }>('clip.trim', { clipId, edge, to });

  it('answers the clip it left, without a note when the edge went where it was sent', async () => {
    const id = await clip(8, 8, [{ file: await h.wav('riff.wav', 4) }]);
    expect(await trim(id, 'end', 14)).toEqual({ start: 8, length: 6 });
    expect(await trim(id, 'start', 9)).toEqual({ start: 9, length: 5 });
    // Back out again, exactly to where the recording starts: that is no early stop.
    expect(await trim(id, 'start', 8)).toEqual({ start: 8, length: 6 });
    expect(clipOf(id).takes[0]!.offset).toBe(0);
  });

  it('stops where the recording of the playing take starts', async () => {
    const file = await h.wav('riff.wav', 6);
    // At 120 bpm the take began 1 s = 2 beats before the clip; the other take 3 s before it.
    const id = await clip(8, 4, [
      { file, offset: 1 },
      { file, offset: 3 },
    ]);
    expect(await trim(id, 'start', 2)).toEqual({
      start: 6,
      length: 6,
      note: 'The recording starts here, so the clip cannot start earlier',
    });
    expect(clipOf(id).takes.map((t) => t.offset)).toEqual([0, 2]);
    // Asked again it stays, and makes no undo step.
    const steps = undoSteps();
    expect((await trim(id, 'start', 2)).start).toBe(6);
    expect(undoSteps()).toBe(steps);
    await h.run('clip.setTake', { clipId: id, take: 1 });
    expect(await trim(id, 'start', 2)).toEqual({ start: 2, length: 10 });
  });

  it('a clip that already starts before its recording keeps its start', async () => {
    const id = await clip(8, 4, [{ file: await h.wav('riff.wav', 6), offset: -0.5 }]);
    expect(await trim(id, 'start', 4)).toMatchObject({
      start: 8,
      note: 'The recording starts here, so the clip cannot start earlier',
    });
    expect(clipOf(id).takes[0]!.offset).toBe(-0.5);
  });

  it('names the clip or the song start that is in the way', async () => {
    const file = await h.wav('riff.wav', 30);
    await clip(4, 4, [{ file }], { name: 'VERSE' });
    const id = await clip(10, 4, [{ file, offset: 10 }]);
    await clip(16, 4, [{ file }], { name: 'CHORUS' });
    expect(await trim(id, 'start', 2)).toEqual({
      start: 8,
      length: 6,
      note: 'VERSE ends here, so the clip cannot start earlier',
    });
    expect(await trim(id, 'end', 40)).toEqual({
      start: 8,
      length: 8,
      note: 'CHORUS starts here, so the clip cannot end later',
    });
    const first = await clip(2, 2, [{ file, offset: 10 }]);
    expect(await trim(first, 'start', -3)).toEqual({
      start: 0,
      length: 4,
      note: 'The song starts here, so the clip cannot start earlier',
    });
  });

  it('a clip keeps a shortest length, and says so', async () => {
    const id = await clip(8, 4, [{ file: await h.wav('riff.wav', 6) }]);
    const note = 'A clip cannot be shorter than this';
    const short = await trim(id, 'end', 3);
    expect(short).toMatchObject({ start: 8, note });
    expect(short.length).toBeCloseTo(1 / 960, 9);
    await h.run('undo');
    const late = await trim(id, 'start', 40);
    expect(late.note).toBe(note);
    expect(late.start + late.length).toBeCloseTo(12, 9);
  });

  it('the end may go past the recording: a loop played a little short fills its bar', async () => {
    const id = await clip(8, 4, [{ file: await h.wav('riff.wav', 1.9) }]);
    expect(await trim(id, 'end', 16)).toEqual({ start: 8, length: 8 });
  });

  it('a drum clip has no recording in the way', async () => {
    const trackId = track('DRUMS').id;
    const { clipId } = await h.run<{ clipId: string }>('drums.addClip', {
      trackId,
      start: 8,
      length: 4,
    });
    await h.run('drums.addNote', { clipId, beat: 1, drum: 'kick' });
    expect(await trim(clipId, 'start', 4)).toEqual({ start: 4, length: 8 });
    expect(clipOf<DrumClip>(clipId).notes.map((n) => n.beat)).toEqual([5]);
  });
});

describe('clip.removeTake', () => {
  /** Three takes, each its own file; the playing one is `active`. */
  async function stacked(active: number): Promise<{ id: string; files: string[] }> {
    const files = [];
    for (const n of [1, 2, 3]) files.push(await h.wav(`guitar-take-${n}.wav`, 2));
    const id = await clip(
      0,
      4,
      files.map((file) => ({ file })),
      { activeTake: active },
    );
    return { id, files };
  }
  const playing = (id: string) => clipOf(id).takes[clipOf(id).activeTake]!.file;
  const left = (id: string) => clipOf(id).takes.map((t) => t.file);

  it('takes one take out of the clip; the same take plays on, whatever its number becomes', async () => {
    const { id, files } = await stacked(2);
    const steps = undoSteps();
    expect(await h.run('clip.removeTake', { clipId: id, take: 0 })).toEqual({});
    expect(left(id)).toEqual([files[1], files[2]]);
    expect(playing(id)).toBe(files[2]);
    expect(undoSteps()).toBe(steps + 1);
    expect(h.core.undo.undoLabel).toBe('Remove take');
    expect(clipOf(id)).toMatchObject({ start: 0, length: 4 });
    await h.run('undo');
    expect(left(id)).toEqual(files);
    expect(playing(id)).toBe(files[2]);
  });

  it('when the playing take goes, the one that takes its place plays; the last one hands back', async () => {
    const { id, files } = await stacked(1);
    await h.run('clip.removeTake', { clipId: id, take: 1 });
    expect(playing(id)).toBe(files[2]);
    await h.run('clip.removeTake', { clipId: id, take: 1 });
    expect(playing(id)).toBe(files[0]);
  });

  it('the file stays, so undo has something to bring back', async () => {
    const { id, files } = await stacked(0);
    await h.run('clip.removeTake', { clipId: id, take: 0 });
    expect(await fileExists(join(h.core.songDir, files[0]!))).toBe(true);
  });

  it('refuses the only take, a take that is not there, a drum clip and a running take', async () => {
    const file = await h.wav('riff.wav', 2);
    const id = await clip(8, 4, [{ file }], { name: 'SOLO' });
    await expect(h.run('clip.removeTake', { clipId: id, take: 0 })).rejects.toThrow(
      'SOLO has only this take: delete the clip instead',
    );
    const { id: three } = await stacked(0);
    await expect(h.run('clip.removeTake', { clipId: three, take: 3 })).rejects.toThrow(
      'Clip Clip has no take 4',
    );
    const { clipId } = await h.run<{ clipId: string }>('drums.addClip', {
      trackId: track('DRUMS').id,
      start: 0,
      length: 4,
    });
    await expect(h.run('clip.removeTake', { clipId, take: 0 })).rejects.toThrow(/is a drum clip/);
    await duringTake('clip.removeTake', { clipId: three, take: 0 });
    expect(clipOf(three).takes).toHaveLength(3);
  });
});

describe('clip.normalize', () => {
  type Normalized = { clips: { clipId: string; db: number }[]; note?: string };
  const normalize = (clipIds: string[], extra: object = {}) =>
    h.run<Normalized>('clip.normalize', { clipIds, ...extra });

  /** A float WAV in audio/ whose channels hold `level` in each [from, to) second given. */
  async function shaped(
    name: string,
    seconds: number,
    parts: [from: number, to: number, level: number][],
    { rate = 48000, channels = 1 } = {},
  ): Promise<string> {
    await h.wav('make-the-folder.wav', 0.01);
    const x = new Float32Array(Math.round(seconds * rate));
    for (const [from, to, level] of parts) x.fill(level, from * rate, to * rate);
    // Only the last channel is loud: the first alone would say nothing.
    const quiet = new Float32Array(x.length);
    const all = Array.from({ length: channels }, (_, c) => (c === channels - 1 ? x : quiet));
    await writeFloatWav(join(h.core.songDir, 'audio', name), all, rate);
    return `audio/${name}`;
  }
  const db = (level: number) => 20 * Math.log10(level);

  it('brings the loudest sample of what the clip plays to -1 dB, whatever its gain was', async () => {
    const file = await shaped('riff.wav', 4, [[1, 2, -0.25]]);
    const id = await clip(0, 8, [{ file }], { gain: -20 });
    const { clips, note } = await normalize([id]);
    expect(note).toBeUndefined();
    expect(clips).toEqual([{ clipId: id, db: clipOf(id).gain }]);
    // To the hundredth of a dB below, never above.
    const peak = db(0.25) + clipOf(id).gain;
    expect(peak).toBeLessThanOrEqual(-1);
    expect(peak).toBeGreaterThan(-1.011);
    expect(h.core.undo.undoLabel).toBe('Normalize');
    const steps = undoSteps();
    await normalize([id]);
    expect(undoSteps(), 'a second press changes nothing').toBe(steps);
    await normalize([id], { peakDb: -6 });
    expect(db(0.25) + clipOf(id).gain).toBeCloseTo(-6, 1);
  });

  it('hears only what plays: inside the edges, the playing take, with the fades', async () => {
    // Loud before 1 s and after 3 s; 0.3 between.
    const file = await shaped('riff.wav', 4, [
      [0, 1, 0.9],
      [1, 3, 0.3],
      [3, 4, 0.9],
    ]);
    const loud = await shaped('other.wav', 4, [[0, 4, 1]]);
    const inside = await clip(0, 4, [{ file, offset: 1 }, { file: loud }]);
    // The loud first second lies under a fade-in twice as long: it reaches half its level.
    const faded = await clip(8, 4, [{ file }], { fadeIn: 2 });
    const { clips } = await normalize([inside, faded]);
    expect(db(0.3) + clips[0]!.db).toBeCloseTo(-1, 1);
    expect(db(0.45) + clips[1]!.db).toBeCloseTo(-1, 1);
  });

  it('counts both channels, at the rate of the file', async () => {
    const file = await shaped('stereo.wav', 2, [[1, 1.5, 0.3]], { rate: 44100, channels: 2 });
    const id = await clip(0, 4, [{ file }]);
    const before = await clip(8, 2, [{ file }]);
    const { clips, note } = await normalize([id, before]);
    expect(clips.map((c) => c.clipId)).toEqual([id]);
    expect(db(0.3) + clips[0]!.db).toBeCloseTo(-1, 1);
    expect(note, 'the first second of that file is silent').toBeUndefined();
  });

  it('leaves silent clips and drum clips alone; a quiet one gets the most a clip can take', async () => {
    const silent = await clip(0, 2, [{ file: await shaped('silent.wav', 2, []) }], { gain: -3 });
    expect(await normalize([silent])).toEqual({
      clips: [],
      note: 'There is no sound in it, so nothing was changed',
    });
    expect(clipOf(silent).gain).toBe(-3);
    const quiet = await clip(4, 2, [{ file: await shaped('quiet.wav', 2, [[0, 2, 0.02]]) }], {
      name: 'WHISPER',
    });
    const { clipId } = await h.run<{ clipId: string }>('drums.addClip', {
      trackId: track('DRUMS').id,
      start: 0,
      length: 4,
    });
    expect(await normalize([silent, clipId, quiet])).toEqual({
      clips: [{ clipId: quiet, db: 12 }],
      note: 'WHISPER is very quiet: +12 dB is the most a clip can take, so its peak is now -22 dB',
    });
    await expect(normalize([clipId])).rejects.toThrow(
      'Only audio clips can be normalized: DRUMS is a drum clip',
    );
  });

  it('refuses a missing recording and changes nothing; refuses during a take', async () => {
    const good = await clip(0, 2, [{ file: await shaped('good.wav', 2, [[0, 2, 0.5]]) }]);
    const file = await shaped('gone.wav', 2, [[0, 2, 0.5]]);
    const gone = await clip(4, 2, [{ file }], { name: 'LEAD' });
    await rm(join(h.core.songDir, file));
    await expect(normalize([good, gone])).rejects.toThrow(
      'The recording audio/gone.wav of clip LEAD is missing or cannot be read. ' +
        'Nothing was changed: bring the file back, or leave that clip out',
    );
    await writeFile(join(h.core.songDir, file), 'not a wav');
    await expect(normalize([gone])).rejects.toThrow(/is missing or cannot be read/);
    expect(clipOf(good).gain).toBe(0);
    await duringTake('clip.normalize', { clipIds: [good] });
    await expect(normalize([good], { peakDb: 1 })).rejects.toThrow(/between -24 and 0/);
  });
});

// A song file with a clip further out does not open, so no command may write one.
describe('the end of what a song can hold', () => {
  const file = 'audio/long.wav';

  async function refused(name: string, args: unknown) {
    const before = h.core.song;
    await expect(h.run(name, args)).rejects.toThrow(
      /^A song ends at beat 100000: the clip "Clip" would not fit$/,
    );
    expect(h.core.song).toBe(before);
  }

  it('no move, copy or paste puts a clip past it', async () => {
    const id = await clip(8, 2000, [{ file }]);
    await refused('clip.move', { clipIds: [id], delta: 100000 });
    await refused('clip.duplicate', { clipIds: [id], count: 64 });
    const trackId = track('GUITAR').id;
    await refused('range.duplicate', { trackIds: [trackId], start: 0, end: 99995 });
    const pasted = {
      kind: 'audio',
      name: 'Clip',
      start: 0,
      length: 4,
      takes: [{ file, offset: 0 }],
    };
    await refused('clip.paste', { trackId, at: 99999, clips: [{ ...pasted, start: 8 }] });
    await refused('clip.paste', { trackId, at: 0, clips: [{ ...pasted, length: 1e15 }] });
    // As far as it goes is fine.
    expect(await h.run('clip.move', { clipIds: [id], delta: 99992 })).toEqual({ moved: 99992 });
    expect(clipOf(id).start).toBe(100000);
  });

  it('no join makes a clip longer than that', async () => {
    const first = await clip(0, 60000, [{ file }]);
    const second = await clip(60000, 60000, [{ file, offset: 30000 }]);
    await refused('clip.join', { clipIds: [first, second] });
  });

  it('a faster tempo, which moves recorded audio to later beats, is refused too', async () => {
    await clip(50000, 4, [{ file }]);
    await refused('song.setTempo', { bpm: 300 });
    await h.run('song.setTempo', { bpm: 240 });
    expect(track('GUITAR').clips[0]!.start).toBe(100000);
  });
});

describe('a hit on the line of a cut', () => {
  it('is at the start of its new clip, not a rounding error before it, where it is silent', async () => {
    const trackId = track('DRUMS').id;
    const { clipId } = await h.run<{ clipId: string }>('drums.addClip', {
      trackId,
      start: 0,
      length: 4,
    });
    await h.run('drums.addNote', { clipId, beat: 1.3333333, drum: 'snare' });
    const { created } = await h.run<{ created: string[] }>('clip.split', { at: 1.3333335 });
    expect(clipOf<DrumClip>(created[0]!).notes).toMatchObject([{ beat: 0, drum: 'snare' }]);
  });
});
