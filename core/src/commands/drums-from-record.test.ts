// drums.fromRecord: where the drums of a record land in the song, and how a wrong reading is put
// right. What the reader hears is made up here; the reader itself has its own tests.
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addAudioClip, answerOf, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { makeTestEnv, waitFor } from '../../test/helpers.ts';
import { sine } from '../../test/wav-builder.ts';
import type { HeardRecord } from '../audio/drum-finish.ts';
import { BEAT_MODEL } from '../audio/drum-model.ts';
import type { fetchDrumModel } from '../audio/drum-model.ts';
import type { readDrums } from '../audio/drum-read.ts';
import { writeFloatWav } from '../audio/wav.ts';
import { UserError } from '../errors.ts';
import type { ReadingState } from '../import/record-reader.ts';
import { MAX_BEAT } from '../model/limits.ts';
import type { DrumClip, Song, Track } from '../model/types.ts';
import { findBeats } from '../music/drum-beats.ts';
import type { DrumsFromRecordResult } from '../music/record-part.ts';

type Hit = HeardRecord['hits'][number];

const LINK = 'https://youtu.be/aBc-_123456?si=x';
/** Bars of the made-up record, its tempo and the second of its first beat. */
const [BARS, BPM, FROM] = [16, 120, 0.5];

/** A cymbal opens every fourth bar, so that the start of the bar is plain to hear. */
function rock(): Hit[] {
  const hits: Hit[] = [];
  const add = (beat: number, drum: Hit['drum'], curve: number) =>
    hits.push({ time: FROM + (beat * 60) / BPM, drum, curve, loud: -12, strength: 0.9 });
  for (let bar = 0; bar < BARS; bar++) {
    for (let eighth = 0; eighth < 8; eighth++) {
      const beat = bar * 4 + eighth / 2;
      if (bar % 4 === 0 && eighth === 0) add(beat, 'crash', 4);
      else add(beat, 'hatClosed', 3);
      if (eighth === 0 || eighth === 5) add(beat, 'kick', 0);
      if (eighth === 2 || eighth === 6) add(beat, 'snare', 1);
    }
  }
  return hits;
}

/** 40 bars of so many eighths at 126 bpm: the hat on all of them, kick and snare on some. */
function eighths(perBar: number, kicks: number[], snares: number[]): Hit[] {
  const hits: Hit[] = [];
  const add = (at: number, drum: Hit['drum'], curve: number) =>
    hits.push({ time: FROM + (at * 30) / 126, drum, curve, loud: -12, strength: 0.9 });
  for (let bar = 0; bar < 40; bar++) {
    for (let eighth = 0; eighth < perBar; eighth++) {
      add(bar * perBar + eighth, 'hatClosed', 3);
      if (kicks.includes(eighth)) add(bar * perBar + eighth, 'kick', 0);
      if (snares.includes(eighth)) add(bar * perBar + eighth, 'snare', 1);
    }
  }
  return hits;
}
/** Bars of seven eighths, 2 + 2 + 3. */
const seven = () => eighths(7, [0, 4], [2, 6]);
const waltz = () => eighths(6, [0], [2, 4]);

let h: Harness;
let path: string;
let hits: Hit[];
let readings: number;
/** Held until it is called, when a test wants to do something while a record is read. */
let hold: Promise<void> | null;
/** Seconds of the made-up record. */
let length: number;

const hear: typeof readDrums = async (_file, { count, signal }) => {
  readings++;
  await hold;
  signal?.throwIfAborted();
  const beats = findBeats(hits, length, { timeSig: count.timeSig });
  return { hits, seconds: length, beats, hints: [] };
};

const song = (): Song => h.core.song;
const drumTracks = () => song().tracks.filter((t) => t.kind === 'drums');
const trackOf = (id: string) => song().tracks.find((t) => t.id === id) as Track;
const clipOf = (id: string) =>
  song()
    .tracks.flatMap((t) => t.clips)
    .find((c) => c.id === id) as DrumClip;
/** The beats of the bar a drum is played on, each once. */
const placesOf = (id: string, drum: string) => [
  ...new Set(
    clipOf(id)
      .notes.filter((n) => n.drum === drum)
      .map((n) => n.beat % 4),
  ),
];
const steps = () => h.core.undo.history().undo.length;
const write = (args: object = {}) =>
  h.run<DrumsFromRecordResult>('drums.fromRecord', { path, ...args });

beforeAll(async () => {
  const env = await makeTestEnv('from-record');
  await mkdir(env.configDir, { recursive: true });
  const sound = join(env.root, 'sound.wav');
  await writeFloatWav(sound, [Float32Array.from(sine(3 * 44100, 200, 0.2, 44100))], 44100);
  const ytdlp = join(env.root, 'yt-dlp');
  await writeFile(
    ytdlp,
    [
      '#!/bin/sh',
      `echo '{"title":"From the Net","duration":3}'`,
      `cp '${sound}' sound.wav`,
      'echo "\\"$PWD/sound.wav\\""',
    ].join('\n'),
  );
  await chmod(ytdlp, 0o755);
  const recordReader = { readDrums: hear, fetchModel: async () => {}, ytdlp };
  h = await startHarness({ recordReader }, true, env);
  path = join(env.root, 'Loud Song.wav');
  await writeFloatWav(path, [Float32Array.from(sine(3 * 44100, 300, 0.2, 44100))], 44100);
});
afterAll(() => h.close());
let songs = 0;
beforeEach(async () => {
  hits = rock();
  length = FROM + (BARS * 4 * 60) / BPM + 1;
  hold = null;
  await h.run('song.new', { name: `Record ${++songs}` });
  await h.core.records.close();
  readings = 0;
  // Another file for every test: nothing is remembered from the one before.
  await writeFloatWav(path, [Float32Array.from(sine((3 + songs) * 22050, 300, 0.2, 44100))], 44100);
});

describe('drums.fromRecord', () => {
  it('says when the record is in another time signature, and reads it in that one', async () => {
    hits = seven();
    length = FROM + (40 * 7 * 30) / 126 + 1;
    const made = await write();
    expect(made.seemsIn).toEqual([7, 8]);
    expect(made.summary).toContain('do not fit bars of 4/4 but those of 7/8');
    // The song is the player's: its time signature stays until they change it.
    expect(song().timeSig).toEqual([4, 4]);
    await h.run('song.setTimeSig', { num: 7, den: 8 });
    const again = await write({ instead: made.clipId });
    expect(again.seemsIn).toBeUndefined();
    expect(again).toMatchObject({ bpm: 126, bars: 40, trackId: made.trackId });
    const { notes } = clipOf(again.clipId);
    const kicks = notes.filter((n) => n.drum === 'kick').map((n) => n.beat % 3.5);
    expect([...new Set(kicks)]).toEqual([0, 2]);
    expect(readings).toBe(1);
  });

  it('writes them on the drum track of an empty song, which takes the tempo of the record', async () => {
    await h.run('song.setTempo', { bpm: 90 });
    const before = steps();
    const made = await write();
    expect(made).toMatchObject({ title: 'Loud Song', bpm: 120, bars: 16, start: 0.5 });
    expect(made.trackId).toBe(drumTracks()[0]!.id);
    expect(drumTracks()).toHaveLength(1);
    expect(song().tempo).toBe(120);
    const clip = clipOf(made.clipId);
    expect(clip).toMatchObject({ name: 'Loud Song', start: 0, length: 64 });
    expect(clip.notes).toHaveLength(made.notes);
    expect(made.notes).toBe(hits.length);
    expect(placesOf(made.clipId, 'kick')).toEqual([0, 2.5]);
    expect(placesOf(made.clipId, 'snare')).toEqual([1, 3]);
    expect(clip.notes.filter((n) => n.drum === 'crash').map((n) => n.beat)).toEqual([
      0, 16, 32, 48,
    ]);
    expect(new Set(clip.notes.map((n) => n.id)).size).toBe(made.notes);
    expect(made.summary).toContain('The record runs at 120 bpm, and so does the song now');
    expect(steps()).toBe(before + 1);
    expect(h.core.undo.undoLabel).toBe('Drums from a record');
    await h.run('undo');
    expect(song().tempo).toBe(90);
    expect(drumTracks()[0]!.clips).toEqual([]);
  });

  it('leaves the tempo of a song with music in it alone, unless it is asked to', async () => {
    const audio = song().tracks.find((t) => t.kind === 'audio')!;
    await addAudioClip(h, audio.id, 0, 4, await h.wav('take.wav', 2));
    await h.run('song.setTempo', { bpm: 100 });
    const made = await write({ at: 8 });
    expect(song().tempo).toBe(100);
    expect(clipOf(made.clipId)).toMatchObject({ start: 8, length: 64 });
    expect(made.summary).toContain('The record runs at 120 bpm, the song stays at 100');
    await write({ tempo: 'record', targetTrackId: made.trackId, replace: true });
    expect(song().tempo).toBe(120);
  });

  it('takes a new track when the drums that are there would be in the way', async () => {
    const first = await write();
    const second = await write();
    expect(second.trackId).not.toBe(first.trackId);
    expect(trackOf(second.trackId).name).toBe('DRUMS 2');
    expect(second.summary).toContain('DRUMS 2');
    const behind = await write({ at: 64 });
    expect(behind.trackId).toBe(first.trackId);
    const third = await write({ at: 200, newTrack: true });
    expect(trackOf(third.trackId).name).toBe('DRUMS 3');
  });

  it('writes over a named track only when it may', async () => {
    const { trackId, clipId } = await write();
    const rev = h.core.rev;
    expect(await answerOf(write({ targetTrackId: trackId }))).toMatch(/replace/);
    expect(h.core.rev).toBe(rev);
    await write({ targetTrackId: trackId, replace: true });
    expect(trackOf(trackId).clips).toHaveLength(1);
    expect(clipOf(clipId)).toBeUndefined();
  });

  it('is put right in its place, at another tempo or from another beat, without reading again', async () => {
    const made = await write();
    const half = await write({ instead: made.clipId, bpm: 60 });
    expect(half).toMatchObject({ bpm: 60, sure: 1, trackId: made.trackId });
    expect(half.notes).toBe(made.notes);
    // Nothing but this clip is in the song: it is still the record's tempo.
    expect(song().tempo).toBe(60);
    const later = await write({ instead: half.clipId, shift: 1 });
    expect(song().tempo).toBe(120);
    expect(placesOf(later.clipId, 'snare')).toEqual([0, 2]);
    expect(later.notes).toBe(made.notes);
    const round = await write({ instead: later.clipId, shift: -4 });
    expect(placesOf(round.clipId, 'snare')).toEqual([1, 3]);
    expect(song().tracks.flatMap((t) => t.clips)).toHaveLength(1);
    expect(readings).toBe(1);
  });

  it.each([
    [3, 4, waltz],
    [7, 8, seven],
  ])('takes twice and half the tempo it read in %i/%i as well', async (num, den, drums) => {
    await h.run('song.setTimeSig', { num, den });
    hits = drums();
    length = hits.at(-1)!.time + 1;
    const made = await write();
    const double = await write({ instead: made.clipId, bpm: made.bpm * 2 });
    expect(double.bpm / made.bpm).toBeCloseTo(2, 1);
    expect(double.bars / made.bars).toBeCloseTo(2, 0);
    const half = await write({ instead: double.clipId, bpm: made.bpm / 2 });
    expect(half.bpm / made.bpm).toBeCloseTo(0.5, 1);
    // Any other tempo has to be in the record.
    const other = Math.round(made.bpm * 1.2);
    expect(await answerOf(write({ bpm: other }))).toBe(
      `Its drums cannot be counted at ${other} bpm`,
    );
  });

  it('leaves the clips behind it alone when it gets longer', async () => {
    const made = await write({ at: 16 });
    const behind = await write({ at: 96 });
    expect(behind.trackId).toBe(made.trackId);
    const double = await write({ instead: made.clipId, bpm: 240 });
    expect(clipOf(double.clipId)).toMatchObject({ start: 16, length: 128 });
    expect(trackOf(double.trackId).name).toBe('DRUMS 2');
    expect(trackOf(made.trackId).clips.map((c) => c.id)).toEqual([behind.clipId]);
    const back = await write({ instead: double.clipId });
    expect(back.trackId).toBe(double.trackId);
  });

  it('counts in the bars of the song', async () => {
    await h.run('song.setTimeSig', { num: 3, den: 4 });
    const { clipId, bars } = await write();
    expect(clipOf(clipId).length).toBe(bars * 3);
  });

  it('reads a link, and says what it cannot read before anything is fetched', async () => {
    const made = await h.run<DrumsFromRecordResult>('drums.fromRecord', {
      link: `Listen: ${LINK}`,
    });
    expect(made.title).toBe('From the Net');
    expect(clipOf(made.clipId).name).toBe('From the Net');
    const say = (args: object) => answerOf(h.run('drums.fromRecord', args));
    readings = 0;
    const one = 'Give a link or the path of a sound file, one of the two';
    expect(await say({})).toBe(one);
    expect(await say({ link: LINK, path })).toBe(one);
    expect(await say({ link: 'https://example.org/song' })).toBe(
      'This is not a link to a YouTube video',
    );
    expect(await say({ path, start: 20, end: 10 })).toBe('end must be after start');
    expect(await say({ path, targetTrackId: 'nobody' })).toMatch(/track/i);
    expect(await say({ path, instead: 'nobody' })).toBe('No clip nobody');
    expect(await say({ path, instead: made.clipId, replace: true })).toBe(
      'With instead leave targetTrackId, newTrack and replace out',
    );
    const audio = song().tracks.find((t) => t.kind === 'audio')!;
    expect(await say({ path, targetTrackId: audio.id })).toMatch(/drum/i);
    expect(readings).toBe(0);
  });

  it('writes nothing that would keep the song from opening again', async () => {
    const { rev } = h.core;
    expect(await answerOf(write({ at: MAX_BEAT - 8 }))).toBe('That is too far into the song');
    // Nor what a reading that makes no sense would give.
    hits = rock().map((hit, i) => (i % 9 === 8 ? { ...hit, time: NaN } : hit));
    length = NaN;
    expect(await answerOf(write({ end: 2 }))).not.toBe('ok');
    expect(h.core.rev).toBe(rev);
    expect(drumTracks()[0]!.clips).toEqual([]);
  });

  it('takes a tempo that is only about right', async () => {
    expect(await write({ bpm: 126 })).toMatchObject({ bpm: 120, sure: 1 });
  });

  it('refuses a tempo that the record does not have', async () => {
    expect(await answerOf(write({ bpm: 100 }))).toBe('Its drums cannot be counted at 100 bpm');
    expect(drumTracks()[0]!.clips).toEqual([]);
  });

  it('says when it was read without the file that finds the first beat of the bar', async () => {
    const without = /finds the first beat of the bar could not be downloaded/;
    expect((await write()).summary).not.toMatch(without);
    const fetchModel: typeof fetchDrumModel = async (_, source) => {
      if (source === BEAT_MODEL) throw new UserError('No internet');
    };
    const offline = await startHarness({ recordReader: { readDrums: hear, fetchModel } }, true);
    const say = async (args: object = {}) =>
      (await offline.run<DrumsFromRecordResult>('drums.fromRecord', { path, ...args })).summary;
    try {
      expect(await say()).toMatch(without);
      // The player has said where the bar starts.
      expect(await say({ shift: 1 })).not.toMatch(without);
    } finally {
      await offline.close();
    }
  });

  it('says so when there are no drums, or too few of them', async () => {
    hits = rock().slice(0, 5);
    const few = 'There are too few drums in it to count its bars: read a longer part';
    expect(await answerOf(write())).toBe(few);
    expect(await answerOf(write({ bpm: 120 }))).toBe('Its drums cannot be counted at 120 bpm');
    hits = [];
    expect(await answerOf(write({ end: 2 }))).toBe('There are no drums in it');
    expect(await answerOf(write({ end: 2, bpm: 120 }))).toBe('There are no drums in it');
    expect(drumTracks()[0]!.clips).toEqual([]);
  });

  it.each([
    [4, 4],
    [3, 4],
  ])('makes nothing of a second of sound in %i/%i', async (num, den) => {
    await h.run('song.setTimeSig', { num, den });
    const { rev } = h.core;
    // Everything at once, twice: enough hits, but only one beat.
    const drums = ['kick', 'snare', 'hatClosed', 'crash'] as const;
    hits = [0.5, 0.52].flatMap((time) =>
      drums.map((drum, i) => ({ time, drum, curve: [0, 1, 3, 4][i]!, loud: -12, strength: 0.9 })),
    );
    length = 1;
    expect(await answerOf(write())).toBe(
      'There are too few drums in it to count its bars: read a longer part',
    );
    expect(h.core.rev).toBe(rev);
  });

  it('says where bar 1 is, also when it began before the record', async () => {
    // The record begins with the third beat of a bar.
    hits = rock().flatMap((hit) => (hit.time >= 1.5 ? { ...hit, time: hit.time - 1.4 } : []));
    const made = await write();
    expect(made.start).toBeCloseTo(-0.9, 1);
    expect(made.summary).toContain('Its first bar with drums begins before the record does');
    expect(Math.min(...clipOf(made.clipId).notes.map((n) => n.beat))).toBeCloseTo(2, 1);
  });

  it('tells the tempo of the song when it cannot be as slow as the record', async () => {
    const slow = 120 / 76;
    hits = rock().map((hit) => ({ ...hit, time: hit.time * slow }));
    length *= slow;
    const { summary } = await write({ bpm: 40 });
    expect(song().tempo).toBe(40);
    expect(summary).toContain('The record runs at 38 bpm, the song now at 40');
  });

  it('counts in the bars that were set while it read', async () => {
    let go = () => {};
    hold = new Promise((resolve) => (go = resolve));
    const reading = write();
    await waitFor(() => readings === 1, { what: 'the reading' });
    await h.run('song.setTimeSig', { num: 3, den: 4 });
    go();
    const { clipId, bars, summary } = await reading;
    expect(clipOf(clipId).length).toBe(bars * 3);
    expect(summary).toContain(`bars 1-${bars}`);
    expect(readings).toBe(1);
  });

  it('counts in the bars that were set while it waited for its turn', async () => {
    let [go, end] = [() => {}, () => {}];
    hold = new Promise((resolve) => (go = resolve));
    const reading = write();
    await waitFor(() => readings === 1, { what: 'the reading' });
    // A slow command has the queue; the new bars wait behind it, and the drums behind those.
    const slow = h.core.queue.run(() => new Promise<void>((resolve) => (end = resolve)));
    const set = h.run('song.setTimeSig', { num: 3, den: 4 });
    go();
    await waitFor(() => h.core.records.state === null, { what: 'the end of the reading' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    end();
    await Promise.all([slow, set]);
    const { clipId, bars } = await reading;
    expect(clipOf(clipId).length).toBe(bars * 3);
    expect(readings).toBe(1);
  });

  it('can be stopped while it waits for its turn to write', async () => {
    let end = () => {};
    const slow = h.core.queue.run(() => new Promise<void>((resolve) => (end = resolve)));
    const reading = answerOf(write());
    await waitFor(() => readings === 1 && h.core.records.state === null, { what: 'its turn' });
    const { rev } = h.core;
    expect(await h.run('drums.stopReading')).toEqual({ stopped: true });
    // At once, not when the slow command is done.
    expect(await reading).toBe('Reading the record was stopped');
    expect(await h.run('drums.stopReading')).toEqual({ stopped: false });
    end();
    await slow;
    await h.core.queue.run(() => {});
    expect(h.core.rev).toBe(rev);
    expect(song().tracks.flatMap((t) => t.clips)).toEqual([]);
  });

  it('writes nothing when another song was opened or a take started meanwhile', async () => {
    let go = () => {};
    hold = new Promise((resolve) => (go = resolve));
    const opened = answerOf(write());
    await waitFor(() => readings === 1, { what: 'the reading' });
    await h.run('song.new', { name: `Another ${songs}` });
    const rev = h.core.rev;
    go();
    expect(await opened).toBe('Another song was opened meanwhile, so no drums were written');
    expect(h.core.rev).toBe(rev);
    expect(song().tracks.flatMap((t) => t.clips)).toEqual([]);
  });

  it('lets the song be changed while it reads', async () => {
    let go = () => {};
    hold = new Promise((resolve) => (go = resolve));
    const reading = write();
    await waitFor(() => readings === 1, { what: 'the reading' });
    await h.run('track.add', { kind: 'audio', name: 'MEANWHILE' });
    go();
    const { clipId } = await reading;
    expect(song().tracks.some((t) => t.name === 'MEANWHILE')).toBe(true);
    expect(clipOf(clipId)).toBeDefined();
  });

  it('can be stopped, and tells the window what it does', async () => {
    const states: (ReadingState | null)[] = [];
    const listen = (state: ReadingState | null) => states.push(state);
    h.core.on('reading', listen);
    let go = () => {};
    hold = new Promise((resolve) => (go = resolve));
    const reading = answerOf(write());
    await waitFor(() => readings === 1, { what: 'the reading' });
    expect(await answerOf(write({ start: 1 }))).toBe(
      'Another record is being read: wait until it is done, or stop it first',
    );
    expect(await h.run('drums.stopReading')).toEqual({ stopped: true });
    go();
    expect(await reading).toBe('Reading the record was stopped');
    expect(await h.run('drums.stopReading')).toEqual({ stopped: false });
    h.core.off('reading', listen);
    expect(states.at(0)).toEqual({ step: 'fetch', part: 0 });
    expect(states.at(-1)).toBeNull();
    expect(song().tracks.flatMap((t) => t.clips)).toEqual([]);
  });
});
