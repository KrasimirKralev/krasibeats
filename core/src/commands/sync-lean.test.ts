// sync.lean through Core.execute: parts moved a little behind or ahead ("laid back", "pushing"),
// on made recordings (8 kHz WAVs in the song).
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addAudioClip, answerOf, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { freeNotes, pluck, riff, shifted } from '../../test/sync-synth.ts';
import type { SynthNote } from '../../test/sync-synth.ts';
import { writeFloatWav } from '../audio/wav.ts';
import type { SyncReading } from '../audio/parts-types.ts';
import type { AudioClip, Song, Track } from '../model/types.ts';

const RATE = 8000;
let h: Harness;
let n = 0;
const song = (): Song => h.core.song;
const guitar = () => song().tracks[0]!.id;
const vocals = () => song().tracks[1]!.id;
const drums = () => song().tracks[2]!.id;

beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.run('song.new', { name: 'Lean' });
});

interface Lean {
  moved: { clipId: string; ms: number }[];
  text: string;
}
const lean = (args: object) => h.run<Lean>('sync.lean', args);

async function take(notes: SynthNote[], seconds: number, seed = 1): Promise<string> {
  await mkdir(join(h.core.songDir, 'audio'), { recursive: true });
  const file = `audio/made-${++n}.wav`;
  await writeFloatWav(join(h.core.songDir, file), [pluck(RATE, seconds, notes, { seed })], RATE);
  return file;
}

const audioTrack = async (name: string): Promise<string> =>
  (await h.run<{ trackId: string }>('track.add', { kind: 'audio', name })).trackId;

const audioClip = (id: string) =>
  song()
    .tracks.flatMap((t) => t.clips)
    .find((c) => c.id === id) as AudioClip;

/** Where a clip's sound lies: its edges on the bars, and what of its file plays there. */
const place = (id: string) => {
  const { start, length, takes } = audioClip(id);
  return { start, length, offset: takes[0]!.offset };
};
const near = (value: { start: number; length: number; offset: number }) => ({
  start: expect.closeTo(value.start, 9),
  length: expect.closeTo(value.length, 9),
  offset: expect.closeTo(value.offset, 9),
});

const readingOf = async (clipId: string, reference: string) =>
  (await h.run<{ clips: SyncReading[] }>('sync.check', { clipIds: [clipId], reference })).clips[0]!;

async function audioFolder(): Promise<Record<string, string>> {
  const dir = join(h.core.songDir, 'audio');
  const out: Record<string, string> = {};
  for (const name of (await readdir(dir)).sort()) {
    out[name] = createHash('sha256')
      .update(await readFile(join(dir, name)))
      .digest('hex');
  }
  return out;
}

describe('sync.lean without a reference', () => {
  it('moves all the parts by exactly the ms, in one step, and says only that', async () => {
    const file = await h.wav('part.wav', 12);
    const one = await addAudioClip(h, guitar(), 0, 8, file, 1);
    const two = await addAudioClip(h, vocals(), 4, 16, file, 0.5);
    const files = await audioFolder();
    const before = JSON.stringify(song().tracks);
    const steps = h.core.undo.history().undo.length;
    const r = await lean({ trackIds: [guitar(), vocals()], ms: 20 });
    // 20 ms at 120 bpm is 0.04 beat; the same part of each file plays, only later.
    expect(place(one)).toEqual(near({ start: 0.04, length: 8, offset: 1 }));
    expect(place(two)).toEqual(near({ start: 4.04, length: 16, offset: 0.5 }));
    expect(r.moved).toEqual(
      expect.arrayContaining([
        { clipId: one, ms: 20 },
        { clipId: two, ms: 20 },
      ]),
    );
    expect(r.moved).toHaveLength(2);
    // Nothing about the beat or the drums: that reading is rough, so nothing is claimed from it.
    expect(r.text).toBe('Moved 20 ms later.');
    expect(await audioFolder()).toEqual(files);
    expect(h.core.undo.history().undo.length).toBe(steps + 1);
    expect(h.core.undo.undoLabel).toBe('Lean back');
    await h.run('undo');
    expect(JSON.stringify(song().tracks)).toBe(before);
  });

  it('pushes ahead below 0: at the song start the clip stays and its recording starts further in', async () => {
    await h.run('song.setTempo', { bpm: 90 });
    const file = await h.wav('part.wav', 12);
    const first = await addAudioClip(h, guitar(), 0, 8, file);
    const later = await addAudioClip(h, guitar(), 12, 4, file, 2);
    const r = await lean({ clipIds: [later, first], ms: -20 });
    // 20 ms at 90 bpm is 0.03 beat.
    expect(place(first)).toEqual(near({ start: 0, length: 7.97, offset: 0.02 }));
    expect(place(later)).toEqual(near({ start: 11.97, length: 4, offset: 2 }));
    expect(r.text).toBe('Moved 20 ms earlier.');
    expect(h.core.undo.undoLabel).toBe('Push ahead');
  });

  // Each clip stops at the edge its neighbour has at that moment, so the order decides whether
  // touching clips keep their tails (going later) and their heads (going earlier).
  it.each([
    [60, 'later', 0.12],
    [-60, 'earlier', -0.12],
  ])('touching clips of one track lose nothing, moved by %i ms', async (ms, word, beats) => {
    const file = await h.wav('part.wav', 12);
    const a = await addAudioClip(h, guitar(), 2, 4, file, 1);
    const b = await addAudioClip(h, guitar(), 6, 4, file, 3);
    const c = await addAudioClip(h, guitar(), 10, 4, file, 5);
    for (const named of [
      { trackIds: [guitar()] },
      { clipIds: [b, a, c] },
      { clipIds: [c, b, a] },
    ]) {
      const r = await lean({ ...named, ms });
      expect(place(a)).toEqual(near({ start: 2 + beats, length: 4, offset: 1 }));
      expect(place(b)).toEqual(near({ start: 6 + beats, length: 4, offset: 3 }));
      expect(place(c)).toEqual(near({ start: 10 + beats, length: 4, offset: 5 }));
      expect(r.text).toBe(`Moved 60 ms ${word}.`);
      await h.run('undo');
    }
  });

  it('a neighbour that was not named keeps every sample', async () => {
    const file = await h.wav('part.wav', 12);
    const a = await addAudioClip(h, guitar(), 0, 4, file);
    const b = await addAudioClip(h, guitar(), 4, 4, file, 2);
    const c = await addAudioClip(h, guitar(), 8, 4, file, 4);
    await lean({ clipIds: [b], ms: 20 });
    expect(place(a)).toEqual(near({ start: 0, length: 4, offset: 0 }));
    // Its end stops at the clip after it.
    expect(place(b)).toEqual(near({ start: 4.04, length: 3.96, offset: 2 }));
    expect(place(c)).toEqual(near({ start: 8, length: 4, offset: 4 }));
  });

  it('says what has no room to move, and makes no step when that was all', async () => {
    const file = await h.wav('part.wav', 12);
    // 25 ms of sound at the song start: nothing of it would be left.
    const sliver = await addAudioClip(h, guitar(), 0, 0.05, file);
    const long = await addAudioClip(h, vocals(), 4, 4, file);
    const r = await lean({ clipIds: [sliver, long], ms: -40 });
    expect(r.moved).toEqual([{ clipId: long, ms: -40 }]);
    expect(r.text).toBe('Moved 40 ms earlier. 1 clip has no room to move and stays.');
    const steps = h.core.undo.history().undo.length;
    const alone = await lean({ clipIds: [sliver], ms: -40 });
    expect(alone).toEqual({ moved: [], text: '1 clip has no room to move and stays.' });
    expect(h.core.undo.history().undo.length).toBe(steps);
  });

  it('moves a clip that a slower song has made shorter than the least one', async () => {
    const file = await h.wav('part.wav', 12);
    await h.run('song.setTempo', { bpm: 300 });
    const tiny = await addAudioClip(h, guitar(), 4, 1 / 960, file);
    await h.run('song.setTempo', { bpm: 40 });
    const { start, length } = place(tiny);
    expect((await lean({ clipIds: [tiny], ms: 20 })).text).toBe('Moved 20 ms later.');
    expect(place(tiny)).toEqual(near({ start: start + 0.02 * (40 / 60), length, offset: 0 }));
  });

  it("'grid' as the reference is the same as none: nothing is read from the beats", async () => {
    const id = await addAudioClip(h, guitar(), 4, 8, await h.wav('part.wav', 12));
    const r = await lean({ clipIds: [id], ms: 10, reference: 'grid' });
    expect(place(id).start).toBeCloseTo(4.02, 9);
    expect(r.text).toBe('Moved 10 ms later.');
  });
});

describe('sync.lean against another recording', () => {
  it('two guitars 10 and 16 ms ahead end together 20 ms behind it, still 6 ms apart', async () => {
    const notes = riff({ tempo: 120, seconds: 20, seed: 81 });
    const kit = await audioTrack('REAL DRUMS');
    const kitClip = await addAudioClip(h, kit, 0, 40, await take(notes, 20));
    const one = await addAudioClip(h, guitar(), 0, 40, await take(shifted(notes, -10), 20, 2));
    const two = await addAudioClip(h, vocals(), 0, 40, await take(shifted(notes, -16), 20, 3));
    const r = await lean({ trackIds: [guitar(), vocals()], ms: 20, reference: kit });
    const [, sat, moved] =
      /^They sat (\d+) ms ahead of REAL DRUMS\. Moved (\d+) ms later: now 20 ms behind it\.$/.exec(
        r.text,
      )!;
    expect(Math.abs(Number(sat) - 13)).toBeLessThanOrEqual(2);
    // The numbers it says add up.
    expect(Number(moved)).toBe(Number(sat) + 20);
    expect(r.moved.map((m) => m.ms)).toEqual([Number(moved), Number(moved)]);
    const [first, second] = [await readingOf(one, kit), await readingOf(two, kit)];
    expect(Math.abs(first.offsetMs - 23)).toBeLessThanOrEqual(3);
    expect(Math.abs(second.offsetMs - 17)).toBeLessThanOrEqual(3);
    expect(place(kitClip)).toEqual({ start: 0, length: 40, offset: 0 });
    expect(h.core.undo.undoLabel).toBe('Lean back');

    // Asked again, they are there: no second push, no empty step.
    const steps = h.core.undo.history().undo.length;
    const again = await lean({ trackIds: [guitar(), vocals()], ms: 20, reference: kit });
    expect(again.moved).toEqual([]);
    expect(again.text).toMatch(
      /^They sit (19|20|21) ms behind REAL DRUMS already\. Nothing moved\.$/,
    );
    // One ms is finer than the reading: nobody chases it.
    expect((await lean({ trackIds: [guitar()], ms: 24, reference: kit })).moved).toEqual([]);
    expect(h.core.undo.history().undo.length).toBe(steps);
  });

  it('one late guitar is pushed ahead of the other: earlier by both together', async () => {
    const notes = riff({ tempo: 120, seconds: 20, seed: 82 });
    await addAudioClip(h, guitar(), 0, 40, await take(notes, 20));
    const late = await addAudioClip(h, vocals(), 0, 40, await take(shifted(notes, 30), 20, 2));
    const r = await lean({ clipIds: [late], ms: -10, reference: guitar() });
    expect(r.text).toMatch(
      /^It sat (29|30|31) ms behind GUITAR\. Moved (39|40|41) ms earlier: now 10 ms ahead of it\.$/,
    );
    expect(Math.abs((await readingOf(late, guitar())).offsetMs + 10)).toBeLessThanOrEqual(2);
  });

  it('0 ms puts them right with it', async () => {
    const notes = riff({ tempo: 120, seconds: 20, seed: 83 });
    await addAudioClip(h, guitar(), 0, 40, await take(notes, 20));
    const late = await addAudioClip(h, vocals(), 0, 40, await take(shifted(notes, 30), 20, 2));
    const r = await lean({ clipIds: [late], ms: 0, reference: guitar() });
    expect(r.text).toMatch(/ms behind GUITAR\. Moved (29|30|31) ms earlier: now right with it\.$/);
  });

  it('a piece too short to read goes with the others', async () => {
    const notes = riff({ tempo: 120, seconds: 20, seed: 84 });
    await addAudioClip(h, guitar(), 0, 40, await take(notes, 20));
    const late = await take(shifted(notes, 15), 20, 2);
    const long = await addAudioClip(h, vocals(), 0, 30, late);
    const short = await addAudioClip(h, vocals(), 30, 2, late, 15);
    const r = await lean({ trackIds: [vocals()], ms: 20, reference: guitar() });
    expect(r.moved.map((m) => m.clipId).sort()).toEqual([long, short].sort());
    expect(new Set(r.moved.map((m) => m.ms)).size).toBe(1);
    expect(Math.abs(r.moved[0]!.ms - 5)).toBeLessThanOrEqual(2);
    expect(place(short).length).toBeCloseTo(2, 9);
    expect(place(short).start).toBeCloseTo(place(long).start + place(long).length, 9);
  });

  it('when it cannot be read they move by the ms alone, and the text says so', async () => {
    const notes = riff({ tempo: 120, seconds: 20, seed: 85 });
    await addAudioClip(h, guitar(), 0, 40, await take(notes, 20));
    const free = await addAudioClip(h, vocals(), 0, 40, await take(freeNotes(20, 86), 20, 2));
    const r = await lean({ clipIds: [free], ms: 20, reference: guitar() });
    expect(place(free).start).toBeCloseTo(0.04, 9);
    expect(r.moved).toEqual([{ clipId: free, ms: 20 }]);
    expect(r.text).toBe(
      'Moved 20 ms later from where it was: how it sits against GUITAR could not be read.',
    );
    // Right with it, but where is it? Nothing to go by, so nothing happens.
    expect(await lean({ clipIds: [free], ms: 0, reference: guitar() })).toEqual({
      moved: [],
      text: 'How it sits against GUITAR could not be read. Nothing moved.',
    });
  });

  it('the reference stays where it is, also when it is named with the others', async () => {
    const notes = riff({ tempo: 120, seconds: 20, seed: 87 });
    const ref = await addAudioClip(h, guitar(), 0, 40, await take(notes, 20));
    const other = await addAudioClip(h, vocals(), 0, 40, await take(shifted(notes, 5), 20, 2));
    const r = await lean({ trackIds: [guitar(), vocals()], ms: 20, reference: guitar() });
    expect(place(ref)).toEqual({ start: 0, length: 40, offset: 0 });
    expect(r.moved.map((m) => m.clipId)).toEqual([other]);
    expect(r.text).toMatch(/^It sat \d+ ms behind GUITAR\. .* GUITAR itself stays\.$/);
  });
});

describe('sync.lean refuses', () => {
  const DRUM_WHY =
    'a reading against drum notes is rough, chords can read up to 15 ms late: fix it against ' +
    'another recording';

  it('a drum track as the reference, with the known sentence', async () => {
    const id = await addAudioClip(h, guitar(), 0, 8, await h.wav('part.wav', 4));
    const before = JSON.stringify(song().tracks);
    expect(await answerOf(lean({ clipIds: [id], ms: 20, reference: drums() }))).toContain(DRUM_WHY);
    expect(JSON.stringify(song().tracks)).toBe(before);
  });

  it('what is no recording, what is not there, and a call that names nothing', async () => {
    const id = await addAudioClip(h, guitar(), 0, 8, await h.wav('part.wav', 4));
    const { clipId: beat } = await h.run<{ clipId: string }>('drums.addClip', {
      trackId: drums(),
      start: 0,
      length: 4,
    });
    expect(await answerOf(lean({ trackIds: [drums()], ms: 20 }))).toMatch(/is a drum track/);
    expect(await answerOf(lean({ clipIds: [beat], ms: 20 }))).toMatch(/is a drum clip/);
    expect(await answerOf(lean({ clipIds: ['nope'], ms: 20 }))).toBe('No clip nope');
    expect(await answerOf(lean({ clipIds: [id], ms: 20, reference: 'nope' }))).toBe(
      'No track nope',
    );
    expect(await answerOf(lean({ ms: 20 }))).toBe('Name what to move: trackIds or clipIds');
    expect(await answerOf(lean({ trackIds: [vocals()], ms: 20 }))).toBe(
      'There is no recording to move on VOCALS',
    );
    expect(await answerOf(lean({ clipIds: [id], ms: 20, reference: guitar() }))).toBe(
      'GUITAR cannot lean on itself: give another recording as the reference, or none',
    );
    expect(await answerOf(lean({ clipIds: [id], ms: 20, reference: vocals() }))).toBe(
      'VOCALS has no audio to measure against',
    );
  });

  it('a distance that is none, or more than 60 ms', async () => {
    const id = await addAudioClip(h, guitar(), 0, 8, await h.wav('part.wav', 4));
    expect(await answerOf(lean({ clipIds: [id], ms: 0 }))).toBe(
      'Say how far: ms above 0 is later (laid back), below 0 is earlier (pushing)',
    );
    expect(await answerOf(lean({ clipIds: [id] }))).toMatch(/ms is required/);
    for (const ms of [61, -61]) {
      expect(await answerOf(lean({ clipIds: [id], ms }))).toMatch(/args\.ms must be/);
    }
  });

  it('while a take records', async () => {
    const id = await addAudioClip(h, guitar(), 0, 8, await h.wav('part.wav', 4));
    await h.run('track.arm', { trackId: vocals(), on: true });
    await h.run('countIn.set', { bars: 0 });
    await h.run('transport.record', { from: 0 });
    try {
      expect(await answerOf(lean({ clipIds: [id], ms: 20 }))).toMatch(/^Stop recording first/);
    } finally {
      await h.run('transport.stop');
    }
  });
});

it('one move is for the parts named, whatever else is on the bars', async () => {
  const file = await h.wav('part.wav', 12);
  const one = await addAudioClip(h, guitar(), 0, 8, file);
  await addAudioClip(h, vocals(), 0, 8, file);
  await h.run('drums.addClip', { trackId: drums(), start: 0, length: 4 });
  const rest = (tracks: Track[]) => JSON.stringify(tracks.slice(1));
  const before = rest(song().tracks);
  await lean({ clipIds: [one], ms: 30 });
  expect(rest(song().tracks)).toBe(before);
});
